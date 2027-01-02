// One person's whole app where there is no computer: in an object of the cloud
// (brain.ts), or in the phone itself (mobile/src/engine.ts). The app is the
// computer's own; only its database, files, keys and tools come from here.
//
// /api/...                 the app, as far as door.ts lets a phone in
// /files/<root>/<path>     a file of a chat or project; PUT keeps one that comes from a guest, with
//                          ?beside next to another of its name
// /files/<root>            all of them: [{path, bytes, changedAt}]
// /find?chat=&path=        what a path in a chat is, or {error}

import { keyRef } from '../../shared/keyStore'
import { mimeFor } from '../../shared/tools/mime.mjs'
import { readPage } from '../../shared/tools/pages.mjs'
import { createSearchApis } from '../../shared/tools/searchApis.mjs'
import { CLOUD_TOOLS } from '../chatTools'
import type { Env } from '../env'
import app from '../index'
import { ownRequest } from '../ownRequest'
import type { ServiceRequest } from '../service'
import { mayAsk } from './door'
import { filesIn, MAX_FILES } from './files'
import { keysIn } from './keys'
import { createOutbound, refusal, setWayOut, type Outbound } from './outbound'
import { d1Over } from './sqlite'
import { cloudService } from './tools'

/** What is needed of an object's storage. The phone gives the same over a database of its own. */
export type AccountStorage = Pick<DurableObjectStorage, 'sql' | 'transactionSync'>

const ORIGIN = 'https://brain.internal'
const SEARCH_APIS = 'search-apis'

type Options = {
  storage: AccountStorage
  /** Seals the keys, and is not in the database. */
  secret: string
  id: string
  /** The real fetch. */
  send: Outbound
  /** The service's own hosts, which no tool may open. */
  own?: readonly string[]
  /** Runs ahead of every request that goes out. */
  before?: () => void | Promise<void>
  /** Counts a request of a tool, or throws when there are no more. */
  take?: () => void
  /** The search when the person has connected none, or none that works. */
  search(ask: { query: string; max: number; depth: 'auto' | 'deep' }, send: Outbound): Promise<{ name: string; results: unknown[] }>
  /** How much all files together may take. */
  room?: number
  env: Pick<NonNullable<Env['CLOUD']>, 'phone' | 'draftEvery'>
  ctx: Pick<ExecutionContext, 'waitUntil'>
  inScope?: <T>(work: () => T) => T
}

const none = (status: number, error: string, message: string) => Response.json({ error, message }, { status })

