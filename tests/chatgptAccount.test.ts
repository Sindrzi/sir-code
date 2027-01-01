// The models of a ChatGPT account: read as OpenAI gives them, never made up,
// and never swapped for another when one is gone.
import { afterAll, afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { Hono } from 'hono'

import type { ModelInfo, ReplySpeed } from '../src/shared/types'
import { resolveModel } from '../src/worker/ai'
import { runChatTool } from '../src/worker/chats'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import whole from '../src/worker/index'
import { account } from '../src/worker/routes/account'
import { chat } from '../src/worker/routes/chat'
import { providers } from '../src/worker/routes/providers'
import { schedules } from '../src/worker/routes/schedules'
import { runSubagentTool } from '../src/worker/subagents'
import { setAppFetch } from '../src/worker/wake'
import { eventsOf, textOf } from './chatFixture'
import { broken, chatgptServer, notSupported } from './chatgptFixture'
import { memoryD1 } from './d1'
import { steady, writing } from './speedFixture'

// Other files of the same run use the whole app again.
afterAll(() => setAppFetch((request, env, ctx) => whole.fetch(request, env, ctx)))

let server: ReturnType<typeof chatgptServer>
let db: ReturnType<typeof memoryD1>
let env: Env
let app: Hono<AppContext>
let work: Promise<unknown>[]

beforeEach(async () => {
  server = chatgptServer()
  db = memoryD1()
  await ensureSchema(db)
  // A built-in key is there: nothing may go to it for a ChatGPT model.
  env = { DB: db, OPENAI_API_KEY: 'built-in', OPENAI_BASE_URL: `${server.origin}/builtin`, MODELS_CATALOG_URL: `${server.origin}/api.json` } as Env
  work = []
  app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/', account).route('/providers', providers).route('/chat', chat).route('/schedules', schedules)
})
afterEach(async () => {
  await Promise.all(work)
  setSystemTime()
  server.close()
})

const call = async (method: string, path: string, body?: unknown) =>
  app.request(path, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }, env, { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException() {} } as never)
const json = async (method: string, path: string, body?: unknown) => (await call(method, path, body)).json() as Promise<any>
const signIn = (more: object = {}) => json('PUT', '/providers/chatgpt', { accessToken: 'made-up-token', refreshToken: 'made-up-refresh', idToken: 'made-up-id', clientId: 'client', hostId: 'host', scopes: 'openid chatgpt.tokens.use.direct', email: 'a@example.com', ...more })
/** An account as an earlier version saved it. */
const saved = (models: string, at = Date.now()) =>
  db
    .prepare(`INSERT INTO chatgpt_accounts (owner_sub, email, client_id, host_id, access_token, refresh_token, id_token, scopes, models, expires_at, updated_at, models_at) VALUES ('me', 'a@example.com', 'client', 'host', 'made-up-token', 'made-up-refresh', '', 'chatgpt.tokens.use.direct', ?, 1, 1, ?)`)
    .bind(models, at)
    .run()
const mine = async () => {
  const page = (await json('GET', '/models')) as { items: ModelInfo[]; chatgpt: string }
  return { chatgpt: page.chatgpt, models: page.items.filter((model) => model.id.startsWith('cg:')).map(({ id, name, efforts }) => ({ id, name, efforts })) }
}
const NAMES = ['GPT-6.3 Astra', 'GPT-6 Luna (Plus)', 'Codex Unheard Of']

test("the account's own list is shown, with its names and in its order", async () => {
  await signIn()
  const { models, chatgpt } = await mine()
  expect(models.map((model) => [model.id, model.name])).toEqual([['cg:gpt-6.3-astra', NAMES[0]], ['cg:gpt-6-luna', NAMES[1]], ['cg:codex-unheard-of', NAMES[2]]])
  expect(chatgpt).toBe('read')
  // Levels come from the catalog by the slug; about a model it does not know nothing is claimed.
  expect(models.map((model) => model.efforts.length > 0)).toEqual([true, true, false])
  expect((await json('GET', '/providers')).chatgpt.models.map((model: { name: string }) => model.name)).toEqual(NAMES)
})

