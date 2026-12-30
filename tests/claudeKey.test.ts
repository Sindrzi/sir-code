// Claude with an API key: its models, abilities and prices, and what a refused
// key says. A stand-in takes the place of api.anthropic.com, so no request
// leaves this computer.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { AI_PROVIDERS } from '../src/shared/config'
import type { ModelInfo } from '../src/shared/types'
import { capabilitiesOf, costOf, resolveModel } from '../src/worker/ai'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { account } from '../src/worker/routes/account'
import { providers } from '../src/worker/routes/providers'
import { listing } from './claudeFixture'
import { memoryD1 } from './d1'

const KEY = 'made-up-claude-key-0042'
const HOST = 'https://api.anthropic.com'

let asked: { path: string; key: string | null }[]
let answer: (url: URL) => Response
let server: ReturnType<typeof Bun.serve>
let db: ReturnType<typeof memoryD1>
let env: Env
let app: Hono<AppContext>
const real = globalThis.fetch
/** What this computer may have for Claude is never used. */
const NAMES = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_LOG', 'ANTHROPIC_CUSTOM_HEADERS'] as const
let before: (string | undefined)[]

beforeEach(async () => {
  before = NAMES.map((name) => process.env[name])
  for (const name of NAMES) delete process.env[name]
  asked = []
  answer = () => Response.json(listing())
  server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url)
      asked.push({ path: url.pathname, key: request.headers.get('authorization')?.replace('Bearer ', '') ?? request.headers.get('x-api-key') })
      return url.pathname === '/v1/models' ? answer(url) : new Response('no', { status: 404 })
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith(HOST) && !url.startsWith(origin)) throw new Error(`A test asked ${new URL(url).host}`)
    return real(url.replace(HOST, origin), input instanceof Request ? input : init)
  }) as typeof fetch
  db = memoryD1()
  await ensureSchema(db)
  env = { DB: db } as Env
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
  NAMES.forEach((name, at) => (before[at] === undefined ? delete process.env[name] : (process.env[name] = before[at])))
})

const said: string[] = []
const call = async (method: string, path: string, body?: object) => {
  const response = await app.request(path, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }, env, { waitUntil: () => {}, passThroughOnException: () => {} } as never)
  const text = await response.text()
  said.push(text)
  return { status: response.status, body: JSON.parse(text) as any }
}
const connect = (more: object = {}) => call('POST', '/providers', { provider: 'anthropic', apiKey: KEY, ...more })
const check = (more: object = {}) => call('POST', '/providers/catalog', { provider: 'anthropic', apiKey: KEY, ...more })
const models = async () => ((await call('GET', '/models')).body.items as ModelInfo[]).filter((model) => model.id.startsWith('p:'))
const refusal = (status: number, type: string, message: string, details?: object) => () =>
  Response.json({ type: 'error', error: { type, message, ...(details ? { details } : {}) } }, { status, headers: { 'x-should-retry': 'false' } })

test('Claude is one of the providers', () => {
  expect(AI_PROVIDERS.find((provider) => provider.id === 'anthropic')).toMatchObject({ baseUrl: HOST, keyPlaceholder: 'sk-ant-…', helpLabel: 'Claude Console' })
})

test('a good key lists the models with what each can do', async () => {
  const { status, body } = await connect()
  expect([status, body.connection.provider, body.connection.kind, body.connection.keyHint]).toEqual([200, 'anthropic', 'chat', '…0042'])
  expect(asked).toEqual([{ path: '/v1/models', key: KEY }])
  const listed = await models()
  const find = (id: string) => listed.find((model) => model.id.endsWith(`/${id}`))!
  expect(find('claude-opus-5-6')).toMatchObject({ name: 'Claude Opus 5.6', images: true, context: 1_000_000, price: { input: 4, output: 20 }, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], alwaysThinks: true })
  // Off only where the model can really be switched off, by either way.
  expect(find('claude-sonnet-5').efforts[0]).toBe('none')
  expect(find('claude-sonnet-5-5').efforts[0]).toBe('none')
  expect(find('claude-opus-4-5-20251101').efforts).toEqual(['none', 'low', 'medium', 'high'])
  // Nothing to choose: it thinks only when given a budget.
  expect(find('claude-haiku-4-5-20251001')).toMatchObject({ efforts: [], context: 200_000, price: { input: 1, output: 5 } })
  expect(find('claude-haiku-5-5').price).toEqual({ input: 0.1, output: 0.5, dearerAbove: 100_000 })

  const known = async (id: string) => capabilitiesOf(env, (await resolveModel(env, 'me', `p:${body.connection.id}/${id}`))!)
  expect(await resolveModel(env, 'me', `p:${body.connection.id}/claude-opus-5-6`)).toMatchObject({ kind: 'anthropic', provider: 'anthropic' })
  expect(await known('claude-opus-5-6')).toMatchObject({ output: 128_000, released: '2026-11-20', thinking: { off: null } })
  expect((await known('claude-sonnet-5'))?.thinking?.off).toBe('toggle')
  expect((await known('claude-sonnet-5-5'))?.thinking?.off).toBe('between_tools')
})

