// The two OpenCode presets for an API key: the Go plan and pay-as-you-go. A
// stand-in takes the place of opencode.ai, so no request leaves this computer.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { readChatFile } from '../src/shared/chatFile'
import { AI_PROVIDERS } from '../src/shared/config'
import type { ModelInfo } from '../src/shared/types'
import { capabilitiesOf, complete, resolveModel, type Piece } from '../src/worker/ai'
import { importChat } from '../src/worker/chatFiles'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { account } from '../src/worker/routes/account'
import { providers } from '../src/worker/routes/providers'
import { createSpeedMeter } from '../src/worker/speed'
import { memoryD1 } from './d1'
import { DEV, GO, ZEN } from './modelFixture'
import { steady, writing } from './speedFixture'

const GO_KEY = 'made-up-key-with-go'
const PAYG_KEY = 'made-up-key-without'
/** As OpenCode's documentation shows it. */
const NO_GO = () => Response.json({ type: 'error', error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' } }, { status: 403 })
const ZEN_BASE = '/inference/openai/v1'

let sent: { path: string; key: string; session: string | null; body: Record<string, any> }[]
/** What the usage of a Go plan answers, when it is not decided by the key. */
let usage: (() => Response) | null
let asked: string[]
let server: ReturnType<typeof Bun.serve>
let db: ReturnType<typeof memoryD1>
let env: Env
let app: Hono<AppContext>
const real = globalThis.fetch

beforeEach(async () => {
  sent = []
  asked = []
  usage = null
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { pathname: path } = new URL(request.url)
      const key = request.headers.get('authorization')?.replace('Bearer ', '') ?? ''
      asked.push(path)
      if (path === '/api.json') return Response.json(DEV)
      if (path === '/inference/go/v1/usage') return usage?.() ?? (key === GO_KEY ? Response.json({ usage: {} }) : key === PAYG_KEY ? NO_GO() : new Response('no', { status: 401 }))
      // The lists are public: they say nothing about a key.
      if (path === '/inference/go/openai/v1/models') return Response.json(GO)
      if (path === `${ZEN_BASE}/models`) return Response.json(ZEN)
      if (request.method !== 'POST') return new Response('no', { status: 404 })
      sent.push({ path, key, session: request.headers.get('x-opencode-session'), body: (await request.json()) as Record<string, any> })
      return writing('chat', { beats: steady(41, 25), completion: 41 })
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => real(typeof input === 'string' ? input.replace('https://opencode.ai', origin) : input, init)) as typeof fetch
  db = memoryD1()
  await ensureSchema(db)
  env = { DB: db, MODELS_CATALOG_URL: `${origin}/api.json` } as Env
  app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/', account).route('/providers', providers)
})
afterEach(() => {
  globalThis.fetch = real
  server.stop(true)
})

const call = async (method: string, path: string, body?: object) => {
  const response = await app.request(path, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }, env)
  return { status: response.status, body: (await response.json()) as any }
}
const connect = (provider: string, apiKey: string, more: object = {}) => call('POST', '/providers', { provider, apiKey, ...more })
const saved = async () => (await call('GET', '/providers')).body.items as { provider: string }[]

test('pay-as-you-go stands beside Go with its own address', () => {
  const at = AI_PROVIDERS.findIndex((provider) => provider.id === 'opencode')
  expect(AI_PROVIDERS[at]).toMatchObject({ name: 'OpenCode Go', baseUrl: 'https://opencode.ai/inference/go/openai/v1' })
  expect(AI_PROVIDERS[at + 1]).toMatchObject({ id: 'opencode-zen', name: 'OpenCode pay-as-you-go', baseUrl: 'https://opencode.ai/inference/openai/v1' })
})

test('its models have names, prices and levels from its own list', async () => {
  const { status, body } = await connect('opencode-zen', PAYG_KEY)
  expect([status, body.connection.provider, body.connection.name, body.note]).toEqual([200, 'opencode-zen', 'OpenCode pay-as-you-go', undefined])
  const models = ((await call('GET', '/models')).body.items as ModelInfo[]).filter((model) => model.id.startsWith('p:'))
  const listed = (id: string) => (ZEN.data as any[]).find((model) => model.id === id)
  const find = (id: string) => models.find((model) => model.id.endsWith(`/${id}`))!
  // Not in models.dev under any provider of the app, so only OpenCode's list can say it.
  const { price } = listed('kimi-k3').cost.text.input
  expect(find('kimi-k3')).toMatchObject({ name: listed('kimi-k3').name, provider: 'OpenCode pay-as-you-go', price: { input: price, output: listed('kimi-k3').cost.text.output.price } })
  expect(find('gpt-6.3-astra').efforts).toEqual(listed('gpt-6.3-astra').capabilities.reasoning.effort)
  expect(models.some((model) => /whisper|veo|jev|image/.test(model.id))).toBe(false)
})

test('a reply goes to its address with the level, the session and a speed', async () => {
  const { body } = await connect('opencode-zen', PAYG_KEY)
  const model = (await resolveModel(env, 'me', `p:${body.connection.id}/gpt-6.3-astra`))!
  expect((await capabilitiesOf(env, model))?.priced).toBe(true)
  const speed = createSpeedMeter()
  const pieces: Piece[] = []
  for await (const piece of complete(env, { model, messages: [{ role: 'user', content: 'Hi' }], effort: 'high', session: 's1', speed })) pieces.push(piece)
  expect(sent).toMatchObject([{ path: `${ZEN_BASE}/chat/completions`, key: PAYG_KEY, session: 's1', body: { model: 'gpt-6.3-astra', reasoning_effort: 'high', stream: true } }])
  expect(pieces.at(-1)).toMatchObject({ kind: 'usage', usage: { completion: 41 } })
  expect(speed.result().average).toBeGreaterThan(30)
}, 15_000)

