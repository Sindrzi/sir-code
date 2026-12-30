import { expect, test } from 'bun:test'

import { titleFrom } from '../src/shared/title'
import { onOwnNetwork, type ModelTarget } from '../src/worker/ai'
import { runChatTool, type ChatToolContext } from '../src/worker/chats'
import type { Env } from '../src/worker/env'
import { cleanTitle, nameChat } from '../src/worker/title'
import { ensureSchema } from '../src/worker/db'
import { chatFixture, eventsOf } from './chatFixture'

const json = (method: string, body: object) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const IMAGE = { name: 'image.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
type Fixture = ReturnType<typeof chatFixture>
const withFixture = (run: (fixture: Fixture) => Promise<void>, options = { away: true, single: false }) => async () => {
  const fixture = chatFixture(options)
  try {
    await ensureSchema(fixture.db)
    await run(fixture)
  } finally {
    // Ends what a failed test left running: the next one looks for its own reply.
    fixture.close()
    await fixture.settled()
  }
}
const send = ({ request }: Fixture, body: object) => request('/chat', json('POST', body)).then((response) => response.text())
const chatRow = (fixture: Fixture, id?: string) =>
  fixture.db.prepare(`SELECT id, title, titled FROM conversations${id ? ' WHERE id = ?' : ''}`).bind(...(id ? [id] : [])).first<{ id: string; title: string; titled: number }>()
const until = async (look: () => Promise<unknown> | unknown) => {
  for (let at = 0; at < 200; at++) {
    if (await look()) return
    await Bun.sleep(10)
  }
  throw new Error('It did not happen in time.')
}
const isNamed = (fixture: Fixture) => async () => (await chatRow(fixture))?.title === 'A title'
/** Holds the answer about the name until the returned function is called. */
const holdName = (fixture: Fixture, name = 'A title') => {
  let goOn = () => {}
  const held = new Promise<void>((resolve) => (goOn = resolve))
  fixture.names.answer = () => held.then(() => name)
  return goOn
}
/** What the windows hear about a chat; the names other tests gave are still there. */
const told = async (fixture: Fixture, id: string) =>
  ((await (await fixture.request('/chat/running')).json()) as { named: { conversationId: string }[] }).named.filter(({ conversationId }) => conversationId === id)

test('a chat is named while its first reply still runs, and every window is told', withFixture(async (fixture) => {
  const goOn = fixture.hold()
  const nameIt = holdName(fixture)
  const reply = send(fixture, { content: 'Plan a trip to Rome' })
  const { conversationId } = await fixture.speaking()
  expect(await chatRow(fixture)).toMatchObject({ title: 'Plan a trip to Rome', titled: 0 })
  expect(await told(fixture, conversationId)).toEqual([])
  nameIt()
  await until(isNamed(fixture))
  await until(async () => (await told(fixture, conversationId)).length)
  expect(await told(fixture, conversationId)).toEqual([{ conversationId, was: 'Plan a trip to Rome', title: 'A title' }])
  expect(fixture.names.asked).toHaveLength(1)
  expect(fixture.names.asked[0]).toContain('Plan a trip to Rome')
  goOn()
  const done = eventsOf(await reply).find((event) => event.type === 'done')
  expect(done?.type === 'done' && done.conversation?.title).toBe('A title')
}))

test('a reply does not wait for the name, which comes after it', withFixture(async (fixture) => {
  const nameIt = holdName(fixture)
  expect(eventsOf(await send(fixture, { content: 'hello' })).at(-1)?.type).toBe('done')
  expect((await chatRow(fixture))?.title).toBe('hello')
  nameIt()
  await until(isNamed(fixture))
}))

test('a reply that is stopped at once, or fails, leaves the chat its name', withFixture(async (fixture) => {
  const goOn = fixture.hold()
  const nameIt = holdName(fixture)
  const reply = send(fixture, { content: 'hello' })
  const { conversationId } = await fixture.speaking()
  await fixture.request('/chat/stop', json('POST', { conversationId }))
  await reply
  // The next message comes while the name is still being made: no second request.
  goOn()
  await send(fixture, { conversationId, content: 'and now?' })
  nameIt()
  await until(isNamed(fixture))
  expect(fixture.names.asked).toHaveLength(1)

  fixture.fail(true)
  const events = eventsOf(await send(fixture, { content: 'other' }))
  expect(events.at(-1)?.type).toBe('error')
  const [start] = events
  await until(async () => (await chatRow(fixture, start?.type === 'start' ? start.conversation.id : ''))?.title === 'A title')
}))

test('a name the person gives while one is being made is kept', withFixture(async (fixture) => {
  const goOn = fixture.hold()
  const nameIt = holdName(fixture)
  const reply = send(fixture, { content: 'hello' })
  const { conversationId } = await fixture.speaking()
  expect((await fixture.request(`/conversations/${conversationId}`, json('PATCH', { title: 'My name' }))).status).toBe(200)
  nameIt()
  goOn()
  const done = eventsOf(await reply).find((event) => event.type === 'done')
  await fixture.settled()
  expect(await chatRow(fixture)).toMatchObject({ title: 'My name', titled: 1 })
  expect(done?.type === 'done' && done.conversation?.title).toBe('My name')
  // The other windows hear of the person's name, whatever they show.
  expect(await told(fixture, conversationId)).toEqual([{ conversationId, title: 'My name' }])
}))

test('a name given after the chat was named is in the last event of the reply', withFixture(async (fixture) => {
  const goOn = fixture.hold()
  const reply = send(fixture, { content: 'hello' })
  const { conversationId } = await fixture.speaking()
  await until(isNamed(fixture))
  await fixture.request(`/conversations/${conversationId}`, json('PATCH', { title: 'My name' }))
  goOn()
  const done = eventsOf(await reply).find((event) => event.type === 'done')
  expect(done?.type === 'done' && done.conversation?.title).toBe('My name')
}))

test('when naming fails the beginning stays, the next message tries once more with the first one, and that is all', withFixture(async (fixture) => {
  fixture.names.answer = async () => 400
  await send(fixture, { content: 'Plan a trip to Rome' })
  await fixture.settled()
  const row = await chatRow(fixture)
  expect(row).toMatchObject({ title: 'Plan a trip to Rome', titled: 0 })
  expect(fixture.names.asked).toHaveLength(1)
  for (const content of ['thanks', 'bye', 'are you there?']) {
    await send(fixture, { conversationId: row!.id, content })
    await fixture.settled()
    expect(fixture.names.asked).toHaveLength(2)
  }
  expect(fixture.names.asked[1]).toContain('Plan a trip to Rome')
  expect(await chatRow(fixture)).toMatchObject({ title: 'Plan a trip to Rome', titled: 0 })
}))

test('the second try can give the name', withFixture(async (fixture) => {
  fixture.names.answer = async () => 400
  await send(fixture, { content: 'hello' })
  await fixture.settled()
  fixture.names.answer = async () => 'A title'
  await send(fixture, { conversationId: (await chatRow(fixture))!.id, content: 'thanks' })
  await until(isNamed(fixture))
}))

test('an error before the server is asked uses no try', withFixture(async ({ db }) => {
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, titled, created_at, updated_at) VALUES ('c1', 'me', 'Plan', 'm', 0, 1, 1)`).run()
  let asked = 0
  const server = Bun.serve({ port: 0, fetch: () => (asked++, new Response('data: {"choices":[{"delta":{"content":"A title"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })) })
  try {
    // Its key is in a key manager that does not answer.
    const target: ModelTarget = { id: 'p:one/m', baseUrl: `http://127.0.0.1:${server.port}/v1`, apiKey: '', model: 'm', kind: 'compatible', provider: 'custom' }
    const name = (model: ModelTarget) => nameChat({ DB: db } as Env, db, 'me', { conversationId: 'c1', model, messages: ['Plan a trip to Rome'], images: [], afterReply: false, spent: async () => {} })
    for (let more = 0; more < 7; more++) expect(await name({ ...target, keyRef: 'entry' })).toBeNull()
    expect(asked).toBe(0)
    expect(await db.prepare(`SELECT title_tries, title_asked FROM conversations`).first<object>()).toEqual({ title_tries: 0, title_asked: 0 })
    expect(await name(target)).toBe('A title')
  } finally {
    server.stop(true)
  }
}))

