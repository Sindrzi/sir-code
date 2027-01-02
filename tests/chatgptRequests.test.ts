// What is sent with a ChatGPT account, checked by a stand-in that refuses what
// OpenAI documents as refused, and what its errors become.
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { EFFORT_LEVELS } from '../src/shared/config'
import { complete, resolveModel, type ChatMessage, type Piece } from '../src/worker/ai'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import { writeSummary } from '../src/worker/compact'
import { ALL_TOOLS } from '../src/worker/tools'
import { broken, chatgptServer, refusal } from './chatgptFixture'
import { memoryD1 } from './d1'
import { sse } from './modelFixture'

let server: ReturnType<typeof chatgptServer>
let env: Env
beforeEach(async () => {
  server = chatgptServer()
  const db = memoryD1()
  await ensureSchema(db)
  env = { DB: db, MODELS_CATALOG_URL: `${server.origin}/api.json` } as Env
  await db
    .prepare(`INSERT INTO chatgpt_accounts (owner_sub, email, client_id, host_id, access_token, refresh_token, id_token, scopes, models, expires_at, updated_at, models_at) VALUES ('me', '', 'client', 'host', 'made-up-token', 'made-up-refresh', '', 'chatgpt.tokens.use.direct', ?, 1, 1, ?)`)
    .bind(JSON.stringify([{ id: 'gpt-6-luna', name: 'Luna' }, { id: 'codex-unheard-of', name: 'Unheard Of' }]), Date.now())
    .run()
})
afterEach(() => server.close())

const HI: ChatMessage[] = [{ role: 'user', content: 'Hi' }]
async function ask({ model = 'gpt-6-luna', messages = HI, ...more }: { model?: string; messages?: ChatMessage[]; effort?: string; tools?: typeof ALL_TOOLS; signal?: AbortSignal; once?: boolean } = {}) {
  const target = await resolveModel(env, 'me', `cg:${model}`)
  const pieces: Piece[] = []
  const work = complete(env, { model: target!, messages, ...more })
  let error: { code: string; message: string } | undefined
  try {
    for await (const piece of work) pieces.push(piece)
  } catch (caught) {
    error = caught as typeof error
  }
  return { pieces, error, text: pieces.map((piece) => (piece.kind === 'text' ? piece.text : '')).join('') }
}

/** Everything a long chat holds: instructions in the middle, a picture, tool calls and their answers. */
const LONG: ChatMessage[] = [
  { role: 'system', content: 'You are a helper.' },
  { role: 'user', content: 'Look' },
  { role: 'assistant', content: 'Reading.', tool_calls: [{ id: 'call_0', function: { name: 'read_file', arguments: '{"path":"a"}' } }] },
  { role: 'tool', tool_call_id: 'call_0', content: 'text' },
  { role: 'system', content: 'Plan mode is on.' },
  { role: 'user', content: [{ type: 'text', text: 'And this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
]

test('every level, with tools, pictures and instructions in the middle, keeps the rules', async () => {
  server.state.calls = true
  for (const effort of [undefined, ...EFFORT_LEVELS]) {
    const { error, text, pieces } = await ask({ messages: LONG, tools: ALL_TOOLS, effort })
    expect([effort, error, text]).toEqual([effort, undefined, 'Hello'])
    expect(pieces.at(-1)).toEqual({ kind: 'usage', usage: { prompt: 9, completion: 2 } })
    expect(pieces.at(-2)).toMatchObject({ kind: 'tool' })
  }
  expect(server.sent.map(({ body }) => broken(body))).toEqual(server.sent.map(() => null))
  // "minimal" is not one of this model's, so it is not sent.
  expect(server.sent.map(({ body }) => body.reasoning?.effort)).toEqual([undefined, 'none', undefined, 'low', 'medium', 'high', 'xhigh', 'max'])
  const { body } = server.sent[0]
  expect(body).toMatchObject({ model: 'gpt-6-luna', store: false, stream: true, instructions: 'You are a helper.\n\nPlan mode is on.' })
  expect(body.input.map((item: { role?: string; type?: string }) => item.role ?? item.type)).toEqual(['user', 'assistant', 'function_call', 'function_call_output', 'user'])
})

test('a model the catalog does not know gets no level', async () => {
  expect((await ask({ model: 'codex-unheard-of', effort: 'high' })).text).toBe('Hello')
  expect(server.sent[0].body.reasoning).toBeUndefined()
})

test('a summary goes the same way', async () => {
  const target = await resolveModel(env, 'me', 'cg:gpt-6-luna')
  expect(await writeSummary(env, { model: target!, messages: HI, session: 'chat', room: 0, longest: 4_000 })).toBe('Hello')
})

test('words arrive as they are written, and only a completed answer counts', async () => {
  expect((await ask()).pieces.slice(0, 2)).toEqual([{ kind: 'text', text: 'Hel' }, { kind: 'text', text: 'lo' }])
  const half = { type: 'response.output_text.delta', delta: 'Hal' }
  const call = { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c', name: 'run', arguments: '{}' } }
  for (const end of [[], [{ type: 'response.incomplete', response: {} }]]) {
    server.state.answer = () => sse(half, call, ...end)
    const { pieces, error } = await ask()
    // The unfinished tool call is not carried out.
    expect(pieces).toEqual([{ kind: 'text', text: 'Hal' }])
    expect(error?.code).toBe('interrupted')
  }
})

/** Sends each event when `next` is called, so a test decides what has been written. */
function held(events: object[]) {
  let out!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({ start: (controller) => void (out = controller) })
  const left = [...events]
  return {
    answer: () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }),
    next: (count = 1) => left.splice(0, count).forEach((event) => out.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))),
    close: () => out.close(),
    /** The connection ends in the middle of an event. */
    cut: () => (out.enqueue(new TextEncoder().encode('data: {"type":"response.outp')), out.close()),
  }
}

