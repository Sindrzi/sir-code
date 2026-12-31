// One stand-in for every way the app asks a model, behind the chat routes: chat
// completions, OpenAI's Responses API, a ChatGPT sign-in, the Messages API of
// OpenCode, and Claude over its own SDK. No request leaves this computer.
import { Hono } from 'hono'

import type { ChatEvent, Message } from '../src/shared/types'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { chat } from '../src/worker/routes/chat'
import { conversations } from '../src/worker/routes/conversations'
import { providers } from '../src/worker/routes/providers'
import { eventsOf, textOf } from './chatFixture'
import { CLAUDE_KEY, events, listing, type Part } from './claudeFixture'
import { memoryD1 } from './d1'
import { DEV, GO } from './modelFixture'

export type Adapter = 'chat' | 'responses' | 'chatgpt' | 'messages' | 'claude'
export const ADAPTERS: Adapter[] = ['chat', 'responses', 'chatgpt', 'messages', 'claude']
/** What each is asked with: only some levels lead to some of the APIs. */
export const EFFORT: Partial<Record<Adapter, string>> = { responses: 'high', messages: 'none' }

export type Call = { name: string; input: string }
/** `hold`: waits after the text until then. `every`: waits before each piece, in ms. `status`: refused with it. `counting`: chat completions that say in every piece what was used so far. */
export type Said = { text?: string | string[]; thinking?: string; calls?: Call[]; cut?: boolean; input?: number; output?: number; hold?: Promise<unknown>; every?: number; status?: number; counting?: boolean }
type Asked = { path: string; body: Record<string, any> }

