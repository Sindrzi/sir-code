// How a finished task reaches whoever started it, against a real database.
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'

import type { TaskNoticeMeta } from '../src/shared/taskNotice'
import { deliverMessage } from '../src/worker/agentMessages'
import { claimSteer, deliverToChat, finishTask, personSteered, settleTasks, startTask, waitFor, wakeForLeftovers, type TaskRuntime } from '../src/worker/backgroundTasks'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { replies } from '../src/worker/replyRegistry'
import { getSubagent } from '../src/worker/subagents'
import { isInternal, setAppFetch } from '../src/worker/wake'
import { memoryD1 } from './d1'

const owner = 'me'
let db: D1Database
let runtime: TaskRuntime
/** The notices the app was asked to answer, and what it says to each. */
let woken: string[]
let answer: (request: Request) => Response

beforeEach(async () => {
  db = memoryD1()
  await ensureSchema(db)
  woken = []
  answer = () => new Response('ok')
  setAppFetch(async (request) => {
    expect(isInternal(request.headers)).toBe(true)
    woken.push(((await request.clone().json()) as { notice: string }).notice)
    return answer(request)
  })
  runtime = { env: {} as Env, db, owner, waitUntil: () => {} }
  await run(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c1', 'me', 'Chat', 'm', 1, 1)`)
})
afterEach(() => {
  for (const reply of replies.running()) replies.end(reply.replyId)
})

// Test files share one process, so a later one would start its replies here.
afterAll(() => setAppFetch((request, env, ctx) => app.fetch(request, env, ctx)))

const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run()
const rows = async <T>(sql: string) => (await db.prepare(sql).all<T>()).results
const notices = async () =>
  (await rows<{ id: string; content: string; kind: string; meta: string; created_at: number }>(`SELECT * FROM messages ORDER BY created_at, rowid`)).map((row) => ({
    ...row,
    meta: JSON.parse(row.meta) as TaskNoticeMeta,
  }))
const start = (over: { conversationId?: string; subagentId?: string } = {}) =>
  startTask({ db, owner, conversationId: 'c1', subagentId: null, replyId: null, ...over }, { kind: 'command', title: 'npm test', refId: 'cmd-1' })
const helper = (status: string) =>
  run(`INSERT INTO subagents (id, owner_sub, conversation_id, title, task, model, status, created_at, updated_at) VALUES ('h1', 'me', 'c1', 'General', 'Look', 'm', ?, 1, 1)`, status)

test('an idle chat gets the notice and is woken for it, once', async () => {
  const task = await start()
  await finishTask(runtime, task.id, { status: 'error', output: 'boom', exitCode: 1 })
  await finishTask(runtime, task.id, { status: 'done', output: 'again' })
  const [notice, ...more] = await notices()
  expect(more).toEqual([])
  expect(notice).toMatchObject({ kind: 'task', meta: { taskId: task.id, status: 'failed', exitCode: 1, title: 'npm test' } })
  expect(notice!.meta.undelivered).toBeUndefined()
  expect(notice!.content).toContain('boom')
  expect(woken).toEqual([notice!.id])
})

test('a notice nobody could be woken for says why', async () => {
  for (const [status, why] of [[429, 'limit'], [500, 'error']] as const) {
    answer = () => new Response('', { status })
    await finishTask(runtime, (await start()).id, { status: 'done', output: '' })
    expect((await notices()).at(-1)!.meta.undelivered).toBe(why)
  }
})

test('a running reply takes the notice at its next step instead', async () => {
  replies.begin('c1', 'r1')
  await finishTask(runtime, (await start()).id, { status: 'done', output: 'ok' })
  expect(woken).toEqual([])
  const [steer] = await rows<{ id: string; reply_id: string; message_id: string; kind: string }>(`SELECT * FROM turn_steering`)
  expect(steer).toMatchObject({ reply_id: 'r1', kind: 'task', message_id: (await notices())[0]!.id })
  // It is not the person's answer to a question the reply asked.
  expect(await personSteered(db, owner, 'r1')).toBe(false)
  expect(await claimSteer(db, owner, steer!.id)).toBe(true)
  expect(await claimSteer(db, owner, steer!.id)).toBe(false)
})

test('a reply that starts first gets the notice the wake was for', async () => {
  answer = () => {
    replies.begin('c1', 'r2')
    return new Response('', { status: 409 })
  }
  await finishTask(runtime, (await start()).id, { status: 'done', output: '' })
  expect(woken).toHaveLength(1)
  expect(await rows(`SELECT reply_id, taken FROM turn_steering`)).toEqual([{ reply_id: 'r2', taken: 0 }])
  expect((await notices())[0]!.meta.undelivered).toBeUndefined()
})

test('notices a reply ended without reading wake the chat once and stand after its answer', async () => {
  const reply = replies.begin('c1', 'r1')
  await finishTask(runtime, (await start()).id, { status: 'done', output: 'one' })
  await finishTask(runtime, (await start()).id, { status: 'done', output: 'two' })
  await run(`UPDATE messages SET created_at = 5`)
  replies.end(reply.replyId)
  await wakeForLeftovers(runtime, 'c1', 'r1', true)
  const saved = await notices()
  expect(saved.map((notice) => notice.content.split('\n').at(-1))).toEqual(['one', 'two'])
  expect(saved[0]!.created_at).toBeGreaterThan(5)
  expect(saved[1]!.created_at).toBeGreaterThan(saved[0]!.created_at)
  expect(woken).toEqual([saved[1]!.id])
  await wakeForLeftovers(runtime, 'c1', 'r1', true)
  expect(woken).toHaveLength(1)
})

test('a goal’s row, which may be stale, wakes the chat for no other notice; of two goals the newer one does', async () => {
  const late = async (reply: string, ...kinds: ('task' | 'goal')[]) => {
    replies.begin('c1', reply)
    for (const kind of kinds) await deliverToChat(runtime, 'c1', { kind, content: `${reply} ${kind}`, meta: {} as never })
    replies.end(reply)
    woken = []
    await wakeForLeftovers(runtime, 'c1', reply, true)
    return Promise.all(woken.map(async (id) => (await rows<{ content: string }>(`SELECT content FROM messages WHERE id = '${id}'`))[0]!.content))
  }
  expect(await late('r1', 'task', 'goal')).toEqual(['r1 task'])
  expect(await late('r2', 'goal', 'task', 'goal')).toEqual(['r2 task'])
  await late('r3', 'goal', 'goal')
  const goals = await rows<{ id: string }>(`SELECT id FROM messages WHERE content = 'r3 goal' ORDER BY rowid`)
  expect(woken).toEqual([goals[1]!.id])
})

test('a stopped reply leaves its notices for the next one', async () => {
  replies.begin('c1', 'r1')
  await finishTask(runtime, (await start()).id, { status: 'done', output: '' })
  replies.end('r1')
  await wakeForLeftovers(runtime, 'c1', 'r1', false)
  expect(woken).toEqual([])
  expect(await notices()).toHaveLength(1)
  expect(await rows(`SELECT taken FROM turn_steering`)).toEqual([{ taken: 1 }])
})

test('whoever waits for a task, or stopped it, is not told again', async () => {
  const waited = await start()
  const release = waitFor(waited.id)
  await finishTask(runtime, waited.id, { status: 'done', output: 'ok' })
  release(true)
  await finishTask(runtime, (await start()).id, { status: 'stopped', output: '' }, false)
  expect(await notices()).toEqual([])
  expect(await rows(`SELECT status FROM background_tasks ORDER BY rowid`)).toEqual([{ status: 'done' }, { status: 'stopped' }])
})

test('a deleted chat gets nothing', async () => {
  const task = await start({ conversationId: 'gone' })
  await finishTask(runtime, task.id, { status: 'done', output: '' })
  expect(await notices()).toEqual([])
  expect(woken).toEqual([])
})

test('a helper reads its notice in its own session, as a notice', async () => {
  await helper('running')
  await finishTask(runtime, (await start({ subagentId: 'h1' })).id, { status: 'done', output: 'ok', exitCode: 0 })
  expect(await notices()).toEqual([])
  expect(woken).toEqual([])
  expect(await rows(`SELECT mode FROM subagent_queue`)).toEqual([{ mode: 'steer' }])
  const session = (await getSubagent(db, owner, 'h1'))!
  expect(session.messages).toHaveLength(1)
  expect(session.messages[0]).toMatchObject({ role: 'user', kind: 'task', meta: { status: 'completed', title: 'npm test', exitCode: 0 } })
})

test('a message to a helper names its sender; an older row is still a notice', async () => {
  await helper('running')
  const chat = { id: 'c1', kind: 'chat' as const, title: 'Chat', state: 'working' as const, conversationId: 'c1', parentId: null }
  expect(await deliverMessage(runtime, chat, { ...chat, id: 'h1', kind: 'subagent', title: 'General' }, 'Hello')).toBeNull()
  await run(`INSERT INTO subagent_messages (id, owner_sub, subagent_id, role, content, created_at) VALUES ('old', 'me', 'h1', 'user', '# Background task finished' || char(10) || 'task id: t', 1)`)
  await run(`INSERT INTO subagent_messages (id, owner_sub, subagent_id, role, content, created_at) VALUES ('task', 'me', 'h1', 'user', 'Look', 0)`)
  const { messages } = (await getSubagent(db, owner, 'h1'))!
  expect(messages.map(({ kind, meta }) => ({ kind, meta }))).toEqual([
    { kind: undefined, meta: undefined },
    { kind: 'task', meta: undefined },
    { kind: 'message', meta: { from: { kind: 'chat', id: 'c1', title: 'Chat' } } },
  ])
})

test('work lost to a restart is told, without setting the chat to work', async () => {
  const task = await start()
  await run(`UPDATE background_tasks SET boot = 'earlier', kind = 'tool'`)
  await settleTasks(runtime)
  expect((await notices())[0]).toMatchObject({ kind: 'task', meta: { taskId: task.id, status: 'stopped' } })
  expect(woken).toEqual([])
})
