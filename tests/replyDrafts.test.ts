// The app is closed while an agent works: what it did must be in the chat at the next start.
import { afterAll, beforeAll, expect, test } from 'bun:test'

import type { ActivityStep, Message } from '../src/shared/types'
import { deleteConversation } from '../src/worker/conversationOps'
import { ensureSchema, saveUsage } from '../src/worker/db'
import { dropDraft, keepDraft, openDraft, recoverReplies, type ReplyDraft } from '../src/worker/replyDrafts'
import { chatFixture } from './chatFixture'
import { memoryD1 } from './d1'

let app: ReturnType<typeof chatFixture>
beforeAll(async () => {
  app = chatFixture()
  await ensureSchema(app.db)
})
afterAll(() => app.close())

const tool = (status: string): ActivityStep => ({ kind: 'tool', tool: { id: 'c1', name: 'write_file', status, input: { path: 'hat.lua' } }, startedAt: 1, ms: 5 })
const draftOf = (text: string, steps: ActivityStep[] = []): ReplyDraft => ({ text, steps, durationMs: 4_000, model: 'm', usage: { prompt: 100, completion: 20 }, cost: 0.5, work: { calls: 1, tokens: 3 } })

/** A chat whose reply was being written when the app ended. */
async function left(draft: ReplyDraft | null, { replaces = false } = {}) {
  const db = memoryD1()
  await ensureSchema(db)
  const row = (id: string, role: string, content: string, at: number) =>
    db.prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at) VALUES (?, 'me', 'c', ?, ?, 'm', ?)`).bind(id, role, content, at).run()
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c', 'me', 'Hat', 'm', 1, 1)`).run()
  await row('q', 'user', 'make a hat', 1)
  if (replaces) await row('old', 'assistant', 'the old answer', 2)
  await row('r', 'assistant', '', 3)
  await openDraft(db, 'me', { id: 'r', conversationId: 'c', replaces }).run()
  if (draft) {
    const kept = keepDraft(db, 'me', 'r', () => draft, 5)
    await Bun.sleep(40)
    // The process ends here: `close` never runs. Only the timer has to go.
    const row = await db.prepare(`SELECT * FROM reply_drafts`).first<Record<string, unknown>>()
    await kept.close()
    await openDraft(db, 'me', { id: 'r', conversationId: 'c', replaces }).run()
    await db.prepare(`UPDATE reply_drafts SET text = ?, steps = ?, duration_ms = ?, spent = ?, saved_at = ?`).bind(row!.text, row!.steps, row!.duration_ms, row!.spent, row!.saved_at).run()
  }
  await db.prepare(`UPDATE reply_drafts SET boot = 'earlier'`).run()
  const messages = async () => (await db.prepare(`SELECT id, content, interrupted FROM messages ORDER BY created_at, rowid`).all<{ id: string; content: string; interrupted: number }>()).results
  const drafts = async () => (await db.prepare(`SELECT id FROM reply_drafts`).all()).results.length
  return { db, messages, drafts }
}

test('a reply cut off by the end of the app is back in its chat, with its work', async () => {
  const goOn = app.hold()
  const sent = Promise.resolve(app.request('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'make a hat' }) })).then((answer) => answer.text())
  const { conversationId, replyId } = await app.speaking()
  let text = ''
  for (let at = 0; at < 60 && !text; at++) {
    await Bun.sleep(100)
    text = (await app.db.prepare(`SELECT text FROM reply_drafts WHERE id = ?`).bind(replyId).first<{ text: string }>())?.text ?? ''
  }
  expect(text).toBe('one ')
  // Not while it runs: the app follows it live.
  await recoverReplies(app.db, 'me')
  const read = async () => ((await (await app.request(`/conversations/${conversationId}`)).json()) as { messages: Message[] }).messages
  expect((await read()).map((message) => message.role)).toEqual(['user'])
  await app.db.prepare(`UPDATE reply_drafts SET boot = 'earlier'`).run()
  await recoverReplies(app.db, 'me')
  expect((await read()).map(({ role, content, interrupted }) => [role, content, interrupted])).toEqual([['user', 'make a hat', false], ['assistant', 'one ', true]])
  goOn()
  await sent
  await app.settled()
  // One that did go on ends as always, and leaves no draft.
  expect((await read()).map(({ content, interrupted }) => [content, interrupted])).toEqual([['make a hat', false], ['one two', false]])
  expect((await app.db.prepare(`SELECT id FROM reply_drafts`).all()).results).toEqual([])
}, 15_000)

test('its steps come along, and a tool that was running does not run for ever', async () => {
  const { db, messages, drafts } = await left(draftOf('half', [tool('completed'), tool('running')]))
  await recoverReplies(db, 'me')
  await recoverReplies(db, 'me')
  expect(await messages()).toEqual([{ id: 'q', content: 'make a hat', interrupted: 0 }, { id: 'r', content: 'half', interrupted: 1 }])
  const { steps } = (await db.prepare(`SELECT steps FROM message_activity WHERE message_id = 'r'`).first<{ steps: string }>())!
  expect((JSON.parse(steps) as { tool: { status: string } }[]).map((step) => step.tool.status)).toEqual(['completed', 'error'])
  expect(await db.prepare(`SELECT tokens, cost FROM conversations`).first<object>()).toEqual({ tokens: 120, cost: 0.5 })
  expect(await drafts()).toBe(0)
})

test('one that had not begun is shown as stopped, so it can be continued', async () => {
  const { db, messages } = await left(null)
  await recoverReplies(db, 'me')
  expect((await messages())[1]).toEqual({ id: 'r', content: '', interrupted: 1 })
})

test('an attempt to replace an answer never costs that answer', async () => {
  const empty = await left(null, { replaces: true })
  await recoverReplies(empty.db, 'me')
  expect((await empty.messages()).map((message) => message.id)).toEqual(['q', 'old'])
  const some = await left(draftOf('new'), { replaces: true })
  await recoverReplies(some.db, 'me')
  expect((await some.messages()).map((message) => message.id)).toEqual(['q', 'old', 'r'])
})

test('a reply that was saved stays as it is', async () => {
  const { db, messages, drafts } = await left(draftOf('half'))
  await db.prepare(`UPDATE messages SET content = 'whole' WHERE id = 'r'`).run()
  await saveUsage(db, 'me', 'r', 'm', { prompt: 7, completion: 7 }, 1)
  await recoverReplies(db, 'me')
  expect((await messages())[1]).toEqual({ id: 'r', content: 'whole', interrupted: 0 })
  expect(await db.prepare(`SELECT tokens FROM conversations`).first<object>()).toEqual({ tokens: 14 })
  expect(await drafts()).toBe(0)
})

test('a draft goes with its chat, and is not written again', async () => {
  const { db, drafts } = await left(draftOf('half'))
  await deleteConversation({} as never, db, 'me', 'c')
  expect(await drafts()).toBe(0)
  const kept = keepDraft(db, 'me', 'r', () => draftOf('late'), 5)
  await Bun.sleep(30)
  expect(await drafts()).toBe(0)
  await kept.close()
  await dropDraft(db, 'me', 'r').run()
})
