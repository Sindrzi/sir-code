// The Messages API, for the models that speak only that and are told there not
// to think (thinking.ts). The app keeps a conversation as chat completions, so
// it is turned into this shape on the way out and back into pieces on the way in.

import type { TokenUsage, ToolCall } from '../shared/types'
import type { ApiToolCall, ChatMessage, Piece } from './ai'
import { AiError, cutOff, jsonEvents, notRun, toToolCall, type Signals } from './modelStream'
import type { ToolDef } from './tools'

/** Sent when the list does not say how long a reply may be; the API wants a number. */
export const MAX_OUTPUT = 32_000
export const MESSAGES_HEADERS = { 'anthropic-version': '2023-06-01' }

export type Block = { type: string; cache_control?: { type: 'ephemeral' } } & Record<string, unknown>
export type Turn = { role: 'user' | 'assistant'; content: Block[] }

const written = (text: string): Block[] => (text.trim() ? [{ type: 'text', text }] : [])

function blocks(content: ChatMessage['content']): Block[] {
  if (typeof content === 'string') return written(content)
  return content.flatMap((part) => {
    if (part.type === 'text') return written(part.text)
    const data = /^data:([^;,]+);base64,(.*)$/s.exec(part.image_url.url)
    return [{ type: 'image', source: data ? { type: 'base64', media_type: data[1], data: data[2] } : { type: 'url', url: part.image_url.url } }]
  })
}

function toolUse(call: ApiToolCall): Block {
  let input: unknown = {}
  try {
    input = JSON.parse(call.function.arguments || '{}')
  } catch {
    /* half-written arguments cannot be sent as an object */
  }
  return { type: 'tool_use', id: call.id, name: call.function.name, input: input && typeof input === 'object' && !Array.isArray(input) ? input : {} }
}

/** A conversation as this API takes it: what the model is told first, and the turns. */
export function conversation(messages: ChatMessage[]): { system: Block[]; turns: Turn[] } {
  const system: Block[] = []
  const turns: Turn[] = []
  // Turns alternate, so neighbours of one role are one turn.
  const add = (role: Turn['role'], content: Block[]) => {
    if (!content.length) return
    const last = turns.at(-1)
    if (last?.role === role) last.content.push(...content)
    else turns.push({ role, content: [...content] })
  }
  for (const message of messages) {
    if (message.role === 'system' && !turns.length) system.push(...blocks(message.content))
    else if (message.role === 'tool') {
      const text = typeof message.content === 'string' ? message.content : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
      add('user', [{ type: 'tool_result', tool_use_id: message.tool_call_id ?? '', content: text, ...(message.failed ? { is_error: true } : {}) }])
    } else if (message.role === 'assistant') add('assistant', message.wire ? (message.wire as Block[]) : [...blocks(message.content), ...(message.tool_calls ?? []).map(toolUse)])
    else add('user', blocks(message.content))
  }
  if (turns[0]?.role !== 'user') turns.unshift({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] })
  // Results have to stand before anything else in the turn that answers a call.
  for (const turn of turns) turn.content.sort((a, b) => Number(b.type === 'tool_result') - Number(a.type === 'tool_result'))
  return { system, turns }
}

export function messagesBody(model: string, messages: ChatMessage[], tools: ToolDef[] | undefined, output: number | undefined): Record<string, unknown> {
  const { system, turns } = conversation(messages)
  // The start of a conversation is the same in every round, so it is kept there.
  for (const part of [system.at(-1), turns.at(-1)?.content.at(-1)]) if (part) part.cache_control = { type: 'ephemeral' }
  return {
    model,
    max_tokens: output || MAX_OUTPUT,
    stream: true,
    ...(system.length ? { system } : {}),
    messages: turns,
    ...(tools?.length ? { tools: tools.map(({ function: tool }) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })), tool_choice: { type: 'auto' } } : {}),
  }
}

type Usage = { speed?: string | null; input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; output_tokens_details?: { thinking_tokens?: number } | null }

