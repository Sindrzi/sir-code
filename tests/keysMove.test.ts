// Keys of providers from the database to the system's key manager and back into
// a call: the app's routes, the real desktop service and a database in a file,
// with a stand-in key manager and stand-in providers.
import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import { createKeyStore } from '../electron/keyStore.mjs'
import { createProviderKeys } from '../electron/providerKeys.mjs'
import { createSearchApis } from '../electron/search-apis.mjs'
import { complete, refreshChatgpt, resolveModel } from '../src/worker/ai'
import { connectionsFor } from '../src/worker/apiTools'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { forgetOldKeys, keyStore, moveKeys, readKey } from '../src/worker/keyStore'
import { accountAccess } from '../src/worker/opencodeAccount'
import { replies } from '../src/worker/replyRegistry'
import { runInScope } from '../src/worker/scope'
import { memoryD1 } from './d1'
import { windowsKeyring } from './keyStoreFixture'
import { TEST_KEY } from './localKeyFixture'
import { sse } from './modelFixture'

const OWNER = 'dev-user'
const KEY = 'made-up-key-0001'
/** As long as real sign-in tokens, and over the limit of one entry on Windows. */
const token = (name: string) => `made-up-${name}-${'t'.repeat(3_000)}`
const chatgptOf = (name: string) => ({ access: token(`${name}-access`), refresh: token(`${name}-refresh`), id: token(`${name}-id`) })

let dir: string
let db: D1Database
let env: Env
let ring: ReturnType<typeof windowsKeyring>
let service: { port: number; close(): Promise<void> } | null
let log: string[]
let answers: string[]
/** What reached the stand-in provider and OpenAI's and OpenCode's sign-in. */
let calls: { path: string; key: string; body: string }[]
let provider: ReturnType<typeof Bun.serve>
let answer: ((path: string, body: string) => Response | Promise<Response> | undefined) | null
const real = { fetch: globalThis.fetch, error: console.error }

async function startService(host: object = { keys: createKeyStore({ platform: 'win32', load: async () => ring.module }) }) {
  service = await startAgentService({ key: TEST_KEY, root: path.join(dir, 'repo'), home: path.join(dir, 'home'), port: 0, stateFolder: path.join(dir, '.wrangler'), host, log: (line: string) => log.push(line) })
  env = { ...env, SIRCODE_FILES_URL: `http://127.0.0.1:${service!.port}` }
}
const stopService = async () => (await service?.close(), (service = null))

/** Each test has a scope of its own, so nothing one keeps in memory is there for the next. */
let scope: { id: string }
const inApp = <T>(work: () => T) => runInScope(scope, work)
/** A new start of the app. */
const restart = () => void (scope = { id: crypto.randomUUID() })
const api = (method: string, at: string, body?: unknown) =>
  inApp(async () => {
    const waits: Promise<unknown>[] = []
    const response = await app.fetch(
      new Request(`http://localhost:5173/api${at}`, { method, headers: { 'x-sircode-key': TEST_KEY, origin: 'http://localhost:5173', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }),
      env,
      { waitUntil: (promise: Promise<unknown>) => waits.push(promise), passThroughOnException() {} } as unknown as ExecutionContext,
    )
    const text = await response.text()
    answers.push(text)
    await Promise.all(waits)
    return { status: response.status, body: JSON.parse(text) as any }
  })
const move = (force = true) => inApp(() => moveKeys(env, db, OWNER, { force }))
const place = async () => (await api('GET', '/providers/keys')).body.place

const addOld = (id: string, key = KEY) =>
  db
    .prepare(`INSERT INTO ai_connections (id, owner_sub, name, kind, provider, base_url, api_key, models, key_hint, created_at, models_at, picked) VALUES (?, ?, 'Mine', 'chat', 'custom', ?, ?, '["m"]', '…0001', 1, ?, 1)`)
    .bind(id, OWNER, `http://127.0.0.1:${provider.port}/v1`, key, Date.now())
    .run()
const addOldChatgpt = ({ access, refresh, id } = chatgptOf('old')) =>
  db
    .prepare(`INSERT INTO chatgpt_accounts (owner_sub, email, client_id, host_id, access_token, refresh_token, id_token, scopes, models, expires_at, updated_at, models_at) VALUES (?, 'a@example.com', 'client', 'host', ?, ?, ?, 'chatgpt.tokens.use.direct', '["gpt-6"]', 1, 1, ?)`)
    .bind(OWNER, access, refresh, id, Date.now())
    .run()
const addOldOpencode = (expires = Date.now() + 3_600_000) =>
  db.prepare(`INSERT INTO opencode_accounts (owner_sub, access_token, refresh_token, expires_at, updated_at) VALUES (?, ?, ?, ?, 1)`).bind(OWNER, token('oc-access'), token('oc-refresh'), expires).run()

/** The name of a connection's entry. */
const refOf = async (id: string) => (await db.prepare(`SELECT key_ref FROM ai_connections WHERE id = ?`).bind(id).first<{ key_ref: string }>())!.key_ref

const bytes = () => {
  const folder = path.join(dir, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject')
  return readdirSync(folder).map((name) => readFileSync(path.join(folder, name), 'latin1')).join('')
}
const ask = async (model: string) => {
  let text = ''
  const target = await resolveModel(env, OWNER, model)
  if (!target) throw new Error('no such model')
  for await (const piece of complete(env, { model: target, messages: [{ role: 'user', content: 'Hi' }] })) if (piece.kind === 'text') text += piece.text
  return text
}

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-keys-')))
  const folder = path.join(dir, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject')
  mkdirSync(folder, { recursive: true })
  mkdirSync(path.join(dir, 'repo'))
  db = memoryD1(path.join(folder, 'a.sqlite'))
  await ensureSchema(db)
  ring = windowsKeyring()
  ;[log, answers, calls, answer] = [[], [], [], null]
  restart()
  provider = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const at = new URL(request.url).pathname
      const body = await request.text()
      calls.push({ path: at, key: request.headers.get('authorization')?.replace('Bearer ', '') ?? '', body })
      const own = await answer?.(at, body)
      if (own) return own
      if (at.endsWith('/responses')) return sse({ type: 'response.output_text.delta', delta: 'Hello' }, { type: 'response.completed', response: {} })
      if (at.endsWith('/models')) return Response.json({ data: [{ id: 'm' }, { id: 'gpt-6' }] })
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello' } }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  const origin = `http://127.0.0.1:${provider.port}`
  env = { DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, OPENCODE_CONSOLE_URL: `${origin}/console`, MODELS_CATALOG_URL: `${origin}/api.json` } as unknown as Env
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => real.fetch(typeof input === 'string' ? input.replace(/https:\/\/(api|auth)\.openai\.com/, origin) : input, init)) as typeof fetch
  console.error = (...parts: unknown[]) => void log.push(parts.map((part) => (part instanceof Error ? `${part.stack}` : String(part))).join(' '))
  await startService()
})
afterEach(async () => {
  Object.assign(globalThis, { fetch: real.fetch })
  console.error = real.error
  setSystemTime()
  await stopService()
  provider.stop(true)
  rmSync(dir, { recursive: true, force: true })
  // Whatever a test did, no value came out in an answer or a log line.
  expect([...answers, ...log].filter((text) => text.includes('made-up'))).toEqual([])
})

