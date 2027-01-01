// Persistent mode over the chat routes: one reply that works for up to a day
// at OpenAI, through lost connections, stops, limits and the end of the app.
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import type { ChatEvent, Conversation, Message } from '../src/shared/types'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import whole from '../src/worker/index'
import type { PersistentRun } from '../src/worker/persistent'
import { revivePersistent, saveRun } from '../src/worker/persistentRuns'
import { replies } from '../src/worker/replyRegistry'
import { runInScope } from '../src/worker/scope'
import { chat } from '../src/worker/routes/chat'
import { conversations } from '../src/worker/routes/conversations'
import { setAppFetch } from '../src/worker/wake'
import { eventsOf, textOf } from './chatFixture'
import { memoryD1 } from './d1'
import { asOpenAI, OPENAI } from './modelFixture'
import { backgroundServer } from './persistentFixture'

// Other files of the same run use the whole app again.
afterAll(() => setAppFetch((request, env, ctx) => whole.fetch(request, env, ctx)))

let server: ReturnType<typeof backgroundServer>
let db: ReturnType<typeof memoryD1>
let env: Env
let app: Hono<AppContext>
let restore: () => void
let work: Promise<unknown>[] = []
const MODEL = 'p:c1/gpt-6.3-astra'
const context = { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext
const settled = async () => {
  while (work.length) await Promise.all(work.splice(0))
}
const call = (method: string, path: string, json: object) => app.request(path, { method, body: JSON.stringify(json), headers: { 'content-type': 'application/json' } }, env, context)
const PLAN = { id: 'call_1', name: 'todo_write', input: { todos: [{ text: 'One', status: 'pending' }] } }

beforeEach(async () => {
  server = backgroundServer()
  restore = asOpenAI(server)
  db = memoryD1()
  await ensureSchema(db)
  await db.prepare(`INSERT INTO ai_connections (id, owner_sub, provider, name, base_url, api_key, models, created_at) VALUES ('c1', 'me', 'openai', 'OpenAI', ?, 'made-up', '["gpt-6.3-astra","gpt-6-luna"]', 1)`).bind(OPENAI).run()
  env = { DB: db, MODELS_CATALOG_URL: `${server.origin}/api.json` } as Env
  app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat).route('/conversations', conversations)
})
afterEach(async () => {
  await settled()
  restore()
  server.close()
})

const ask = (content = 'Solve it', more: object = {}) => call('POST', '/chat', { content, model: MODEL, modelMode: 'persistent', ...more })
async function say(content?: string, more?: object) {
  const events = eventsOf(await (await ask(content, more)).text())
  await settled()
  const message = events.find((event): event is Extract<ChatEvent, { type: 'done' }> => event.type === 'done')?.message as Message
  return { events, message, text: textOf(events), error: events.find((event) => event.type === 'error') as Extract<ChatEvent, { type: 'error' }> | undefined }
}
const shown = (events: ChatEvent[]) => events.filter((event): event is Extract<ChatEvent, { type: 'persistent' }> => event.type === 'persistent')
const DAY = new Date(Date.now() + 24 * 3_600_000).toISOString()

test('the request is the one the guide asks for, and a tool result goes on from the last response', async () => {
  server.steps.push({ text: ['I plan.'], calls: [PLAN], deadline: DAY, usage: { input: 1_000, output: 100 } }, { text: ['All done.'], usage: { input: 1_200, output: 50, cached: 1_000 } })
  const { message, events } = await say(undefined, { effort: 'high' })
  expect(message.content).toBe('All done.')
  const [first, second] = server.asked
  expect(first).toMatchObject({ model: 'gpt-6.3-astra', background: true, stream: true, store: true, reasoning: { experimental: { persistent: { deadline: '24h' } } } })
  expect(first.reasoning.effort).toBeUndefined()
  expect(first.service_tier).toBeUndefined()
  expect(first.tools.at(-1)).toEqual({ type: 'clock' })
  expect(first.previous_response_id).toBeUndefined()
  // Settings and tools are repeated, and only what is new is sent.
  expect([second.previous_response_id, second.reasoning, second.instructions]).toEqual(['resp_1', first.reasoning, first.instructions])
  expect(second.tools.at(-1)).toEqual({ type: 'clock' })
  expect(second.input).toHaveLength(1)
  expect(second.input[0]).toMatchObject({ type: 'function_call_output', call_id: 'call_1' })
  expect(message.cost).toBeCloseTo((1_000 * 8 + 100 * 40 + 200 * 8 + 1_000 * 0.4 + 50 * 40) / 1e6, 9)
  // The person sees until when it may work, and what it used.
  expect(shown(events).at(-1)).toMatchObject({ deadline: Date.parse(DAY), tokens: 2_350, cost: message.cost })
  // Nothing of it stays at OpenAI or in the database.
  expect(server.kept.size).toBe(0)
  expect((await db.prepare(`SELECT 1 FROM persistent_runs`).all()).results).toEqual([])
})