test('thinking, text, two tool calls and the counts come in order, and the first text before the end', async () => {
  const call = (id: string, path: string) => ({ type: 'response.output_item.done', item: { type: 'function_call', call_id: id, name: 'read_file', arguments: JSON.stringify({ path }) } })
  const { answer, next, close } = held([
    { type: 'response.reasoning_summary_text.delta', summary_index: 0, delta: 'Hm' },
    { type: 'response.output_text.delta', delta: 'I read ' },
    { type: 'response.output_text.delta', delta: 'both.' },
    call('call_1', 'a.txt'),
    call('call_2', 'b.txt'),
    { type: 'response.completed', response: { usage: { input_tokens: 9, output_tokens: 7, output_tokens_details: { reasoning_tokens: 2 } } } },
  ])
  server.state.answer = answer
  const work = complete(env, { model: (await resolveModel(env, 'me', 'cg:gpt-6-luna'))!, messages: HI, tools: ALL_TOOLS })
  // The rest is not written until the first words have been read.
  next(2)
  expect((await work.next()).value).toEqual({ kind: 'reasoning', text: 'Hm' })
  expect((await work.next()).value).toEqual({ kind: 'text', text: 'I read ' })
  next(4)
  close()
  const tool = (id: string, path: string) => ({ id, name: 'read_file', status: 'pending' as const, input: { path } })
  const calls = [tool('call_1', 'a.txt'), tool('call_2', 'b.txt')]
  const rest: Piece[] = []
  let step = await work.next()
  for (; !step.done; step = await work.next()) rest.push(step.value)
  expect(rest).toEqual([{ kind: 'text', text: 'both.' }, ...calls.map((tool) => ({ kind: 'tool' as const, tool })), { kind: 'usage', usage: { prompt: 9, completion: 7, reasoning: 2 } }])
  expect(step.value).toEqual(calls)
})

test('a connection that breaks in the middle is an interrupted reply', async () => {
  const { answer, next, cut } = held([{ type: 'response.output_text.delta', delta: 'Hal' }])
  server.state.answer = answer
  setTimeout(next, 10)
  setTimeout(cut, 60)
  const { pieces, error } = await ask()
  expect(pieces).toEqual([{ kind: 'text', text: 'Hal' }])
  expect(error).toMatchObject({ code: 'interrupted', message: 'The reply was interrupted.' })
  expect(server.sent).toHaveLength(1)
})

