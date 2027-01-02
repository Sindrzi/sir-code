// Persistent mode: one reply that works on its task for up to a day, in the
// background at OpenAI. The work goes on there while a connection is lost or
// the app is closed, so what is kept here is which response it is, and the
// reply finds it again. Written after
// developers.openai.com/api/docs/guides/persistent-reasoning and /background,
// read on 1 January 2027, when it was a beta of the Responses API.

import type { ToolCall } from '../shared/types'
import { failure, requestHeaders, send, type ChatMessage, type ModelTarget, type Piece } from './ai'
import type { Capabilities } from './modelCatalog'
import { AiError, jsonEvents, type Signals } from './modelStream'
import { readResponses, responsesBody, type ResponsesEvent } from './responsesApi'
import type { SpeedMeter } from './speed'
import type { ToolDef } from './tools'

/** What a request says for it. An effort may not stand beside it, and the clock is how the model knows the time. */
const REASONING = { summary: 'auto', experimental: { persistent: { deadline: '24h' } } }
const CLOCK = { type: 'clock' }

/** How long a stopped request may still take to say which response it is: without that it could not be ended there. */
const NAMING = 15_000
const LONGEST_PAUSE = 30_000
/** After this long without a word from OpenAI the connection is tried before something new is asked. */
const QUIET = 60_000
/** Tries to begin a step while OpenAI is busy. */
const BEGINNINGS = 8

/** The reply as it stands at OpenAI. */
export type PersistentRun = {
  /** Every response so far, the newest last. */
  responses: string[]
  /** The newest has not been read to its end. */
  open: boolean
  /** The tools it asked for at its end, until their results are there. */
  calls: Pick<ToolCall, 'id' | 'name' | 'input'>[]
  /** When its time is over; 0 until OpenAI says. */
  deadline: number
  /** When the work began. */
  since: number
  /** Dollars of the replies before this one that the same work went through. */
  spent: number
  /** And the tokens of them. */
  used: number
}

export const newRun = (): PersistentRun => ({ responses: [], open: false, calls: [], deadline: 0, since: Date.now(), spent: 0, used: 0 })

/** A run and the reply that carries it on. */
export type Persistent = {
  run: PersistentRun
  /** The last message OpenAI knows; null to tell it everything. */
  known: ChatMessage | null
  /** Writes the run down. */
  save: () => Promise<unknown>
  /** The deadline is known, or the connection was lost or found again. */
  changed: (lost: boolean) => void
  /** When OpenAI last answered. */
  heard: number
}

const timeOver = () => new AiError('time_over', 'The time for this task is over: persistent mode works for up to 24 hours. What it did is kept. Write "continue" to give it another 24 hours.', 504)

/** What the server has not seen: results, notes and what the person wrote. Its own words it knows. */
function unseen(messages: ChatMessage[], known: ChatMessage | null): ChatMessage[] | null {
  const at = known ? messages.indexOf(known) : -1
  // The chat was compacted meanwhile, so it is told anew.
  return at < 0 ? null : messages.slice(at + 1).filter(({ role }) => role !== 'assistant' && role !== 'system')
}

type Input = { messages: ChatMessage[]; tools?: ToolDef[]; signal?: AbortSignal; session?: string; onSent?: () => void; onRefused?: () => void; speed?: Pick<SpeedMeter, 'wrote' | 'arrived'> }