export function createAccountApp({ storage, secret, id, send, own = [], before, take, search, room = MAX_FILES, env, ctx, inScope = (work) => work() }: Options) {
  const wayOut = (secure: boolean, spend?: () => void): Outbound =>
    createOutbound({
      send,
      own: () => own,
      secure,
      before: async () => {
        spend?.()
        await before?.()
      },
    })
  inScope(() => setWayOut(wayOut(true)))

  const { sql } = storage
  sql.exec('CREATE TABLE IF NOT EXISTS cloud_pause (one INTEGER PRIMARY KEY CHECK (one = 1)) WITHOUT ROWID')
  sql.exec('CREATE TABLE IF NOT EXISTS cloud_notes (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID')
  const goOn = () => sql.exec('DELETE FROM cloud_pause RETURNING one').toArray().length > 0
  const paused = goOn()

  const files = filesIn(storage, room)
  const keys = keysIn(storage, secret, id, env.phone ? 'phone' : 'cloud')
  const key = async (action: string, json: object) => {
    const said = (await (await keys(action, { json })).json()) as { value?: string | null; error?: string }
    if (said.error) throw new Error(said.error)
    return said.value ?? null
  }
  const outbound = wayOut(false, take)
  const searchApis = createSearchApis({
    store: {
      read: async () => sql.exec<{ value: string }>('SELECT value FROM cloud_notes WHERE name = ?', SEARCH_APIS).toArray()[0]?.value ?? null,
      write: async (text: string) => void sql.exec('INSERT OR REPLACE INTO cloud_notes (name, value) VALUES (?, ?)', SEARCH_APIS, text),
    },
    keys: { status: async () => ({ kind: 'cloud' }), get: (ref: string) => key('get', { ref }), set: (ref: string, value: string) => key('set', { ref, value }), remove: (ref: string) => key('remove', { ref }) },
    keyRef,
    fallback: (ask: Parameters<typeof search>[0]) => search(ask, outbound),
    fetchImpl: wayOut(true, take) as typeof fetch,
    readPage: (url: string) => readPage(url, outbound),
  })
  const DB = d1Over(storage)
  const service = cloudService({
    files,
    outbound,
    search: searchApis,
    projectOf: async (chat) => (await DB.prepare('SELECT project_id FROM conversations WHERE id = ?').bind(chat).first<string>('project_id')) || null,
    fileUrl: (root, path) => `/files/${[...root.split('/'), ...path.split('/')].map(encodeURIComponent).join('/')}`,
  })
  const appEnv: Env = {
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Fetcher,
    DB,
    // New with each start and known only here, so that nothing else speaks to this app.
    SIRCODE_LOCAL_KEY: crypto.randomUUID() + crypto.randomUUID(),
    SERVICE: (path: string, request: ServiceRequest) => (path.startsWith('/keys/') ? keys(path.slice('/keys/'.length), request) : service(path, request)),
    TOOLS: CLOUD_TOOLS,
    CLOUD: { ...env, refuse: (address) => refusal(address, { own, secure: true }), paused: () => paused },
  }

  /** One request to the app, from whoever holds it. */
  function ask(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('x-sircode-key', appEnv.SIRCODE_LOCAL_KEY!)
    const request = ownRequest(ORIGIN, path, { ...init, headers })
    return inScope(async () => app.fetch(request, appEnv, ctx as ExecutionContext))
  }

  function file([kind = '', owner = '', ...path]: string[]): Response {
    const bytes = files.read(`${kind}/${owner}`, path.join('/'))
    return bytes ? new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': mimeFor(path.at(-1) ?? '') } }) : none(404, 'not_found', 'This file is not here any more.')
  }

  /** The files of a chat or project as a whole, and one more of them. */
  const all = (kind: string, owner: string) => service(`/files/list?${new URLSearchParams({ kind, owner })}`, {})
  async function keep([kind = '', owner = '', ...path]: string[], beside: boolean, body: RequestInit['body']): Promise<Response> {
    // A folder without its chat would take room that nobody can give back.
    const known = await DB.prepare(`SELECT 1 FROM ${kind === 'project' ? 'projects' : 'conversations'} WHERE id = ?`).bind(owner).first()
    if (!known) return none(404, 'not_found', 'It is not here any more.')
    const said = (await (await service(`/files/keep?${new URLSearchParams({ kind, owner, path: path.join('/'), ...(beside ? { beside: '1' } : {}) })}`, { body: body ?? undefined })).json()) as { error?: string }
    return said.error ? none(400, 'file', said.error) : Response.json({ ok: true })
  }

  /** One request of the person's phone. */
  async function serve(path: string, init: RequestInit = {}): Promise<Response> {
    const { pathname, search: query, searchParams } = new URL(path, ORIGIN)
    const method = init.method ?? 'GET'
    const [, what, ...rest] = pathname.split('/')
    if (what === 'api') {
      const to = `/${rest.join('/')}`
      if (!mayAsk(method, to)) return none(403, 'needs-computer', 'This needs a computer.')
      const given = new Headers(init.headers)
      const headers = new Headers()
      for (const name of ['content-type', 'accept', 'if-none-match']) if (given.has(name)) headers.set(name, given.get(name)!)
      return ask(`/api${to}${query}`, { method, headers, signal: init.signal, ...(method === 'GET' ? {} : { body: init.body, duplex: 'half' } as RequestInit) })
    }
    if (what === 'files') {
      const [kind = '', owner = '', ...path] = rest.map(decodeURIComponent)
      if (method === 'GET') return path.length ? file([kind, owner, ...path]) : all(kind, owner)
      if (method === 'PUT' && path.length) return keep([kind, owner, ...path], searchParams.has('beside'), init.body)
    }
    if (method === 'GET' && what === 'find') return service('/attach', { json: { chat: searchParams.get('chat'), path: searchParams.get('path') } })
    return none(404, 'not_found', 'There is nothing here.')
  }

  return {
    app: appEnv,
    files,
    ask,
    serve,
    /** What is cut off from now on was paused on purpose: the next start goes on with it (goOn.ts). */
    pause: () => void sql.exec('INSERT OR IGNORE INTO cloud_pause (one) VALUES (1)'),
    goOn,
  }
}
export type AccountApp = ReturnType<typeof createAccountApp>