test('keys and sign-ins leave the database at the first request, down to its bytes', async () => {
  await addOld('one')
  await addOldChatgpt()
  await addOldOpencode()
  // An older token, whose place in the file is only marked as free.
  await db.prepare(`UPDATE chatgpt_accounts SET scopes = scopes`).run()
  expect(bytes()).toContain(KEY)
  await api('GET', '/projects')
  expect(ring.entries.get(await refOf('one'))).toBe(`=${KEY}`)
  expect(ring.accounts().filter((name) => !name.includes(' part ')).map((name) => name.replace(/ \(.*/, ''))).toEqual(['ChatGPT', 'Mine', 'OpenCode'])
  expect(bytes()).not.toContain('made-up')
  expect((await db.prepare('PRAGMA integrity_check').first<{ integrity_check: string }>())?.integrity_check).toBe('ok')
  expect(await place()).toEqual({ kind: 'windows', left: 0, kept: 3 })
  // Everything works as before.
  expect(await inApp(() => ask('p:one/m'))).toBe('Hello')
  expect(calls.at(-1)?.key).toBe(KEY)
  expect(await inApp(() => ask('cg:gpt-6'))).toBe('Hello')
  expect(calls.at(-1)?.key).toBe(token('old-access'))
  expect((await inApp(() => accountAccess(env, OWNER)))?.token).toBe(token('oc-access'))
  expect((await api('POST', '/providers/one/test')).body).toEqual({ ok: true, models: 2 })
  expect((await api('GET', '/providers')).body).toMatchObject({ items: [{ id: 'one', keyHint: '…0001' }], chatgpt: { connected: true, email: 'a@example.com' }, opencode: { connected: true } })
})

test('a stop at any point loses nothing, and the next start goes on', async () => {
  await addOld('one')
  await addOld('two', 'made-up-key-0002')
  await addOldChatgpt()
  let stops = 0
  for (let writes = 0; ; writes++) {
    ring.writesLeft = writes
    restart()
    const done = await move().then(() => true, () => false)
    ring.writesLeft = Infinity
    // At each point every key can be read.
    restart()
    expect([writes, await inApp(() => ask('p:one/m')), calls.at(-1)?.key]).toEqual([writes, 'Hello', KEY])
    expect([writes, await inApp(() => ask('p:two/m')), calls.at(-1)?.key]).toEqual([writes, 'Hello', 'made-up-key-0002'])
    expect([writes, await inApp(() => ask('cg:gpt-6')), calls.at(-1)?.key === token('old-access')]).toEqual([writes, 'Hello', true])
    if (done) break
    stops++
  }
  expect(stops).toBeGreaterThan(5)
  expect(bytes()).not.toContain('made-up')
})

test('a stop before the file was cleaned is made good later', async () => {
  await addOld('one')
  // While a reply writes, the database is not closed to it.
  inApp(() => void replies.begin('c', 'r'))
  await move()
  expect(await place()).toMatchObject({ left: 0, kept: 1 })
  expect(bytes()).toContain(KEY)
  restart()
  await move(false)
  expect(bytes()).not.toContain(KEY)
})

test('while the key manager is locked keys stay and work, and it says why', async () => {
  ring.locked = true
  await addOld('one')
  await api('GET', '/projects')
  expect(await place()).toEqual({ kind: 'windows', reason: expect.stringContaining('Credential Manager is locked'), left: 1, kept: 0 })
  expect(await inApp(() => ask('p:one/m'))).toBe('Hello')
  // It does not open the system's window again with every request.
  const before = log.length
  setSystemTime(Date.now() + 5 * 60_000)
  await api('GET', '/projects')
  expect(log.length).toBe(before)
  // A new key is not lost either.
  await api('POST', '/providers', { provider: 'custom', baseUrl: `http://127.0.0.1:${provider.port}/v1`, apiKey: 'made-up-key-0003' })
  expect(await place()).toMatchObject({ left: 2 })
  expect((await api('POST', '/providers/keys/move')).body.error).toContain('locked')
  ring.locked = false
  expect((await api('POST', '/providers/keys/move')).body.place).toEqual({ kind: 'windows', left: 0, kept: 2 })
  expect(bytes()).not.toContain('made-up')
})

test('a key that is in the locked key manager is asked for, and the reply says what is wrong', async () => {
  await addOld('one')
  await move()
  restart()
  ring.locked = true
  await expect(inApp(() => ask('p:one/m'))).rejects.toThrow('Credential Manager is locked')
  expect((await api('POST', '/providers/one/test')).body.error).toContain('locked')
  const [image] = await inApp(async () => (await db.prepare(`UPDATE ai_connections SET kind = 'image'`).run(), connectionsFor(env, OWNER, 'image')))
  await expect(inApp(() => image.key())).rejects.toThrow('locked')
  // It cannot be deleted there now, so the connection stays named.
  expect(await api('DELETE', '/providers/one')).toMatchObject({ status: 503, body: { error: expect.stringContaining('locked') } })
  expect((await db.prepare('SELECT id FROM ai_connections').all()).results).toHaveLength(1)
  ring.locked = false
  await api('DELETE', '/providers/one')
  expect(ring.accounts()).toEqual([])
})

test('without a key manager nothing moves, and what is in one waits for it', async () => {
  await addOld('one')
  await stopService()
  // The browser version's service, and a Linux with only the kernel's store.
  for (const [host, reason] of [[{}, 'browser version'], [{ keys: createKeyStore({ platform: 'linux', load: async () => ({ ...ring.module }) }) }, 'GNOME Keyring or KWallet']] as const) {
    ring.missing = true
    await startService(host)
    restart()
    await move()
    expect(await place()).toEqual({ kind: 'none', reason: expect.stringContaining(reason), left: 1, kept: 0 })
    const { connection } = (await api('POST', '/providers', { provider: 'custom', baseUrl: `http://127.0.0.1:${provider.port}/v1`, apiKey: 'made-up-key-0004' })).body
    expect((await db.prepare('SELECT api_key, key_ref FROM ai_connections WHERE id = ?').bind(connection.id).first<any>())).toEqual({ api_key: 'made-up-key-0004', key_ref: '' })
    expect((await api('DELETE', `/providers/${connection.id}`)).body).toEqual({ ok: true })
    await stopService()
  }
  expect(ring.accounts()).toEqual([])
  // Moved by the app, then opened in a browser without it.
  ring.missing = false
  await startService()
  await move()
  await stopService()
  await startService({})
  restart()
  await expect(inApp(() => ask('p:one/m'))).rejects.toThrow('Open the Sir Code app')
  expect((await api('DELETE', '/providers/one')).status).toBe(503)
  // The service is away altogether.
  await stopService()
  restart()
  await expect(inApp(() => ask('p:one/m'))).rejects.toThrow('does not answer')
})

test('a new key never touches the database', async () => {
  const { connection } = (await api('POST', '/providers', { name: 'Work', provider: 'custom', baseUrl: `http://127.0.0.1:${provider.port}/v1`, apiKey: KEY })).body
  expect(connection.keyHint).toBe('…0001')
  expect(ring.accounts()).toEqual([await refOf(connection.id)])
  expect(ring.accounts()[0]).toMatch(/^Work \(.*\)$/)
  expect(bytes()).not.toContain('made-up')
  const { access: accessToken, refresh: refreshToken, id: idToken } = chatgptOf('new')
  await api('PUT', '/providers/chatgpt', { accessToken, refreshToken, idToken, clientId: 'client', hostId: 'host', scopes: 'chatgpt.tokens.use.direct', expiresAt: 5 })
  expect(bytes()).not.toContain('made-up')
  // Signing in again replaces the old tokens, signing out deletes them.
  const count = ring.entries.size
  await api('PUT', '/providers/chatgpt', { accessToken: token('again'), refreshToken, idToken, clientId: 'client', hostId: 'host', scopes: 'chatgpt.tokens.use.direct', expiresAt: 5 })
  expect(ring.entries.size).toBe(count)
  expect([...ring.entries.values()].join('')).not.toContain('made-up-new-access')
  await api('DELETE', '/providers/chatgpt')
  expect((await api('GET', '/providers/chatgpt')).body.connected).toBe(false)
  expect(ring.accounts()).toEqual([await refOf(connection.id)])
})

test('two replies that renew the ChatGPT token at once use the refresh token once', async () => {
  await addOldChatgpt()
  for (const moved of [false, true]) {
    if (moved) await move()
    const used = moved ? token('next-access') : token('old-access')
    let renewals = 0
    answer = async (at, body) => {
      if (!at.endsWith('/oauth/token')) return undefined
      renewals++
      const spent = new URLSearchParams(body).get('refresh_token')
      await Bun.sleep(50)
      // A refresh token works once.
      if (spent !== token(moved ? 'next-refresh' : 'old-refresh')) return new Response('no', { status: 400 })
      return Response.json({ access_token: token(moved ? 'last-access' : 'next-access'), refresh_token: token(moved ? 'last-refresh' : 'next-refresh'), expires_in: 3600 })
    }
    const next = token(moved ? 'last-access' : 'next-access')
    const got = await inApp(() => Promise.all([1, 2, 3].map(() => refreshChatgpt(env, OWNER, used))))
    expect([moved, got.map((each) => each === next), renewals]).toEqual([moved, [true, true, true], 1])
  }
  expect(bytes()).not.toContain('last-')
  restart()
  await inApp(() => ask('cg:gpt-6'))
  expect(calls.at(-1)?.key).toBe(token('last-access'))
})

test('a renewed token is not lost when the key manager does not take it', async () => {
  await addOldOpencode(Date.now() - 1)
  await move()
  let renewals = 0
  answer = (at) => (at.endsWith('/device/token') ? (renewals++, Response.json({ access_token: token('oc-next'), refresh_token: token('oc-next-refresh'), expires_in: 3600 })) : undefined)
  const entries = new Map(ring.entries)
  ring.writesLeft = 0
  const got = await inApp(() => Promise.all([accountAccess(env, OWNER), accountAccess(env, OWNER)]))
  expect([got.map((each) => each?.token === token('oc-next')), renewals]).toEqual([[true, true], 1])
  // The old one is still whole there, but the newer one in the database counts.
  expect([...ring.entries]).toEqual([...entries])
  ring.writesLeft = Infinity
  restart()
  expect((await inApp(() => accountAccess(env, OWNER)))?.token).toBe(token('oc-next'))
  await move()
  restart()
  expect((await inApp(() => accountAccess(env, OWNER)))?.token).toBe(token('oc-next'))
  expect(bytes()).not.toContain('made-up')
  await api('DELETE', '/providers/opencode')
  expect(ring.accounts()).toEqual([])
  expect(calls.at(-1)).toMatchObject({ path: '/console/auth/oauth/revoke', body: expect.stringContaining(token('oc-next-refresh')) })
})

test('a value is in memory for ten minutes and no longer', async () => {
  await addOld('one')
  await move()
  const ref = await refOf('one')
  const reads = () => log.filter((line) => line.startsWith('read')).length
  const store = ring.module.AsyncEntry.prototype
  const read = store.getPassword
  store.getPassword = function () {
    log.push('read')
    return read.call(this)
  }
  try {
    const start = Date.now()
    restart()
    await inApp(() => keyStore(env).get(ref))
    const first = reads()
    setSystemTime(start + 9 * 60_000)
    await inApp(() => keyStore(env).get(ref))
    expect(reads()).toBe(first)
    // Being used does not keep it longer.
    setSystemTime(start + 10 * 60_000 + 1_000)
    inApp(() => forgetOldKeys())
    await inApp(() => keyStore(env).get(ref))
    expect(reads()).toBeGreaterThan(first)
  } finally {
    store.getPassword = read
  }
})

test('Remove all keys leaves none, in the key manager or in the file', async () => {
  await addOld('one')
  await addOldChatgpt()
  await addOldOpencode()
  await move()
  // One that no connection knows any more, and one of another copy of the app.
  const own = (await refOf('one')).replace('one)', 'gone)')
  ring.entries.set(own, '=made-up-key-0009')
  ring.entries.set('Mine (other-one)', '=made-up-key-0008')
  ring.locked = true
  // What the app has goes; it says what is left, and where.
  const refused = await api('DELETE', '/providers/keys')
  expect([refused.status, refused.body.error]).toEqual([503, expect.stringMatching(/locked.*3 deleted entries are still in Credential Manager/)])
  expect(await place()).toMatchObject({ left: 0, kept: 0, leaving: 3 })
  ring.locked = false
  await db.prepare(`INSERT INTO ai_connections (id, owner_sub, name, base_url, api_key, key_hint, created_at) VALUES ('local', ?, 'Local', 'http://127.0.0.1:1/v1', '', 'no key', 1)`).bind(OWNER).run()
  await addOld('late')
  expect((await api('DELETE', '/providers/keys')).body).toEqual({ ok: true })
  expect(ring.accounts()).toEqual(['Mine (other-one)'])
  expect(bytes()).not.toContain('made-up')
  expect((await api('GET', '/providers')).body).toMatchObject({ items: [{ id: 'local' }], chatgpt: { connected: false }, opencode: { connected: false } })
})

test('only the Worker gets a value from the service', async () => {
  await addOld('one')
  await move()
  const ref = await refOf('one')
  const post = (headers: Record<string, string>, action = 'get') => real.fetch(`${env.SIRCODE_FILES_URL}/keys/${action}`, { method: 'POST', headers, body: JSON.stringify({ ref }) })
  expect((await post({})).status).toBe(403)
  expect((await post({ 'x-sircode-key': 'b'.repeat(64) })).status).toBe(403)
  // A page, even one that knows the key.
  expect((await post({ 'x-sircode-key': TEST_KEY, origin: 'http://localhost:5173' })).status).toBe(403)
  expect((await post({ 'x-sircode-key': TEST_KEY }, 'constructor')).status).toBe(404)
  expect(await (await post({ 'x-sircode-key': TEST_KEY })).json()).toEqual({ value: KEY })
})

test('the cloud moves its keys into the store of the account, and never to the key manager of a computer', async () => {
  const kept = new Map<string, string>()
  const SERVICE = async (at: string, request?: { json?: unknown }) => {
    const { ref = '', value = '' } = (request?.json ?? {}) as { ref?: string; value?: string }
    if (at === '/keys/set') kept.set(ref, value)
    if (at === '/keys/remove') kept.delete(ref)
    return Response.json(at === '/keys/status' ? { kind: 'cloud' } : at === '/keys/get' ? { value: kept.get(ref) ?? null } : {})
  }
  const cloud = { ...env, SERVICE } as Env
  await addOld('one')
  await inApp(() => moveKeys(cloud, db, OWNER, { force: true }))
  restart()
  const ref = await refOf('one')
  expect(await inApp(() => readKey(cloud, '', ref))).toBe(KEY)
  expect([...kept.values()]).toEqual([KEY])
  expect(await db.prepare(`SELECT api_key FROM ai_connections WHERE owner_sub = ?`).bind(OWNER).first<{ api_key: string }>()).toEqual({ api_key: '' })
})

// --- What the first review found ---------------------------------------------

/** A door the test opens; whoever waits at it is counted. */
const door = () => {
  let open = () => {}
  const opened = new Promise<void>((resolve) => (open = resolve))
  let arrived = () => {}
  const reached = new Promise<void>((resolve) => (arrived = resolve))
  return { open: () => open(), reached, wait: () => (arrived(), opened) }
}
const newTokens = (name: string) => Response.json({ access_token: token(`${name}-access`), refresh_token: token(`${name}-refresh`), expires_in: 3600 })
const isRenewal = (at: string) => at.endsWith('/oauth/token') || at.endsWith('/device/token')
const signIn = (name: string) => {
  const { access: accessToken, refresh: refreshToken, id: idToken } = chatgptOf(name)
  return api('PUT', '/providers/chatgpt', { accessToken, refreshToken, idToken, clientId: 'client', hostId: 'host', scopes: 'chatgpt.tokens.use.direct', expiresAt: 5 })
}
const chatgptKey = async () => {
  restart()
  await inApp(() => ask('cg:gpt-6'))
  return calls.at(-1)!.key
}
/** Both sign-ins, and how a reply asks for a token that has to be renewed. */
const SIGN_INS = [
  { name: 'ChatGPT', add: () => addOldChatgpt(), renew: async () => refreshChatgpt(env, OWNER, token('old-access')), leave: '/providers/chatgpt' },
  { name: 'OpenCode', add: () => addOldOpencode(Date.now() - 1), renew: async () => (await accountAccess(env, OWNER))?.token ?? null, leave: '/providers/opencode' },
]

test('two copies of the app keep their sign-ins apart in one key manager', async () => {
  await addOldChatgpt(chatgptOf('a'))
  await addOld('one')
  await move()
  const first = { dir, db, env, service }
  const folder = path.join(dir, 'other/.wrangler/state/v3/d1/miniflare-D1DatabaseObject')
  mkdirSync(folder, { recursive: true })
  mkdirSync(path.join(dir, 'other/repo'))
  dir = path.join(dir, 'other')
  db = memoryD1(path.join(folder, 'b.sqlite'))
  await ensureSchema(db)
  env = { ...env, DB: db }
  await startService()
  const second = service
  try {
    await addOldChatgpt(chatgptOf('b'))
    await move()
    expect((await chatgptKey()) === token('b-access')).toBe(true)
    expect((await api('DELETE', '/providers/keys')).body).toEqual({ ok: true })
  } finally {
    ;({ dir, db, env, service } = first)
    await second?.close()
  }
  expect((await chatgptKey()) === token('a-access')).toBe(true)
  restart()
  expect(await inApp(() => ask('p:one/m'))).toBe('Hello')
})

for (const { name, add, renew, leave } of SIGN_INS) {
  test(`${name}: a slow unlock spends a refresh token once`, async () => {
    await add()
    await move()
    restart()
    const [unlock, console1] = [door(), door()]
    let renewals = 0
    answer = async (at) => {
      if (!isRenewal(at)) return undefined
      renewals++
      await console1.wait()
      return newTokens('next')
    }
    ring.before = () => unlock.wait()
    const first = inApp(renew)
    await unlock.reached
    // Longer than a renewal may take, while the system's window is open.
    setSystemTime(Date.now() + 61_000)
    const second = inApp(renew)
    // The second has come as far as it gets without the key manager.
    for (let turn = 0; turn < 20; turn++) await real.fetch(`http://127.0.0.1:${provider.port}/turn`)
    unlock.open()
    await console1.reached
    for (let turn = 0; turn < 20; turn++) await real.fetch(`http://127.0.0.1:${provider.port}/turn`)
    console1.open()
    expect([(await Promise.all([first, second])).map((each) => each === token('next-access')), renewals]).toEqual([[true, true], 1])
  })

  test(`${name}: signing out during a renewal leaves no token in the key manager`, async () => {
    await add()
    await move()
    const held = door()
    answer = async (at) => (isRenewal(at) ? (await held.wait(), newTokens('next')) : undefined)
    const renewed = inApp(renew)
    await held.reached
    expect((await api('DELETE', leave)).status).toBe(200)
    held.open()
    expect(await renewed).toBeNull()
    expect(ring.accounts()).toEqual([])
    expect(bytes()).not.toContain('next-')
  })
}

test('a new sign-in during a renewal or a move stays the newer one', async () => {
  await addOldChatgpt()
  // The new tokens wait at the key manager, and the move of the old ones behind them.
  const held = door()
  ring.before = (what) => (what === 'set' ? held.wait() : undefined)
  const signed = signIn('new')
  await held.reached
  restart()
  const moved = move().catch(() => {})
  for (let turn = 0; turn < 20; turn++) await real.fetch(`http://127.0.0.1:${provider.port}/turn`)
  held.open()
  await Promise.all([signed, moved])
  ring.before = null
  await move()
  expect((await chatgptKey()) === token('new-access')).toBe(true)
  // And during a renewal.
  const console1 = door()
  answer = async (at) => (isRenewal(at) ? (await console1.wait(), newTokens('late')) : undefined)
  const renewed = inApp(() => refreshChatgpt(env, OWNER, token('new-access')))
  await console1.reached
  await signIn('newest')
  console1.open()
  expect((await renewed) === token('newest-access')).toBe(true)
  expect((await chatgptKey()) === token('newest-access')).toBe(true)
  // One entry and its parts, of the last one.
  expect(ring.accounts().filter((account) => !account.includes(' part '))).toHaveLength(1)
})

/** The service as main.mjs starts it, with the app's own two files. */
async function startDesktop(platform = 'win32', load: () => Promise<unknown> = async () => ring.module) {
  await stopService()
  const keys = createKeyStore({ platform, load })
  const search = path.join(dir, 'search-apis.json')
  const apis = createSearchApis({ filePath: search, fallback: async () => '', keys: keys as unknown as null })
  await startService({ keys: createProviderKeys({ keys, searchApis: () => apis, userData: dir }) })
  return { apis, files: () => readFileSync(search, 'utf8') + readFileSync(path.join(dir, 'chatgpt-auth.json'), 'utf8') }
}
const writeFiles = () => {
  writeFileSync(path.join(dir, 'search-apis.json'), JSON.stringify({ version: 1, entries: [{ id: 'brave-1', provider: 'brave', label: '', cx: '', enabled: true, key: 'made-up-brave-1111' }] }))
  writeFileSync(path.join(dir, 'chatgpt-auth.json'), JSON.stringify({ hostId: 'urn:uuid:host', clientId: 'c', idToken: token('hint'), email: 'a@example.com' }))
}

test('Remove all keys clears the app’s own files and the database whatever the key manager says', async () => {
  const { files } = await startDesktop()
  await addOld('one')
  await addOldChatgpt()
  await move()
  await addOld('late', 'made-up-key-0002')
  writeFiles()
  // The key manager is gone, and three things are in it or never were.
  await startDesktop('linux')
  ring.missing = true
  restart()
  const { status, body } = await api('DELETE', '/providers/keys')
  expect([status, body.error]).toEqual([503, expect.stringMatching(/2 deleted entries are still in .*key manager, under “Sir Code”/)])
  expect(files()).not.toContain('made-up')
  expect(bytes()).not.toContain('made-up')
  expect((await api('GET', '/providers')).body).toMatchObject({ items: [], chatgpt: { connected: false } })
  expect(await place()).toMatchObject({ left: 0, kept: 0, leaving: 2 })
  // Once it is back, they go without being asked for again.
  ring.missing = false
  await startDesktop()
  restart()
  await move(false)
  expect(ring.accounts()).toEqual([])
  expect(await place()).toEqual({ kind: 'windows', left: 0, kept: 0 })
})

test('without any key manager Remove all keys removes all', async () => {
  const { files } = await startDesktop('linux')
  ring.missing = true
  writeFiles()
  await addOld('one')
  expect((await api('DELETE', '/providers/keys')).body).toEqual({ ok: true })
  expect([files(), bytes()].filter((text) => text.includes('made-up'))).toEqual([])
})

test('a connection can be removed when the key manager is gone or its module does not load', async () => {
  await addOld('one')
  await addOldChatgpt()
  await move()
  await startDesktop('win32', () => Promise.reject(new Error('no such module')))
  restart()
  for (const at of ['/providers/one', '/providers/chatgpt']) expect([at, (await api('DELETE', at)).status]).toEqual([at, 200])
  expect(await place()).toMatchObject({ kept: 0, leaving: 2 })
  await startDesktop()
  restart()
  await move(false)
  expect(ring.accounts()).toEqual([])
})

test('one key that is refused does not keep the others on the disk', async () => {
  await addOld('one')
  await addOld('bad', 'made-up-key-0002')
  await addOld('two', 'made-up-key-0003')
  await addOldChatgpt()
  ring.before = (what, account) => {
    if (what === 'set' && account.includes('bad')) throw Object.assign(new Error('no'), { code: 'PlatformFailure' })
  }
  await expect(move()).rejects.toThrow('did not take the request')
  expect(await place()).toMatchObject({ left: 1, kept: 3 })
  expect(['0001', '0003', 'old-access'].filter((part) => bytes().includes(`made-up-${part.startsWith('0') ? `key-${part}` : part}`))).toEqual([])
  expect(bytes()).toContain('made-up-key-0002')
})

test('a key that is removed while it is in the database leaves the file too', async () => {
  await stopService()
  ring.missing = true
  await startService({ keys: createKeyStore({ platform: 'linux', load: async () => ring.module }) })
  for (const [add, at] of [[() => addOld('one'), '/providers/one'], [() => addOldChatgpt(), '/providers/chatgpt'], [() => addOldOpencode(), '/providers/opencode']] as const) {
    await add()
    expect([at, bytes().includes('made-up')]).toEqual([at, true])
    expect((await api('DELETE', at)).status).toBe(200)
    // The next request, whatever it is.
    await api('GET', '/projects')
    expect([at, bytes().includes('made-up')]).toEqual([at, false])
  }
})

test('a key that is gone from the key manager is remembered and shown', async () => {
  await addOld('one')
  await addOldChatgpt()
  await addOldOpencode()
  await move()
  const saved = new Map(ring.entries)
  ring.entries.clear()
  restart()
  await expect(inApp(() => ask('p:one/m'))).rejects.toThrow('no longer in')
  await expect(inApp(() => ask('cg:gpt-6'))).rejects.toThrow(/Sign in .*again/)
  await expect(inApp(() => accountAccess(env, OWNER))).rejects.toThrow(/Sign in .*again/)
  restart()
  expect(await place()).toEqual({ kind: 'windows', left: 0, kept: 0, gone: 3 })
  expect((await api('GET', '/providers')).body).toMatchObject({ items: [{ id: 'one', keyGone: true }], chatgpt: { keyGone: true }, opencode: { keyGone: true } })
  // Back again, for example after a restored keychain, or signed in anew.
  ring.entries.set([...saved.keys()].find((account) => account.startsWith('Mine'))!, `=${KEY}`)
  expect(await inApp(() => ask('p:one/m'))).toBe('Hello')
  await signIn('new')
  expect(await place()).toEqual({ kind: 'windows', left: 0, kept: 2, gone: 1 })
  await api('DELETE', '/providers/opencode')
  expect(await place()).toEqual({ kind: 'windows', left: 0, kept: 2 })
})

test('Try again waits for the move that its own request starts, and gives its result', async () => {
  await addOld('one')
  // The app was just started, so this request also moves the keys by itself.
  expect(await api('POST', '/providers/keys/move')).toMatchObject({ status: 200, body: { place: { kind: 'windows', left: 0, kept: 1 } } })
  // A refusal is the answer too: the system's window does not open a second time.
  await addOld('two', 'made-up-key-0002')
  restart()
  let asked = 0
  ring.before = async (what, account) => {
    if (what !== 'set' || !account.includes('two')) return
    asked++
    await Bun.sleep(300)
    throw Object.assign(new Error('no'), { code: 'NoStorageAccess' })
  }
  const { status, body } = await api('POST', '/providers/keys/move')
  expect([status, body.error, asked]).toEqual([503, expect.stringContaining('is locked'), 1])
})

test('Try again also outlasts a move that was cut off', async () => {
  await addOld('one')
  await db.prepare(`INSERT INTO key_moves (owner_sub, running_at) VALUES (?, ?)`).bind(OWNER, Date.now()).run()
  const clicked = api('POST', '/providers/keys/move')
  await Bun.sleep(50)
  setSystemTime(Date.now() + 16_000)
  expect((await clicked).body.place).toEqual({ kind: 'windows', left: 0, kept: 1 })
})

test('an unlock that takes too long is not called an app that does not answer', async () => {
  await addOld('one')
  await move()
  restart()
  const through = globalThis.fetch
  globalThis.fetch = ((input: string, init?: RequestInit) => (String(input).includes('/keys/') ? Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')) : through(input, init))) as typeof fetch
  const error = await inApp(() => ask('p:one/m')).catch((reason) => reason)
  expect(error.message).toMatch(/waiting for you/)
  expect(error.message).not.toContain('does not answer')
})

// --- Entries that nobody knows, and other small ones -------------------------

const signInOpencode = async (name: string) => {
  await db.prepare(`INSERT INTO opencode_logins (id, owner_sub, device_code, expires_at) VALUES (?, ?, 'made', ?)`).bind(name, OWNER, Date.now() + 60_000).run()
  answer = (at) => (at.endsWith('/device/token') ? newTokens(name) : undefined)
  return api('POST', '/providers/opencode/poll', { id: name })
}
const NEW_SIGN_INS = [
  { name: 'ChatGPT', enter: signIn, leave: '/providers/chatgpt', table: 'chatgpt_accounts' },
  { name: 'OpenCode', enter: signInOpencode, leave: '/providers/opencode', table: 'opencode_accounts' },
]
/** Entries without their parts. */
const heads = () => ring.accounts().filter((account) => !account.includes(' part '))
/** Does something right before the next statements that change the database together. */
const beforeBatch = (work: () => Promise<unknown>) => {
  const { batch } = db
  db.batch = (async (statements: D1PreparedStatement[]) => {
    db.batch = batch
    await work()
    return batch.call(db, statements)
  }) as typeof db.batch
}

for (const { name, enter, leave, table } of NEW_SIGN_INS) {
  const named = async () => (await db.prepare(`SELECT key_ref FROM ${table}`).all<{ key_ref: string }>()).results.map(({ key_ref }) => key_ref)

  test(`${name}: two sign-ins at once leave one entry`, async () => {
    await Promise.all([enter('a'), enter('b')])
    restart()
    await move(false)
    expect(heads()).toEqual(await named())
    expect(heads()).toHaveLength(1)
  })

  test(`${name}: a sign-in that is stopped before its row is saved leaves no entry`, async () => {
    const { prepare } = db
    db.prepare = (sql: string) => {
      if (sql.includes(`INSERT INTO ${table}`)) throw new Error('stopped')
      return prepare.call(db, sql)
    }
    await enter('a').catch(() => {})
    db.prepare = prepare
    expect(heads()).toHaveLength(1)
    restart()
    await move(false)
    expect(ring.accounts()).toEqual([])
  })

  test(`${name}: a move right before the row is saved leaves the new entry alone`, async () => {
    beforeBatch(() => move())
    await enter('a')
    await move()
    expect([heads().length, heads()]).toEqual([1, await named()])
  })

  test(`${name}: a sign-out that ends after a new sign-in leaves that one alone`, async () => {
    await enter('old')
    beforeBatch(() => enter('new'))
    expect((await api('DELETE', leave)).status).toBe(200)
    restart()
    await move(false)
    expect([heads().length, heads()]).toEqual([1, await named()])
    expect((await api('DELETE', leave)).status).toBe(200)
    expect([ring.accounts(), await named()]).toEqual([[], []])
  })
}

for (const { name, enter, leave, table } of NEW_SIGN_INS)
  test(`${name}: without a key manager too, a sign-out leaves a sign-in that came meanwhile`, async () => {
    await stopService()
    await startService({})
    await enter('old')
    beforeBatch(() => enter('new'))
    expect((await api('DELETE', leave)).status).toBe(200)
    expect(await db.prepare(`SELECT key_ref, access_token <> '' AS kept FROM ${table}`).all().then(({ results }) => results)).toEqual([{ key_ref: '', kept: 1 }])
    expect((await api('DELETE', leave)).status).toBe(200)
    expect((await db.prepare(`SELECT * FROM ${table}`).all()).results).toEqual([])
  })

test('a reply that reads a key does not forget that its entry has to be deleted', async () => {
  await addOld('one')
  await move()
  const ref = await refOf('one')
  await db.prepare(`INSERT INTO key_notes (ref, note) VALUES (?, 'drop')`).bind(ref).run()
  expect(await inApp(() => ask('p:one/m'))).toBe('Hello')
  await db.prepare(`DELETE FROM ai_connections`).run()
  restart()
  await move(false)
  expect(ring.accounts()).toEqual([])
})

test('Remove all keys in the browser version names the files of the app that may still have some', async () => {
  await stopService()
  await startService({})
  await addOld('one')
  const { status, body } = await api('DELETE', '/providers/keys')
  expect([status, body.note]).toEqual([200, expect.stringMatching(/search-apis\.json and chatgpt-auth\.json may still/)])
  expect(await place()).toMatchObject({ left: 0 })
})

test('Remove all keys waits while the database file is being cleaned', async () => {
  await addOld('one')
  const other = new Database(path.join(dir, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/a.sqlite'))
  other.exec('BEGIN IMMEDIATE')
  setTimeout(() => other.exec('COMMIT'), 300)
  try {
    expect((await api('DELETE', '/providers/keys')).body).toEqual({ ok: true })
  } finally {
    other.close()
  }
  expect(bytes()).not.toContain('made-up')
})
