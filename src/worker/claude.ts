// A reply by a Claude model with the person's API key: one round over the
// official SDK. The shapes are those of Anthropic's documentation and of the
// SDK's own types; what is shared with OpenCode's Messages API is in
// messagesApi.ts.

import { APIConnectionError, APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk'
import { Messages, type MessageCreateParamsStreaming, type RawMessageStreamEvent, type RefusalStopDetails, type StopReason } from '@anthropic-ai/sdk/resources/messages'

import type { EffortLevel } from '../shared/config'
import type { ToolCall } from '../shared/types'
import type { ChatMessage, ModelTarget, Piece, Sending } from './ai'
import { HOST, claudeClient } from './claudeModels'
import type { Env } from './env'
import { MAX_OUTPUT, conversation, countTokens, type Block } from './messagesApi'
import type { FastMode } from './modelCatalog'
import { AiError, DEADLINE, contextFull, cutOff, isTooLong, notRun, readAhead, toToolCall } from './modelStream'
import { shownReason } from './providerReason'
import { claudeThinking } from './thinking'
import { misfit } from './toolInput'
import type { ToolDef } from './tools'

/** Until the answer begins. Then only silence ends it, as hard work may think for many minutes. */
const TIMEOUT = 10 * 60_000
/** The SDK waits for as long as it is told before it tries again. A longer wait is said to the person instead. */
const LONGEST_WAIT = 10_000

type Input = { messages: ChatMessage[]; tools?: ToolDef[]; signal?: AbortSignal; level?: EffortLevel; fast?: FastMode } & Sending

export async function* claudeComplete(_env: Env, target: ModelTarget, input: Input): AsyncGenerator<Piece, ToolCall[]> {
  const { speed } = input
  const deadline = input.apart ? AbortSignal.timeout(DEADLINE) : undefined
  const signal = deadline && input.signal ? AbortSignal.any([input.signal, deadline]) : (deadline ?? input.signal)
  const name = target.known?.name ?? target.model
  const [body, basis] = bodyFor(target, input)
  const tokens = countTokens()
  const answer: Answer = { blocks: [], stop: null, details: null }
  /** The service has answered, so what fails from here on broke off an answer. */
  let answering = false
  try {
    const client = claudeClient(target.apiKey, target.baseUrl, { timeout: TIMEOUT, maxRetries: input.once ? 0 : 2, fetch: sender(input) })
    const stream = await new Messages(client).create(body, { signal, ...(input.fast?.headers ? { headers: input.fast.headers } : {}) })
    answering = true
    const events = stream[Symbol.asyncIterator]()
    const incoming = readAhead({ read: () => events.next(), cancel: () => stream.controller.abort() }, sizeOf)
    try {
      for (let part = await incoming.next(); part && !signal?.aborted; part = await incoming.next()) {
        speed?.arrived(part.at, part.late)
        const { value: event } = part
        if (event.type === 'message_start') tokens.add(event.message.usage, false)
        if (event.type === 'message_delta') tokens.add(event.usage, true)
        yield* take(answer, event, speed?.wrote)
      }
    } finally {
      incoming.close()
    }
  } catch (error) {
    if (!signal?.aborted) {
      // What was sent before it broke off is paid for.
      const usage = tokens.piece()
      if (usage) yield usage
      // The SDK calls a connection lost in mid-answer a connection error, which also means the service was never reached.
      const lost = answering && error instanceof APIConnectionError && !(error instanceof APIConnectionTimeoutError)
      throw lost || (answer.blocks.length && !(error instanceof APIError && error.type)) ? interrupted() : problem(error, target, name)
    }
  }
  const usage = tokens.piece()
  if (usage) yield usage
  if (input.signal?.aborted) return []
  if (deadline?.aborted && !answer.stop) throw new AiError('timeout', 'The model took too long to answer.', 504)

  const { stop, blocks } = answer
  if (!stop) throw interrupted()
  if (stop === 'refusal') throw new AiError('declined', declined(name, answer.details), 400)
  if (stop === 'model_context_window_exceeded') throw new AiError('context_full', `This chat has filled what ${name} can read at once${target.known?.context ? `, ${target.known.context.toLocaleString('en-US')} tokens` : ''}. Use /compact, or start a new chat.`, 400)
  if (stop === 'schema_enforcement_failed') throw new AiError('malformed', `${name} did not finish this answer. Try again.`, 502)
  const cut = stop === 'max_tokens'
  const whole = stop === 'tool_use' || cut ? blocks.filter((block) => block.type === 'tool_use').map((block, index) => callOf(block, index, input)) : []
  const calls = cut ? notRun(whole) : whole
  if (cut && !calls.length) throw cutOff(name, blocks.some((block) => String(block.text ?? '').trim()), body.max_tokens)
  for (const tool of calls) yield { kind: 'tool', tool }
  // A thought that was cut off has no signature, and would be refused, as a text without a word is.
  const content = blocks.filter((block) => (block.done || block.type === 'tool_use') && (block.type !== 'text' || String(block.text ?? '').trim())).map(({ done: _, json: __, ...block }) => block)
  if (content.length) {
    writtenAfter.set(content, basis)
    yield { kind: 'wire', content }
  }
  return calls
}

// ---------------------------------------------------------------------------
// The request

/** What stood before the blocks of an answer: a thought is only taken back after the same system text and tools. */
const writtenAfter = new WeakMap<unknown[], string>()

function bodyFor(target: ModelTarget, { messages, tools, level, fast, apart, cache }: Input): [body: MessageCreateParamsStreaming, basis: string] {
  const { system } = conversation(messages)
  const byName = [...(tools ?? [])].sort((a, b) => (a.function.name < b.function.name ? -1 : 1))
  const basis = JSON.stringify([system, byName.map((tool) => tool.function)])
  const { turns } = conversation(fitting(messages, basis))
  const more: Block = { type: 'text', text: 'Continue.' }
  if (turns.at(-1)?.role === 'assistant') turns.push({ role: 'user', content: [more] })
  // The first system text and the tools before it are the same in every message
  // of a chat, and the turns up to here in every round. A mark costs more than
  // it saves where nobody reads that part again.
  const marked = apart || cache === 'none' ? [] : cache === 'start' ? [system[0]] : [system[0], turns.at(-1)?.content.at(-1)]
  for (const part of marked) if (part) part.cache_control = { type: 'ephemeral' }
  // An address of the person's own may not know it, and refuse the request.
  const eager = new URL(target.baseUrl).host === new URL(HOST).host
  const body = {
    model: target.model,
    max_tokens: target.known?.output || MAX_OUTPUT,
    stream: true,
    ...(system.length ? { system } : {}),
    messages: turns,
    ...(tools?.length ? { tools: tools.map(({ function: tool }) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters, ...(eager ? { eager_input_streaming: true } : {}) })) } : {}),
    ...claudeThinking(target.known?.thinking, level),
    ...fast?.body,
  }
  // The blocks are made from the app's own messages, or are Claude's.
  return [body as unknown as MessageCreateParamsStreaming, basis]
}

