// A reply over the chat route with a level its model takes, does not have, or refuses.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import type { Schedule } from '../src/shared/schedules'
import type { ActivityStep, Message } from '../src/shared/types'
import { workTrace } from '../src/worker/context'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { chat } from '../src/worker/routes/chat'
import { createSchedule, draftSchedule, loadSchedule, updateSchedule } from '../src/worker/schedules'
import { getSubagent, runSubagentTool } from '../src/worker/subagents'
import { eventsOf, textOf } from './chatFixture'
import { memoryD1 } from './d1'
import { modelServer, sse } from './modelFixture'

let server: ReturnType<typeof modelServer>
let db: ReturnType<typeof memoryD1>
const refuses = (sent: { body: Record<string, any> }) => (sent.body.reasoning_effort || sent.body.thinking ? Response.json({ error: { message: 'no such level' } }, { status: 400 }) : undefined)

beforeEach(async () => {
  db = memoryD1()
  await ensureSchema(db)
})
afterEach(() => server.close())

async function say(input: object) {
  const work: Promise<unknown>[] = []
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat)
  const context = { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext
  const response = await app.request('/chat', { method: 'POST', body: JSON.stringify({ content: 'Hi', ...input }), headers: { 'content-type': 'application/json' } }, { ...server.env, DB: db } as Env, context)
  expect(response.status).toBe(200)
  const events = eventsOf(await response.text())
  await Promise.all(work.splice(0))
  return events
}
const levels = () => server.sent.filter((sent) => sent.body.tools).map((sent) => sent.body.reasoning_effort)

test('the level of the chat reaches the model', async () => {
  server = modelServer()
  expect(textOf(await say({ model: 'glm-5.4', effort: 'max' }))).toBe('Hello')
  expect(levels()).toEqual(['max'])
})

test('a level the chosen model does not have is its default, not an error', async () => {
  server = modelServer()
  expect(textOf(await say({ model: 'glm-5.4', effort: 'none' }))).toBe('Hello')
  expect(levels()).toEqual([undefined])
  const row = await db.prepare(`SELECT effort FROM conversations`).first<{ effort: string }>()
  expect(row?.effort).toBe('')
})

test('a refused level: the reply goes on, and one line in the chat says so', async () => {
  server = modelServer({ answer: refuses })
  const events = await say({ model: 'glm-5.4', effort: 'high' })
  expect(textOf(events)).toBe('Hello')
  const notes = events.filter((event) => event.type === 'note')
  expect(notes).toHaveLength(1)
  expect(notes[0]).toMatchObject({ text: 'GLM-5.4 refused the thinking level High, so this reply uses its default.', at: 0, notice: true })
  const kept = await db.prepare(`SELECT * FROM message_activity`).first<Record<string, unknown>>()
  expect(JSON.stringify(kept)).toContain('refused the thinking level High')
  // For the person: the model never wrote it, so later replies do not read it as its own words.
  const activity = JSON.parse(String(kept?.steps)) as ActivityStep[]
  expect(activity[0]).toMatchObject({ kind: 'note', notice: true })
  expect(workTrace({ activity } as Message)).toBe('')
})

test('/think: both passes use the level, and a refusal is said once', async () => {
  server = modelServer()
  await say({ model: 'glm-5.4', effort: 'high', think: true })
  expect(server.sent.filter((sent) => sent.body.reasoning_effort === 'high')).toHaveLength(2)
  server.close()
  server = modelServer({ answer: refuses })
  const events = await say({ model: 'glm-5.4', effort: 'high', think: true })
  expect(events.filter((event) => event.type === 'note' && event.text.includes('refused'))).toHaveLength(1)
  expect(server.sent.filter((sent) => sent.body.reasoning_effort)).toHaveLength(1)
})

test('the old word off is still understood', async () => {
  server = modelServer()
  await say({ model: 'gpt-6-luna', effort: 'off' })
  expect(levels()).toEqual(['none'])
})

