// An answer written again, an edited question and a direction into a running
// reply: what the chat holds afterwards, and what the model is sent.
import { afterEach, beforeEach, expect, test } from 'bun:test'

import type { ChatEvent, Message } from '../src/shared/types'
import { repliesToday } from '../src/worker/db'
import { openDraft, recoverReplies } from '../src/worker/replyDrafts'
import { replies } from '../src/worker/replyRegistry'
import { adapterApp, until, type Said } from './adapters'

let app: Awaited<ReturnType<typeof adapterApp>>
beforeEach(async () => void (app = await adapterApp()))
afterEach(() => app.close())

const run = (sql: string, ...values: unknown[]) => app.db.prepare(sql).bind(...values).run()
const all = async <T = Record<string, unknown>>(sql: string) => (await app.db.prepare(sql).all<T>()).results
const say = async (said: Said, more: object = {}) => {
  app.state.answers.push(said)
  return app.say('chat', more)
}
/** A chat of so many questions with answers: q1, a1, q2, a2, … */
async function chat(turns = 2, more: object = {}): Promise<string> {
  let conversationId = ''
  for (let nth = 1; nth <= turns; nth++) ({ conversationId } = await say({ text: `a${nth}` }, { content: `q${nth}`, ...(conversationId ? { conversationId } : {}), ...more }))
  return conversationId
}
const words = async (id: string) => (await app.messages(id)).map((message) => message.content)
const idOf = async (id: string, content: string) => (await app.messages(id)).find((message) => message.content === content)!.id
const context = async (id: string, action: string) => expect((await app.post(`/conversations/${id}/context`, { action })).status).toBe(200)
const page = async (id: string) => (await (await app.request(`/conversations/${id}`)).json()) as { messages: Message[]; marks: { kind: string }[] }
const boundary = async () => (await all<{ summary: string; summary_up_to: number }>(`SELECT summary, summary_up_to FROM conversations`))[0]!
const last = () => app.asked.at(-1)!.body.messages as { role: string; content: unknown }[]
/** Without ids, which may hold any two letters. */
const sent = () => JSON.stringify(last()).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '')
const refused: Said = { status: 400 }
/** The rows as they lie in the database, with all that belongs to them. */
const everything = async () => JSON.stringify(await Promise.all(['messages', 'message_activity', 'message_meta', 'conversation_marks', 'turn_steering'].map((table) => all(`SELECT * FROM ${table} ORDER BY rowid`))))

/** Sends a direction while the text of the reply is being written. */
async function steered(direction: object, more: object, after: Said, before = 'Half a thought '): Promise<{ events: ChatEvent[]; conversationId: string; replyId: string }> {
  app.state.answers.push({ text: Array(60).fill(before), every: 40 }, after)
  const asked = app.asked.length
  const reply = app.start('chat', more).then(app.read)
  await until(() => app.asked.length > asked)
  await Bun.sleep(150)
  const { conversationId, replyId } = replies.running()[0]!
  expect((await app.post('/chat/steer', { conversationId, replyId, ...direction })).status).toBe(200)
  return { ...(await reply), conversationId, replyId }
}

for (const [how, fail] of [['refused', refused], ['empty', { text: ' ' }], ['only thinking', { thinking: 'Hm' }]] as const)
  test(`an edit that is ${how} changes nothing`, async () => {
    const id = await chat()
    await context(id, 'clear')
    const [before, limit] = [await everything(), await boundary()]
    const { error, events } = await say(fail, { conversationId: id, editMessageId: await idOf(id, 'q1'), content: 'other words' })
    expect(error).toBeDefined()
    expect(events[0]).toMatchObject({ type: 'start', edited: true, userMessage: { content: 'other words' } })
    expect(await everything()).toBe(before)
    expect(await boundary()).toEqual(limit)
    // What was cleared stays out of the next request.
    await say({ text: 'a3' }, { conversationId: id, content: 'q3' })
    expect(sent()).not.toContain('q2')
    expect(sent()).not.toContain('a1')
  })

test('while an edit runs the chat reads as before, and changes with the answer', async () => {
  const id = await chat()
  let goOn = () => {}
  app.state.answers.push({ text: 'new', hold: new Promise<void>((resolve) => (goOn = resolve)) })
  const reply = app.start('chat', { conversationId: id, editMessageId: await idOf(id, 'q1'), content: 'other words' }).then(app.read)
  await until(() => Boolean(replies.running()[0]?.events.some((event) => event.type === 'delta')))
  expect(await words(id)).toEqual(['q1', 'a1', 'q2', 'a2'])
  goOn()
  await reply
  expect(await words(id)).toEqual(['other words', 'new'])
  expect(sent()).not.toContain('q1')
})

