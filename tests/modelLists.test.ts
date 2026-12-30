// The models the app offers and how the lists stay new, over the real routes
// with stand-in providers.
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { Hono } from 'hono'

import type { ModelInfo } from '../src/shared/types'
import { complete, resolveModel } from '../src/worker/ai'
import { runChatTool } from '../src/worker/chats'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { account } from '../src/worker/routes/account'
import { providers } from '../src/worker/routes/providers'
import { memoryD1 } from './d1'
import { modelServer } from './modelFixture'

type Server = ReturnType<typeof modelServer>
let server: Server
let db: ReturnType<typeof memoryD1>
let listed: unknown[]
let up: boolean
let answerThere: (() => Response) | undefined

beforeEach(async () => {
  up = true
  answerThere = undefined
  listed = [{ id: 'gpt-6-luna' }, { id: 'gpt-6.3-astra' }, { id: 'gpt-image-2' }, { id: 'text-embedding-3-small' }, { id: 'my-own-tune' }]
  db = memoryD1()
  await ensureSchema(db)
})
afterEach(() => {
  setSystemTime()
  server.close()
})

/** The built-in list and a provider at one stand-in: the provider's has no types. */
function app(options: Parameters<typeof modelServer>[0] = {}) {
  server = modelServer(options)
  const provider = Bun.serve({ port: 0, fetch: (request) => (request.method === 'POST' && answerThere ? answerThere() : up ? Response.json({ data: listed }) : new Response('no', { status: 500 })) })
  const hono = new Hono<AppContext>()
  const env = { ...server.env, DB: db } as Env
  hono.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  hono.route('/', account)
  hono.route('/providers', providers)
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await hono.request(path, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }, env)
    return { status: response.status, body: (await response.json()) as any }
  }
  return {
    env,
    call,
    models: async () => (await call('GET', '/models')).body.items as ModelInfo[],
    connect: async (more: object = {}) => (await call('POST', '/providers', { provider: 'openai', apiKey: 'stand-in', baseUrl: `http://127.0.0.1:${provider.port}/v1`, ...more })).body.connection.id as string,
    stop: () => provider.stop(true),
  }
}
const find = (models: ModelInfo[], end: string) => models.find((model) => model.id.endsWith(end))!

test('the picker gets every model for conversation with its facts', async () => {
  setSystemTime(new Date('2026-12-23T12:00:00Z'))
  const { models } = app()
  const items = await models()
  expect(items).toHaveLength(33)
  // The app's own come first.
  expect(items[0].id).toBe('deepseek-v4.1-flash')
  expect(find(items, 'glm-5.4')).toMatchObject({ name: 'GLM-5.4', available: true, efforts: ['low', 'high', 'max'], alwaysThinks: true })
  expect(find(items, 'kimi-k3.1-pro')).toMatchObject({ defaultEffort: 'max' })
  expect(find(items, 'gpt-6-luna').efforts[0]).toBe('none')
  expect(find(items, 'gpt-6-luna').alwaysThinks).toBeUndefined()
  expect(find(items, 'iceman-contributor-free')).toMatchObject({ free: true, efforts: [] })
  expect(find(items, 'glm-5.4').free).toBeUndefined()
  expect(items.some((model) => model.isNew)).toBe(true)
  expect(items.every((model) => model.isNew)).toBe(false)
})

test('a connection by key is known from models.dev, and only its chat models are there', async () => {
  const { models, connect, stop } = app()
  await connect()
  const mine = (await models()).filter((model) => model.id.startsWith('p:'))
  expect(mine.map((model) => model.id.split('/').at(-1)).sort()).toEqual(['gpt-6-luna', 'gpt-6.3-astra', 'my-own-tune'])
  expect(find(mine, 'gpt-6-luna')).toMatchObject({ name: 'GPT-6 Luna', provider: 'OpenAI', efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] })
  expect(find(mine, 'gpt-6.3-astra')).toMatchObject({ alwaysThinks: true })
  expect(find(mine, 'my-own-tune')).toMatchObject({ name: 'my-own-tune', efforts: [] })
  stop()
})

test('a list is asked for again once a day: new models appear, gone ones leave', async () => {
  const { models, connect, call, stop } = app()
  await connect()
  listed = [{ id: 'gpt-6-luna' }, { id: 'gpt-7' }]
  const ids = async () => (await models()).filter((model) => model.id.startsWith('p:')).map((model) => model.id.split('/').at(-1)).sort()
  expect((await call('POST', '/models/refresh', {})).body).toEqual({ changed: false })
  expect(await ids()).toContain('my-own-tune')
  setSystemTime(Date.now() + 25 * 60 * 60_000)
  expect((await call('POST', '/models/refresh', {})).body).toEqual({ changed: true })
  expect(await ids()).toEqual(['gpt-6-luna', 'gpt-7'])
  stop()
})

test('Refresh asks at once; a provider that is away or answers nothing keeps its list', async () => {
  const { models, connect, call, stop } = app()
  await connect()
  const count = async () => (await models()).filter((model) => model.id.startsWith('p:')).length
  up = false
  expect((await call('POST', '/models/refresh', { force: true })).body).toEqual({ changed: false })
  expect(await count()).toBe(3)
  up = true
  listed = []
  await call('POST', '/models/refresh', { force: true })
  expect(await count()).toBe(3)
  listed = [{ id: 'gpt-7' }]
  expect((await call('POST', '/models/refresh', { force: true })).body).toEqual({ changed: true })
  expect(await count()).toBe(1)
  // The built-in list was asked for again too.
  expect(server.lists.models).toBeGreaterThan(1)
  stop()
})

