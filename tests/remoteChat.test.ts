// A chat over a connection that breaks: the phone's code, the encrypted
// channel, and the real chat routes.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'

import { api, type ConversationPage } from '../src/app/lib/api'
import { arrived } from '../src/app/lib/clientIds'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { promptQueueApi } from '../src/app/lib/promptQueue'
import { currentTurns, startTurn, steerReply } from '../src/app/lib/turn'
import { connectRemote, type RemoteConnection } from '../src/app/remote/connection'
import { attach } from '../src/app/remote/session'
import type { Conversation } from '../src/shared/types'
import { ensureSchema } from '../src/worker/db'
import { chatFixture } from './chatFixture'
import { fakeComputer, until } from './phoneFixture'

const { db, request, hold, settled, speaking, rows, close } = chatFixture()
/** How many times to cut the connection after a message was taken, before a word of the answer. */
let loseAnswers = 0
let losing = '/chat'
const fake = fakeComputer(async ({ method, path, body }) => {
  const response = await request(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: await new Response(body).text() } : {}) })
  if (path !== losing || loseAnswers === 0) return response
  loseAnswers--
  fake.drop()
  // The reply goes on: somebody has to read it, as the app's server does.
  void response.text()
  return new Promise<Response>(() => {})
})
let remote: RemoteConnection
let client: QueryClient
const noShelf = { all: async () => [], put: async () => {}, remove: async () => {}, clear: async () => {} }

beforeAll(async () => {
  await ensureSchema(db)
  const saved = fake.saved()
  remote = connectRemote(saved, { times: { backoff: [30], tick: 10, away: 100 } })
  attach(new QueryClient(), remote, saved, noShelf)
})
beforeEach(async () => {
  losing = '/chat'
  await settled()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  for (const table of ['messages', 'conversations', 'prompt_queue']) await db.prepare(`DELETE FROM ${table}`).run()
})
afterAll(() => {
  setTransport(localTransport())
  remote.close()
  fake.stop()
  close()
})

const NEW = crypto.randomUUID()
/** From the same new chat, unless another one is named. */
const send = (content: string, conversationId?: string, draftId = NEW) => {
  const created: Conversation[] = []
  return { created, over: startTurn(client, { content, conversationId, draftId }, { onConversation: (conversation) => void created.push(conversation) }) }
}
const textIn = (id: string) => client.getQueryData<ConversationPage>(['conversation', id])!.messages.map(({ role, content, interrupted }) => `${role}${interrupted ? ' (cut)' : ''}: ${content}`)

test('a reply that loses its connection midway is joined again, whole and once', async () => {
  const goOn = hold()
  const { created, over } = send('hi')
  const { conversationId } = await speaking()
  await until(() => currentTurns()[0]?.text === 'one ')
  const shown: string[] = []
  const watch = setInterval(() => shown.push(currentTurns()[0]?.text ?? '(nothing)'), 1)
  for (let round = 0; round < 2; round++) {
    const before = fake.connections
    fake.drop()
    await until(() => fake.connections > before && remote.state === 'online')
    await Bun.sleep(30)
  }
  clearInterval(watch)
  goOn()
  await over
  // The words stay on screen all along.
  expect([...new Set(shown)]).toEqual(['one '])
  expect(textIn(conversationId)).toEqual(['user: hi', 'assistant: one two'])
  expect(created).toHaveLength(1)
  expect(currentTurns()).toEqual([])
  expect(await rows('assistant')).toHaveLength(1)
})

test('a reply that ended while the phone was away is shown when it is back', async () => {
  const goOn = hold()
  const { over } = send('hi')
  const { conversationId } = await speaking()
  await until(() => currentTurns()[0]?.text === 'one ')
  fake.setHere(false)
  await until(() => remote.state === 'computer-away')
  goOn()
  await settled()
  expect(currentTurns()[0].text).toBe('one ')
  fake.setHere(true)
  await over
  expect(textIn(conversationId)).toEqual(['user: hi', 'assistant: one two'])
})

test('a message whose answer was lost is sent again and added once', async () => {
  const goOn = hold()
  loseAnswers = 2
  const { created, over } = send('hi')
  await until(() => created.length === 1)
  goOn()
  await over
  expect(textIn(created[0].id)).toEqual(['user: hi', 'assistant: one two'])
  expect(await rows('user')).toHaveLength(1)
  expect(fake.paths.filter((path) => path === '/chat').length).toBeGreaterThanOrEqual(3)
})

test('when the reply is over before the message is sent again, its chat opens', async () => {
  loseAnswers = 1
  fake.refuse = 'offline'
  const { created, over } = send('hi')
  await until(() => loseAnswers === 0)
  await Bun.sleep(100)
  await settled()
  fake.refuse = null
  await over
  expect(textIn(created[0].id)).toEqual(['user: hi', 'assistant: one two'])
  expect(await rows('user')).toHaveLength(1)
})

