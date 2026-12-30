// A queued message is sent once, whoever sends it and however often they ask.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'

import { mergeQueue } from '../src/app/lib/queuedMessages'
import { ensureSchema } from '../src/worker/db'
import { chatFixture, eventsOf } from './chatFixture'
import { until } from './phoneFixture'

const { db, request, hold, settled, speaking, rows, close } = chatFixture()
let chat = ''
beforeAll(() => ensureSchema(db))
afterAll(close)

const post = (path: string, body: object) => request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const queued = async () => ((await (await request(`/queue?conversationId=${chat}`)).json()) as { items: { id: string; content: string }[] }).items
const users = async () => (await rows('user')).map((row) => row.content)
const add = async (content: string, more: object = {}) => {
  const id = crypto.randomUUID()
  expect((await post('/queue', { conversationId: chat, id, content, ...more })).status).toBe(200)
  return id
}
const take = (id: string) => post('/chat', { conversationId: chat, queued: id, content: 'as this window knew it' })

beforeEach(async () => {
  await settled()
  for (const table of ['messages', 'conversations', 'prompt_queue']) await db.prepare(`DELETE FROM ${table}`).run()
  const [start] = eventsOf(await (await post('/chat', { content: 'first' })).text())
  chat = start.type === 'start' ? start.conversation.id : ''
  await settled()
})

test('a message queued again after a lost answer stands in the queue once, and never comes back after it was sent', async () => {
  const id = await add('next')
  const again = () => post('/queue', { conversationId: chat, id, content: 'next' })
  expect((await again()).status).toBe(200)
  expect(await queued()).toMatchObject([{ id, content: 'next' }])
  await (await take(id)).text()
  expect((await again()).status).toBe(200)
  expect(await queued()).toEqual([])
  expect((await post('/queue', { conversationId: chat, id: 'x', content: 'next' })).status).toBe(400)
})

test('two windows that send the same queued message make one message and share its reply', async () => {
  const goOn = hold()
  const id = await add('next')
  const both = [take(id), take(id)]
  await speaking()
  expect(await queued()).toEqual([])
  // Long enough for the second one to find the reply of the first.
  await Bun.sleep(80)
  goOn()
  const starts = await Promise.all(both.map(async (answer) => eventsOf(await (await answer).text())[0]))
  expect(starts.map((event) => event.type)).toEqual(['start', 'start'])
  expect(await users()).toEqual(['first', 'next'])
  // The one whose answer was lost asks once more, after the reply.
  await settled()
  const late = await take(id)
  expect(late.status).toBe(409)
  expect(await late.json()).toMatchObject({ error: 'sent' })
  expect(await users()).toEqual(['first', 'next'])
})

test('a queued message that somebody took back is not sent', async () => {
  const id = await add('next')
  await request(`/queue/${id}?conversationId=${chat}`, { method: 'DELETE' })
  const answer = await take(id)
  expect(answer.status).toBe(409)
  expect(await answer.json()).toMatchObject({ error: 'taken' })
  expect(await users()).toEqual(['first'])
})

test('what cannot start stays in the queue', async () => {
  const goOn = hold()
  const running = post('/chat', { conversationId: chat, content: 'second' })
  await speaking()
  const id = await add('next')
  expect((await take(id)).status).toBe(409)
  expect(await queued()).toMatchObject([{ id }])
  goOn()
  await (await running).text()
})

const page = async () => (await (await request(`/queue?conversationId=${chat}`)).json()) as { items: { id: string }[]; paused: boolean }

test('a stop on one device holds the queue for every window until somebody goes on', async () => {
  const goOn = hold()
  const running = await post('/chat', { conversationId: chat, content: 'second' })
  const words = running.text()
  await speaking()
  const id = await add('next')
  expect((await page()).paused).toBe(false)
  const stopping = post('/chat/stop', { conversationId: chat })
  await until(async () => (await page()).paused)
  goOn()
  await stopping
  await words
  await settled()
  expect(await page()).toMatchObject({ items: [{ id }], paused: true })
  // A window that has not heard of the stop yet.
  const early = await take(id)
  expect(early.status).toBe(409)
  expect(await early.json()).toMatchObject({ error: 'paused' })
  // One more behind it changes nothing.
  await add('later')
  expect((await page()).paused).toBe(true)
  expect(await (await post('/queue/resume', { conversationId: chat })).json()).toMatchObject({ items: [{ id }, {}], paused: false })
  await (await take(id)).text()
  expect(await users()).toEqual(['first', 'second', 'next'])
})

test('a pause ends with the queue it held, and a replaced reply pauses nothing', async () => {
  await post('/chat/stop', { conversationId: chat })
  await add('one')
  expect((await page()).paused).toBe(false)
  await post('/chat/stop', { conversationId: chat, replaced: true })
  expect((await page()).paused).toBe(false)
  await post('/chat/stop', { conversationId: chat })
  expect((await page()).paused).toBe(true)
  await request(`/queue?conversationId=${chat}`, { method: 'DELETE' })
  await add('two')
  expect((await page()).paused).toBe(false)
  expect((await post('/queue/resume', { conversationId: 'elsewhere' })).status).toBe(404)
})

test('messages the server does not have yet stay behind its own list', () => {
  const uuid = crypto.randomUUID()
  const local = { id: `queued-${uuid}`, content: 'mine' }
  expect(mergeQueue([{ id: 'a', content: 'theirs' }], [{ id: 'b', content: 'gone' }, local])).toEqual([{ id: 'a', content: 'theirs' }, local])
  // It has arrived.
  expect(mergeQueue([{ id: uuid, content: 'mine' }], [local])).toEqual([{ id: uuid, content: 'mine' }])
})