/** One step: a response to its end, however often the connection to it is lost. */
export async function* persistentRound(target: ModelTarget, input: Input, capabilities: Capabilities | undefined, chain: Persistent): AsyncGenerator<Piece, ToolCall[]> {
  const { run } = chain
  const { signal: client } = input
  if (client?.aborted) return []
  const url = `${target.baseUrl.replace(/\/$/, '')}/responses`
  const head = requestHeaders(target, input.session)
  /** The connection, which a stop ends as soon as the response has its name. */
  const wire = new AbortController()
  const forever = new AbortController().signal
  const name = capabilities?.name ?? target.name ?? target.model
  const signals: Signals & { signal: AbortSignal } = { signal: wire.signal, client: wire.signal, timeout: forever, name, wrote: input.speed?.wrote, arrived: input.speed?.arrived }
  /** Resolves false when the person stopped it meanwhile. */
  const wait = (ms: number) =>
    new Promise<boolean>((resolve) => {
      if (client?.aborted) return resolve(false)
      const over = () => (clearTimeout(timer), client?.removeEventListener('abort', over), resolve(!client?.aborted))
      const timer = setTimeout(over, ms)
      client?.addEventListener('abort', over)
    })
  const pauseFor = (tries: number) => Math.min(LONGEST_PAUSE, 1_000 * 2 ** tries)

  /** Asks about a response until there is an answer; null once the person stopped it. */
  const look = async (path: string): Promise<Response | null> => {
    for (let tries = 0; ; tries++) {
      const response = await fetch(`${url}/${path}`, { headers: head, signal: wire.signal }).catch(() => null)
      if (client?.aborted) return null
      if (response && response.status !== 429 && response.status < 500) {
        chain.heard = Date.now()
        chain.changed(false)
        return response
      }
      await response?.body?.cancel().catch(() => undefined)
      chain.changed(true)
      if (!(await wait(pauseFor(tries)))) return null
    }
  }

  const begin = async (): Promise<Response | null> => {
    const over = () => run.deadline > 0 && Date.now() >= run.deadline
    for (let tries = 1; ; tries++) {
      if (over()) throw timeOver()
      const before = run.responses.at(-1)
      const fresh = before ? unseen(input.messages, chain.known) : null
      const told = fresh ? [...input.messages.filter(({ role }) => role === 'system'), ...fresh] : input.messages
      // After a compaction OpenAI counts anew, and the first 24 hours still hold.
      const rest = !fresh && run.deadline ? [{ role: 'user' as const, content: `# Note from the app, not from the person\nThe work on this task began at ${new Date(run.since).toISOString()} and must be over by ${new Date(run.deadline).toISOString()}. Do not mention this note.` }] : []
      const body = responsesBody(target.model, [...told, ...rest], input.tools, true)
      Object.assign(body, { background: true, store: true, reasoning: REASONING, tools: [...((body.tools as object[] | undefined) ?? []), CLOCK], ...(fresh ? { previous_response_id: before } : {}) })
      // A computer that slept has no network for a moment. What is asked then could begin there without a word of it here.
      if (before && Date.now() - chain.heard > QUIET) {
        const there = await look(before)
        if (!there) return null
        await there.body?.cancel().catch(() => undefined)
      }
      const ask = () => send(target, url, body, { ...signals, once: true, session: input.session, onSent: input.onSent, onRefused: input.onRefused })
      let response = await ask()
      // The summary of its thinking is for verified organizations only.
      if (response?.status === 400 && /summar/i.test(await response.clone().text())) {
        const { summary: _, ...reasoning } = REASONING
        body.reasoning = reasoning
        response = await ask()
      }
      if (!response) return null
      if (response.ok) {
        chain.known = input.messages.at(-1) ?? null
        chain.heard = Date.now()
        return response
      }
      const said = (response.status === 400 || response.status === 404) && before ? await response.clone().text() : ''
      const failed = await failure(response, target, capabilities)
      if (over()) throw timeOver()
      if (fresh && /previous_response/i.test(said)) {
        // It is not kept there any more, so it is told everything again.
        chain.known = null
        continue
      }
      if (!['busy', 'unavailable'].includes(failed.code) || tries >= BEGINNINGS) throw failed
      if (!(await wait(pauseFor(tries + 1)))) return null
    }
  }

  let id = ''
  let ended = false
  let cursor: number | null = null
  const stop = () => {
    if (id) wire.abort()
    else setTimeout(() => wire.abort(), NAMING)
  }
  client?.addEventListener('abort', stop)

  /** The events of the response in their order, from as many connections as it takes. */
  async function* events(): AsyncGenerator<ResponsesEvent> {
    let response: Response | null = null
    if (run.open) id = run.responses.at(-1) ?? ''
    if (id) {
      input.onSent?.()
      response = await look(`${id}?stream=true`)
    } else response = await begin()
    for (let tries = 0; ; tries++) {
      if (response && !response.ok) {
        const failed = await failure(response, target, capabilities)
        // It has ended and its stream is not kept, or it is gone.
        if (response.status === 404) throw new AiError('interrupted', 'OpenAI does not have this task any more, so it cannot go on by itself. What it did is kept. Write "continue" to go on from there.', 502)
        throw failed
      }
      if (response) {
        try {
          for await (const event of jsonEvents<ResponsesEvent>(response, signals)) {
            tries = 0
            chain.heard = Date.now()
            if (event.type === 'keepalive') continue
            if (typeof event.sequence_number === 'number') {
              // Sent twice, by the old connection and the new one.
              if (cursor !== null && event.sequence_number <= cursor) continue
              cursor = event.sequence_number
            }
            if (!id && event.response?.id) {
              id = event.response.id
              run.responses.push(id)
              Object.assign(run, { open: true, calls: [] })
              await chain.save()
              if (client?.aborted) wire.abort()
            }
            const { item } = event
            if (event.type === 'response.output_item.done' && item?.type === 'reasoning_deadline') {
              const at = Date.parse(item.deadline ?? '')
              if (at) run.deadline = run.deadline && item.reason === 'activated' ? Math.min(run.deadline, at) : at
              await chain.save()
              chain.changed(false)
            }
            if (/^(?:response\.(?:completed|failed|incomplete|cancelled)|error)$/.test(event.type ?? '')) {
              ended = true
              yield event
              return
            }
            yield event
          }
        } catch (error) {
          if (!(error instanceof AiError) || !['interrupted', 'malformed'].includes(error.code)) throw error
        }
      }
      if (client?.aborted) return
      if (!id) throw new AiError('interrupted', 'The reply was interrupted.', 502)
      // Only the connection is lost; the work goes on there.
      chain.changed(true)
      if (!(await wait(pauseFor(tries)))) return
      response = await look(`${id}?stream=true${cursor === null ? '' : `&starting_after=${cursor}`}`)
      if (!response) return
    }
  }

  /** Ends the response there, and gives what it had used. */
  async function* untilStopped(): AsyncGenerator<ResponsesEvent> {
    yield* events()
    if (!client?.aborted || !id || ended) return
    const stopped = await cancelResponse(target, id)
    if (stopped?.usage) yield { type: 'response.cancelled', response: stopped }
  }

  try {
    const calls = yield* readResponses(untilStopped(), { ...signals, client }, undefined, timeOver)
    Object.assign(run, { open: false, calls: calls.map(({ id, name, input }) => ({ id, name, input })) })
    await chain.save()
    return calls
  } catch (error) {
    if (ended) {
      run.open = false
      await chain.save()
    }
    throw error
  } finally {
    client?.removeEventListener('abort', stop)
  }
}

/** Stops the work on a response. It costs money for as long as it goes on, so this tries for a while. */
export async function cancelResponse(target: ModelTarget, id: string): Promise<ResponsesEvent['response'] | null> {
  for (let tries = 0; tries < 5; tries++) {
    if (tries) await new Promise((resolve) => setTimeout(resolve, 1_000 * tries))
    const response = await fetch(`${target.baseUrl.replace(/\/$/, '')}/responses/${id}/cancel`, { method: 'POST', headers: requestHeaders(target), signal: AbortSignal.timeout(10_000) }).catch(() => null)
    if (response?.ok) return (await response.json().catch(() => null)) as ResponsesEvent['response'] | null
    // Over already, or not there.
    if (response && response.status < 500 && response.status !== 429) return null
  }
  console.error('Could not stop a response at OpenAI')
  return null
}
