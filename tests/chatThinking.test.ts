// A reply over the chat route with a level its model takes, does not have, or refuses.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import type { Schedule } from '../src/shared/schedules'
import type { ActivityStep, Message } from '../src/shared/types'
import { workTrace } from '../src/worker/context'
import { runChatTool } from '../src/worker/chats'
import { ensureSchema, mapConversation } from '../src/worker/db'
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

test('two chats an agent makes with one model keep the level each was given', async () => {
  server = modelServer()
  const ctx = { db, env: { ...server.env, DB: db }, owner: 'me', model: 'glm-5.4', effort: 'low', approvals: 'auto', projectId: null, workdir: null, conversationId: 'c', scheduleId: '' }
  const use = (name: string, input: object) => runChatTool(ctx as never, name, input)
  await use('create_chats', { chats: [{ title: 'One', task: 'Hi', effort: 'high' }, { title: 'Two', task: 'Hi', effort: 'max' }, { title: 'Empty', effort: 'high' }] })
  const kept = async () => Object.fromEntries((await db.prepare(`SELECT * FROM conversations`).all<Record<string, unknown>>()).results.map((row) => [row.title, mapConversation(row).effort]))
  expect(await kept()).toEqual({ One: 'high', Two: 'max', Empty: 'high' })
  const id = async (title: string) => (await db.prepare(`SELECT id FROM conversations WHERE title = ?`).bind(title).first<{ id: string }>())!.id
  // More work in it goes on with its own level, not with that of the chat that asks.
  expect((await use('start_chat', { id: await id('Two'), content: 'More' }))?.launches?.[0]).toMatchObject({ effort: 'max' })
  expect((await use('start_chat', { id: await id('One'), content: 'More', effort: 'low' }))?.launches?.[0]).toMatchObject({ effort: 'low' })
  expect((await use('update_chat', { id: await id('Empty'), effort: 'max' }))?.output).toContain('Max thinking')
  expect((await use('update_chat', { id: await id('Empty'), title: 'Named' }))?.output).toContain('Max thinking')
  expect((await use('update_chat', { id: await id('Two'), effort: 'minimal' }))?.error).toContain('does not accept')
  expect(await kept()).toEqual({ One: 'low', Two: 'max', Named: 'max' })
  // The app hears it with the reply, and the request carries it.
  const events = await say({ conversationId: await id('Two'), model: 'glm-5.4', effort: 'max' })
  expect(events.find((event) => event.type === 'start')).toMatchObject({ conversation: { effort: 'max' } })
  expect(levels()).toEqual(['max'])
})

test('a helper asked for a level its model lacks is refused, and is told what there is', async () => {
  server = modelServer()
  await say({ model: 'glm-5.4' })
  const { id } = (await db.prepare(`SELECT id FROM conversations`).first<{ id: string }>())!
  const spawn = (input: object) => runSubagentTool({ db, env: { ...server.env, DB: db } as Env, owner: 'me', conversationId: id, depth: 0, maxDepth: 2, model: 'glm-5.4', effort: 'low', approvals: 'auto', projectId: null, waitUntil: () => {} }, 'spawn_subagent', { task: 'Look', title: 'T', ...input })
  expect((await spawn({ effort: 'minimal' }))?.error).toContain('It accepts low, high, max')
  expect((await spawn({ effort: 'max' }))?.output).toContain('glm-5.4 with Max thinking')
  expect((await spawn({ effort: 'high' }))?.output).toContain('High thinking')
  const rows = await db.prepare(`SELECT effort FROM subagents ORDER BY rowid`).all<{ effort: string }>()
  expect(rows.results.map((row) => row.effort)).toEqual(['max', 'high'])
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