test('a model that kept thinking with Off: one line in the chat, above an untouched answer', async () => {
  let asked = 0
  server = modelServer({
    answer: () =>
      sse(
        { choices: [{ delta: { reasoning_content: 'Hm.' } }] },
        { choices: [{ delta: { content: asked++ ? 'Hello' : 'Looking.', ...(asked === 1 ? { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_models', arguments: '{}' } }] } : {}) } }] },
      ),
  })
  const events = await say({ model: 'longcat-2.5', effort: 'none', approvals: 'auto' })
  const notices = events.filter((event) => event.type === 'note' && event.notice)
  expect(notices).toEqual([expect.objectContaining({ text: expect.stringContaining('LongCat-2.5 kept thinking although Off was chosen') })])
  const saved = await db.prepare(`SELECT content FROM messages WHERE role = 'assistant'`).first<{ content: string }>()
  expect(saved?.content).toBe('Hello')
  expect(server.sent.filter((sent) => sent.body.tools).map((sent) => sent.body.thinking)).toEqual([{ type: 'disabled' }, undefined])
})

test('a helper whose level was refused says so in its session, and its model never reads that line', async () => {
  server = modelServer({ answer: refuses })
  await say({ model: 'gpt-6-luna' })
  const { id } = (await db.prepare(`SELECT id FROM conversations`).first<{ id: string }>())!
  const work: Promise<unknown>[] = []
  const env = { ...server.env, DB: db } as Env
  const use = (name: string, input: object) =>
    runSubagentTool({ db, env, owner: 'me', conversationId: id, depth: 0, maxDepth: 2, model: 'gpt-6-luna', approvals: 'auto', projectId: null, waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as never, name, input)
  const settle = async () => {
    while (work.length) await Promise.all(work.splice(0))
  }
  await use('spawn_subagent', { task: 'Look', title: 'T', model: 'glm-5.4', effort: 'high' })
  await settle()
  const helper = (await db.prepare(`SELECT id FROM subagents`).first<{ id: string }>())!.id
  const { messages, subagent } = (await getSubagent(db, 'me', helper))!
  expect(subagent.status).toBe('idle')
  expect(messages.map((message) => [message.role, message.content, message.note])).toEqual([
    ['user', 'Look', undefined],
    ['assistant', '', 'GLM-5.4 refused the thinking level High, so this reply uses its default.'],
    ['assistant', 'Hello', undefined],
  ])
  server.sent.splice(0)
  await use('send_subagent_message', { id: helper, message: 'More' })
  await settle()
  expect(server.sent.length).toBeGreaterThan(0)
  expect(JSON.stringify(server.sent.map((sent) => sent.body.messages))).not.toContain('refused the thinking level')
  expect(server.sent.at(-1)!.body.messages.some((message: { role: string; content: unknown }) => message.role === 'assistant' && !message.content)).toBe(false)
})

test('a helper gets the level only when its own model takes it', async () => {
  server = modelServer()
  await say({ model: 'gpt-6-luna' })
  const { id } = (await db.prepare(`SELECT id FROM conversations`).first<{ id: string }>())!
  const spawn = async (input: object) => {
    const env = { ...server.env, DB: db } as Env
    const out = await runSubagentTool({ db, env, owner: 'me', conversationId: id, depth: 0, maxDepth: 2, model: 'gpt-6-luna', effort: 'none', approvals: 'auto', projectId: null, waitUntil: () => {} }, 'spawn_subagent', { task: 'Look', title: 'T', ...input })
    expect(out?.error).toBeUndefined()
    return (await db.prepare(`SELECT effort FROM subagents ORDER BY rowid DESC LIMIT 1`).first<{ effort: string }>())?.effort
  }
  expect(await spawn({})).toBe('none')
  expect(await spawn({ model: 'glm-5.4' })).toBe('')
  expect(await spawn({ model: 'glm-5.4', effort: 'high' })).toBe('high')
  expect(await spawn({ model: 'longcat-2.5', effort: 'off' })).toBe('none')
})

test('a scheduled task keeps a level its model takes', async () => {
  server = modelServer()
  const env = { ...server.env, DB: db } as Env
  const task = { prompt: 'Report', cron: '0 8 * * *', timezone: 'UTC', model: 'glm-5.4' }
  expect(await draftSchedule(env, db, 'me', { ...task, effort: 'none' }, null)).toContain('Low, High, Max')
  const draft = await draftSchedule(env, db, 'me', { ...task, effort: 'high' }, null)
  if (typeof draft === 'string') throw new Error(draft)
  const saved = (await createSchedule(db, 'me', draft)) as Schedule
  expect(saved.effort).toBe('high')
  // Another model without the level goes back to its own.
  const moved = await draftSchedule(env, db, 'me', { model: 'hy4-flash' }, saved)
  if (typeof moved === 'string') throw new Error(moved)
  expect(moved.fields.effort).toBe('high')
  const plain = await draftSchedule(env, db, 'me', { model: 'mimo-v2.6-pro' }, saved)
  if (typeof plain === 'string') throw new Error(plain)
  await updateSchedule(db, 'me', saved.id, plain)
  expect((await loadSchedule(db, 'me', saved.id))?.effort).toBe('')
})