/**
 * The messages without the thoughts that no longer fit. Claude refuses a
 * request with a thought from before a change of the system text or the tools.
 * All up to the last such change go, as one may not be missing in the middle.
 */
function fitting(messages: ChatMessage[], basis: string): ChatMessage[] {
  const last = messages.findLastIndex(({ wire }) => wire && (writtenAfter.get(wire) ?? basis) !== basis)
  return messages.map((message, at) => (at <= last && message.wire ? { ...message, wire: message.wire.filter((block) => !/thinking$/.test((block as Block).type)) } : message))
}

/** The app's own fetch, which says when a request goes out and whether it was taken, and keeps the SDK from a long silent wait. */
const sender =
  ({ onSent, onRefused, signal, fast }: Input): typeof fetch =>
  async (url, init) => {
    const work = fetch(url, init)
    onSent?.()
    const response = await work.catch((error: unknown) => {
      if (!signal?.aborted) onRefused?.()
      throw error
    })
    if (!response.ok) onRefused?.()
    // Fast has a limit of its own, and the usual speed is free to go on with.
    const noWait = Boolean(fast) && (response.status === 429 || response.status === 529)
    if (response.ok || (!noWait && (waitOf(response.headers) ?? 0) <= LONGEST_WAIT)) return response
    const headers = new Headers(response.headers)
    headers.set('x-should-retry', 'false')
    return new Response(response.body, { status: response.status, headers })
  }

