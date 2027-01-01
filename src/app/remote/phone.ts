// The way to the agent in this phone itself (src/worker/phone/engine.ts). It
// works in a worker of its own, so that the screens stay quick; what only the
// phone can do for it, such as asking a model, goes through this page.

import type { FromEngine, ToEngine } from '../../shared/phoneEngine'
import { platform, type PhoneAgent } from '../lib/platform'
import type { RemoteConnection, RemoteState } from './connection'

const STOPPED = 'The agent on this phone stopped.'
/** A Response with one of these may have no body. */
const EMPTY = [204, 205, 304]

type Asked = { head(status: number, headers: [string, string][]): void; part(data: Uint8Array): void; end(): void; broken(error: Error): void }

/** The same shape as the connection to a computer, so that the screens need to know no other. */
export function connectPhone(secret: string, agent: PhoneAgent = platform().agent!): RemoteConnection {
  const listeners = new Set<() => void>()
  const asked = new Map<number, Asked>()
  let state: RemoteState = 'connecting'
  let problem = ''
  let closed = false
  let shown = true
  let last = 0
  let cleared: { resolve(): void; reject(error: Error): void } | null = null
  let worker: Worker

  const tell = () => {
    for (const listener of [...listeners]) listener()
  }
  const set = (next: RemoteState, why = '') => {
    if (state === next && problem === why) return
    state = next
    problem = why
    tell()
  }
  const post = (message: ToEngine) => worker.postMessage(message)
  const drop = () => {
    for (const one of [...asked.values()]) one.broken(new TypeError(STOPPED))
    asked.clear()
  }

  function begin() {
    const mine = (worker = agent.start())
    worker.onmessage = ({ data }: MessageEvent<FromEngine>) => void (mine === worker && !closed && hear(data))
    // A worker that could not even load. Later mistakes end no worker, and who asked is told.
    worker.onerror = (event) => {
      event.preventDefault?.()
      if (mine === worker && state === 'connecting') hear({ failed: 'The agent on this phone did not start. Close the app and open it again.' })
    }
    post({ start: { secret } })
  }
  function again() {
    worker.terminate()
    drop()
    set('connecting')
    begin()
    if (!shown) post({ shown })
  }

  function hear(message: FromEngine) {
    if ('ready' in message) set('online')
    else if ('failed' in message) {
      cleared?.reject(new Error(message.failed))
      cleared = null
      drop()
      set('computer-away', message.failed)
    } else if ('again' in message) again()
    else if ('cleared' in message) cleared?.resolve()
    else if ('head' in message) asked.get(message.head)?.head(message.status, message.headers)
    else if ('part' in message) asked.get(message.part)?.part(message.data)
    else if ('end' in message) asked.get(message.end)?.end()
    else if ('broken' in message) asked.get(message.broken)?.broken(new TypeError('The request did not work.'))
    else {
      const { tell: told, what, options } = message
      const one = worker
      const answer = (said: { value: unknown } | { error: string }) => one === worker && !closed && post({ told, ...said })
      agent.call(what, options).then(
        (value) => answer({ value }),
        (error: unknown) => answer({ error: error instanceof Error ? error.message : 'failed' }),
      )
    }
  }

  function send(path: string, { method, headers, body, signal }: { method?: string; headers?: Record<string, string>; body?: string | Blob; signal?: AbortSignal } = {}): Promise<Response> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      if (closed || state === 'computer-away') throw new TypeError(problem || STOPPED)
      const id = ++last
      let out: ReadableStreamDefaultController<Uint8Array> | undefined
      const over = () => {
        asked.delete(id)
        signal?.removeEventListener('abort', abort)
      }
      const broken = (error: unknown) => {
        over()
        out?.error(error)
        reject(error)
      }
      const abort = () => {
        post({ stop: id })
        broken(signal!.reason)
      }
      signal?.addEventListener('abort', abort)
      asked.set(id, {
        head(status, names) {
          const stream = EMPTY.includes(status)
            ? null
            : new ReadableStream<Uint8Array>({
                start: (controller) => void (out = controller),
                cancel() {
                  over()
                  post({ stop: id })
                },
              })
          resolve(new Response(stream, { status, headers: names }))
        },
        part: (data) => out?.enqueue(data),
        end() {
          over()
          out?.close()
        },
        broken,
      })
      post({ ask: id, path, method, headers, body })
    })
  }

  const inactive = platform().onActive((active) => {
    shown = active
    if (!closed) post({ shown })
  })
  begin()
  return {
    transport: {
      kind: 'phone',
      file: (path) => send(path),
      send: (path, init) => send(`/api${path}`, init),
      ready: (signal) =>
        new Promise((resolve) => {
          const now = () => {
            if (state === 'connecting' && !closed && !signal?.aborted) return
            listeners.delete(now)
            signal?.removeEventListener('abort', now)
            resolve(state === 'online' && !closed && !signal?.aborted)
          }
          listeners.add(now)
          signal?.addEventListener('abort', now)
          now()
        }),
    },
    get state() {
      return state
    },
    get problem() {
      return problem
    },
    computer: 'this phone',
    allowShell: false,
    neverAuto: false,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    wake() {
      if (!closed && state === 'computer-away') again()
    },
    close() {
      if (closed) return
      closed = true
      inactive()
      worker.terminate()
      drop()
      tell()
    },
    forget: () =>
      new Promise<void>((resolve, reject) => {
        if (closed) throw new Error(STOPPED)
        // One that stopped answers nothing any more.
        if (state === 'computer-away') again()
        cleared = { resolve, reject }
        post({ clear: true })
      }),
  }
}
