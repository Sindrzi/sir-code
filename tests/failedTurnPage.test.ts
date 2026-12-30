// However a reply fails, the page then shows what the server holds: compared
// with the real routes, right after the error is put away and after the next message.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { api, type ConversationPage } from '../src/app/lib/api'
import type { ChatRequest } from '../src/app/lib/stream'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { currentTurns, dismissTurn, startTurn } from '../src/app/lib/turn'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { chat } from '../src/worker/routes/chat'
import { conversations } from '../src/worker/routes/conversations'
import { chatgptServer, refusal } from './chatgptFixture'
import { memoryD1 } from './d1'
import { sse } from './modelFixture'

let server: ReturnType<typeof chatgptServer>
let client: QueryClient
let work: Promise<unknown>[]
let id: string
const model = 'cg:gpt-6-luna'

beforeEach(async () => {
  server = chatgptServer()
  const db = memoryD1()
  await ensureSchema(db)
  // The names of chats go to the built-in API, which is not there.
  const env = { DB: db, OPENAI_API_KEY: 'built-in', OPENAI_BASE_URL: `${server.origin}/builtin`, MODELS_CATALOG_URL: `${server.origin}/api.json` } as Env
  await db
    .prepare(`INSERT INTO chatgpt_accounts (owner_sub, email, client_id, host_id, access_token, scopes, models, expires_at, updated_at, models_at) VALUES ('me', '', 'client', 'host', 'made-up-token', 'chatgpt.tokens.use.direct', '["gpt-6-luna"]', 1, 1, ?)`)
    .bind(Date.now())
    .run()
  work = []
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat).route('/conversations', conversations)
  setTransport({
    kind: 'local',
    send: async (path: string, init?: RequestInit) => app.request(path, init, env, { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException() {} } as never),
  } as never)
  client = new QueryClient()
  id = ''
})
afterEach(async () => {
  for (const turn of currentTurns()) dismissTurn(turn.key)
  await Promise.all(work)
  setTransport(localTransport())
  server.close()
})

const pause = () => Bun.sleep(3)
const words = (delta: string) => ({ type: 'response.output_text.delta', delta })
const broken = { type: 'response.failed', response: { error: { message: 'It broke off' } } }
const FAILURES: Record<string, () => Response> = {
  'with text': () => sse(words('HALF'), broken),
  'with nothing': () => refusal('user_not_eligible', 403),
  'with empty lines': () => sse(words('\n\n'), broken),
  'at its longest length': () => sse(words('HALF'), { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }),
  'while thinking': () => sse({ type: 'response.reasoning_summary_text.delta', delta: 'Hm', summary_index: 0 }, broken),
}
const run = async (answer: () => Response, request: Partial<ChatRequest>) => {
  server.state.answer = answer
  await startTurn(client, { ...(id ? { conversationId: id } : {}), model, ...request } as ChatRequest, { onConversation: (conversation) => void (id = conversation.id) })
  await pause()
}
const says = (text: string, request: Partial<ChatRequest>) => run(() => sse(words(text), { type: 'response.completed', response: {} }), request)
const page = () => client.getQueryData<ConversationPage>(['conversation', id])!.messages
const plain = (messages: ConversationPage['messages']) => messages.map((message) => ({ id: message.id, role: message.role, content: message.content, interrupted: message.interrupted, aside: message.aside ?? false, steps: message.activity?.length ?? 0 }))
const same = async () => expect(plain(page())).toEqual(plain((await api<ConversationPage>(`/conversations/${id}`)).messages))
const user = (content: string) => page().find((message) => message.role === 'user' && message.content === content)!

/** The ways to ask, each in a chat with two answers. */
const WAYS: Record<string, (fail: () => Response) => Promise<void>> = {
  'a new message': (fail) => run(fail, { content: 'third' }),
  'an aside': (fail) => run(fail, { content: 'third', aside: true }),
  'Try again': (fail) => run(fail, { regenerate: true }),
  'Try again on an earlier reply': (fail) => run(fail, { regenerate: true, replyId: page()[1].id }),
  'an edit': (fail) => run(fail, { editMessageId: user('first').id, content: 'first, edited' }),
  continue: async (fail) => {
    await run(FAILURES['with text'], { content: 'third' })
    await run(fail, { content: 'continue' })
  },
  'Try again after a failure': async (fail) => {
    await run(FAILURES['with text'], { content: 'third' })
    await run(fail, { regenerate: true })
  },
}
for (const [way, ask] of Object.entries(WAYS))
  for (const [how, fail] of Object.entries(FAILURES))
    test(`${way} that fails ${how}`, async () => {
      for (const next of ['send', 'put away', 'again'] as const) {
        id = ''
        await says('ANSWER 1', { content: 'first' })
        await says('ANSWER 2', { content: 'second' })
        await ask(fail)
        expect(currentTurns().map((turn) => turn.status)).toEqual(['error'])
        if (next === 'put away') {
          dismissTurn(currentTurns()[0].key)
          await same()
        }
        await says('ANSWER 3', next === 'again' ? { regenerate: true } : { content: 'next' })
        expect(currentTurns()).toEqual([])
        await same()
      }
    })

test('a first message that fails', async () => {
  await run(FAILURES['with text'], { content: 'first' })
  dismissTurn(currentTurns()[0].key)
  await same()
  await says('ANSWER', { content: 'next' })
  await same()
  expect(page().map((message) => message.content)).toEqual(['first', 'HALF', 'next', 'ANSWER'])
})

test('a failed reply is replaced also when the clock here is behind that of the server', async () => {
  await says('ANSWER 1', { content: 'first' })
  await run(FAILURES['with text'], { content: 'second' })
  dismissTurn(currentTurns()[0].key)
  client.setQueryData<ConversationPage>(['conversation', id], (old) => old && { ...old, messages: old.messages.map((message) => (message.content === 'HALF' ? { ...message, createdAt: 1 } : message)) })
  await says('ANSWER 2', { regenerate: true })
  await same()
})

test('a kept partial reply stays when the clock here is ahead of that of the server', async () => {
  await says('ANSWER 1', { content: 'first' })
  await run(FAILURES['with text'], { content: 'second' })
  dismissTurn(currentTurns()[0].key)
  await run(FAILURES['with nothing'], { content: 'third' })
  dismissTurn(currentTurns()[0].key)
  const ahead = Date.now() + 3_600_000
  client.setQueryData<ConversationPage>(['conversation', id], (old) => old && { ...old, messages: old.messages.map((message) => (message.content === 'HALF' ? { ...message, createdAt: ahead } : message)) })
  await says('ANSWER 3', { regenerate: true })
  await same()
  expect(page().map((message) => message.content)).toContain('HALF')
})