let nth = 0
/** The answer as each API sends it. */
function* wire(path: string, { text: said = [], thinking, calls = [], cut, input = 1_000, output = 10, counting }: Said): Generator<object> {
  const text = typeof said === 'string' ? [said] : said
  const ids = calls.map(() => `call_${++nth}`)
  if (path.endsWith('/messages')) {
    const parts: Part[] = [...(thinking ? [{ thinking: [thinking] }] : []), ...(text.length ? [{ text }] : []), ...calls.map((call, at) => ({ tool: call.name, id: ids[at]!, input: [call.input] }))]
    return yield* events(parts, { stop: cut ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn', usage: { input_tokens: input, output_tokens: output } })
  }
  if (path.endsWith('/responses')) {
    if (thinking) yield { type: 'response.reasoning_summary_text.delta', delta: thinking, summary_index: 0 }
    for (const delta of text) yield { type: 'response.output_text.delta', delta }
    for (const [at, call] of calls.entries()) yield { type: 'response.output_item.done', item: { type: 'function_call', call_id: ids[at], name: call.name, arguments: call.input } }
    const usage = { input_tokens: input, output_tokens: output }
    return yield cut ? { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' }, usage } } : { type: 'response.completed', response: { usage } }
  }
  const usage = { prompt_tokens: input, completion_tokens: output }
  const now = counting ? { usage: { ...usage, completion_tokens: 1 } } : {}
  if (thinking) yield { choices: [{ delta: { reasoning_content: thinking } }], ...now }
  for (const content of text) yield { choices: [{ delta: { content } }], ...now }
  if (calls.length) yield { choices: [{ delta: { tool_calls: calls.map((call, index) => ({ index, id: ids[index], function: { name: call.name, arguments: call.input } })) } }], ...now }
  yield { choices: [{ delta: {}, finish_reason: cut ? 'length' : calls.length ? 'tool_calls' : 'stop' }] }
  yield { choices: [], usage }
}
const isText = (event: any) => event.type === 'response.output_text.delta' || event.delta?.type === 'text_delta' || Boolean(event.choices?.[0]?.delta?.content)

function send(path: string, said: Said): Response {
  const body = async function* () {
    for (const event of wire(path, said)) {
      if (said.every) await Bun.sleep(said.every)
      const type = (event as { type?: string }).type
      yield new TextEncoder().encode(`${type ? `event: ${type}\n` : ''}data: ${JSON.stringify(event)}\n\n`)
      if (isText(event)) await said.hold
    }
  }
  return new Response(body() as unknown as ReadableStream, { headers: { 'content-type': 'text/event-stream' } })
}

export async function adapterApp() {
  const asked: Asked[] = []
  /** `away`: nobody answers at the models' addresses; `tried` counts how often they were asked then. */
  const state = { answers: [] as Said[], away: false, tried: 0 }
  const server = Bun.serve({
    port: 0,
    idleTimeout: 60,
    fetch: async (request) => {
      const path = new URL(request.url).pathname
      if (path === '/api.json') return Response.json(DEV)
      if (request.method === 'GET') return request.headers.has('anthropic-version') ? Response.json(listing()) : new Response(JSON.stringify(GO).replaceAll('https://opencode.ai', origin))
      const body = (await request.json()) as Record<string, any>
      if (JSON.stringify(body).includes('Write the title.')) return body.stream ? send(path, { text: 'A title', input: 0, output: 0 }) : Response.json({ choices: [{ message: { content: 'A title' } }] })
      asked.push({ path, body })
      const next = state.answers.shift()
      if (next?.status) return Response.json({ error: { type: 'overloaded_error', message: 'Not now.' } }, { status: next.status })
      return next ? send(path, next) : Response.json({ error: { type: 'invalid_request_error', message: 'The test has no more answers.' } }, { status: 400 })
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const real = globalThis.fetch
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = (input instanceof Request ? input.url : String(input)).replace(/^https:\/\/api\.(?:openai|anthropic)\.com/, origin)
    if (!url.startsWith('http://127.0.0.1:')) throw new Error(`A test asked ${new URL(url).host}`)
    if (state.away && url.startsWith(origin) && init?.method?.toUpperCase() === 'POST') {
      if (!String(init?.body).includes('Write the title.')) state.tried++
      return Promise.reject(new TypeError('Connection refused'))
    }
    return real(url, input instanceof Request ? input : init)
  }) as typeof fetch

  const db = memoryD1()
  await ensureSchema(db)
  const env = { DB: db, OPENAI_API_KEY: 'stand-in', OPENAI_BASE_URL: `${origin}/v1`, MODELS_CATALOG_URL: `${origin}/api.json` } as unknown as Env
  await db
    .prepare(`INSERT INTO chatgpt_accounts (owner_sub, email, client_id, host_id, access_token, scopes, models, expires_at, updated_at, models_at) VALUES ('me', '', 'client', 'host', 'made-up-token', 'chatgpt.tokens.use.direct', '["gpt-6-luna"]', 1, 1, ?)`)
    .bind(Date.now())
    .run()
  const work: Promise<unknown>[] = []
  const context = { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext
  const settled = async () => {
    while (work.length) await Promise.all(work.splice(0))
  }
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat).route('/conversations', conversations).route('/providers', providers)
  const request = (path: string, init?: RequestInit) => app.request(path, init, env, context)
  const post = (path: string, json: object) => request(path, { method: 'POST', body: JSON.stringify(json), headers: { 'content-type': 'application/json' } })
  const connect = async (provider: string, apiKey: string, models?: string[]) => { const said = (await (await post('/providers', { provider, apiKey, models })).json()) as any; if (!said.connection) throw new Error(JSON.stringify(said)); return said.connection.id as string }
  const [openai, claude] = [await connect('openai', 'stand-in-key-0001', ['gpt-6-luna']), await connect('anthropic', CLAUDE_KEY)]
  const models: Record<Adapter, string> = { chat: 'glm-5.4', responses: `p:${openai}/gpt-6-luna`, chatgpt: 'cg:gpt-6-luna', messages: 'qwen3.7-plus', claude: `p:${claude}/claude-opus-5-6` }

  const start = (adapter: Adapter, more: object = {}) => post('/chat', { content: 'Hi', model: models[adapter], ...(EFFORT[adapter] ? { effort: EFFORT[adapter] } : {}), ...more })
  const read = async (response: Response) => {
    const list = eventsOf(await response.text())
    await settled()
    return {
      events: list,
      text: textOf(list),
      message: list.find((event): event is Extract<ChatEvent, { type: 'done' }> => event.type === 'done')?.message as Message | undefined,
      error: list.find((event) => event.type === 'error') as Extract<ChatEvent, { type: 'error' }> | undefined,
      conversationId: (list.find((event) => event.type === 'start') as Extract<ChatEvent, { type: 'start' }>).conversation.id,
    }
  }
  return {
    asked,
    state,
    db,
    env,
    context,
    models,
    request,
    post,
    settled,
    start,
    read,
    say: async (adapter: Adapter, more: object = {}) => read(await start(adapter, more)),
    messages: async (id: string) => ((await (await request(`/conversations/${id}`)).json()) as { messages: Message[] }).messages,
    close: async () => {
      await settled()
      globalThis.fetch = real
      server.stop(true)
    },
  }
}

export const until = async (done: () => unknown) => {
  for (let n = 0; n < 500; n++) {
    if (await done()) return
    await Bun.sleep(10)
  }
  throw new Error('It never came to that.')
}