test('an imported chat stays on its model', async () => {
  const { body } = await connect('opencode-zen', PAYG_KEY)
  const chat = async (model: string) => {
    const { id } = await importChat(env, db, 'me', readChatFile(JSON.stringify({ format: 'sir-code-chat', version: 1, exportedAt: 1, chat: { id: 'x', title: 'Old', model, createdAt: 1, updatedAt: 1 }, messages: [{ id: 'a', role: 'user', content: 'Hi', createdAt: 1 }] })))
    const marks = await db.prepare(`SELECT text FROM conversation_marks WHERE conversation_id = ?`).bind(id).all<{ text: string }>()
    return { model: (await db.prepare(`SELECT model FROM conversations WHERE id = ?`).bind(id).first<{ model: string }>())?.model, marks: marks.results.map((mark) => mark.text).join() }
  }
  const model = `p:${body.connection.id}/kimi-k3`
  expect(await chat(model)).toEqual({ model, marks: expect.not.stringContaining('not connected') })
  expect((await chat('p:gone/kimi-k3')).marks).toContain('kimi-k3 is not connected here')
})

test('a key without a Go plan entered for Go says where it belongs, and is not saved', async () => {
  for (const answer of [await call('POST', '/providers/catalog', { provider: 'opencode', apiKey: PAYG_KEY }), await connect('opencode', PAYG_KEY), await connect('opencode', PAYG_KEY, { models: ['kimi-k3'] })]) {
    expect(answer.status).toBe(400)
    expect(answer.body.error).toContain('belongs to OpenCode pay-as-you-go')
  }
  expect(await saved()).toEqual([])
})

test('a key with a Go plan entered for pay-as-you-go says so and still works', async () => {
  const check = await call('POST', '/providers/catalog', { provider: 'opencode-zen', apiKey: GO_KEY })
  expect(check.body.models).toContain('kimi-k3')
  const { status, body } = await connect('opencode-zen', GO_KEY)
  expect(status).toBe(200)
  for (const { note } of [check.body, body]) expect(note).toContain('belongs to an OpenCode Go plan')
  expect(await saved()).toHaveLength(1)
})

test('a key in its place says nothing, and one that is no key is refused', async () => {
  expect((await connect('opencode', GO_KEY)).body.note).toBeUndefined()
  for (const provider of ['opencode', 'opencode-zen']) expect((await connect(provider, 'nonsense')).body.error).toBe('The API key was refused.')
})

test('when OpenCode does not tell, the key is taken as it is', async () => {
  for (const answer of [() => new Response('no', { status: 500 }), () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.com/' } })]) {
    usage = answer
    for (const provider of ['opencode', 'opencode-zen']) {
      const { status, body } = await connect(provider, PAYG_KEY)
      expect([status, body.note]).toEqual([200, undefined])
      // And nobody says that it works.
      expect((await call('POST', '/providers/catalog', { provider, apiKey: PAYG_KEY })).body.unchecked).toBe(true)
      expect((await call('POST', `/providers/${body.connection.id}/test`)).body).toMatchObject({ ok: true, unchecked: true })
    }
  }
})

test('a 403 for another reason is not taken for a missing Go plan', async () => {
  usage = () => Response.json({ error: { message: `Key ${PAYG_KEY} needs an SSO session.` } }, { status: 403 })
  expect((await connect('opencode', PAYG_KEY)).body.error).toBe('OpenCode refused this key for Go: Key ••• needs an SSO session.')
  usage = () => new Response('no', { status: 403 })
  expect((await connect('opencode', PAYG_KEY)).body.error).toBe('OpenCode refused this key for Go and gave no reason.')
  // It says nothing about the balance.
  expect((await call('POST', '/providers/catalog', { provider: 'opencode-zen', apiKey: PAYG_KEY })).body.unchecked).toBe(true)
})

test('"Test" finds what "Check key" finds', async () => {
  const go = (await connect('opencode', GO_KEY)).body.connection.id
  const zen = (await connect('opencode-zen', PAYG_KEY)).body.connection.id
  const check = (id: string) => call('POST', `/providers/${id}/test`)
  for (const id of [go, zen]) expect((await check(id)).body).toEqual({ ok: true, models: expect.any(Number) })
  // The plan ended: only the one that needs it fails.
  usage = NO_GO
  expect((await check(go)).body.error).toContain('belongs to OpenCode pay-as-you-go')
  expect((await check(zen)).status).toBe(200)
  usage = () => new Response('no', { status: 401 })
  for (const id of [go, zen]) expect(await check(id)).toEqual({ status: 400, body: { ok: false, error: 'The API key was refused.' } })
})

test('the key of another provider or address is not asked about', async () => {
  const elsewhere = `http://127.0.0.1:${server.port}`
  await connect('custom', PAYG_KEY, { baseUrl: `${elsewhere}${ZEN_BASE}` })
  await connect('opencode', PAYG_KEY, { baseUrl: `${elsewhere}/other/v1`, models: ['m'] })
  expect(asked).not.toContain('/inference/go/v1/usage')
})