test('a list of several pages is read to its end', async () => {
  const { data } = listing()
  answer = (url) => Response.json(url.searchParams.get('after_id') ? { data: data.slice(2), has_more: false } : { data: data.slice(0, 2), has_more: true, last_id: data[1].id })
  expect((await check()).body.models).toHaveLength(data.length)
  expect(asked).toHaveLength(2)
})

test('a model without a known price, date or ability says so little', async () => {
  answer = () => Response.json({ data: [{ type: 'model', id: 'claude-next-9', display_name: 'Claude Next 9', created_at: '1970-01-01T00:00:00Z', capabilities: null, max_input_tokens: null, max_tokens: null }], has_more: false })
  const { body } = await connect()
  const [model] = await models()
  expect(model).toMatchObject({ name: 'Claude Next 9', images: true, efforts: [] })
  for (const field of ['price', 'free', 'context', 'isNew']) expect(model).not.toHaveProperty(field)
  const known = await capabilitiesOf(env, (await resolveModel(env, 'me', `p:${body.connection.id}/claude-next-9`))!)
  expect([known?.priced, known?.thinking, known?.released, costOf(known!.cost, { prompt: 1000, completion: 1000 })]).toEqual([false, undefined, undefined, 0])
})

test('prices count cache reads and writes, and long prompts where they cost more', async () => {
  const { body } = await connect()
  const cost = async (id: string, usage: { prompt: number; completion: number; cached?: number; cacheWrite?: number }) =>
    costOf((await capabilitiesOf(env, (await resolveModel(env, 'me', `p:${body.connection.id}/${id}`))!))!.cost, usage)
  // 1M each: 400k fresh, 500k read, 100k written, 1M out.
  expect(await cost('claude-opus-5-6', { prompt: 1_000_000, cached: 500_000, cacheWrite: 100_000, completion: 1_000_000 })).toBeCloseTo(1.6 + 0.1 + 0.5 + 20, 6)
  expect(await cost('claude-haiku-5-5', { prompt: 100_000, completion: 10_000 })).toBeCloseTo(0.01 + 0.005, 8)
  // One token more, and the whole request costs the higher price; what is cached counts to its length.
  expect(await cost('claude-haiku-5-5', { prompt: 100_001, cached: 100_000, completion: 10_000 })).toBeCloseTo(0.0000005 + 0.005 + 0.025, 8)
})

test('a price without one for writing the cache charges it as before', () => {
  expect(costOf({ input: 2, cached: 1, output: 3 }, { prompt: 1_000_000, cacheWrite: 500_000, completion: 0 })).toBe(2)
})

test('a wrong key, no credit and no network each have a sentence', async () => {
  answer = refusal(401, 'authentication_error', `invalid x-api-key ${KEY}`)
  const wrong = await connect()
  answer = refusal(402, 'billing_error', 'Your credit balance is too low.')
  const empty = await connect()
  globalThis.fetch = (() => Promise.reject(new TypeError(`fetch failed Bearer ${KEY}`))) as never
  const away = await connect()
  expect([wrong.status, empty.status, away.status]).toEqual([400, 400, 400])
  expect(wrong.body.error).toBe('Anthropic refused this API key. Check it in the Claude Console, or make a new one there.')
  expect(empty.body.error).toBe('The Anthropic account of this key has no credit left. Add some in the Claude Console.')
  expect(away.body.error).toBe('Could not reach Anthropic. Check the internet connection and try again.')
  expect((await call('GET', '/providers')).body.items).toEqual([])
}, 15_000)

test('another refusal shows its reason without the key', async () => {
  answer = refusal(403, 'permission_error', `The key ${KEY} may not list models.`)
  const { error } = (await check()).body
  expect(error).toStartWith('Anthropic answered HTTP 403: The key')
  expect(error).toContain('may not list models.')
  expect(error).not.toContain(KEY)
})