/** Naming gives up after 50 ms instead of 15 s. */
const impatient = (run: (fixture: Fixture) => Promise<void>) => async () => {
  const { timeout } = AbortSignal
  AbortSignal.timeout = (ms) => timeout.call(AbortSignal, ms === 15_000 ? 50 : ms)
  try {
    await withFixture(run)()
  } finally {
    AbortSignal.timeout = timeout
  }
}

test('a server too slow to answer in time does not use up the two tries', impatient(async (fixture) => {
  const nameIt = holdName(fixture)
  await send(fixture, { content: 'hello' })
  await fixture.settled()
  const { id } = (await chatRow(fixture))!
  for (const asked of [2, 3]) {
    await send(fixture, { conversationId: id, content: 'and now?' })
    await fixture.settled()
    expect(fixture.names.asked).toHaveLength(asked)
  }
  nameIt()
  await send(fixture, { conversationId: id, content: 'and then?' })
  await fixture.settled()
  expect(await chatRow(fixture)).toMatchObject({ title: 'A title', titled: 1 })
}))

test('a server that never answers is asked six times for a chat, not for ever', impatient(async (fixture) => {
  const nameIt = holdName(fixture)
  await send(fixture, { content: 'hello' })
  await fixture.settled()
  const { id } = (await chatRow(fixture))!
  for (let more = 0; more < 7; more++) {
    await send(fixture, { conversationId: id, content: 'and now?' })
    await fixture.settled()
  }
  nameIt()
  expect(fixture.names.asked).toHaveLength(6)
}))

