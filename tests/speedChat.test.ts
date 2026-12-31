// The speed of a reply over the chat routes, with a model that writes at a known speed.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import type { Message } from '../src/shared/types'
import { deleteConversation, duplicateConversation } from '../src/worker/conversationOps'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { chat } from '../src/worker/routes/chat'
import { conversations } from '../src/worker/routes/conversations'
import { getSubagent, runSubagentTool } from '../src/worker/subagents'
import { eventsOf } from './chatFixture'
import { memoryD1 } from './d1'
import { modelServer } from './modelFixture'

let server: ReturnType<typeof modelServer>
let db: ReturnType<typeof memoryD1>
let work: Promise<unknown>[] = []
beforeEach(async () => {
  db = memoryD1()
  work = []
  await ensureSchema(db)
})
afterEach(() => server.close())

/** Writes a piece of 8 characters, 2 tokens, every 25 ms: 80 tokens a second. */
const PIECES = 61
const paced = ({ usage = true, tool = false, pieces = PIECES } = {}) =>
  new Response(
    (async function* () {
      const line = (body: object) => new TextEncoder().encode(`data: ${JSON.stringify(body)}\n\n`)
      const from = performance.now()
      for (let n = 0; n < pieces; n++) {
        await Bun.sleep(Math.max(0, from + n * 25 - performance.now()))
        const delta = !tool ? { content: 'quickly ' } : { tool_calls: [{ index: 0, ...(n ? {} : { id: 'call_1' }), function: n ? { arguments: n === 1 ? '{"todos":[{"content":"One","status":"pending"}]' : n === pieces - 1 ? '}' : '        ' } : { name: 'todo_write' } }] }
        yield line({ choices: [{ delta }] })
      }
      if (usage) yield line({ choices: [], usage: { prompt_tokens: 50, completion_tokens: pieces * 2, prompt_tokens_details: { cached_tokens: 10 } } })
    })() as unknown as ReadableStream,
    { headers: { 'content-type': 'text/event-stream' } },
  )

function open() {
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat)
  app.route('/conversations', conversations)
  const context = { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext
  return (path: string, json?: object) =>
    app.request(path, json ? { method: 'POST', body: JSON.stringify(json), headers: { 'content-type': 'application/json' } } : {}, { ...server.env, DB: db } as Env, context)
}
const say = async () => {
  const response = await open()('/chat', { content: 'Hi', model: 'glm-5.4' })
  const events = eventsOf(await response.text())
  await Promise.all(work.splice(0))
  return events.find((event) => event.type === 'done')!.message
}
const messagesOf = async (conversationId: string) => ((await (await open()(`/conversations/${conversationId}`)).json()) as { messages: Message[] }).messages.filter((message) => message.role === 'assistant')
const near = (value: number | null | undefined, wanted: number, off = 0.12) => {
  expect(value).toBeGreaterThan(wanted * (1 - off))
  expect(value).toBeLessThan(wanted * (1 + off))
}

test('a reply carries its speed, also when read again, copied, and it goes with the chat', async () => {
  let first = true
  server = modelServer({
    answer: ({ body }) => {
      if (!body.tools) return undefined
      const tool = first
      first = false
      return paced({ tool })
    },
  })
  const message = await say()
  near(message.speed?.average, 81)
  near(message.speed?.highest, 80)
  near(message.speed?.writingMs, 3_000)
  expect(message.speed).toMatchObject({ requests: 2, measured: 2, estimated: false })
  expect(message.speed!.pauses.map((pause) => pause.tools)).toEqual([['todo_write']])

  const [read] = await messagesOf(message.conversationId)
  expect(read!.speed).toEqual(message.speed!)
  const copy = await duplicateConversation({} as never, db, 'me', message.conversationId)
  expect((await messagesOf(copy!.id))[0]!.speed).toEqual(message.speed!)

  await deleteConversation({ ...server.env, DB: db } as Env, db, 'me', message.conversationId)
  expect((await db.prepare(`SELECT speed FROM message_usage`).all<{ speed: string }>()).results).toHaveLength(1)
}, 20_000)

test('the request that names the chat is not part of the speed', async () => {
  server = modelServer({ answer: ({ body }) => (body.tools ? paced() : undefined) })
  const message = await say()
  expect(server.sent.length).toBeGreaterThan(1)
  expect(message.speed?.requests).toBe(1)
}, 20_000)

test('a model that does not report its tokens leaves the times', async () => {
  server = modelServer({ answer: ({ body }) => (body.tools ? paced({ usage: false }) : undefined) })
  const message = await say()
  expect(message.usage).toBeUndefined()
  const [read] = await messagesOf(message.conversationId)
  expect(read!.usage).toBeUndefined()
  expect(read!.speed).toMatchObject({ average: null, highest: null, points: [] })
  near(read!.speed!.writingMs, 1_500)
}, 20_000)

test('a stopped reply keeps the times it had', async () => {
  server = modelServer({ answer: ({ body }) => (body.tools ? paced({ pieces: 400 }) : undefined) })
  const request = open()
  const reply = Promise.resolve(request('/chat', { content: 'Hi', model: 'glm-5.4' })).then((response) => response.text())
  let conversationId = ''
  for (let n = 0; n < 200 && !conversationId; n++) {
    await Bun.sleep(20)
    conversationId = (await db.prepare(`SELECT id FROM conversations`).first<{ id: string }>())?.id ?? ''
  }
  await Bun.sleep(700)
  await request('/chat/stop', { conversationId })
  await reply
  const [read] = await messagesOf(conversationId)
  expect(read).toMatchObject({ interrupted: true, speed: { average: null, requests: 1 } })
  expect(read!.speed!.writingMs).toBeGreaterThan(200)
}, 20_000)

test('a reply from before this was measured has none', async () => {
  server = modelServer({ answer: ({ body }) => (body.tools ? paced({ pieces: 2 }) : undefined) })
  const message = await say()
  await db.prepare(`UPDATE message_usage SET speed = ''`).run()
  const [read] = await messagesOf(message.conversationId)
  expect(read!.usage).toBeDefined()
  expect(read!.speed).toBeUndefined()
}, 20_000)

test("a helper's answers show their own speed", async () => {
  server = modelServer({ answer: ({ body }) => (body.tools ? paced() : undefined) })
  const env = { ...server.env, DB: db } as Env
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c', 'me', 'c', 'glm-5.4', 1, 1)`).run()
  const ctx = { db, env, owner: 'me', conversationId: 'c', depth: 0, maxDepth: 1, model: 'glm-5.4', effort: undefined, approvals: 'auto', projectId: null, waitUntil: (promise: Promise<unknown>) => void work.push(promise) }
  await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Say hello' })
  while (work.length) await Promise.all(work.splice(0))
  const helper = await db.prepare(`SELECT id FROM subagents`).first<{ id: string }>()
  const answers = async () => (await getSubagent(db, 'me', helper!.id))!.messages.filter((message) => message.role === 'assistant')
  const [first] = await answers()
  near(first!.speed?.average, 81)
  expect(first).toMatchObject({ model: 'glm-5.4', usage: { prompt: 50, completion: PIECES * 2, cached: 10 }, speed: { requests: 1 } })

  await runSubagentTool(ctx as never, 'resume_subagent', { id: helper!.id, task: 'Again' })
  while (work.length) await Promise.all(work.splice(0))
  const second = (await answers())[1]
  expect(second).toMatchObject({ usage: { completion: PIECES * 2 }, speed: { requests: 1 } })
}, 20_000)