test('a lost connection is taken up where it was, and nothing is asked or shown twice', async () => {
  server.steps.push({ text: ['one ', 'two ', 'three'], drop: 3, deadline: DAY })
  const { text, error, events } = await say()
  expect(error).toBeUndefined()
  expect(text).toBe('one two three')
  expect(server.asked).toHaveLength(1)
  expect(server.log[0]).toBe('GET resp_1?stream=true&starting_after=2')
  expect(shown(events).some(({ lost }) => lost)).toBe(true)
  expect(shown(events).at(-1)!.lost).toBeUndefined()
})

const begun = async () => {
  for (let at = 0; at < 300; at++) {
    const entry = replies.running().find(({ events }) => events.some(({ type }) => type === 'delta'))
    if (entry) return entry
    await Bun.sleep(10)
  }
  throw new Error('No reply started')
}

test('Stop ends the work at OpenAI, and what it used counts', async () => {
  server.steps.push({ text: ['Thinking'], hold: new Promise(() => {}) })
  const reply = ask().then((response) => response.text())
  const entry = await begun()
  await call('POST', '/chat/stop', { conversationId: entry.conversationId })
  await reply
  await settled()
  expect(server.log).toContain('POST resp_1/cancel')
  expect(server.kept.size).toBe(0)
  const row = await db.prepare(`SELECT content, interrupted FROM messages WHERE role = 'assistant'`).first<{ content: string; interrupted: number }>()
  expect(row).toEqual({ content: 'Thinking', interrupted: 1 })
  expect(await db.prepare(`SELECT prompt_tokens AS prompt, completion_tokens AS completion FROM message_usage`).first<object>()).toEqual({ prompt: 70, completion: 7 })
})

test('the highest cost ends it after the tools of the step, with its work kept', async () => {
  server.steps.push({ text: ['First.'], calls: [PLAN], deadline: DAY, usage: { input: 10_000, output: 1_000 } })
  const { error } = await say(undefined, { costLimit: 0.1 })
  expect(error).toMatchObject({ code: 'cost_limit', message: expect.stringContaining('$0.1') })
  expect(server.asked).toHaveLength(1)
  const steps = JSON.parse((await db.prepare(`SELECT steps FROM message_activity`).first<{ steps: string }>())!.steps)
  expect(steps.find((step: any) => step.kind === 'tool').tool.status).toBe('completed')
  const chatRow = await db.prepare(`SELECT model_mode, cost_limit FROM conversations`).first<object>()
  expect(chatRow).toEqual({ model_mode: 'persistent', cost_limit: 0.1 })
})

test('the time may end within a step or while a tool runs', async () => {
  server.steps.push({ text: ['So far.'], end: 'deadline', deadline: DAY })
  const within = await say()
  expect(within.error).toMatchObject({ code: 'time_over', message: expect.stringContaining('continue') })
  expect((await db.prepare(`SELECT content FROM messages WHERE role = 'assistant'`).first<{ content: string }>())!.content).toBe('So far.')
  server.steps.push({ calls: [PLAN], deadline: new Date(Date.now() - 1_000).toISOString() })
  const before = server.asked.length
  const between = await say('Again')
  expect(between.error?.code).toBe('time_over')
  expect(server.asked).toHaveLength(before + 1)
})

test('what the person writes meanwhile waits for the end of the step', async () => {
  let goOn = () => {}
  server.steps.push({ text: ['Working'], calls: [PLAN], hold: new Promise<void>((resolve) => (goOn = resolve)), deadline: DAY })
  const reply = ask().then((response) => response.text())
  const { conversationId, replyId } = await begun()
  await call('POST', '/chat/steer', { conversationId, replyId, content: 'Use blue.' })
  await Bun.sleep(900)
  expect(server.log).toEqual([])
  goOn()
  await reply
  const inputs = server.asked[1]!.input
  expect(inputs.map((item: any) => item.type ?? item.role)).toEqual(['function_call_output', 'user'])
  expect(JSON.stringify(inputs[1])).toContain('Use blue.')
})

test('a key without it gets an ordinary reply, and is told why', async () => {
  server.state.refuse = () => Response.json({ error: { code: 'unsupported', message: 'Persistent reasoning is not enabled for this organization.' } }, { status: 400 })
  const { message, events } = await say()
  expect(message.content).toBe('Plain')
  expect(events.find((event) => event.type === 'note')).toMatchObject({ notice: true, text: 'Persistent mode was refused (Persistent reasoning is not enabled for this organization), so this is an ordinary reply.' })
})

