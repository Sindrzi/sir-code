import { afterAll, beforeEach, expect, test } from 'bun:test'

import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { checkReach, type Reach } from '../src/worker/chatReach'
import { launchChat } from '../src/worker/wake'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const OWNER = 'dev-user'
let db = memoryD1()
let calls: object[] = []
let toolResults: string[] = []
// Each entry is a tool the model calls, then it answers.
const model = Bun.serve({
  port: 0,
  async fetch(request) {
    if (!request.url.endsWith('/chat/completions')) return new Response('', { status: 404 })
    const { messages } = (await request.json()) as { messages: { role: string; content: string }[] }
    toolResults.push(...messages.filter((message) => message.role === 'tool').map((message) => message.content))
    const next = calls.shift()
    return Response.json({ choices: [{ message: next ? { tool_calls: [{ id: 'c1', type: 'function', function: next }] } : { content: 'Done.' } }] })
  },
})
afterAll(() => model.stop(true))

let pending: Promise<unknown>[] = []
const waitUntil = (promise: Promise<unknown>) => void pending.push(promise)
const env = () => ({ DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1`, SIRCODE_FILES_URL: 'http://127.0.0.1:1' }) as unknown as Env
const call = (method: string, path: string, json?: unknown) =>
  app.fetch(
    new Request(`http://sir.test/api${path}`, { method, headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json' }, ...(json ? { body: JSON.stringify(json) } : {}) }),
    env(),
    { waitUntil, passThroughOnException() {} } as unknown as ExecutionContext,
  )
const chat = (id: string, workdir: string | null, approvals = 'ask', projectId: string | null = null) =>
  db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, workdir, approvals, project_id) VALUES (?1, ?2, ?1, 'gpt-5', 1, 1, ?3, ?4, ?5)`).bind(id, OWNER, workdir, approvals, projectId).run()
const project = (id: string, path: string) =>
  db.prepare(`INSERT INTO projects (id, owner_sub, name, path, created_at, updated_at) VALUES (?1, ?2, ?1, ?3, 1, 1)`).bind(id, OWNER, path).run()

beforeEach(async () => {
  await Promise.allSettled(pending)
  pending = []
  calls = []
  toolResults = []
  db = memoryD1()
  await call('GET', '/schedules')
  await project('inner', '/work/app')
  await project('outer', '/home')
  await chat('me', '/work', 'auto')
  await chat('same', '/work', 'auto')
  await chat('sub', '/work/app')
  await chat('viaProject', null, 'ask', 'inner')
  await chat('outerProject', null, 'ask', 'outer')
  await chat('other', '/else')
  await chat('whole', null)
  await chat('unset', '/work', '')
})

const me = (more: Partial<Reach> = {}): Reach => ({ conversationId: 'me', folder: '/work', approvals: 'auto', chatOnly: false, unattended: false, ...more })
const look = async (from: Reach, name: string, input: object) => {
  const found = await checkReach(db, OWNER, from, name, input)
  return found === null ? 'free' : 'refusal' in found ? 'refused' : 'asks'
}

test('work for a chat that reaches further asks, within the same reach nothing changes', async () => {
  for (const [name, key, text] of [['start_chat', 'id', 'content'], ['send_message', 'to', 'message']]) {
    for (const [target, expected] of Object.entries({ same: 'free', sub: 'free', viaProject: 'free', unset: 'free', outerProject: 'asks', other: 'asks', whole: 'asks' })) {
      expect({ name, target, found: await look(me(), name, { [key]: target, [text]: 'Go' }) }).toEqual({ name, target, found: expected })
    }
    // The whole computer reaches every folder, but not a wider mode.
    expect(await look(me({ folder: null }), name, { [key]: 'whole' })).toBe('free')
    expect(await look(me({ folder: null, approvals: 'ask' }), name, { [key]: 'same' })).toBe('asks')
    expect(await look(me({ approvals: 'ask' }), name, { [key]: 'sub' })).toBe('free')
    // Nobody is there to ask.
    expect(await look(me({ unattended: true }), name, { [key]: 'whole' })).toBe('refused')
    expect(await look(me({ unattended: true }), name, { [key]: 'sub' })).toBe('free')
    expect(await look(me(), name, { [key]: 'nobody' })).toBe('free')
  }
  expect(await checkReach(db, OWNER, me(), 'start_chat', { id: ' whole ', content: 'Delete it' })).toEqual({ detail: '“whole” asks before each change\nWorks on the whole computer\nDelete it' })
})

test('moving a chat to a wider folder asks, also this chat itself; other changes do not', async () => {
  expect(await look(me(), 'update_chat', { id: 'sub', projectId: 'outer' })).toBe('free') // its own folder still wins
  expect(await look(me(), 'update_chat', { id: 'viaProject', projectId: 'outer' })).toBe('asks')
  for (const projectId of [null, '', 'none']) expect(await look(me(), 'update_chat', { id: 'viaProject', projectId })).toBe('asks')
  expect(await look(me(), 'update_chat', { id: 'outerProject', projectId: 'inner' })).toBe('free')
  expect(await look(me({ conversationId: 'viaProject', folder: '/work/app' }), 'update_chat', { id: 'viaProject', projectId: null })).toBe('asks')
  expect(await look(me({ unattended: true }), 'update_chat', { id: 'viaProject', projectId: null })).toBe('refused')
  expect(await look(me(), 'update_chat', { id: 'whole', title: 'x', pinned: true })).toBe('free')
  expect(await look(me(), 'duplicate_chat', { id: 'whole' })).toBe('free')
})

const moves = { name: 'update_chat', arguments: JSON.stringify({ id: 'viaProject', projectId: null }) }
const projectOf = async (id: string) => (await db.prepare(`SELECT project_id FROM conversations WHERE id = ?`).bind(id).first<{ project_id: string | null }>())!.project_id

test('a real reply in Auto waits for the person', async () => {
  calls = [moves]
  const response = await call('POST', '/chat', { conversationId: 'me', content: 'Move it', approvals: 'auto' })
  const text = response.text()
  await Bun.sleep(300)
  expect(await projectOf('viaProject')).toBe('inner')
  await call('POST', '/approvals/c1', { decision: 'deny' })
  expect(await text).toContain('Works on the whole computer')
  expect(await projectOf('viaProject')).toBe('inner')
})

test('a real scheduled run is refused', async () => {
  calls = [moves]
  await db.prepare(`UPDATE conversations SET schedule_id = 's1' WHERE id = 'me'`).bind().run()
  expect(await launchChat({ env: env(), db, owner: OWNER, waitUntil }, { conversationId: 'me', content: 'Go', model: 'gpt-5', approvals: 'auto', schedule: 's1' })).toBe('ok')
  for (let n = 0; n < 100 && !toolResults.length; n++) await Bun.sleep(20)
  expect(toolResults[0]).toContain('reach further than this chat')
  expect(await projectOf('viaProject')).toBe('inner')
})