test('a busy model is asked for a name once, not again and again', withFixture(async (fixture) => {
  fixture.names.answer = async () => 503
  await send(fixture, { content: 'hello' })
  await fixture.settled()
  expect(fixture.names.asked).toHaveLength(1)
}))

test('the request for the reply goes out before the one for the name', withFixture(async (fixture) => {
  await send(fixture, { content: 'hello' })
  await fixture.settled()
  expect(fixture.order).toEqual(['reply', 'name'])
}))

const ONE = { away: false, single: true }
test.each(['done', 'failed', 'stopped'])('on a server of the person that takes one request at a time the name waits for the reply: %s', (end) => withFixture(async (fixture) => {
  // It would hold the reply for as long as it takes.
  const nameIt = holdName(fixture)
  const goOn = fixture.hold()
  if (end === 'failed') fixture.fail(true)
  const reply = send(fixture, { content: 'hello' })
  if (end !== 'failed') {
    const { conversationId } = await fixture.speaking()
    await Bun.sleep(100)
    expect(fixture.order).toEqual(['reply'])
    expect((await chatRow(fixture))?.title).toBe('hello')
    if (end === 'stopped') await fixture.request('/chat/stop', json('POST', { conversationId }))
    else goOn()
  }
  expect(eventsOf(await reply).at(-1)?.type).toBe(end === 'done' ? 'done' : end === 'failed' ? 'error' : 'delta')
  nameIt()
  goOn()
  await until(isNamed(fixture))
  expect(fixture.order).toEqual(['reply', 'name'])
}, ONE)())

test('there, a message right after the reply does not wait for the name either', withFixture(async (fixture) => {
  const nameIt = holdName(fixture)
  await send(fixture, { content: 'hello' })
  const { id } = (await chatRow(fixture))!
  await send(fixture, { conversationId: id, content: 'and now?' })
  expect(fixture.order).toEqual(['reply', 'reply'])
  // One that comes while the name is being made ends that, and it does not count as a try.
  for (const requests of [3, 5]) {
    await until(() => fixture.order.length === requests)
    const began = Date.now()
    await send(fixture, { conversationId: id, content: 'and then?' })
    expect(Date.now() - began).toBeLessThan(1_500)
  }
  nameIt()
  await until(isNamed(fixture))
  expect(fixture.order).toEqual(['reply', 'reply', 'name', 'reply', 'name', 'reply', 'name'])
}, ONE))

test('which servers are the person’s own', () => {
  const own = ['http://localhost:11434/v1', 'http://127.0.0.1:1/v1', 'http://127.8.8.8', 'http://[::1]:80/v1', 'http://10.1.2.3', 'http://172.16.0.1', 'http://172.31.9.9', 'http://192.168.1.5:1234/v1', 'http://169.254.3.4', 'http://[fe80::1]', 'http://[fd12::1]', 'http://[::ffff:192.168.1.5]', 'http://studio.local:1234', 'http://nas/v1', 'http://localhost./v1', 'http://studio.tail1234.ts.net:11434', 'http://100.64.0.1:1234', 'http://100.127.255.254', 'http://nas.lan', 'http://nas.home.arpa', 'http://host.docker.internal:11434/v1']
  const others = ['https://opencode.ai/zen/go/v1', 'https://api.openai.com/v1', 'http://172.32.0.1', 'http://100.63.0.1', 'http://100.128.0.1', 'https://ts.net.example.com', 'https://docker.internal.example.com', 'http://11.0.0.1', 'http://8.8.8.8', 'http://[2001:db8::1]', 'https://10.example.com', 'https://local.example.com', 'no address']
  expect(own.filter((url) => !onOwnNetwork(url))).toEqual([])
  expect(others.filter(onOwnNetwork)).toEqual([])
})

