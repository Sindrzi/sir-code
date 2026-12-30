// A model that writes at a known speed, in the words of each of the three APIs.
export type Api = 'chat' | 'messages' | 'responses'
export const APIS: Api[] = ['chat', 'messages', 'responses']

/** Pieces of a reply: after `wait` ms, `text`; or every piece of `burst` in one go. */
export type Beat = { wait: number; text?: string; burst?: string[]; thought?: boolean }
export type Script = { beats: Iterable<Beat>; completion: number; reasoning?: number; /** The connection closes before the last counts. */ cut?: boolean; /** Ends with a call of this tool. */ tool?: { name: string; input: object } }

const line = (event: object) => `data: ${JSON.stringify(event)}\n\n`

const START: Record<Api, object[]> = {
  chat: [{ choices: [{ delta: { role: 'assistant', content: '' } }] }],
  messages: [
    { type: 'message_start', message: { usage: { input_tokens: 50, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  ],
  responses: [{ type: 'response.created', response: { usage: null } }],
}
const piece: Record<Api, (text: string, thought: boolean) => object> = {
  chat: (text, thought) => ({ choices: [{ delta: thought ? { reasoning_content: text } : { content: text } }] }),
  messages: (text, thought) => ({ type: 'content_block_delta', index: 0, delta: thought ? { type: 'thinking_delta', thinking: text } : { type: 'text_delta', text } }),
  responses: (text, thought) => ({ type: thought ? 'response.reasoning_summary_text.delta' : 'response.output_text.delta', delta: text }),
}
const counts: Record<Api, (completion: number, reasoning?: number) => object> = {
  chat: (completion, reasoning) => ({ choices: [], usage: { prompt_tokens: 50, completion_tokens: completion, ...(reasoning ? { completion_tokens_details: { reasoning_tokens: reasoning } } : {}) } }),
  messages: (completion) => ({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: completion } }),
  responses: (completion, reasoning) => ({ type: 'response.completed', response: { usage: { input_tokens: 50, output_tokens: completion, ...(reasoning ? { output_tokens_details: { reasoning_tokens: reasoning } } : {}) } } }),
}
const call: Record<Api, (name: string, args: string) => object[]> = {
  chat: (name, args) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name, arguments: args } }] } }] }],
  messages: (name, args) => [
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call_1', name } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: args } },
  ],
  responses: (name, args) => [
    { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'call_1', name, arguments: '' } },
    { type: 'response.function_call_arguments.delta', delta: args },
    { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_1', name, arguments: args } },
  ],
}

/** Each piece goes out on its own and at its time, counted from the start so that waits do not add up their errors. */
export function writing(api: Api, { beats, completion, reasoning, cut, tool }: Script): Response {
  const encoder = new TextEncoder()
  const send = (event: object) => encoder.encode(line(event))
  return new Response(
    (async function* () {
      for (const event of START[api]) yield send(event)
      let at = performance.now()
      for (const { wait, text, burst, thought = false } of beats) {
        at += wait
        const left = at - performance.now()
        if (left > 0) await Bun.sleep(left)
        for (const part of burst ?? [text!]) yield send(piece[api](part, thought))
      }
      if (tool) for (const event of call[api](tool.name, JSON.stringify(tool.input))) yield send(event)
      if (!cut) yield send(counts[api](completion, reasoning))
    })() as unknown as ReadableStream,
    { headers: { 'content-type': 'text/event-stream' } },
  )
}

/** `count` equal beats. */
export const steady = (count: number, wait: number, text = 'word'): Beat[] => Array.from({ length: count }, () => ({ wait, text }))