test('a stop in the middle is not a failure', async () => {
  const stop = new AbortController()
  server.state.answer = () => new Response(new ReadableStream({ start: (out) => out.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"Hal"}\n\n')) }), { headers: { 'content-type': 'text/event-stream' } })
  setTimeout(() => stop.abort(), 100)
  expect(await ask({ signal: stop.signal })).toEqual({ pieces: [{ kind: 'text', text: 'Hal' }], error: undefined, text: 'Hal' })
})

test('the usage limit: no second try, a link, and no time that nobody gave', async () => {
  const code = 'subscription_sharing_usage_limit_exceeded'
  for (const answer of [
    () => refusal('usage_limit_exceeded', 429),
    () => sse({ type: 'response.output_text.delta', delta: 'Hal' }, { type: 'response.failed', response: { error: { code, message: 'no' } } }),
    () => sse({ type: 'error', code, message: 'no' }),
    () => sse({ type: 'error', error: { code, message: 'no' } }),
  ]) {
    server.sent.length = 0
    server.state.answer = answer
    const { error } = await ask()
    expect(error?.code).toBe('plan_limit')
    expect(error?.message).toContain('https://chatgpt.com/settings/usage')
    expect(error?.message).not.toMatch(/\d|hour|minute|tomorrow|later/i)
    expect(server.sent).toHaveLength(1)
  }
})

test('an error whose code is a number is still told as OpenAI told it', async () => {
  const error = { code: 1234, message: 'Too much text', param: 5 }
  server.state.answer = () => Response.json({ error }, { status: 400 })
  expect((await ask()).error).toMatchObject({ code: 'refused', message: 'The request was refused: Too much text' })
  server.state.answer = () => sse({ type: 'error', error })
  expect((await ask()).error).toMatchObject({ code: 'unavailable', message: 'Too much text' })
})

test('a plan that cannot be checked right now is tried again with a pause', async () => {
  for (const code of ['usage_unavailable', 'user_unavailable']) {
    let left = 1
    server.state.answer = () => (left-- > 0 ? refusal(code, 503) : undefined)
    expect((await ask()).text).toBe('Hello')
    server.state.answer = () => refusal(code, 503)
    server.sent.length = 0
    expect((await ask({ once: true })).error?.message).toContain('Try again')
    expect(server.sent).toHaveLength(1)
  }
  server.state.answer = () => Response.json({ detail: 'Down for a moment' }, { status: 503 })
  server.sent.length = 0
  expect((await ask()).error?.code).toBe('unavailable')
  expect(server.sent).toHaveLength(3)
})

test('an account that may not use its plan is not sent to sign in', async () => {
  server.state.answer = () => refusal('user_not_eligible', 403)
  const { error } = await ask()
  expect(error?.message).toContain('Signing in again will not change that')
  expect([server.sent.length, server.counts.renewals]).toEqual([1, 0])
  server.state.answer = () => Response.json({ detail: 'Workspace policy' }, { status: 403 })
  expect((await ask()).error?.message).toContain('Workspace policy')
})

test('a token that is not taken is renewed once, then the person signs in again', async () => {
  server.state.token = 'another'
  expect((await ask()).error?.message).toContain('Sign in again')
  expect([server.counts.renewals, server.sent.length]).toEqual([1, 0])
  server.state.renewed = 'made-up-token-2'
  expect((await ask()).text).toBe('Hello')
  expect(server.sent[0].key).toBe('made-up-token-2')
})

test('a part that is not supported is named, and the same request does not go again', async () => {
  server.state.answer = () => refusal('unsupported_capability', 400, { param: 'tools[0].type' })
  const { error } = await ask({ effort: 'high' })
  expect(error?.message).toContain('tools[0].type')
  expect(server.sent).toHaveLength(1)
})

test('a level that is not supported is left out, and the reply says so', async () => {
  server.state.efforts = ['low']
  const { text, pieces } = await ask({ effort: 'high' })
  expect(text).toBe('Hello')
  expect(pieces[0]).toEqual({ kind: 'notice', about: 'level', text: expect.stringContaining('Luna refused the thinking level High') })
  expect(server.sent.map(({ body }) => body.reasoning?.effort)).toEqual(['high', undefined])
})