test('a direction into a reply that still runs is such a next message', withFixture(async (fixture) => {
  fixture.names.answer = async () => 400
  const goOn = fixture.hold()
  const reply = send(fixture, { content: 'hello' })
  const { conversationId, replyId } = await fixture.speaking()
  await until(() => fixture.names.asked.length)
  await Bun.sleep(50)
  fixture.names.answer = async () => 'A title'
  await fixture.request('/chat/steer', json('POST', { conversationId, replyId, content: 'shorter' }))
  goOn()
  await reply
  await until(isNamed(fixture))
}))

test('a message with only a picture is named after what the picture shows', withFixture(async (fixture) => {
  await send(fixture, { content: '@[image.png](attachment:local-1)', images: [IMAGE] })
  await until(isNamed(fixture))
  expect(fixture.names.asked[0]).toContain(IMAGE.dataUrl)
  // Words say it better, and cost less.
  await send(fixture, { content: 'What is this? @[image.png](attachment:local-1)', images: [IMAGE] })
  await fixture.settled()
  expect(fixture.names.asked[1]).toContain('What is this?')
  expect(fixture.names.asked[1]).not.toContain(IMAGE.dataUrl)
}))

test('a message with only files the model cannot look into has their names, without a request', withFixture(async (fixture) => {
  await send(fixture, { content: '@[report.pdf](attachment:/kept/report.pdf) @[plan.pdf](attachment:/kept/plan.pdf)' })
  await fixture.settled()
  expect(await chatRow(fixture)).toMatchObject({ title: 'report.pdf plan.pdf', titled: 1 })
  expect(fixture.names.asked).toEqual([])
}))

test('the beginning of a message that is a file is the name of the file', () => {
  expect(titleFrom('Attached file: notes.md (1.2 KB)\n```\nsome text\n```')).toBe('notes.md')
  expect(titleFrom('Attached image: image.png (4 KB)')).toBe('image.png')
  expect(titleFrom('Added to the workspace: files/data (1).csv (3 rows)\nRead it with the file tools (list_files, read_file, grep).')).toBe('data (1).csv')
})

test('a code fence is not the beginning of a message', () => {
  expect(titleFrom('```ts\nconst a = 1\n```\nwhy?')).toBe('const a = 1')
  expect(titleFrom('~~~\n\nhello\n~~~')).toBe('hello')
  expect(titleFrom('```')).toBe('New chat')
})

test('a name is cut between whole characters, at 48', () => {
  const family = '👨‍👩‍👧‍👦'
  for (const cut of [titleFrom, (text: string) => cleanTitle(text)!]) {
    expect(cut(family.repeat(48))).toBe(family.repeat(48))
    expect(cut(family.repeat(60)).replace('…', '')).toBe(family.repeat(48))
    expect(cut('e\u0301'.repeat(60)).replace('…', '')).toBe('e\u0301'.repeat(48))
    expect(cut(`${'word '.repeat(12)}end`).replace('…', '')).toBe('word '.repeat(9).trim())
  }
})

