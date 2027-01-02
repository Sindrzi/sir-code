// What the readers of a model's reply share: its errors, its events and its
// tool calls, whichever API it came from.

import type { ToolCall } from '../shared/types'
import type { Asked } from './providerReason'

export class AiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 502,
  ) {
    super(message)
  }
}

/** For a whole answer, in ms, where there is a deadline. */
export const DEADLINE = 240_000

/** A tool call from the API, in the shape the app and the runner use. */
export function toToolCall(raw: { id?: string; function?: { name?: string; arguments?: string } }, index: number): ToolCall {
  const args = raw.function?.arguments ?? ''
  let input: unknown = {}
  let readable = true
  if (args.trim()) {
    try {
      input = JSON.parse(args)
    } catch {
      // Half-written arguments are shown as they arrived rather than lost.
      input = args
      readable = false
    }
  }
  return {
    id: raw.id || `call_${index}_${crypto.randomUUID().slice(0, 8)}`,
    name: raw.function?.name || 'tool',
    input,
    ...(readable ? { status: 'pending' } : { status: 'error', error: 'The input was not valid JSON.' }),
  }
}

/** The calls of an answer that was cut at its longest length: none may run, as the last may look whole and is not. */
export const notRun = (calls: ToolCall[]): ToolCall[] =>
  calls.map((call) => ({ ...call, status: 'error', error: 'Not run: the answer reached its longest length before it was finished. Do it in smaller steps.' }))

/** The ways in which servers say that a request does not fit the model's window. */
const TOO_LONG = /context[ _-]?(?:length|window|size|limit)|maximum context|(?:prompt|input|request|messages?) (?:is |are |was )?too (?:long|large)|too many (?:input |prompt )?tokens|reduce the length/i
export const isTooLong = (code: string | undefined, message: string | undefined): boolean => TOO_LONG.test(code ?? '') || TOO_LONG.test(message ?? '')
export const contextFull = (name = 'the model', detail = ''): AiError => new AiError('context_full', `This chat has filled what ${name} can read at once. Use /compact, or start a new chat.${detail ? ` (${detail})` : ''}`, 400)

const CONTINUE = 'Write "continue" to go on from there.'
/** Such an answer without a call ends the reply. `said`: it has text, which is kept. */
export function cutOff(name = 'The model', said: boolean, longest?: number): AiError {
  const length = `its longest answer${longest ? `, ${longest.toLocaleString('en-US')} tokens` : ''}`
  return new AiError('cut_off', said ? `${name} stopped at ${length}. ${CONTINUE}` : `${name} reached ${length}${longest ? ',' : ''} before it wrote anything. Choose a lower thinking level, or ask for less at once.`, 502)
}

/** The same for a side question, which no later request holds. */
export const cutAside = ({ code, message, status }: AiError): AiError => new AiError(code, message.replace(CONTINUE, 'A side question cannot be continued; ask it again for less at once.'), status)

/** Whether an answer ended at a limit with text, which is good as far as it goes. */
export const endedShort = (error: unknown, text: string): boolean => error instanceof AiError && (error.code === 'cut_off' || error.code === 'context_full') && Boolean(text.trim())

/** What the agent that asked for an answer gets when it ended in an error. The note stands first, as a long text may be shortened at its end. */
export function toldAgent(error: AiError, text: string): { status: 'done' | 'error'; output: string } {
  const full = error.code === 'context_full'
  if (endedShort(error, text)) {
    const why = full ? 'It stopped when the model could not read any more at once, so its end is missing. Give what is left to a new one.' : 'It reached the longest length of an answer, so its end is missing. Ask for the rest if you need it.'
    return { status: 'done', output: `(This answer is not whole. ${why})\n\n${text}` }
  }
  return { status: 'error', output: full ? 'It stopped before it wrote anything: the model could not read any more at once. Give the work to a new one, in smaller parts.' : error.message }
}

/** So many rounds in a row with no call that can be used, and the reply ends: each one is paid for. */
const MAX_UNUSABLE = 3