/** Adds up what the events of one reply say it has spent. */
export function countTokens() {
  const spent: { [key in Exclude<keyof Usage, 'output_tokens_details'>]?: number } = {}
  let reasoning = 0
  let final = false
  let served: string | undefined
  return {
    /** The counts at the end are totals, and may leave out what the start said. The start already counts a token or so of the output. */
    add(usage: Usage | undefined, last: boolean) {
      if (!usage) return
      for (const key of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const) spent[key] = usage[key] ?? spent[key]
      reasoning = usage.output_tokens_details?.thinking_tokens ?? reasoning
      served = usage.speed ?? served
      final ||= last && typeof usage.output_tokens === 'number'
    },
    /** What is known by now, or null when nothing is. */
    piece(): Extract<Piece, { kind: 'usage' }> | null {
      if (spent.input_tokens === undefined) return null
      const cached = spent.cache_read_input_tokens ?? 0
      const cacheWrite = spent.cache_creation_input_tokens ?? 0
      // Here the cached tokens are counted beside the input, not within it.
      const usage: TokenUsage = { prompt: spent.input_tokens + cached + cacheWrite, completion: spent.output_tokens ?? 0, ...(cached ? { cached } : {}), ...(cacheWrite ? { cacheWrite } : {}), ...(reasoning ? { reasoning } : {}) }
      return { kind: 'usage', usage, ...(final ? {} : { partial: true as const }), ...(served ? { served } : {}) }
    },
  }
}

type Event = {
  type?: string
  index?: number
  message?: { usage?: Usage }
  content_block?: { type?: string; id?: string; name?: string }
  delta?: { type?: string; text?: string; thinking?: string; partial_json?: string; stop_reason?: string | null }
  usage?: Usage
}

export async function* readMessages(response: Response, signals: Signals): AsyncGenerator<Piece, ToolCall[]> {
  const pending = new Map<number, { id?: string; name?: string; args: string }>()
  const tokens = countTokens()
  let [said, cut, completed] = [false, false, false]
  for await (const event of jsonEvents<Event>(response, signals)) {
    if (event.type === 'error') throw new AiError('unavailable', 'The model stopped unexpectedly.', 502)
    tokens.add(event.message?.usage ?? event.usage, Boolean(event.usage))
    cut ||= event.delta?.stop_reason === 'max_tokens'
    completed ||= Boolean(event.delta?.stop_reason) || event.type === 'message_stop'
    const index = event.index ?? 0
    const { text, thinking, partial_json: input } = event.delta ?? {}
    const wrote = text ?? input ?? (event.content_block?.type === 'tool_use' ? event.content_block.name : undefined)
    if (thinking) signals.wrote?.(thinking, true)
    else if (wrote) signals.wrote?.(wrote)
    if (event.content_block?.type === 'tool_use') pending.set(index, { id: event.content_block.id, name: event.content_block.name, args: '' })
    said ||= Boolean(text?.trim())
    if (event.delta?.type === 'text_delta' && event.delta.text) yield { kind: 'text', text: event.delta.text }
    if (event.delta?.type === 'thinking_delta' && event.delta.thinking) yield { kind: 'reasoning', text: event.delta.thinking }
    if (event.delta?.type === 'input_json_delta') {
      const call = pending.get(index)
      if (call) call.args += event.delta.partial_json ?? ''
    }
  }
  if (!completed && !signals.client?.aborted) {
    const usage = tokens.piece()
    if (usage) yield usage
    throw new AiError('interrupted', 'The reply was interrupted.', 502)
  }
  const whole = [...pending.values()].map((call, index) => toToolCall({ id: call.id, function: { name: call.name, arguments: call.args } }, index))
  const calls = cut ? notRun(whole) : whole
  for (const tool of calls) yield { kind: 'tool', tool }
  const usage = tokens.piece()
  if (usage) yield usage
  if (cut && !calls.length) throw cutOff(signals.name, said, signals.longest)
  return calls
}