test.each([
  ['<think>The person wants a trip.\nSo: Rome.</think>\nTrip to Rome', 'Trip to Rome'],
  ['The person wants a trip.</think>Trip to Rome', 'Trip to Rome'],
  ['<think>The person wants', null],
  ['Trip to Rome\n<thinking>was that good', 'Trip to Rome'],
  ['Title: Trip to Rome', 'Trip to Rome'],
  ['**Title:** "Trip to Rome"', 'Trip to Rome'],
  ['Here is a title:\n\nTrip to Rome.', 'Trip to Rome'],
  ["Sure! Here's a short title for the chat: Trip to Rome", 'Trip to Rome'],
  ['Trip \u202eto\u2066 Rome\u0007\u200f', 'Trip to Rome'],
  ['Family 👨‍👩‍👧‍👦 trip', 'Family 👨‍👩‍👧‍👦 trip'],
  ['{"title": "Trip to Rome"}', null],
  ['```json\n{"title": "Trip to Rome"}\n```', null],
  ['["Trip to Rome"]', null],
  ['```\nTrip to Rome\n```', 'Trip to Rome'],
  ["I'm sorry, but I can't help with that.", null],
  ['I cannot assist with this request', null],
  ['As an AI language model, I do not name chats', null],
  ["I can't log in to GitHub", "I can't log in to GitHub"],
  ["I can't see the tray icon", "I can't see the tray icon"],
  ["I can't see the image preview", "I can't see the image preview"],
  ["I can't see the image you attached.", null],
  ['I cannot view images', null],
  ['Here are some title options:\n1. Trip to Rome\n2. Rome in May', 'Trip to Rome'],
  ['Here are three short names for the chat:\n\n- **Trip to Rome**\n- Rome in May', 'Trip to Rome'],
  ['Based on your message, a good title would be: Trip to Rome', 'Trip to Rome'],
  ['Based on your message, here is a title: "Trip to Rome"', 'Trip to Rome'],
  ['The title is "Trip to Rome".', 'Trip to Rome'],
  ['The title is missing in the export', 'The title is missing in the export'],
  ['"Hello world" in Rust', '"Hello world" in Rust'],
  ['Rust says "hello world"', 'Rust says "hello world"'],
  ['__init__ import error', '__init__ import error'],
  ['1. FC Köln tickets', '1. FC Köln tickets'],
  ['"*Trip to Rome*."', 'Trip to Rome'],
  ['Title tags in HTML', 'Title tags in HTML'],
  ['[WIP] parser', '[WIP] parser'],
  ['', null],
])('the name in the answer %j', (raw, title) => expect(cleanTitle(raw)).toBe(title))

test('a name the person gives is not replaced on any screen, also when it is the beginning of the message', withFixture(async (fixture) => {
  const goOn = fixture.hold()
  const reply = send(fixture, { content: 'hello' })
  const { conversationId } = await fixture.speaking()
  await until(async () => (await told(fixture, conversationId)).length)
  await fixture.request(`/conversations/${conversationId}`, json('PATCH', { pinned: true }))
  expect(await told(fixture, conversationId)).toHaveLength(1)
  await fixture.request(`/conversations/${conversationId}`, json('PATCH', { title: 'hello' }))
  expect(await told(fixture, conversationId)).toEqual([{ conversationId, title: 'hello' }])
  goOn()
  await reply
  // The same by an agent.
  await send(fixture, { content: 'pears' })
  const { id } = (await fixture.db.prepare(`SELECT id FROM conversations WHERE id != ?`).bind(conversationId).first<{ id: string }>())!
  await until(async () => (await told(fixture, id)).length)
  await runChatTool({ db: fixture.db, env: {}, owner: 'me', conversationId } as ChatToolContext, 'update_chat', { id, title: 'pears' })
  expect(await told(fixture, id)).toEqual([{ conversationId: id, title: 'pears' }])
}))

test('pinning a chat in the moment it gets its name does not undo the name', withFixture(async (fixture) => {
  const nameIt = holdName(fixture)
  await send(fixture, { content: 'hello' })
  const { id } = (await chatRow(fixture))!
  // The name lands between reading the row and writing it.
  const prepare = fixture.db.prepare.bind(fixture.db)
  fixture.db.prepare = ((sql: string) => {
    if (!sql.startsWith('UPDATE conversations SET title')) return prepare(sql)
    fixture.db.prepare = prepare
    return { bind: (...args: unknown[]) => ({ run: async () => (nameIt(), await until(isNamed(fixture)), prepare(sql).bind(...args).run()) }) }
  }) as typeof fixture.db.prepare
  await fixture.request(`/conversations/${id}`, json('PATCH', { pinned: true }))
  expect(await chatRow(fixture)).toMatchObject({ title: 'A title', titled: 1 })
}))

test('a new chat gets the id the app lists it under, unless it is none or taken', async () => {
  const fixture = chatFixture()
  try {
    await ensureSchema(fixture.db)
    const start = async (draftId: unknown) => {
      const [event] = eventsOf(await (await fixture.request('/chat', json('POST', { content: 'hello', draftId }))).text())
      await fixture.settled()
      return event?.type === 'start' && event.conversation.id
    }
    const draftId = crypto.randomUUID()
    expect(await start(draftId)).toBe(draftId)
    for (const other of [draftId, '../x', 7]) expect(await start(other)).not.toBe(other as string)
    expect((await fixture.db.prepare(`SELECT id FROM conversations`).all()).results).toHaveLength(4)
  } finally {
    fixture.close()
  }
})