test('a key that no header can carry is refused before it is sent', async () => {
  expect((await check({ apiKey: 'ключ-к-клоду' })).body.error).toStartWith('Anthropic refused this API key.')
  expect(asked).toEqual([])
})

test('the key never comes back to the app and stands in no log', async () => {
  const logs = (['log', 'info', 'debug', 'warn', 'error'] as const).map((name) => spyOn(console, name).mockImplementation(() => {}))
  process.env.ANTHROPIC_LOG = 'debug'
  try {
    said.length = 0
    await check()
    const { body } = await connect()
    await call('GET', '/providers')
    await call('POST', `/providers/${body.connection.id}/test`)
    await call('POST', '/models/refresh', { force: true })
    await call('GET', '/models')
    answer = refusal(401, 'authentication_error', `invalid x-api-key: ${KEY}`)
    await call('POST', `/providers/${body.connection.id}/test`)
    expect(said.length).toBe(7)
    expect(said.join('\n')).not.toContain(KEY)
    expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(KEY)
  } finally {
    logs.forEach((log) => log.mockRestore())
  }
})

test('credentials and an address of this computer are never used', async () => {
  process.env.ANTHROPIC_API_KEY = 'not-ours'
  process.env.ANTHROPIC_AUTH_TOKEN = 'not-ours-either'
  process.env.ANTHROPIC_BASE_URL = 'https://elsewhere.invalid'
  expect((await connect()).status).toBe(200)
  expect(asked).toEqual([{ path: '/v1/models', key: KEY }])
})

test('an own address works with and without /v1', async () => {
  const own = `http://127.0.0.1:${server.port}`
  expect((await check({ baseUrl: own })).status).toBe(200)
  expect((await check({ baseUrl: `${own}/v1` })).status).toBe(200)
  expect(asked.map((entry) => entry.path)).toEqual(['/v1/models', '/v1/models'])
})

test('Claude is for replies only, and models named by hand keep their abilities', async () => {
  const { body } = await connect({ kind: 'image', models: ['claude-sonnet-5'] })
  expect(body.connection).toMatchObject({ kind: 'chat', models: ['claude-sonnet-5'] })
  expect(await models()).toMatchObject([{ name: 'Claude Sonnet 5', context: 1_000_000 }])
})

test('a refresh brings new models and abilities; one that fails keeps them', async () => {
  answer = () => Response.json(listing(['claude-sonnet-5']))
  await connect()
  answer = refusal(500, 'api_error', 'Internal server error')
  await call('POST', '/models/refresh', { force: true })
  expect((await models()).map((model) => model.name)).toEqual(['Claude Sonnet 5'])
  answer = () => Response.json(listing(['claude-opus-5-6', 'claude-sonnet-5']))
  await call('POST', '/models/refresh', { force: true })
  expect(await models()).toMatchObject([{ name: 'Claude Opus 5.6', context: 1_000_000 }, { name: 'Claude Sonnet 5' }])
}, 15_000)

test('Claude can be chosen, and a key for it makes the app ready for a chat', async () => {
  await connect()
  expect((await models()).every((model) => model.available)).toBe(true)
  expect((await call('GET', '/me')).body.capabilities.ai).toBe(true)
})

test('a gateway may leave abilities out of its list', async () => {
  const [model] = listing(['claude-sonnet-5']).data
  answer = () =>
    Response.json({
      data: [
        { ...model, id: 'a', capabilities: {} },
        { ...model, id: 'b', capabilities: { effort: { supported: true, low: { supported: true } } } },
        { ...model, id: 'c', capabilities: { image_input: { supported: false }, thinking: { supported: true } } },
        { ...model, id: 'd', capabilities: { thinking: { supported: true, types: { adaptive: { supported: true } } }, effort: null } },
      ],
      has_more: false,
    })
  const { status, body } = await connect()
  expect([status, body.connection.models]).toEqual([200, ['a', 'b', 'c', 'd']])
  expect((await models()).map((entry) => [entry.efforts, entry.images])).toEqual([[[], true], [['low'], true], [[], false], [[], true]])
})

test('headers this computer sets for Claude are not sent', async () => {
  process.env.ANTHROPIC_CUSTOM_HEADERS = 'authorization: Bearer not-ours'
  expect((await connect()).status).toBe(200)
  expect(asked).toEqual([{ path: '/v1/models', key: KEY }])
})
