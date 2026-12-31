// Claude in the app: a whole reply over the chat routes, and every other place
// that asks a model. A stand-in plays recorded streams through the real SDK.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import type { ChatEvent, Message } from '../src/shared/types'
import { resolveModel } from '../src/worker/ai'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { afterReply, getGoal, setGoal } from '../src/worker/goals'
import { chat } from '../src/worker/routes/chat'
import { conversations } from '../src/worker/routes/conversations'
import { providers } from '../src/worker/routes/providers'
import { runSubagentTool } from '../src/worker/subagents'
import { writeSummary } from '../src/worker/compact'
import { eventsOf, textOf } from './chatFixture'
import { answer, claudeServer, CLAUDE_KEY, refused, type Part } from './claudeFixture'
import { memoryD1 } from './d1'

let server: ReturnType<typeof claudeServer>
let db: ReturnType<typeof memoryD1>
let env: Env
let app: Hono<AppContext>
let connection = ''
let work: Promise<unknown>[] = []
const context = { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext
const settled = async () => {
  while (work.length) await Promise.all(work.splice(0))
}
const post = (path: string, json: object) => app.request(path, { method: 'POST', body: JSON.stringify(json), headers: { 'content-type': 'application/json' } }, env, context)
const id = (model = 'claude-opus-5-6') => `p:${connection}/${model}`

beforeEach(async () => {
  server = claudeServer()
  server.aside = () => answer([{ text: ['A title'] }])
  db = memoryD1()
  await ensureSchema(db)
  env = { DB: db } as Env
  app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat).route('/conversations', conversations).route('/providers', providers)
  connection = ((await (await post('/providers', { provider: 'anthropic', apiKey: CLAUDE_KEY })).json()) as any).connection.id
})
afterEach(async () => {
  await settled()
  server.close()
})

async function say(content = 'Hi', more: object = {}) {
  const events = eventsOf(await (await post('/chat', { content, model: id(), ...more })).text())
  await settled()
  const message = events.find((event): event is Extract<ChatEvent, { type: 'done' }> => event.type === 'done')?.message as Message
  return { events, message, text: textOf(events), error: events.find((event) => event.type === 'error') as Extract<ChatEvent, { type: 'error' }> | undefined }
}
const plan = (input = '{"todos":[{"text":"One","status":"pending"}]}'): Part => ({ tool: 'todo_write', id: 'toolu_1', input: [input] })
const blocks = (at: number) => server.asked[at]!.body.messages.flatMap((message: any) => message.content)