test('a stopped edit keeps the words the person saw, with the new question', async () => {
  const id = await chat()
  app.state.answers.push({ text: 'new', hold: Bun.sleep(3_000) })
  const reply = app.start('chat', { conversationId: id, editMessageId: await idOf(id, 'q1'), content: 'other words' }).then(app.read)
  await until(() => Boolean(replies.running()[0]?.events.some((event) => event.type === 'delta')))
  await app.post('/chat/stop', { conversationId: id })
  await reply
  expect((await app.messages(id)).map(({ content, interrupted }) => [content, interrupted])).toEqual([['other words', false], ['new', true]])
})

test('an answer that breaks off stands below the old one, and costs neither', async () => {
  const id = await chat()
  const broken = { text: 'new', calls: [{ name: 'list_models', input: '{}' }] }
  // It writes and uses a tool, and the next request of it is refused.
  app.state.answers.push(broken)
  const edit = await say(refused, { conversationId: id, editMessageId: await idOf(id, 'q1'), content: 'other words' })
  expect(edit.error).toMatchObject({ below: true, question: { content: 'other words' } })
  expect(edit.error).not.toHaveProperty('kept')
  const list = await app.messages(id)
  expect(list.map(({ role, content, interrupted }) => [role, content, interrupted])).toEqual([
    ['user', 'q1', false], ['assistant', 'a1', false], ['user', 'q2', false], ['assistant', 'a2', false], ['user', 'other words', false], ['assistant', '', true],
  ])
  expect(list.at(-1)!.activity!.some((step) => step.kind === 'tool')).toBe(true)
  // A new try takes the place of that one alone.
  await say({ text: 'whole' }, { conversationId: id, regenerate: true })
  expect(await words(id)).toEqual(['q1', 'a1', 'q2', 'a2', 'other words', 'whole'])
})

test('an edit that was cut off by the end of the app comes back below its question', async () => {
  const id = await chat(1)
  await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES ('r', 'me', ?, 'assistant', '', ?)`, id, Date.now() + 5)
  await openDraft(app.db, 'me', { id: 'r', conversationId: id, replaces: true, asked: 'other words' }).run()
  await run(`UPDATE reply_drafts SET boot = 'earlier', text = 'half' WHERE id = 'r'`)
  await recoverReplies(app.db, 'me')
  await recoverReplies(app.db, 'me')
  expect(await words(id)).toEqual(['q1', 'a1', 'other words', 'half'])
})

test('text kept before a direction gets its question when the app ends right after it', async () => {
  const id = await chat(1)
  const at = Date.now() + 5
  await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES ('r', 'me', ?, 'assistant', '', ?)`, id, at)
  await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, interrupted, meta, created_at) VALUES ('p', 'me', ?, 'assistant', 'half', 1, '{"unfinished":true}', ?)`, id, at + 1)
  await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES ('d', 'me', ?, 'user', 'Another way', ?)`, id, at + 2)
  await openDraft(app.db, 'me', { id: 'r', conversationId: id, replaces: true, asked: 'other words' }).run()
  await run(`UPDATE reply_drafts SET boot = 'earlier' WHERE id = 'r'`)
  await recoverReplies(app.db, 'me')
  expect(await words(id)).toEqual(['q1', 'a1', 'other words', 'half', 'Another way'])
})

test('a later question without an answer is not lost to a new try of the answer before it', async () => {
  const id = await chat(1)
  await say(refused, { conversationId: id, content: 'q2' })
  const response = await app.post('/chat', { conversationId: id, regenerate: true, replyId: await idOf(id, 'a1'), model: app.models.chat })
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ error: 'unanswered' })
  expect(replies.running()).toEqual([])
  expect(await words(id)).toEqual(['q1', 'a1', 'q2'])
  // Without a reply it answers that question.
  await say({ text: 'a2' }, { conversationId: id, regenerate: true })
  expect(await words(id)).toEqual(['q1', 'a1', 'q2', 'a2'])
  await say({ text: 'again' }, { conversationId: id, regenerate: true, replyId: await idOf(id, 'a2') })
  expect(await words(id)).toEqual(['q1', 'a1', 'q2', 'again'])
})