/** Told the calls of each round; gives the error that ends the reply when none of them could be used for too long. */
export function unusableCalls(name: string): (calls: ToolCall[]) => AiError | null {
  let rounds = 0
  return (calls) => {
    rounds = calls.length && calls.every((call) => call.status === 'error') ? rounds + 1 : 0
    return rounds < MAX_UNUSABLE ? null : new AiError('unusable_calls', `The reply ended: ${MAX_UNUSABLE} times in a row, every tool call of ${name} was cut off or had an input that cannot be used. What was done before is kept. Ask for smaller steps, or choose another model.`, 502)
  }
}

export type Signals = {
  client?: AbortSignal
  timeout: AbortSignal
  /** What the model is called, and how long its answer may be, for the sentence about one that was cut there. */
  name?: string
  longest?: number
  /** What the request was sent with, for an error that repeats it. */
  asked?: Asked
  /** Told each piece the model wrote, the input of tool calls too. */
  wrote?: (text: string, thought?: boolean) => void
  /** Told before each event when it came. `late`: it had to wait to be read, so it came earlier than that. */
  arrived?: (at: number, late: boolean) => void
}

/** What the model gets back for a call that did not run because of its input; one that was no JSON, word for word. */
export const rejection = (call: Pick<ToolCall, 'input' | 'error'>): string => `Error: ${call.error}${typeof call.input === 'string' ? `\n${JSON.stringify({ INVALID_JSON: call.input })}` : ''}`

/** Characters read before they are taken; a longer reply then waits at its sender. */
const AHEAD = 1_000_000

/**
 * The parts of a reply with the time each came. They are read ahead of whoever
 * takes them, because saving and sending a piece takes time that is not the
 * model's. `sizeOf` says how many characters a part has.
 */
export function readAhead<T>(source: { read: () => Promise<{ value?: T; done?: boolean }>; cancel: () => void }, sizeOf: (part: T) => number) {
  const parts: { value: T; at: number; late: boolean }[] = []
  let size = 0
  let end: { error?: unknown } | null = null
  // Whichever of the two sides waits for the other; only one of them can.
  let wake = () => {}
  const turn = () => new Promise<void>((resolve) => (wake = resolve))
  const read = async () => {
    try {
      while (!end) {
        const late = size >= AHEAD
        while (size >= AHEAD && !end) await turn()
        if (end) return
        const { value, done } = await source.read()
        if (done) end ??= {}
        else {
          parts.push({ value: value!, at: Date.now(), late })
          size += sizeOf(value!)
        }
        wake()
      }
    } catch (error) {
      end ??= { error }
      wake()
    }
  }
  void read()
  return {
    /** The next part, or null at the end. An error comes after the parts before it. */
    async next() {
      while (!parts.length && !end) await turn()
      const part = parts.shift()
      if (part) {
        size -= sizeOf(part.value)
        wake()
        return part
      }
      if (end && 'error' in end) throw end.error
      return null
    },
    close() {
      end ??= {}
      wake()
      source.cancel()
    },
  }
}

/** The JSON of each event in a streamed body. Ends quietly when the client went away: the caller keeps what arrived. */
export async function* jsonEvents<T>(response: Response, signals: Signals): AsyncGenerator<T> {
  if (!response.body) throw new AiError('malformed', 'The model returned no reply.', 502)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const incoming = readAhead({ read: () => reader.read(), cancel: () => void reader.cancel().catch(() => undefined) }, (text) => text.length)
  let buffer = ''
  try {
    while (true) {
      // What is still to be taken does not outlive a stop.
      if (signals.client?.aborted) return
      signals.timeout.throwIfAborted()
      const part = await incoming.next()
      // The last event counts too when the blank line after it is missing.
      buffer += part ? part.value : '\n\n'
      let end: number
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const event = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const data = event
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n')
        if (!data || data === '[DONE]') continue
        let parsed: T
        try {
          parsed = JSON.parse(data)
        } catch {
          // Cut off in the middle of an event: whoever reads knows whether the reply was over.
          if (!part) return
          throw new AiError('malformed', 'The reply was interrupted.', 502)
        }
        if (part) signals.arrived?.(part.at, part.late)
        yield parsed
      }
      if (!part) return
    }
  } catch (error) {
    if (error instanceof AiError) throw error
    if (signals.client?.aborted) return
    if (signals.timeout.aborted) throw new AiError('timeout', 'The model took too long to answer.', 504)
    throw new AiError('interrupted', 'The reply was interrupted.', 502)
  } finally {
    incoming.close()
  }
}