test('a message given up on keeps its id, so the person can press send again', async () => {
  loseAnswers = 1
  fake.refuse = 'offline'
  const first = send('hi')
  await until(() => loseAnswers === 0)
  await until(() => remote.state === 'computer-away')
  await currentTurns()[0].stop()
  await expect(first.over).rejects.toThrow('Could not reach')
  expect(currentTurns()).toEqual([])
  fake.refuse = null
  remote.wake()
  const second = send('hi')
  await second.over
  expect(await rows('user')).toHaveLength(1)
  // Said once more on purpose, it is a new message.
  await settled()
  await send('hi', second.created[0].id).over
  expect(await rows('user')).toHaveLength(2)
})

/** A chat on screen, as Chat.tsx has it: read again whenever the connection returns. */
async function openChat() {
  const { created, over } = send('first')
  await over
  await settled()
  const { id } = created[0]
  const observer = new QueryObserver(client, { queryKey: ['conversation', id], queryFn: () => api<ConversationPage>(`/conversations/${id}`) })
  const stop = observer.subscribe(() => {})
  const again = remote.subscribe(() => remote.state === 'online' && void client.invalidateQueries())
  return { id, close: () => (stop(), again()) }
}
const said = async () => (await rows('user')).map((row) => row.content)

test('a message that is already on screen when it is sent again stands there once', async () => {
  const chat = await openChat()
  const goOn = hold()
  loseAnswers = 1
  const { over } = send('second', chat.id)
  await until(() => client.getQueryData<ConversationPage>(['conversation', chat.id])!.messages.some((message) => message.content === 'second'))
  await until(() => currentTurns()[0]?.text === 'one ')
  expect(textIn(chat.id).filter((text) => text === 'user: second')).toHaveLength(1)
  goOn()
  await over
  expect(textIn(chat.id)).toEqual(['user: first', 'assistant: one two', 'user: second', 'assistant: one two'])
  chat.close()
})

test('a direction whose answer was lost is added once, by itself or when the person sends it again', async () => {
  const chat = await openChat()
  const goOn = hold()
  const { over } = send('second', chat.id)
  const { replyId } = await speaking()
  losing = '/chat/steer'
  const steer = (content: string) => steerReply(client, { conversationId: chat.id, replyId, content })
  loseAnswers = 1
  await steer('shorter')
  expect(await said()).toEqual(['first', 'second', 'shorter'])
  // Lost for good this time, and the chat was read again before the person presses send.
  loseAnswers = 3
  await expect(steer('in Polish')).rejects.toThrow()
  await until(() => remote.state === 'online')
  await client.refetchQueries({ queryKey: ['conversation', chat.id] })
  await steer('in Polish')
  expect(await said()).toEqual(['first', 'second', 'shorter', 'in Polish'])
  // Said again later it is a new one.
  await steer('in Polish')
  expect(await said()).toEqual(['first', 'second', 'shorter', 'in Polish', 'in Polish'])
  goOn()
  await over
  chat.close()
})

test('a message that joins a reply it did not know of keeps its id until it is answered', async () => {
  const chat = await openChat()
  const goOn = hold()
  const other = request('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: chat.id, content: 'from the computer' }) })
  await speaking()
  losing = '/chat/steer'
  loseAnswers = 3
  await expect(send('me too', chat.id).over).rejects.toThrow('Could not reach')
  await until(() => remote.state === 'online')
  await send('me too', chat.id).over
  expect(await said()).toEqual(['first', 'from the computer', 'me too'])
  goOn()
  await (await other).text()
  await until(() => currentTurns().length === 0)
  chat.close()
})

test('a message given up on that did arrive is recognised by its id', async () => {
  const chat = await openChat()
  const goOn = hold()
  const { over } = send('second', chat.id)
  const { replyId } = await speaking()
  losing = '/chat/steer'
  loseAnswers = 3
  await expect(steerReply(client, { conversationId: chat.id, replyId, content: 'shorter' })).rejects.toThrow()
  await until(() => remote.state === 'online')
  const page = await api<ConversationPage>(`/conversations/${chat.id}`)
  expect(arrived(page.messages)).toEqual(['shorter'])
  expect(arrived(page.messages)).toEqual([])
  goOn()
  await over
  chat.close()
})

test('a message queued over a breaking connection is queued once', async () => {
  const chat = await openChat()
  losing = '/queue'
  loseAnswers = 1
  const page = await promptQueueApi.add(chat.id, 'later')
  expect(page.items.map((item) => item.content)).toEqual(['later'])
  loseAnswers = 3
  await expect(promptQueueApi.add(chat.id, 'and then')).rejects.toThrow()
  await until(() => remote.state === 'online')
  expect((await promptQueueApi.add(chat.id, 'and then')).items.map((item) => item.content)).toEqual(['later', 'and then'])
  expect((await promptQueueApi.add(chat.id, 'and then')).items).toHaveLength(3)
  chat.close()
})

test('a queued message leaves the queue with its reply, and one somebody else has is not sent', async () => {
  const chat = await openChat()
  const [row] = (await promptQueueApi.add(chat.id, 'later')).items
  loseAnswers = 1
  await startTurn(client, { conversationId: chat.id, content: 'later', queued: row.id })
  expect(textIn(chat.id).slice(2)).toEqual(['user: later', 'assistant: one two'])
  await startTurn(client, { conversationId: chat.id, content: 'later', queued: crypto.randomUUID() })
  expect(await said()).toEqual(['first', 'later'])
  chat.close()
})