test('only the person turns it on, and only for a model that has it', async () => {
  const wrong = await say('Hi', { model: 'p:c1/gpt-6-luna' })
  expect(wrong.message.content).toBe('Plain')
  expect(server.asked).toEqual([])
  const { conversation } = wrong.events.find((event): event is Extract<ChatEvent, { type: 'start' }> => event.type === 'start')!
  const patch = async (json: object) => (await call('PATCH', `/conversations/${conversation.id}`, json)).json() as Promise<{ conversation: Conversation; message?: string }>
  expect((await patch({ modelMode: 'persistent' })).message).toContain('does not have this')
  expect((await patch({ model: MODEL, modelMode: 'persistent', costLimit: 5 })).conversation).toMatchObject({ modelMode: 'persistent', costLimit: 5 })
  expect((await patch({ modelMode: 'persistent', costLimit: -1 })).message).toContain('above 0')
  // Another model does not go on with it, and neither does this one again.
  expect((await patch({ model: 'p:c1/gpt-6-luna' })).conversation).toMatchObject({ modelMode: '', costLimit: 0 })
  expect((await patch({ model: MODEL })).conversation.modelMode).toBe('')
  // A side question is answered the usual way.
  await say('By the way?', { conversationId: conversation.id, aside: true })
  expect(server.asked).toEqual([])
})

const runOf = (more: Partial<PersistentRun>): PersistentRun => ({ responses: ['resp_0'], open: false, calls: [], deadline: Date.now() + 3_600_000, since: Date.now() - 60_000, spent: 1.5, used: 900, ...more })
/** A chat whose persistent reply the end of the app cut off. */
async function cutOff(run: PersistentRun, steps: object[] = []) {
  await db.batch([
    db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, approvals, model_mode, cost_limit) VALUES ('chat', 'me', 'Work', ?, 1, 1, 'ask', 'persistent', 9)`).bind(MODEL),
    db.prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at) VALUES ('q', 'me', 'chat', 'user', 'Solve it', NULL, 1)`),
    db.prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at, interrupted) VALUES ('old', 'me', 'chat', 'assistant', 'Half', ?, 2, 1)`).bind(MODEL),
    db.prepare(`INSERT INTO message_activity (message_id, owner_sub, steps, duration_ms) VALUES ('old', 'me', ?, 5)`).bind(JSON.stringify(steps)),
  ])
  // Another run of the app wrote it: in its own scope it has another name.
  await runInScope({ id: 'before' }, () => saveRun(db, 'me', { reply: 'old', chat: 'chat', model: MODEL }, run).run())
}
const revive = async () => {
  setAppFetch((request) => app.request(new URL(request.url).pathname.replace('/api', ''), request, env, context) as Promise<Response>)
  await runInScope({ id: 'now' }, async () => {
    await revivePersistent({ env, db, owner: 'me', waitUntil: (promise) => void work.push(promise) })
    for (let at = 0; at < 300 && !(await db.prepare(`SELECT 1 FROM messages WHERE role = 'assistant' AND id != 'old' AND content != ''`).first()); at++) await Bun.sleep(10)
  })
  await settled()
  return (await db.prepare(`SELECT content FROM messages WHERE role = 'assistant' AND id != 'old'`).first<{ content: string }>())?.content
}

test('after a restart the reply takes up the response that worked on meanwhile', async () => {
  server.kept.set('resp_0', { id: 'resp_0', status: 'completed', wake: [], body: {}, events: [
    { type: 'response.created', sequence_number: 0, response: { id: 'resp_0' } },
    { type: 'response.output_text.delta', sequence_number: 1, delta: 'Solved meanwhile.' },
    { type: 'response.completed', sequence_number: 2, response: { id: 'resp_0', usage: { input_tokens: 10, output_tokens: 5 } } },
  ] })
  await cutOff(runOf({ open: true }))
  expect(await revive()).toBe('Solved meanwhile.')
  // Nothing was asked anew.
  expect(server.asked).toEqual([])
  expect(server.kept.size).toBe(0)
})

test('a tool that the end of the app cut off is not run again: the model hears what came of it', async () => {
  server.kept.set('resp_0', { id: 'resp_0', status: 'completed', wake: [], body: {}, events: [] })
  await cutOff(runOf({ calls: [PLAN, { ...PLAN, id: 'call_2' }] }), [{ kind: 'tool', startedAt: 1, ms: 1, tool: { ...PLAN, status: 'done', output: 'Saved the plan.' } }])
  expect(await revive()).toBe('Done.')
  const [{ previous_response_id, input }] = server.asked
  expect(previous_response_id).toBe('resp_0')
  expect(input.slice(0, 2)).toEqual([
    { type: 'function_call_output', call_id: 'call_1', output: 'Saved the plan.' },
    { type: 'function_call_output', call_id: 'call_2', output: expect.stringContaining('Not run') },
  ])
  expect(JSON.stringify(input[2])).toContain('is open again')
})

test('work whose time is over is not taken up, and is cleared at OpenAI', async () => {
  server.kept.set('resp_0', { id: 'resp_0', status: 'completed', wake: [], body: {}, events: [] })
  await cutOff(runOf({ deadline: Date.now() - 1_000 }))
  await runInScope({ id: 'now' }, () => revivePersistent({ env, db, owner: 'me', waitUntil: (promise) => void work.push(promise) }))
  expect(server.kept.size).toBe(0)
  expect((await db.prepare(`SELECT 1 FROM persistent_runs`).all()).results).toEqual([])
  expect((await db.prepare(`SELECT COUNT(*) AS n FROM messages`).first<{ n: number }>())!.n).toBe(2)
})