// ---------------------------------------------------------------------------
// The answer

type Open = Block & { done?: boolean; json?: string }
type Answer = { blocks: Open[]; stop: StopReason | null; details: RefusalStopDetails | null }

function sizeOf(event: RawMessageStreamEvent): number {
  if (event.type !== 'content_block_delta') return 0
  const { delta } = event
  return delta.type === 'text_delta' ? delta.text.length : delta.type === 'thinking_delta' ? delta.thinking.length : delta.type === 'input_json_delta' ? delta.partial_json.length : 0
}

/** Adds an event to the answer, and gives what it says to the person. */
function* take(answer: Answer, event: RawMessageStreamEvent, wrote?: (text: string, thought?: boolean) => void): Generator<Piece> {
  const { blocks } = answer
  if (event.type === 'message_delta') Object.assign(answer, { stop: event.delta.stop_reason ?? answer.stop, details: event.delta.stop_details ?? answer.details })
  if (event.type === 'content_block_start') {
    blocks[event.index] = { ...event.content_block, ...(event.content_block.type === 'tool_use' ? { json: '' } : {}) } as Open
    if (event.content_block.type === 'tool_use') wrote?.(event.content_block.name)
  }
  const block = 'index' in event ? blocks[event.index] : undefined
  if (!block) return
  if (event.type === 'content_block_stop') block.done = true
  if (event.type !== 'content_block_delta') return
  const { delta } = event
  if (delta.type === 'input_json_delta') {
    block.json += delta.partial_json
    wrote?.(delta.partial_json)
  } else if (delta.type === 'signature_delta') {
    block.signature = delta.signature
  } else if (delta.type === 'text_delta' && delta.text) {
    // Two texts with a thought between them are two paragraphs, and so are two thoughts in a row.
    const apart = !block.text && blocks[event.index - 1]?.type !== 'text' && blocks.some((other) => other !== block && other.text)
    block.text = `${block.text ?? ''}${delta.text}`
    wrote?.(delta.text)
    yield { kind: 'text', text: `${apart ? '\n\n' : ''}${delta.text}` }
  } else if (delta.type === 'thinking_delta' && delta.thinking) {
    const apart = !block.thinking && blocks.findLast((other) => other !== block && (other.text || other.thinking || other.type === 'tool_use'))?.thinking
    block.thinking = `${block.thinking ?? ''}${delta.thinking}`
    wrote?.(delta.thinking, true)
    yield { kind: 'reasoning', text: `${apart ? '\n\n' : ''}${delta.thinking}` }
  }
}

/**
 * A tool call out of its block. Its input is read strictly and held against
 * what the tool takes, also when the tool was not offered yet; one that does
 * not fit carries an error and must not run.
 */
function callOf(block: Open, index: number, { tools, inputOf }: Input): ToolCall {
  const call = toToolCall({ id: block.id as string, function: { name: block.name as string, arguments: block.json } }, index)
  const readable = typeof call.input !== 'string'
  // Claude is sent its own call again, and the input has to be an object there.
  block.input = readable && call.input && typeof call.input === 'object' && !Array.isArray(call.input) ? call.input : {}
  const schema = tools?.find((tool) => tool.function.name === call.name)?.function.parameters ?? inputOf?.(call.name)
  const error = readable ? misfit({ ...(schema as object | undefined), type: 'object' }, call.input) : call.error
  return error ? { ...call, status: 'error', error } : call
}

// ---------------------------------------------------------------------------
// What went wrong

const interrupted = () => new AiError('interrupted', 'The reply was interrupted.', 502)

const RISKS: Record<string, string> = {
  cyber: 'possible cyber harm',
  bio: 'possible biological harm',
  frontier_llm: 'work that could speed up the development of the most capable AI',
  reasoning_extraction: 'an attempt to read its hidden thinking',
  general_harms: 'possible harm',
  cryptanalysis: 'an attempt to break widely used encryption',
}