/** Rows of a chat, written straight into the database. */
async function filled(count: number, at: (nth: number) => number): Promise<string> {
  const id = await chat(1)
  await run(`DELETE FROM messages`)
  for (let nth = 0; nth < count; nth++)
    await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES (?, 'me', ?, ?, ?, ?)`, `m${nth}`, id, nth % 2 ? 'assistant' : 'user', `text ${nth}`, at(nth))
  return id
}

test('the first question of a very long chat can be edited, with no statement of more than 100 values', async () => {
  const id = await filled(402, (nth) => 1_000 + nth)
  let most = 0
  const { prepare } = app.db
  app.db.prepare = ((sql: string) => {
    const statement = prepare(sql)
    const { bind } = statement
    return Object.assign(statement, { bind: (...values: unknown[]) => ((most = Math.max(most, values.length)), bind(...values)) })
  }) as typeof prepare
  const { message } = await say({ text: 'new' }, { conversationId: id, editMessageId: 'm0', content: 'other words' })
  expect(message!.content).toBe('new')
  expect(most).toBeLessThanOrEqual(100)
  expect(await words(id)).toEqual(['other words', 'new'])
  expect(sent()).not.toContain('text 1')
})

test('an old question in a very long chat is sent with what stood before it', async () => {
  const id = await filled(410, (nth) => 1_000 + nth)
  await say({ text: 'new' }, { conversationId: id, editMessageId: 'm4', content: 'other words' })
  expect(await words(id)).toEqual(['text 0', 'text 1', 'text 2', 'text 3', 'other words', 'new'])
  for (const text of ['text 0', 'text 3', 'other words']) expect(sent()).toContain(text)
})

test('messages of one time keep their order: an edit takes all after it, and none before', async () => {
  const id = await filled(6, () => 5_000)
  await say({ text: 'new' }, { conversationId: id, editMessageId: 'm2', content: 'other words' })
  expect(await words(id)).toEqual(['text 0', 'text 1', 'other words', 'new'])
  expect(sent()).toContain('text 1')
  expect(sent()).not.toContain('text 3')
  await say({ text: 'newer' }, { conversationId: id, regenerate: true, replyId: await idOf(id, 'new') })
  expect(await words(id)).toEqual(['text 0', 'text 1', 'other words', 'newer'])
})

test('a new answer stands last also when the chat has times from a clock that is ahead', async () => {
  const id = await filled(4, (nth) => Date.now() + 3_600_000 + nth)
  await say({ text: 'new' }, { conversationId: id, regenerate: true })
  expect(await words(id)).toEqual(['text 0', 'text 1', 'text 2', 'new'])
})

test('the lines of commands go with the part they stood in; an undo and an earlier clear stay', async () => {
  const id = await chat(1)
  await context(id, 'clear')
  await Bun.sleep(5)
  await say({ text: 'a2' }, { conversationId: id, content: 'q2' })
  await run(`INSERT INTO conversation_marks (id, owner_sub, conversation_id, kind, text, created_at) VALUES ('u', 'me', ?, 'undo', 'Undid 1 file', ?)`, id, Date.now())
  await context(id, 'clear')
  await say({ text: 'new' }, { conversationId: id, editMessageId: await idOf(id, 'q2'), content: 'other words' })
  expect((await page(id)).marks.map((mark) => mark.kind)).toEqual(['clear', 'undo'])
  expect(sent()).not.toContain('q1')
  // The next request starts where the first clear was.
  await say({ text: 'a3' }, { conversationId: id, content: 'q3' })
  expect(sent()).not.toContain('q1')
  expect(sent()).toContain('other words')
  expect(await words(id)).toEqual(['q1', 'a1', 'other words', 'new', 'q3', 'a3'])
})

test('a clear while an edit runs is not undone by it', async () => {
  const id = await chat()
  await context(id, 'clear')
  await Bun.sleep(5)
  let goOn = () => {}
  app.state.answers.push({ text: 'new', hold: new Promise<void>((resolve) => (goOn = resolve)) })
  const reply = app.start('chat', { conversationId: id, editMessageId: await idOf(id, 'q1'), content: 'other words' }).then(app.read)
  await until(() => Boolean(replies.running()[0]?.events.some((event) => event.type === 'delta')))
  await context(id, 'clear')
  const limit = await boundary()
  goOn()
  await reply
  expect(await boundary()).toEqual(limit)
  expect((await page(id)).marks).toHaveLength(1)
})

test('a side question stays one when it is answered again or edited', async () => {
  const id = await chat(1)
  await say({ text: 'aside' }, { conversationId: id, content: 'by the way', aside: true })
  const { message } = await say({ text: 'aside again' }, { conversationId: id, regenerate: true, replyId: await idOf(id, 'aside') })
  expect(message!.aside).toBe(true)
  await say({ text: 'aside edited' }, { conversationId: id, editMessageId: await idOf(id, 'by the way'), content: 'by the by' })
  expect((await app.messages(id)).map((row) => row.aside ?? false)).toEqual([false, false, true, true])
  await say({ text: 'a2' }, { conversationId: id, content: 'q2' })
  expect(sent()).toContain('a1')
  expect(sent()).not.toContain('aside')
  expect(sent()).not.toContain('by the by')
})

test('Continue tells the model what the stopped reply did, unless that was cleared', async () => {
  const id = await chat(1)
  const stop = () => run(`UPDATE messages SET interrupted = 1 WHERE content = 'a1'`)
  await stop()
  await say({ text: 'the rest' }, { conversationId: id, content: 'Continue' })
  expect(sent()).toContain('# Continuing your interrupted reply')
  expect(sent()).toContain('The partial answer so far:\\\\na1'.replace('\\\\', '\\'))
  const other = await chat(1)
  await run(`UPDATE messages SET interrupted = 1 WHERE conversation_id = ? AND role = 'assistant'`, other)
  await context(other, 'clear')
  await Bun.sleep(5)
  await say({ text: 'What?' }, { conversationId: other, content: 'Continue' })
  expect(sent()).not.toContain('a1')
})

test('a reply that only thought is still there when the chat is read again', async () => {
  const { message, conversationId } = await say({ thinking: 'Hm' })
  expect(message).toMatchObject({ content: '', interrupted: true })
  const read = async () => (await app.messages(conversationId)).at(-1)!
  expect(await read()).toMatchObject({ role: 'assistant', interrupted: true, activity: [{ kind: 'thought', text: 'Hm' }] })
  await run(`UPDATE messages SET created_at = created_at - 3600000`)
  expect(await read()).toMatchObject({ role: 'assistant' })
})

test('text on screen stays when a direction comes, marked as not finished', async () => {
  const { events, conversationId } = await steered({ content: 'Another way' }, {}, { text: 'The new way.' })
  const [question, part, direction, answer] = await app.messages(conversationId)
  expect(question!.content).toBe('Hi')
  expect(part).toMatchObject({ role: 'assistant', interrupted: true, unfinished: true })
  expect(part!.content).toStartWith('Half a thought ')
  expect(direction!.content).toBe('Another way')
  expect(answer).toMatchObject({ content: 'The new way.', interrupted: false })
  expect(answer).not.toHaveProperty('unfinished')
  const taken = events.find((event) => event.type === 'withdraw')!
  expect(taken).toMatchObject({ text: part!.content, kept: { id: part!.id }, before: direction!.id })
  expect(events.indexOf(taken)).toBeLessThan(events.findIndex((event) => event.type === 'steer'))
  const inOrder = () => {
    const at = ['Half a thought', 'You had not finished this', 'Another way'].map((text) => sent().indexOf(text))
    expect(at.every((place) => place >= 0)).toBe(true)
    expect(at).toEqual(at.toSorted((a, b) => a - b))
  }
  inOrder()
  // It is a part of one reply.
  expect(await repliesToday(app.db, 'me')).toBe(1)
  await say({ text: 'a2' }, { conversationId, content: 'q2' })
  inOrder()
})

const picture = { name: 'red.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
test('the pictures of directions go out again with a new try, and belong to the new answer', async () => {
  const { conversationId, replyId } = await steered({ content: 'Like this', images: [picture] }, {}, { text: 'Red.' })
  expect(sent()).toContain(picture.dataUrl)
  const { message } = await say({ text: 'Red again.' }, { conversationId, regenerate: true, replyId })
  expect(sent().split(picture.dataUrl)).toHaveLength(2)
  const joined = () => all(`SELECT reply_id, message_id FROM turn_steering`)
  const direction = await idOf(conversationId, 'Like this')
  expect(await joined()).toEqual([{ reply_id: message!.id, message_id: direction }])
  // Twice in a row, too.
  await say({ text: 'And again.' }, { conversationId, regenerate: true })
  expect(sent()).toContain(picture.dataUrl)
  // An edit further up takes the direction away, and its record with it.
  await say({ text: 'new' }, { conversationId, editMessageId: await idOf(conversationId, 'Hi'), content: 'Hello' })
  expect(await joined()).toEqual([])
  expect(await words(conversationId)).toEqual(['Hello', 'new'])
})

test('an edit that was directed and then refused keeps what was written, below the old answers', async () => {
  const id = await chat(1)
  await steered({ content: 'Another way' }, { conversationId: id, editMessageId: await idOf(id, 'q1'), content: 'other words' }, refused)
  const list = await app.messages(id)
  expect(list.map(({ content }) => content.slice(0, 14))).toEqual(['q1', 'a1', 'other words', 'Half a thought', 'Another way'])
  // It was generated, so it counts.
  expect(await repliesToday(app.db, 'me')).toBe(2)
})