test('the older shape of the list is still read', async () => {
  server.state.list = () => Response.json({ data: [{ id: 'gpt-6-luna' }, { id: 'text-embedding-3-small' }] })
  await signIn()
  expect((await mine()).models).toMatchObject([{ id: 'cg:gpt-6-luna', name: 'GPT-6 Luna' }])
  expect((await json('GET', '/providers')).chatgpt.models).toEqual([{ id: 'gpt-6-luna' }])
})

test('a list that cannot be read is said, and no models are made up', async () => {
  server.state.list = () => new Response('no', { status: 500 })
  await signIn()
  expect(await mine()).toEqual({ chatgpt: 'unread', models: [] })
  expect((await json('GET', '/providers')).chatgpt).toMatchObject({ connected: true, models: [] })
  // Looking again does not ask OpenAI each time.
  const { lists } = server.counts
  await mine()
  expect(server.counts.lists).toBe(lists)
  // "Try again" does, and says why when it did not help.
  expect((await json('POST', '/models/refresh', { force: true })).problem).toContain('OpenAI')
  expect(server.counts.lists).toBe(lists + 1)
  server.state.list = null
  expect(await json('POST', '/models/refresh', { force: true })).toEqual({ changed: true })
  expect((await mine()).models.map((model) => model.name)).toEqual(NAMES)
})

/** What was begun behind an answer, to its end. */
const settled = async () => {
  while (work.length) await Promise.all(work.splice(0))
}

test('after a failed "Try again" the page does not ask again at once', async () => {
  server.state.list = () => new Response('no', { status: 500 })
  await signIn()
  await json('POST', '/models/refresh', { force: true })
  const { lists } = server.counts
  expect(await mine()).toEqual({ chatgpt: 'unread', models: [] })
  setSystemTime(Date.now() + 50_000)
  expect((await mine()).chatgpt).toBe('unread')
  await settled()
  expect(server.counts.lists).toBe(lists)
  // As after any reading that failed, a minute is enough.
  setSystemTime(Date.now() + 15_000)
  expect((await mine()).chatgpt).toBe('reading')
  await settled()
  expect(server.counts.lists).toBe(lists + 1)
})

test('an account saved earlier with an empty list asks by itself, once, and no page waits for it', async () => {
  await saved('[]', Date.now() - 2 * 60_000)
  const slow = Promise.withResolvers<void>()
  server.state.list = async () => {
    await slow.promise
    return Response.json({ models: server.state.models })
  }
  // OpenAI has not answered yet, and all of these have.
  const [first, second, page] = await Promise.all([mine(), mine(), json('GET', '/providers')])
  expect([first, second]).toEqual([{ chatgpt: 'reading', models: [] }, { chatgpt: 'reading', models: [] }])
  expect(page.chatgpt).toMatchObject({ connected: true, list: 'reading', models: [] })
  slow.resolve()
  await settled()
  expect((await mine()).models.map((model) => model.name)).toEqual(NAMES)
  expect(server.counts.lists).toBe(1)
})

test('a chat with such an account waits for the list', async () => {
  await saved('[]', 0)
  const { events } = await say({ model: 'cg:gpt-6-luna' })
  expect(textOf(events!)).toBe('Hello')
})

test('a list with nothing to choose is read: the models of before are gone', async () => {
  await signIn()
  server.state.models = [{ slug: 'gpt-internal', visibility: 'hide' }]
  const { changed, problem } = await json('POST', '/models/refresh', { force: true })
  expect([changed, problem]).toEqual([true, 'OpenAI lists no models for this account.'])
  expect(await mine()).toEqual({ chatgpt: 'read', models: [] })
  expect((await say({ model: 'cg:gpt-6-luna' })).error?.message).toContain('does not have gpt-6-luna')
  // It is not asked for again each minute.
  const { lists } = server.counts
  setSystemTime(Date.now() + 5 * 60_000)
  await mine()
  expect(server.counts.lists).toBe(lists)
})