/** The way out is to edit: with a new message the declined one would still be sent along. */
function declined(name: string, details: RefusalStopDetails | null): string {
  const risk = details?.category && Object.hasOwn(RISKS, details.category) ? RISKS[details.category] : ''
  return `${name} declined this request${risk ? `: its safety checks took it for ${risk}. That can happen with harmless work too` : ''}. Edit your message, or choose another model.`
}

/** How long Anthropic asks to wait, in ms; null when it does not say. */
function waitOf(headers: Headers | undefined): number | null {
  const after = headers?.get('retry-after')
  if (after) {
    const wait = Number.isFinite(Number(after)) ? Number(after) * 1_000 : Date.parse(after) - Date.now()
    if (Number.isFinite(wait)) return Math.max(0, wait)
  }
  // Of its several limits only one that is used up has to be waited for.
  const resets: number[] = []
  headers?.forEach((value, key) => {
    const [, limit] = /^anthropic-ratelimit-(.+)-reset$/.exec(key) ?? []
    if (limit && headers.get(`anthropic-ratelimit-${limit}-remaining`) === '0' && Number.isFinite(Date.parse(value))) resets.push(Date.parse(value) - Date.now())
  })
  return resets.length ? Math.max(0, ...resets) : null
}

function inTime(wait: number | null): string {
  if (!wait) return 'in a moment'
  const [amount, unit] = wait < 60_000 ? [wait / 1_000, 'second'] : wait < 60 * 60_000 ? [wait / 60_000, 'minute'] : [wait / 3_600_000, 'hour']
  const whole = Math.ceil(amount)
  return `in ${whole} ${unit}${whole === 1 ? '' : 's'}`
}

/** Turns a failure into something safe to show. Never includes the key. */
function problem(error: unknown, { apiKey, model, baseUrl }: ModelTarget, name: string): AiError {
  if (error instanceof APIConnectionTimeoutError) return new AiError('timeout', 'The model took too long to answer.', 504)
  if (error instanceof APIConnectionError) return new AiError('network', 'Could not reach Anthropic. Check the internet connection and try again.', 503)
  if (!(error instanceof APIError)) return interrupted()
  // In the middle of an answer there is no status, so the type decides.
  const { status, type } = error
  const reason = shownReason(error.apiMessage, { key: apiKey, names: [model, new URL(baseUrl).host] })
  if (error.errorCode === 'enforced_spend_limit_reached') return new AiError('plan_limit', 'The monthly spend limit of this Anthropic account is reached. Raise it in the Claude Console, or choose another model.', 429)
  if (type === 'rate_limit_error' || status === 429) return new AiError('busy', `This key has reached its rate limit at Anthropic. Try again ${inTime(waitOf(error.headers))}.`, 429)
  if (type === 'overloaded_error' || status === 529) return new AiError('busy', 'Claude is overloaded right now. Try again in a moment.', 503)
  if (type === 'authentication_error' || status === 401) return new AiError('invalid_key', 'Anthropic refused this API key. Connect it again in Settings → AI providers.', 503)
  if (type === 'billing_error' || status === 402) return new AiError('no_credits', 'The Anthropic account of this key has no credit left. Add some in the Claude Console, or choose another model.', 503)
  if (type === 'permission_error' || status === 403) return new AiError('forbidden', reason ? `Anthropic refused this request: ${reason}` : 'Anthropic refused this request and gave no reason. Try another model, or check the key in the Claude Console.', 503)
  if (type === 'not_found_error' || status === 404) return new AiError('model_unavailable', `${name} is not available to this key. Choose another model.`, 503)
  if (status === 413) return new AiError('too_large', 'This request is too large for Claude. Send fewer or smaller pictures, or start a new chat.', 400)
  if (type === 'timeout_error' || status === 504) return new AiError('timeout', 'The model took too long to answer.', 504)
  if ((type === 'invalid_request_error' || status === 400) && isTooLong(undefined, reason)) return contextFull(name, reason)
  if (type === 'invalid_request_error' || status === 400 || status === 422) return new AiError('refused', reason ? `The request was refused: ${reason}` : 'The request was refused.', 400)
  return new AiError('unavailable', 'The model is unavailable right now. Try again shortly.', 503)
}