test('models picked by hand stay as picked', async () => {
  const { models, connect, call, stop } = app()
  await connect({ models: ['gpt-6-luna'] })
  await call('POST', '/models/refresh', { force: true })
  expect((await models()).filter((model) => model.id.startsWith('p:'))).toHaveLength(1)
  stop()
})

test('list_models gives the agent the same facts, short, and finds by a word', async () => {
  const { env, connect, stop } = app()
  listed = Array.from({ length: 300 }, (_, at) => ({ id: `lab/model-${at}` }))
  await connect({ provider: 'openrouter' })
  const ctx = { db, env, owner: 'me', model: 'deepseek-v4.1-flash', approvals: 'auto', projectId: null, workdir: null, conversationId: 'c', scheduleId: '' }
  const list = async (input: object) => (await runChatTool(ctx as never, 'list_models', input))?.output ?? ''
  const all = await list({})
  expect(all).toContain('333')
  expect(all.split('\n').length).toBeLessThan(120)
  expect(all).toContain('query')
  const glm = await list({ query: 'glm-5.4' })
  expect(glm).toMatch(/glm-5\.4 .*low, high, max.*always thinks/)
  expect(await list({ query: 'luna' })).toMatch(/gpt-6-luna .*none, low/)
  expect(await list({ query: 'model-299' })).toContain('lab/model-299')
  expect(await list({ query: 'nothing-like-it' })).toContain('No model')
  stop()
})

test('a chat an agent makes takes any served model, and only a level it has', async () => {
  const { env, stop } = app()
  const ctx = { db, env, owner: 'me', model: 'gpt-6-luna', effort: 'none', approvals: 'auto', projectId: null, workdir: null, conversationId: 'c', scheduleId: '' }
  const make = (chat: object) => runChatTool(ctx as never, 'create_chats', { chats: [{ task: 'Hi', ...chat }] })
  expect((await make({ model: 'hy4' }))?.launches?.[0]).toMatchObject({ model: 'hy4', effort: 'none' })
  // The chat's own Off is dropped where there is none, an asked one is refused.
  expect((await make({ model: 'glm-5.4' }))?.launches?.[0]?.effort).toBeUndefined()
  expect((await make({ model: 'glm-5.4', effort: 'off' }))?.error).toContain('low, high, max')
  expect((await make({ model: 'glm-5.4', effort: 'high' }))?.launches?.[0]?.effort).toBe('high')
  expect((await make({ model: 'longcat-2.5', effort: 'off' }))?.launches?.[0]?.effort).toBe('none')
  expect((await make({ model: 'mimo-v2.6-pro', effort: 'high' }))?.error).toContain('mimo-v2.6-pro')
  stop()
})

test('an API that answers something else than a list says so in plain words', async () => {
  const { connect, call, stop } = app()
  await connect()
  for (const answer of ['null', '{"data":null}', '{"data":{}}', '7', '<html>', '[null]']) {
    const odd = Bun.serve({ port: 0, fetch: () => new Response(answer) })
    for (const kind of ['chat', 'image']) {
      const { status, body } = await call('POST', '/providers', { provider: 'custom', kind, apiKey: 'stand-in', baseUrl: `http://127.0.0.1:${odd.port}/v1` })
      if (kind === 'chat') expect([answer, status, body.error]).toEqual([answer, 400, 'That API listed no chat models.'])
    }
    odd.stop(true)
  }
  stop()
})

test('every built-in model in the picker can be used, whatever its id looks like', async () => {
  const odd = ['maker/model-1', 'model:free', 'model@2']
  const { env, models, stop } = app({ list: () => Response.json({ data: odd.map((id) => ({ id })) }) })
  expect((await models()).map((model) => model.id).filter((id) => odd.includes(id))).toEqual(odd)
  for (const id of odd) expect((await resolveModel(env, 'me', id))?.model).toBe(id)
  expect(await resolveModel(env, 'me', 'maker/other')).toBeNull()
  stop()
})

test('a model without a working Off has none in the picker, until its own list is read anew', async () => {
  const thinks = () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Hm', content: 'Hello' } }] })}\n\n`)
  let builtinAnswer: (() => Response) | undefined
  const { env, models, connect, call, stop } = app({ answer: () => builtinAnswer?.() })
  const id = await connect()
  const luna = `p:${id}/gpt-6-luna`
  const stops = async () => (await models()).find((model) => model.id === luna)?.efforts
  expect(await stops()).toContain('none')
  const target = (await resolveModel(env, 'me', luna))!
  answerThere = thinks
  for await (const _ of complete(env, { model: target, messages: [{ role: 'user', content: 'Hi' }], effort: 'none' }));
  expect(await stops()).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  // A built-in one the same.
  const longcat = async () => (await models()).find((model) => model.id === 'longcat-2.5')?.efforts
  expect(await longcat()).toEqual(['none'])
  builtinAnswer = thinks
  for await (const _ of complete(env, { model: (await resolveModel(env, 'me', 'longcat-2.5'))!, messages: [{ role: 'user', content: 'Hi' }], effort: 'none' }));
  expect(await longcat()).toEqual([])
  await call('POST', '/models/refresh', { force: true })
  expect(await stops()).toContain('none')
  stop()
})
