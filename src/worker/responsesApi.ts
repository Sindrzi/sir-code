// The Responses API, for the ChatGPT account and for OpenAI models that are
// told how to think.

import type { TokenUsage, ToolCall } from '../shared/types'
import type { ChatMessage, Piece } from './ai'
import { AiError, cutOff, jsonEvents, notRun, toToolCall, type Signals } from './modelStream'
import { shownReason } from './providerReason'
import type { ToolDef } from './tools'

/** The input item shapes the Responses API accepts. */
type ResponsesItem =
  | { role: 'user'; content: Array<{ type: 'input_text'; text: string } | { type: 'input_image'; image_url: string }> }
  | { role: 'assistant'; content: Array<{ type: 'output_text'; text: string }> }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string }

export function responsesBody(model: string, messages: ChatMessage[], tools: ToolDef[] | undefined, stream: boolean): Record<string, unknown> {
  const instructions: string[] = []
  const items: ResponsesItem[] = []
  for (const message of messages) {
    if (message.role === 'system') {
      instructions.push(typeof message.content === 'string' ? message.content : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n'))
      continue
    }
    if (message.role === 'user') {
      const content =
        typeof message.content === 'string'
          ? [{ type: 'input_text' as const, text: message.content }]
          : message.content.map((part) =>
              part.type === 'text'
                ? { type: 'input_text' as const, text: part.text }
                : { type: 'input_image' as const, image_url: part.image_url.url },
            )
      items.push({ role: 'user', content })
      continue
    }
    if (message.role === 'assistant') {
      if (typeof message.content === 'string' && message.content) {
        items.push({ role: 'assistant', content: [{ type: 'output_text', text: message.content }] })
      }
      for (const call of message.tool_calls ?? []) {
        items.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments || '{}' })
      }
      continue
    }
    if (message.tool_call_id) {
      items.push({ type: 'function_call_output', call_id: message.tool_call_id, output: typeof message.content === 'string' ? message.content : '' })
    }
  }
  const body: Record<string, unknown> = { model, input: items, stream }
  if (instructions.length) body.instructions = instructions.join('\n\n')
  if (tools?.length) {
    // Left out, the API makes the schemas strict where it can, and then every optional field is required.
    body.tools = tools.map((tool) => ({ type: 'function', name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters, strict: false }))
    body.tool_choice = 'auto'
  }
  return body
}

export type ResponsesUsage = { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number }; output_tokens_details?: { reasoning_tokens?: number } }

export function responsesUsage(usage: ResponsesUsage | undefined): TokenUsage | null {
  if (!usage || typeof usage.input_tokens !== 'number') return null
  const cached = usage.input_tokens_details?.cached_tokens
  const reasoning = usage.output_tokens_details?.reasoning_tokens
  return {
    prompt: Math.max(0, usage.input_tokens),
    completion: Math.max(0, usage.output_tokens ?? 0),
    ...(cached && cached > 0 ? { cached } : {}),
    ...(reasoning && reasoning > 0 ? { reasoning } : {}),
  }
}

export type ResponsesError = { code?: string; message?: string; param?: string }

type Event = ResponsesError & {
  type?: string
  error?: ResponsesError
  delta?: string
  summary_index?: number
  item?: { type?: string; id?: string; call_id?: string; name?: string; arguments?: string }
  response?: { usage?: ResponsesUsage; error?: ResponsesError | null; incomplete_details?: { reason?: string } | null }
}

/** Events that carry a piece of the answer or of a tool call's input. */
const WRITING = /^response\.(?:output_text|refusal|function_call_arguments)\.delta$/

/** `strict`: what an error becomes, for an API with errors of its own. Only OpenAI itself is asked here, and it ends every whole answer with `response.completed`. */
export async function* readResponses(response: Response, signals: Signals, strict?: (error: ResponsesError) => AiError): AsyncGenerator<Piece, ToolCall[]> {
  const whole: ToolCall[] = []
  let [completed, said, cut] = [false, false, false]
  let usage: TokenUsage | null = null
  for await (const event of jsonEvents<Event>(response, signals)) {
    const failed = event.type === 'error' || event.type === 'response.failed'
    if (failed && strict) throw strict(event.response?.error ?? event.error ?? event)
    if (failed) throw new AiError('unavailable', shownReason(event.response?.error?.message, signals.asked) || 'The model stopped unexpectedly.', 502)
    if (event.type === 'response.reasoning_summary_text.delta') signals.wrote?.(event.delta ?? '', true)
    if (WRITING.test(event.type ?? '')) signals.wrote?.(event.delta ?? '')
    if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') signals.wrote?.(event.item.name ?? '')
    if ((event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') && event.delta) yield { kind: 'text', text: event.delta }
    if (event.type === 'response.reasoning_summary_part.added' && event.summary_index) yield { kind: 'reasoning', text: '\n\n' }
    if (event.type === 'response.reasoning_summary_text.delta' && event.delta) yield { kind: 'reasoning', text: event.delta }
    if (event.type === 'response.output_item.done' && event.item?.type === 'function_call') {
      const { call_id, id, name, arguments: args } = event.item
      whole.push(toToolCall({ id: call_id || id, function: { name, arguments: args } }, whole.length))
    }
    if (event.type === 'response.output_text.delta') said ||= Boolean(event.delta?.trim())
    cut ||= event.type === 'response.incomplete' && event.response?.incomplete_details?.reason === 'max_output_tokens'
    completed ||= cut || event.type === 'response.completed'
    usage = responsesUsage(event.response?.usage) ?? usage
  }
  if (!completed && !signals.client?.aborted) {
    // What it used by then is still paid for.
    if (usage) yield { kind: 'usage', usage }
    throw new AiError('interrupted', 'The reply was interrupted.', 502)
  }
  const calls = cut ? notRun(whole) : whole
  for (const tool of calls) yield { kind: 'tool', tool }
  if (usage) yield { kind: 'usage', usage }
  if (cut && !calls.length) throw cutOff(signals.name, said, signals.longest)
  return calls
}