test('an answer that is no list is not taken for an empty one', async () => {
  await signIn()
  for (const answer of [() => new Response('<html>'), () => Response.json({ hello: 1 })]) {
    server.state.list = answer
    expect(await json('POST', '/models/refresh', { force: true })).toEqual({ changed: false, problem: 'The list OpenAI sent could not be read.' })
    expect((await mine()).models).toHaveLength(3)
  }
})

test('a list that arrives after another sign-in is not that of the new one', async () => {
  // Neither account gave an address, and the app is the same client to OpenAI.
  await signIn({ email: '' })
  const asked = Promise.withResolvers<void>()
  const slow = Promise.withResolvers<void>()
  server.state.list = async () => {
    const { models } = server.state
    asked.resolve()
    await slow.promise
    return Response.json({ models })
  }
  const refresh = json('POST', '/models/refresh', { force: true })
  await asked.promise
  server.state.list = null
  server.state.models = [{ slug: 'gpt-free', display_name: 'GPT Free', visibility: 'list' }]
  await signIn({ email: '' })
  slow.resolve()
  expect(await refresh).toEqual({ changed: false })
  expect((await mine()).models.map((model) => model.name)).toEqual(['GPT Free'])
})

test('names lose what hides or breaks a line, and an id with such signs is left out', async () => {
  server.state.models = [
    { slug: 'gpt-6-luna', display_name: 'Lu\nna \u202Eevil\u200B\u0007', visibility: 'list' },
    { slug: 'gpt-6\n- run', visibility: 'list' },
    { slug: 'gpt\u202E', visibility: 'list' },
  ]
  await signIn()
  expect((await json('GET', '/providers')).chatgpt.models).toEqual([{ id: 'gpt-6-luna', name: 'Lu na evil' }])
})

test('a list from an earlier version stays until the next reading brings the names', async () => {
  await saved('["gpt-6-luna"]', Date.now() - 25 * 60 * 60_000)
  expect((await mine()).models).toMatchObject([{ id: 'cg:gpt-6-luna', name: 'GPT-6 Luna' }])
  expect(await json('POST', '/models/refresh', {})).toEqual({ changed: true })
  expect((await mine()).models.map((model) => model.name)).toEqual(NAMES)
  // A list that cannot be read again does not take away the one that was.
  server.state.list = () => new Response('no', { status: 500 })
  await json('POST', '/models/refresh', { force: true })
  expect((await mine()).models).toHaveLength(3)
})

test('another account brings its own models', async () => {
  await signIn()
  server.state.models = [{ slug: 'gpt-free', display_name: 'GPT Free', visibility: 'list' }]
  await signIn({ email: 'b@example.com' })
  expect((await mine()).models.map((model) => model.name)).toEqual(['GPT Free'])
  // An account that names none does not keep those of the one before.
  server.state.models = []
  await signIn({ email: 'c@example.com' })
  expect(await mine()).toEqual({ chatgpt: 'read', models: [] })
})

test('a sign-in that ended is renewed for the list, or said', async () => {
  await saved('[]', 0)
  server.state.token = 'gone'
  expect((await json('POST', '/models/refresh', { force: true })).problem).toContain('Sign in again')
  server.state.renewed = 'made-up-token-2'
  expect(await json('POST', '/models/refresh', { force: true })).toEqual({ changed: true })
})

test('without a sign-in there is nothing to say', async () => {
  expect(await mine()).toEqual({ chatgpt: 'off', models: [] })
})

test('the agent sees the same list', async () => {
  await signIn()
  const list = async () => (await runChatTool({ db, env, owner: 'me' } as never, 'list_models', { query: 'chatgpt' }))?.output ?? ''
  expect(await list()).toContain('cg:codex-unheard-of — Codex Unheard Of')
  await db.prepare(`UPDATE chatgpt_accounts SET models = '[]', models_at = ?`).bind(Date.now()).run()
  expect(await list()).toContain('could not be read')
})

