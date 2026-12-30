import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'

import { ensureSchema } from '../src/worker/db'
import { chatFixture, eventsOf, textOf } from './chatFixture'

const { db, request, hold, settled, speaking, rows, close } = chatFixture()
const post = (body: object, path = '/chat') => request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

beforeAll(() => ensureSchema(db))
beforeEach(async () => {
  await settled()
  for (const table of ['messages', 'conversations']) await db.prepare(`DELETE FROM ${table}`).run()
})
afterAll(close)

test('a message sent again while its reply runs joins that reply', async () => {
  const clientId = crypto.randomUUID()
  const goOn = hold()
  const first = await post({ content: 'hi', clientId })
  const firstText = first.text()
  const { conversationId } = await speaking()
  // The phone never heard the chat's id, or it did: both are the same message.
  const again = await post({ content: 'hi', clientId })
  const known = await post({ conversationId, content: 'hi', clientId })
  expect([again.status, known.status]).toEqual([200, 200])
  goOn()
  const all = (await Promise.all([firstText, again.text(), known.text()])).map(eventsOf)
  expect(all.map(textOf)).toEqual(['one two', 'one two', 'one two'])
  expect(all.map((events) => [events[0].type, events.at(-1)?.type])).toEqual(Array(3).fill(['start', 'done']))
  expect(await rows('user')).toEqual([{ conversation_id: conversationId, content: 'hi' }])
  expect(await rows('assistant')).toHaveLength(1)
})

test('two copies that arrive at once start one reply', async () => {
  const clientId = crypto.randomUUID()
  const answers = await Promise.all([post({ content: 'hi', clientId }), post({ content: 'hi', clientId })])
  expect(answers.map((answer) => answer.status)).toEqual([200, 200])
  expect((await Promise.all(answers.map((answer) => answer.text()))).map((text) => textOf(eventsOf(text)))).toEqual(['one two', 'one two'])
  expect(await rows('user')).toHaveLength(1)
  expect(await rows('assistant')).toHaveLength(1)
})

test('a message whose reply is over is not answered twice', async () => {
  const clientId = crypto.randomUUID()
  const events = eventsOf(await (await post({ content: 'hi', clientId })).text())
  const start = events[0]
  if (start.type !== 'start') throw new Error('No start')
  const conversationId = start.conversation.id
  await settled()
  for (const body of [{ content: 'hi', clientId }, { conversationId, content: 'hi', clientId }]) {
    const again = await post(body)
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: 'sent', conversationId })
  }
  // A later reply in the same chat is not the answer to the old message.
  const goOn = hold()
  const later = await post({ conversationId, content: 'more', clientId: crypto.randomUUID() })
  await speaking()
  expect((await post({ conversationId, content: 'hi', clientId })).status).toBe(409)
  goOn()
  await later.text()
  expect((await rows('user')).map((row) => row.content)).toEqual(['hi', 'more'])
})

test('a direction sent again is added once', async () => {
  const clientId = crypto.randomUUID()
  const goOn = hold()
  const first = await post({ content: 'hi' })
  const { conversationId, replyId } = await speaking()
  const steer = async () => (await post({ conversationId, replyId, content: 'left', clientId }, '/chat/steer')).json() as Promise<{ message: { id: string } }>
  const [one, two] = [await steer(), await steer()]
  expect(two.message.id).toBe(one.message.id)
  goOn()
  await first.text()
  expect((await rows('user')).map((row) => row.content)).toEqual(['hi', 'left'])
})

test('without a clientId the same words are two messages, and a bad one is refused', async () => {
  const start = eventsOf(await (await post({ content: 'hi' })).text())[0]
  if (start.type !== 'start') throw new Error('No start')
  await settled()
  await (await post({ conversationId: start.conversation.id, content: 'hi' })).text()
  expect(await rows('user')).toHaveLength(2)
  expect((await post({ content: 'hi', clientId: 'guess' })).status).toBe(400)
})
