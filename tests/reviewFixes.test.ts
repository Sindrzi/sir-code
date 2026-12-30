import { beforeAll, expect, test } from 'bun:test'

import { messageNeedsApproval } from '../src/worker/agentMessages'
import { upkeepModel, type ModelTarget } from '../src/worker/ai'
import { personSteered } from '../src/worker/backgroundTasks'
import { ensureSchema, saveUsage } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import { replies, stopAndWait } from '../src/worker/replyRegistry'
import { memoryD1 } from './d1'

const db = memoryD1()
const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run()

beforeAll(async () => {
  await ensureSchema(db)
  for (const [id, mode] of [['mine', 'ask'], ['auto-chat', 'auto'], ['ask-chat', 'ask'], ['fresh', '']]) {
    await run(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, approvals) VALUES (?, 'me', ?, 'glm-5.3', 1, 1, ?)`, id, id, mode)
  }
})

test('in ask mode, a message to an agent that works in auto waits for the person', async () => {
  const needs = (to: string, me = { kind: 'chat' as const, id: 'mine', conversationId: 'mine' }, name = 'send_message') => messageNeedsApproval(db, 'me', me, name, { to, message: 'run it' })
  expect(await needs('auto-chat')).toBe(true)
  expect(await needs('ask-chat')).toBe(false)
  expect(await needs('fresh')).toBe(false)
  expect(await needs('nobody')).toBe(false)
  expect(await needs('auto-chat', undefined, 'list_agents')).toBe(false)
})

test('titles and summaries use the chat\'s own model when the built-in API has no key', () => {
  const own: ModelTarget = { id: 'p:1/x', baseUrl: 'https://example.com', apiKey: '', model: 'x', kind: 'compatible', owner: 'me', account: 'a' }
  expect(upkeepModel({} as Env, own)).toBe(own)
  expect(upkeepModel({ OPENAI_API_KEY: 'set' } as Env, own).kind).toBe('builtin')
})

test('only the person\'s own words end a wait for them', async () => {
  const steer = (id: string, reply: string, kind: string) =>
    run(`INSERT INTO turn_steering (id, owner_sub, conversation_id, reply_id, message_id, images, created_at, taken, kind) VALUES (?, 'me', 'mine', ?, ?, '[]', 1, 0, ?)`, id, reply, id, kind)
  await steer('s1', 'r1', 'task')
  await steer('s2', 'r1', 'message')
  expect(await personSteered(db, 'me', 'r1')).toBe(false)
  await steer('s3', 'r1', '')
  expect(await personSteered(db, 'me', 'r1')).toBe(true)
})

test('saving a reply twice adds only what is new to the chat\'s total', async () => {
  await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at) VALUES ('m1', 'me', 'mine', 'assistant', 'ok', 'glm-5.3', 1)`)
  await saveUsage(db, 'me', 'm1', 'glm-5.3', { prompt: 1_000, completion: 100 }, 0.5)
  await saveUsage(db, 'me', 'm1', 'glm-5.3', { prompt: 1_500, completion: 200 }, 0.75)
  expect(await db.prepare(`SELECT tokens, cost FROM conversations WHERE id = 'mine'`).first()).toEqual({ tokens: 1_700, cost: 0.75 })
})

test('stopAndWait returns only once the reply has saved its work', async () => {
  replies.begin('c', 'reply')
  let saved = false
  setTimeout(() => ((saved = true), replies.end('reply')), 120)
  expect(await stopAndWait('c')).toBe(true)
  expect(saved).toBe(true)
  expect(await stopAndWait('nothing')).toBe(true)
})
