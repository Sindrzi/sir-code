// What happens to a helper that cannot start, and to messages that reach it
// just as its run ends.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { DEFAULT_MODEL } from '../src/shared/config'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import { getSubagent, listSubagents, runSubagentTool, sendToHelper } from '../src/worker/subagents'
import { setAppFetch } from '../src/worker/wake'
import app from '../src/worker/index'
import { memoryD1 } from './d1'

const owner = 'me'
type Said = { role: string; content: unknown }
let real: D1Database
let db: D1Database
/** Runs before a statement that holds these words; it may throw. */
let before: { words: string; act: () => unknown } | null
let prompts: Said[][]
/** The answer to each request: text, or a call of a tool. */
let answer: (nth: number) => unknown
let server: ReturnType<typeof Bun.serve>
let work: Promise<unknown>[]
let ctx: never

beforeEach(async () => {
  real = memoryD1()
  await ensureSchema(real)
  before = null
  prompts = []
  work = []
  const watched = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const first = async () => {
      if (!before || !sql.includes(before.words)) return
      const { act } = before
      before = null
      await act()
    }
    return {
      bind: (...args: unknown[]) => watched(statement.bind(...args), sql),
      all: async () => (await first(), statement.all()),
      first: async () => (await first(), statement.first()),
      run: async () => (await first(), statement.run()),
    } as unknown as D1PreparedStatement
  }
  db = { prepare: (sql: string) => watched(real.prepare(sql), sql), batch: real.batch } as unknown as D1Database
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      if (request.method === 'GET') return new Response('', { status: 500 })
      const { messages } = (await request.json()) as { messages: Said[] }
      prompts.push(messages)
      const said = answer(prompts.length)
      return Response.json({ choices: [{ message: typeof said === 'string' ? { content: said } : said }] })
    },
  })
  await real.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c1', 'me', 'Chat', 'm', 1, 1)`).run()
  setAppFetch(async () => new Response('ok'))
  const env = { OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${server.port}/v1` } as Env
  ctx = { db, env, owner, conversationId: 'c1', depth: 0, maxDepth: 1, model: DEFAULT_MODEL, approvals: 'ask', projectId: null, waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as never
})
afterEach(() => {
  server.stop(true)
  setAppFetch((request, env, context) => app.fetch(request, env, context))
})

const settled = async () => {
  while (work.length) await Promise.all(work.splice(0))
}
const spawn = async () => {
  await runSubagentTool(ctx, 'spawn_subagent', { task: 'Look' })
  return (await real.prepare(`SELECT id FROM subagents`).first<{ id: string }>())!.id
}
const helper = async () => (await listSubagents(real, owner, 'c1'))[0]!
const transcript = async (id: string) => (await getSubagent(real, owner, id))!.messages.map((message) => message.content)
const send = (id: string, message: string, mode: 'queue' | 'steer' = 'queue') => sendToHelper(ctx, id, message, mode)
const call = { content: '', tool_calls: [{ id: 'x', type: 'function', function: { name: 'list_subagents', arguments: '{}' } }] }

test.each([['the settings', 'smart_tool_search, compact_at FROM user_settings'], ['the task', 'INSERT INTO background_tasks']])('a helper that breaks on %s says so and can be started again', async (_, words) => {
  answer = () => 'Found it.'
  const quiet = spyOn(console, 'error').mockImplementation(() => {})
  before = { words, act: () => Promise.reject(new Error('database is locked')) }
  const id = await spawn()
  await settled()
  quiet.mockRestore()
  expect(await helper()).toMatchObject({ status: 'error', error: 'It could not start: database is locked', activity: '' })
  // The chat that started it is told.
  expect((await real.prepare(`SELECT status FROM background_tasks`).all()).results).toEqual([{ status: 'error' }])
  expect((await real.prepare(`SELECT content FROM messages`).all<{ content: string }>()).results[0]!.content).toContain('database is locked')

  await runSubagentTool(ctx, 'resume_subagent', { id })
  await settled()
  expect(await helper()).toMatchObject({ status: 'idle', result: 'Found it.' })
})

test.each([
  ['as it goes idle', `SET status = 'idle'`],
  ['after it is idle', `UPDATE subagent_approvals SET decision = 'deny'`],
])('a message that comes %s is answered once', async (_, words) => {
  answer = (nth) => `answer ${nth}`
  let told = ''
  before = { words, act: async () => (told = await send((await helper()).id, 'one more')) }
  const id = await spawn()
  await settled()
  expect(told).toBe(words.includes('idle') ? 'sent' : 'started')
  expect(await transcript(id)).toEqual(['Look', 'answer 1', 'one more', 'answer 2'])
  expect(prompts).toHaveLength(2)
  expect(prompts[1]!.filter((message) => String(message.content).includes('one more'))).toHaveLength(1)
  expect(prompts[1]!.at(-1)).toMatchObject({ role: 'user', content: 'one more' })
  expect(await helper()).toMatchObject({ status: 'idle', result: 'answer 2', queued: 0 })
})

test('a stop while a message waits for the next round does not save the answer twice', async () => {
  answer = (nth) => `answer ${nth}`
  const words = `SET status = 'idle'`
  before = {
    words,
    act: async () => {
      const { id } = await helper()
      await send(id, 'one more')
      await runSubagentTool(ctx, 'stop_subagent', { id })
    },
  }
  const id = await spawn()
  await settled()
  expect(await transcript(id)).toEqual(['Look', 'answer 1', 'one more'])
  expect((await helper()).status).toBe('stopped')
  // It is not lost: the next run reads it.
  await runSubagentTool(ctx, 'resume_subagent', { id })
  await settled()
  expect(prompts[1]!.map((message) => message.content)).toContain('one more')
  expect((await helper()).status).toBe('idle')
})

test('a helper deleted as it goes idle just ends', async () => {
  answer = () => 'done'
  before = { words: `SET status = 'idle'`, act: async () => runSubagentTool(ctx, 'delete_subagent', { id: (await helper()).id }) }
  await spawn()
  await settled()
  expect(await listSubagents(real, owner, 'c1')).toEqual([])
})

test.each(['steer', 'queue'] as const)('a %s message in the last round is answered by a run of its own, and the answer before it stands once', async (mode) => {
  let id = ''
  answer = (nth) => {
    if (nth < 40) return call
    if (nth === 40) work.push(send(id, 'also this', mode))
    return `answer ${nth}`
  }
  id = await spawn()
  await settled()
  expect(await transcript(id)).toEqual(['Look', 'answer 40', 'also this', 'answer 41'])
  expect(prompts).toHaveLength(41)
  expect(prompts[40]!.slice(-3).map((message) => message.content)).toEqual(['Look', 'answer 40', 'also this'])
  expect(await helper()).toMatchObject({ status: 'idle', result: 'answer 41', queued: 0 })
}, 20_000)

test('rounds that run out on a later message leave the answer before it, once and marked', async () => {
  let id = ''
  answer = (nth) => {
    if (nth > 1) return call
    work.push(send(id, 'also this'))
    return 'first answer'
  }
  id = await spawn()
  await settled()
  expect(await transcript(id)).toEqual(['Look', 'also this', 'first answer'])
  const { result } = await helper()
  expect(result).toContain('ran out of rounds')
  expect(result).toContain('first answer')
}, 20_000)

test('a message to a helper that is gone is not kept', async () => {
  expect(await send('nobody', 'hello')).toBe('gone')
  expect((await real.prepare(`SELECT id FROM subagent_messages`).all()).results).toEqual([])
})

test('a long session shows its newest messages in order and says that there are older ones', async () => {
  await real.prepare(`INSERT INTO subagents (id, owner_sub, conversation_id, title, task, model, status, created_at, updated_at) VALUES ('h1', 'me', 'c1', 'General', 'Look', 'm', 'idle', 1, 1)`).run()
  // Pairs share a time, as rows written together do.
  const add = (nth: number) => real.prepare(`INSERT INTO subagent_messages (id, owner_sub, subagent_id, role, content, created_at) VALUES (?, 'me', 'h1', 'user', ?, ?)`).bind(crypto.randomUUID(), `m${nth}`, Math.floor(nth / 2)).run()
  for (let nth = 0; nth < 500; nth++) await add(nth)
  const whole = (await getSubagent(real, owner, 'h1'))!
  expect([whole.messages.length, whole.older]).toEqual([500, undefined])
  for (let nth = 500; nth < 503; nth++) await add(nth)
  const { messages, older } = (await getSubagent(real, owner, 'h1'))!
  expect(older).toBe(true)
  expect(messages.map((message) => message.content)).toEqual(Array.from({ length: 500 }, (_, at) => `m${at + 3}`))
})

test('a helper whose work grows too long sums it up itself and goes on, with its task word for word', async () => {
  await real.prepare(`INSERT INTO user_settings (owner_sub, compact_at, updated_at) VALUES ('me', 4000, 1)`).run()
  answer = (nth) => {
    if (String(prompts[nth - 1]!.at(-1)!.content).startsWith('# Compact this conversation')) return 'RECAP'
    return nth === 1 ? { ...call, content: `alpha ${'word '.repeat(9_000)}` } : 'Found it.'
  }
  await spawn()
  await settled()
  expect(await helper()).toMatchObject({ status: 'idle', result: 'Found it.' })
  expect(prompts).toHaveLength(3)
  expect(JSON.stringify(prompts[1])).toContain('alpha')
  const last = prompts[2]!
  expect(JSON.stringify(last)).toContain('RECAP')
  expect(last.filter(({ role }) => role === 'user').some(({ content }) => String(content).includes('Look'))).toBe(true)
  expect(JSON.stringify(last).length).toBeLessThan(JSON.stringify(prompts[1]).length - 20_000)
})
