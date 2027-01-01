// The whole agent in the phone itself, for a person without an account: the app
// of the cloud and of the computer (cloud/accountApp.ts) over a database in the
// phone, with the person's own keys. It runs in a worker of the page
// (mobile/src/engine.ts).

import type { FromEngine, ToEngine } from '../../shared/phoneEngine'
import { ToolError } from '../../shared/tools/toolError.mjs'
import { searchFree } from '../../shared/tools/pages.mjs'
import { createAccountApp, type AccountApp, type AccountStorage } from '../cloud/accountApp'
import { guardFetch } from '../cloud/outbound'
import { replies } from '../replyRegistry'
import { webThrough, type Tell } from './web'

export type Opened = {
  storage: AccountStorage
  /** Brings the second copy up to date. */
  copy(): Promise<void>
}

/** All files of the chats together. */
const ROOM = 500 * 1024 * 1024
const BEAT = 5_000
/** So long without a beat, and what was on its way is most likely lost. */
const SLEPT = 60_000

/** The person's own search comes first (searchApis.mjs). This one needs no key. */
async function search({ query, max }: { query: string; max: number }, fetchImpl: (url: string | URL, init?: RequestInit) => Promise<Response>) {
  try {
    return { name: 'Exa', results: await searchFree(query, { max, fetchImpl: fetchImpl as typeof fetch }) }
  } catch (error) {
    throw new ToolError(
      (error as { limit?: boolean }).limit
        ? 'The free web search takes no more requests for now. Try again later, or the person adds their own search API in Settings → Search. A page you know can still be opened with fetch_url.'
        : 'The web search did not answer. Try once more, or open a page you know with fetch_url.',
    )
  }
}

type Options = {
  post(message: FromEngine): void
  open(tell: Tell, failed: (error: unknown) => void): Promise<Opened>
  /** Deletes the database and its copy, also when it did not open. Nothing can be asked after it. */
  clear(tell: Tell): Promise<void>
  now?(): number
  beat?: number
}

export function runEngine({ post, open, clear, now = Date.now, beat = BEAT }: Options): (message: ToEngine) => void {
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  const asked = new Map<number, AbortController>()
  let last = 0
  let seen = now()
  /** Nothing more is asked of this one. */
  let over = false
  let clearing = false
  let begin: (secret: string) => void
  const started = new Promise<{ app: AccountApp; opened: Opened }>((resolve, reject) => {
    begin = (secret) => void start(secret).then(resolve, reject)
  })
  started.then(
    () => post({ ready: true }),
    (error) => failed(error),
  )

  const tell: Tell = <T>(what: string, options: object = {}) =>
    new Promise<T>((resolve, reject) => {
      const id = ++last
      waiting.set(id, { resolve: resolve as (value: unknown) => void, reject })
      post({ tell: id, what, options })
    })
  function failed(error: unknown) {
    if (over) return
    over = true
    console.error('The agent in the phone stopped', error)
    post({ failed: error instanceof Error && error.name === 'PhoneProblem' ? error.message : 'Sir Code could not open your chats. Try again, and if that does not help, free some space on the phone.' })
  }

  async function start(secret: string) {
    // What an engine before this one asked is nobody's any more.
    await tell('webClose')
    const opened = await open(tell, failed)
    guardFetch()
    const app = createAccountApp({
      storage: opened.storage,
      secret,
      id: 'phone',
      send: webThrough(tell),
      search,
      room: ROOM,
      env: { phone: true, draftEvery: 2_000 },
      ctx: { waitUntil: (work) => void work.catch((error) => console.error(error)) },
    })
    setInterval(awake, beat)
    return { app, opened }
  }

  /** False when the phone slept and the work has to start again. */
  function awake(): boolean {
    const slept = now() - seen > SLEPT
    seen = now()
    if (over) return false
    if (!slept || !replies.running().length) return true
    over = true
    void started.then(({ app }) => {
      app.pause()
      post({ again: true })
    })
    return false
  }

  async function answer({ ask: id, path, method = 'GET', headers, body }: Extract<ToEngine, { ask: number }>) {
    const controller = new AbortController()
    asked.set(id, controller)
    try {
      const { app } = await started
      const response = await app.serve(path, { method, headers, body, signal: controller.signal })
      const reader = response.body?.getReader()
      controller.signal.addEventListener('abort', () => void reader?.cancel().catch(() => {}))
      if (controller.signal.aborted) return
      post({ head: id, status: response.status, headers: [...response.headers] })
      for (let piece; reader && !(piece = await reader.read()).done; ) post({ part: id, data: piece.value })
      post({ end: id })
    } catch (error) {
      if (!controller.signal.aborted && !over) console.error('A request to the agent in the phone failed', error)
      post({ broken: id })
    } finally {
      asked.delete(id)
    }
  }

  return (message) => {
    if ('start' in message) return begin(message.start.secret)
    if (!clearing && !awake()) return
    if ('told' in message) {
      const one = waiting.get(message.told)
      waiting.delete(message.told)
      if (message.error === undefined) one?.resolve(message.value)
      else one?.reject(new Error(message.error))
    } else if (clearing) return
    else if ('ask' in message) void answer(message)
    else if ('stop' in message) asked.get(message.stop)?.abort()
    else if ('shown' in message) {
      void started.then(({ app, opened }) => {
        // Android may end the app while nobody looks: then its work goes on at the next start.
        if (message.shown) return void app.goOn()
        app.pause()
        return opened.copy()
      }).catch((error) => console.error(error))
    } else if ('clear' in message) {
      over = clearing = true
      void started.catch(() => {}).then(() => clear(tell)).then(() => post({ cleared: true }), () => post({ failed: 'The phone could not delete everything. Try again.' }))
    }
  }
}