test('a reply with a tool: the thoughts go back within it, and not into the next one', async () => {
  server.answers = [
    () => answer([{ thinking: ['A plan first.'], signature: 'one' }, { text: ['I plan.'] }, plan()], { stop: 'tool_use', usage: { input_tokens: 50, cache_creation_input_tokens: 5_000, output_tokens: 30 } }),
    () => answer([{ thinking: ['Good.'], signature: 'two' }, { text: ['All ', 'done.'] }], { usage: { input_tokens: 60, cache_read_input_tokens: 5_000, output_tokens: 10 } }),
    () => answer([{ text: ['Sure.'] }], { usage: { input_tokens: 70, cache_read_input_tokens: 4_800, output_tokens: 5 } }),
  ]
  const { message, events } = await say()
  expect(message.content).toBe('All done.')
  expect(events.filter((event) => event.type === 'reasoning').map((event) => event.text)).toEqual(['A plan first.', 'Good.'])
  expect(message.usage).toEqual({ prompt: 10_110, completion: 40, cached: 5_000, cacheWrite: 5_000 })
  // 110 fresh, 5,000 written at 1.25 times, 5,000 read, and 40 written.
  expect(message.cost).toBeCloseTo((110 * 4 + 5_000 * 5 + 5_000 * 0.2 + 40 * 20) / 1e6, 8)
  const second = server.asked[1]!.body.messages
  expect(second.at(-2)).toEqual({ role: 'assistant', content: [{ type: 'thinking', thinking: 'A plan first.', signature: 'one' }, { type: 'text', text: 'I plan.' }, { type: 'tool_use', id: 'toolu_1', name: 'todo_write', input: { todos: [{ text: 'One', status: 'pending' }] } }] })
  expect(second.at(-1).content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1' })
  expect(second.at(-1).content.at(-1).cache_control).toEqual({ type: 'ephemeral' })
  // The fixed part is the same in every request, or nothing could be read from the cache.
  const next = await say('Thanks', { conversationId: message.conversationId })
  expect(next.message.usage?.cached).toBe(4_800)
  expect(server.asked.map(({ body }) => JSON.stringify([body.system[0], body.tools]))).toEqual(Array(3).fill(JSON.stringify([server.asked[0]!.body.system[0], server.asked[0]!.body.tools])))
  expect(server.asked[0]!.body.system[0].cache_control).toEqual({ type: 'ephemeral' })
  expect(blocks(2).some((block: any) => /thinking/.test(block.type))).toBe(false)
  // At most four places may be marked.
  for (const { body } of server.asked) expect(JSON.stringify(body).split('cache_control').length - 1).toBeLessThanOrEqual(4)
})

test('two rounds that only together pass 100,000 tokens cost the lower price', async () => {
  server.answers = [
    () => answer([plan()], { stop: 'tool_use', usage: { input_tokens: 60_000, output_tokens: 100 } }),
    () => answer([{ text: ['Done.'] }], { usage: { input_tokens: 1_000, cache_read_input_tokens: 60_000, output_tokens: 100 } }),
  ]
  const { message } = await say('Hi', { model: id('claude-haiku-5-5') })
  expect(message.usage).toMatchObject({ prompt: 121_000, cached: 60_000 })
  const { cached } = (await resolveModel(env, 'me', id('claude-haiku-5-5')))!.known!.cost
  expect(message.cost).toBeCloseTo((61_000 * 0.1 + 60_000 * cached + 200 * 0.5) / 1e6, 8)
})

test('a call whose input cannot be used is shown, does not run, and goes back as an error', async () => {
  server.answers = [() => answer([plan('{"todos": "one')], { stop: 'tool_use' }), () => answer([{ text: ['Sorry.'] }])]
  const { message, events } = await say()
  expect(message.content).toBe('Sorry.')
  expect(events.filter((event) => event.type === 'tool').map((event) => event.tool.status)).toEqual(['error'])
  expect(events.some((event) => event.type === 'todos')).toBe(false)
  expect(blocks(1).at(-1)).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Error: The input was not valid JSON.\n{"INVALID_JSON":"{\\"todos\\": \\"one"}' })
})

test('a tool called before it was opened is checked first', async () => {
  server.answers = [() => answer([{ tool: 'delete_file', id: 'toolu_1', input: ['{"path":7}'] }], { stop: 'tool_use' }), () => answer([{ text: ['Sorry.'] }])]
  const { events } = await say()
  expect(server.asked[0]!.body.tools.some((tool: any) => tool.name === 'delete_file')).toBe(false)
  expect(events.filter((event) => event.type === 'tool').map((event) => event.tool.status)).toEqual(['error'])
  expect(events.some((event) => event.type === 'approval')).toBe(false)
  expect(blocks(1).at(-1).is_error).toBe(true)
})

test('a /think draft that is declined or meets a full context is not paid for twice', async () => {
  for (const [stop, code] of [['refusal', 'declined'], ['model_context_window_exceeded', 'context_full']] as const) {
    // The draft has no tools either, and the chat's name may be asked for before it or after it.
    server.aside = ({ body }) => (JSON.stringify(body.system).includes('You name conversations') ? answer([{ text: ['A title'] }]) : answer([{ text: ['A draft'] }], { stop }))
    server.answers = [() => answer([{ text: ['Again.'] }])]
    const [before, beside] = [server.asked.length, server.beside.length]
    const { error } = await say('Hi', { think: true, internal: true })
    expect(error).toMatchObject({ code })
    expect(server.asked.slice(before)).toEqual([])
    expect(server.beside.slice(beside).filter(({ body }) => !JSON.stringify(body.system).includes('You name conversations'))).toHaveLength(1)
  }
})

test('a new try that fills the context takes the place of the old answer', async () => {
  server.answers = [() => answer([{ text: ['Old.'] }]), () => answer([{ text: ['New, as far as'] }], { stop: 'model_context_window_exceeded' })]
  const { message } = await say()
  const { error } = await say(undefined, { conversationId: message.conversationId, regenerate: true })
  expect(error).toMatchObject({ code: 'context_full', kept: true })
  expect((await db.prepare(`SELECT content FROM messages WHERE role = 'assistant'`).all<{ content: string }>()).results).toEqual([{ content: 'New, as far as' }])
})

test('a refusal takes back what was half said, and names itself', async () => {
  server.answers = [() => answer([{ text: ['First you'] }], { stop: 'refusal', details: { type: 'refusal', category: 'bio', explanation: null } })]
  const { events, error } = await say()
  expect(events.filter((event) => event.type === 'withdraw')).toEqual([{ type: 'withdraw', text: 'First you' }])
  expect(error).toMatchObject({ code: 'declined' })
  expect(error!.message).toContain('declined this request')
  expect((await db.prepare(`SELECT content FROM messages WHERE role = 'assistant'`).all<{ content: string }>()).results.map((row) => row.content).join('')).toBe('')
  expect(server.asked).toHaveLength(1)
})

test('an answer cut at its length stays', async () => {
  server.answers = [() => answer([{ text: ['Half of it'] }], { stop: 'max_tokens' })]
  const { error } = await say()
  expect(error).toMatchObject({ code: 'cut_off' })
  expect((await db.prepare(`SELECT content FROM messages WHERE role = 'assistant'`).first<{ content: string }>())!.content).toBe('Half of it')
})

test('a side question and a name', async () => {
  server.answers = [() => answer([{ text: ['Hello.'] }]), () => answer([{ text: ['Aside.'] }])]
  const { message } = await say('Help me with my garden')
  expect((await say('By the way?', { conversationId: message.conversationId, aside: true })).message.content).toBe('Aside.')
  expect((await db.prepare(`SELECT title FROM conversations`).first<{ title: string }>())!.title).toBe('A title')
  for (const { body } of [...server.asked, ...server.beside]) expect(body).not.toHaveProperty('tool_choice')
  // A name is read from no cache, and the end of a side question by no later request.
  expect(server.beside).toHaveLength(1)
  expect(JSON.stringify(server.beside[0]!.body)).not.toContain('cache_control')
  expect(server.asked.map(({ body }) => [body.system[0], body.messages.at(-1).content.at(-1)].map((block) => 'cache_control' in block))).toEqual([[true, true], [true, false]])
})

test('compacting works, and says why when it does not', async () => {
  server.answers = Array.from({ length: 6 }, () => () => answer([{ text: ['Hello there.'] }]))
  let conversationId: string | undefined
  for (let n = 0; n < 6; n++) conversationId = (await say(`Message ${n}`, { conversationId })).message.conversationId
  const compact = async () => {
    const response = await post(`/conversations/${conversationId}/context`, { action: 'compact' })
    return { status: response.status, body: (await response.json()) as any }
  }
  // It is asked as the chat is, with the tools of its last request.
  server.answers = [() => refused(402, 'billing_error', 'Low', { headers: { 'x-should-retry': 'false' } })]
  expect(await compact()).toEqual({ status: 502, body: { error: 'summary', message: 'The chat was not compacted. The Anthropic account of this key has no credit left. Add some in the Claude Console, or choose another model.' } })
  server.answers = [() => answer([{ text: ['They said hello.'] }])]
  expect((await compact()).status).toBe(200)
  expect((await db.prepare(`SELECT summary FROM conversations WHERE id = ?`).bind(conversationId).first<{ summary: string }>())!.summary).toStartWith('They said hello.')
})

test('a summary that is cut at its length is used as it is', async () => {
  const target = (await resolveModel(env, 'me', id()))!
  server.aside = () => answer([{ text: ['## Known\nHalf'] }], { stop: 'max_tokens' })
  expect(await writeSummary(env, { model: target, messages: [{ role: 'user', content: 'Hi' }], session: 's', room: 0, longest: 4_000 })).toBe('## Known\nHalf')
})

test('a goal is judged by Claude, and a failed check says why', async () => {
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c1', 'me', 'Chat', ?, 1, 1)`).bind(id()).run()
  const runtime = { env, db, owner: 'me', waitUntil: context.waitUntil } as Parameters<typeof afterReply>[0]
  await setGoal(db, 'me', 'c1', 'All tests pass')
  server.aside = () => refused(401, 'authentication_error', 'no')
  await afterReply(runtime, 'c1', { how: 'done', usedTools: true })
  expect((await getGoal(db, 'me', 'c1'))!.reason).toBe('The check failed: Anthropic refused this API key. Connect it again in Settings → AI providers.')
  await setGoal(db, 'me', 'c1', 'All tests pass')
  server.aside = () => answer([{ thinking: ['Hm.'] }, { text: ['{"verdict":"met",', '"reason":"All 12 pass."}'] }])
  await afterReply(runtime, 'c1', { how: 'done', usedTools: true })
  expect(await getGoal(db, 'me', 'c1')).toMatchObject({ status: 'met', reason: 'All 12 pass.' })
})

test('a helper that fills the context hands over what it wrote, or says so in words for an agent', async () => {
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c', 'me', 'c', ?, 1, 1)`).bind(id()).run()
  const ctx = { db, env, owner: 'me', conversationId: 'c', depth: 0, maxDepth: 1, model: id(), effort: undefined, approvals: 'auto', projectId: null, waitUntil: context.waitUntil }
  for (const [parts, status] of [[[{ text: ['REPORT'] }], 'idle'], [[{ thinking: ['Hm'] }], 'error']] as [Part[], string][]) {
    server.answers = [() => answer(parts, { stop: 'model_context_window_exceeded' })]
    await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Look' })
    await settled()
    const row = (await db.prepare(`SELECT status, result, error FROM subagents ORDER BY rowid DESC`).first<{ status: string; result: string; error: string }>())!
    expect(row.status).toBe(status)
    expect(row.result.includes('REPORT') && row.result.includes('its end is missing')).toBe(status === 'idle')
    expect(row.result + row.error).not.toContain('/compact')
  }
})

test('a helper works with Claude, and its blocks go back too', async () => {
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c', 'me', 'c', ?, 1, 1)`).bind(id()).run()
  server.answers = [
    () => answer([{ thinking: ['Look.'], signature: 'h' }, { tool: 'no_such_tool', id: 'toolu_1', input: ['{}'] }, { tool: 'todo_write', id: 'toolu_2', input: ['{"to'] }], { stop: 'tool_use' }),
    () => answer([{ text: ['Hello from the helper.'] }]),
  ]
  const ctx = { db, env, owner: 'me', conversationId: 'c', depth: 0, maxDepth: 1, model: id(), effort: undefined, approvals: 'auto', projectId: null, waitUntil: context.waitUntil }
  await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Say hello' })
  await settled()
  const { messages } = server.asked[1]!.body
  expect(messages.at(-2).content[0]).toEqual({ type: 'thinking', thinking: 'Look.', signature: 'h' })
  expect(messages.at(-1).content.map((block: any) => [block.type, block.is_error])).toEqual([['tool_result', true], ['tool_result', true]])
  expect(messages.at(-1).content[1].content).toContain('INVALID_JSON')
  expect((await db.prepare(`SELECT status FROM subagents`).first<{ status: string }>())!.status).toBe('idle')
})