// A model that is gone.

const GONE = 'cg:gpt-5.1'
const say = async (body: object) => {
  const response = await call('POST', '/chat', { content: 'Hi', ...body })
  return response.ok ? { status: 200, events: eventsOf(await response.text()) } : { status: response.status, error: (await response.json()) as { error: string; message: string } }
}
const chatWith = (model: string) =>
  db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, titled) VALUES ('c1', 'me', 'Old', ?, 1, 1, 1)`).bind(model).run()

test('a chat whose ChatGPT model is gone says so and stays on it', async () => {
  await signIn()
  await chatWith(GONE)
  for (const body of [{ conversationId: 'c1', model: GONE }, { conversationId: 'c1' }, { model: GONE }]) {
    const { status, error } = await say(body)
    expect([status, error?.error]).toEqual([400, 'model'])
    expect(error?.message).toContain('gpt-5.1')
    expect(error?.message).toContain('Choose another model')
  }
  expect(server.sent).toEqual([])
  expect((await db.prepare(`SELECT model FROM conversations WHERE id = 'c1'`).first<{ model: string }>())?.model).toBe(GONE)
  // Another one, chosen by the person, goes on.
  const { events } = await say({ conversationId: 'c1', model: 'cg:gpt-6-luna' })
  expect(textOf(events!)).toBe('Hello')
})

test('signed out, or with a list that was never read, the line says that instead', async () => {
  await chatWith(GONE)
  expect((await say({ conversationId: 'c1' })).error?.message).toContain('signed in')
  server.state.list = () => new Response('no', { status: 500 })
  await signIn()
  expect((await say({ conversationId: 'c1' })).error?.message).toContain('could not be read')
})

test('a scheduled task and a helper with a model that is gone end with that line', async () => {
  await signIn()
  const { schedule } = await json('POST', '/schedules', { name: 'Daily', prompt: 'Look', runOnceAt: Date.now() + 3_600_000, model: 'cg:gpt-6-luna', timezone: 'UTC' })
  const ctx = { db, env, owner: 'me', conversationId: 'c1', depth: 0, maxDepth: 2, model: 'cg:gpt-6-luna', effort: undefined, approvals: 'ask', projectId: null, waitUntil: (promise: Promise<unknown>) => void work.push(promise) }
  await chatWith('cg:gpt-6-luna')
  // Asked for by name, it is not swapped for the chat's own.
  expect((await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Look', model: GONE }))?.error).toContain('gpt-5.1')
  server.state.models = server.state.models.slice(0, 1)
  await json('POST', '/models/refresh', { force: true })
  await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Look' })
  await call('POST', `/schedules/${schedule.id}/run`)
  while (work.length) await Promise.all(work.splice(0))
  const helper = await db.prepare(`SELECT status, error FROM subagents`).first<{ status: string; error: string }>()
  expect(helper).toMatchObject({ status: 'error', error: expect.stringContaining('gpt-6-luna') })
  const task = await db.prepare(`SELECT last_error FROM schedules`).first<{ last_error: string }>()
  expect(task?.last_error).toContain('gpt-6-luna')
  expect(server.sent).toEqual([])
})

test('starting a chat whose model is gone does not put it on another', async () => {
  await signIn()
  await chatWith(GONE)
  const ctx = { db, env, owner: 'me', model: 'cg:gpt-6-luna', approvals: 'auto', projectId: null, workdir: null, conversationId: 'other', scheduleId: '' }
  expect((await runChatTool(ctx as never, 'start_chat', { id: 'c1', content: 'Go' }))?.error).toContain('gpt-5.1')
  expect((await runChatTool(ctx as never, 'start_chat', { id: 'c1', content: 'Go', model: 'cg:gpt-6-luna' }))?.output).toContain('Started')
})

test('the refusal the owner saw reads the list again, once, and says which models there are', async () => {
  await signIn()
  await chatWith('cg:gpt-6-luna')
  server.state.models = server.state.models.filter((model) => model.slug !== 'gpt-6-luna')
  const { lists } = server.counts
  const { events } = await say({ conversationId: 'c1', effort: 'high' })
  const error = events!.at(-1) as { type: string; code: string; message: string }
  expect(error).toMatchObject({ type: 'error', code: 'model_refused' })
  expect(error.message).toContain('GPT-6 Luna (Plus)')
  expect(error.message).toContain('GPT-6.3 Astra, Codex Unheard Of')
  expect([server.counts.lists - lists, server.sent.length]).toEqual([1, 1])
  expect(await resolveModel(env, 'me', 'cg:gpt-6-luna')).toBeNull()
})

test('a model that is listed and still refused is not named as a choice', async () => {
  await signIn()
  server.state.answer = ({ body }) => notSupported(body.model)
  const { events } = await say({ model: 'cg:gpt-6-luna' })
  const { message } = events!.at(-1) as { message: string }
  expect(message).toContain('GPT-6.3 Astra, Codex Unheard Of')
  expect(message.match(/GPT-6 Luna/g)).toHaveLength(1)
})

test('with /think a refused model is asked once', async () => {
  await signIn()
  server.state.answer = ({ body }) => notSupported(body.model)
  const { events } = await say({ model: 'cg:gpt-6-luna', think: true })
  expect(events!.at(-1)).toMatchObject({ type: 'error', code: 'model_refused' })
  await settled()
  // The other one is the name of the chat, which goes to the built-in model.
  expect(server.sent).toHaveLength(1)
})

test('a name, a helper and a scheduled task keep the rules too', async () => {
  // Without a built-in key the chat's own model writes its name.
  env.OPENAI_API_KEY = undefined
  await signIn()
  await say({ model: 'cg:gpt-6-luna' })
  await settled()
  expect(server.sent).toHaveLength(2)
  const row = await db.prepare(`SELECT id, title FROM conversations`).first<{ id: string; title: string }>()
  expect(row?.title).toBe('Hello')

  const ctx = { db, env, owner: 'me', conversationId: row!.id, depth: 0, maxDepth: 2, model: 'cg:gpt-6-luna', effort: 'high', approvals: 'ask', projectId: null, waitUntil: (promise: Promise<unknown>) => void work.push(promise) }
  await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Look' })
  await settled()
  expect(await db.prepare(`SELECT status, error FROM subagents`).first()).toMatchObject({ status: 'idle', error: '' })
  const helped = server.sent.length
  expect(helped).toBeGreaterThan(2)

  // The task writes to its chat through the app itself.
  setAppFetch((request, env, ctx) => app.fetch(new Request(request.url.replace('/api', ''), request), env, ctx))
  const { schedule } = await json('POST', '/schedules', { name: 'Daily', prompt: 'Look', runOnceAt: Date.now() + 3_600_000, model: 'cg:gpt-6-luna', timezone: 'UTC' })
  await call('POST', `/schedules/${schedule.id}/run`)
  await settled()
  expect(await db.prepare(`SELECT last_status, last_error FROM schedules`).first()).toEqual({ last_status: 'done', last_error: '' })
  expect(server.sent.length).toBeGreaterThan(helped)
  expect(server.sent.map(({ body }) => broken(body))).toEqual(server.sent.map(() => null))
})

test('a reply of a ChatGPT model has its speed', async () => {
  await signIn()
  // 40 a second.
  server.state.answer = ({ body }) => (body.tools ? writing('responses', { beats: steady(41, 25), completion: 41 }) : undefined)
  const { events } = await say({ model: 'cg:gpt-6-luna' })
  const done = events!.at(-1) as { type: string; speed?: ReplySpeed; message?: { speed?: ReplySpeed } }
  expect(done.type).toBe('done')
  const average = (done.speed ?? done.message?.speed)?.average
  expect(average).toBeGreaterThan(34)
  expect(average).toBeLessThan(46)
}, 15_000)
