// What the next reply may see, what a copy of a chat brings along, and the
// count of the day's replies, which is apart from the messages.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { readChatFile } from '../src/shared/chatFile'
import { DEFAULT_MODEL } from '../src/shared/config'
import { exportChat, importChat } from '../src/worker/chatFiles'
import { runChatTool } from '../src/worker/chats'
import { chatRows, duplicateConversation } from '../src/worker/conversationOps'
import { ensureSchema, repliesToday, saveUsage, scheduledRepliesToday } from '../src/worker/db'
import type { AppContext } from '../src/worker/env'
import { account } from '../src/worker/routes/account'
import { conversationUsage, runUsageTool } from '../src/worker/usage'
import { chatFixture, eventsOf } from './chatFixture'
import { memoryD1 } from './d1'

let app: ReturnType<typeof chatFixture>
beforeEach(async () => {
  app = chatFixture()
  await ensureSchema(app.db)
})
afterEach(() => app.close())

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const run = (sql: string, ...args: unknown[]) => app.db.prepare(sql).bind(...args).run()
const all = async <T>(sql: string, ...args: unknown[]) => (await app.db.prepare(sql).bind(...args).all<T>()).results
const count = async (sql: string, ...args: unknown[]) => Number((await all<{ n: number }>(`SELECT COUNT(*) AS n ${sql}`, ...args))[0]!.n)
const send = (path: string, json: object, method = 'POST') => app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })
const say = async (json: object) => eventsOf(await (await send('/chat', json)).text())
const context = (json: object) => send('/conversations/c/context', json)
const chat = (id = 'c', at = 1) => run(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?, 'me', 'Chat', ?, ?, ?)`, id, DEFAULT_MODEL, at, at)
const message = (n: number, aside = 0, id = `m${n}`) =>
  run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at, aside) VALUES (?, 'me', 'c', ?, ?, ?, ?)`, id, n % 2 ? 'assistant' : 'user', `story${n}`, 10 + n, aside)
const stories = async (from: number, to: number) => {
  for (let n = from; n < to; n++) await message(n)
}
/** What the next reply is asked with, of the stories. */
const seen = async () => {
  await say({ conversationId: 'c', content: 'go on' })
  return [...new Set(JSON.stringify(app.prompts.at(-1)).match(/story\d+|RECAP/g) ?? [])]
}
const row = async () => (await all<{ summary: string; summary_up_to: number }>(`SELECT summary, summary_up_to FROM conversations WHERE id = 'c'`))[0]!
/** Holds the model that writes summaries; `asked` once it has the question. */
const heldSummary = () => {
  let finish = () => {}
  const until = new Promise<void>((resolve) => (finish = resolve))
  app.summaries.answer = async () => (await until, 'RECAP')
  return { finish, asked: async () => { while (!app.summaries.asked.length) await Bun.sleep(5) } }
}

test('/cut counts only what is still in the context', async () => {
  await chat()
  await stories(0, 8)
  await context({ action: 'clear' })
  const { summary_up_to: floor } = await row()
  for (const n of [8, 9]) await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES (?, 'me', 'c', 'user', ?, ?)`, `m${n}`, `story${n}`, floor + n)
  expect(await (await context({ action: 'cut', keep: 4 })).json()).toMatchObject({ cut: 0, kept: 2 })
  expect((await row()).summary_up_to).toBe(floor)
  expect(await (await context({ action: 'cut', keep: 1 })).json()).toMatchObject({ cut: 1, kept: 1 })
  expect(await seen()).toEqual(['story9'])
})

test('/cut leaves a summary alone when nothing is cut, and does not count asides', async () => {
  await chat()
  await stories(0, 6)
  await message(6, 1)
  await run(`UPDATE conversations SET summary = 'RECAP', summary_up_to = 12 WHERE id = 'c'`)
  expect(await (await context({ action: 'cut', keep: 3 })).json()).toMatchObject({ cut: 0, kept: 3 })
  expect(await row()).toEqual({ summary: 'RECAP', summary_up_to: 12 })
  expect(await (await context({ action: 'cut', keep: 2 })).json()).toMatchObject({ cut: 1, kept: 2 })
  expect(await row()).toEqual({ summary: '', summary_up_to: 13 })
})

for (const [how, change] of Object.entries({
  '/clear': () => context({ action: 'clear' }),
  '/cut': () => context({ action: 'cut', keep: 1 }),
  'an edit of what it sums up': () => run(`UPDATE messages SET content = 'other' WHERE id = 'm0'`),
  'a removal of what it sums up': () => run(`DELETE FROM messages WHERE id = 'm1'`),
})) {
  test(`a /compact that ends after ${how} changes nothing and says so`, async () => {
    await chat()
    await stories(0, 8)
    const summary = heldSummary()
    const compacting = context({ action: 'compact' })
    await summary.asked()
    await change()
    const before = await row()
    summary.finish()
    const answer = await compacting
    expect(answer.status).toBe(409)
    expect(((await answer.json()) as { message: string }).message).toContain('not compacted')
    expect(await row()).toEqual(before)
    expect(await count(`FROM conversation_marks WHERE kind = 'compact'`)).toBe(0)
  })
}

test('a summary that a reply makes on its way does not undo a /clear either', async () => {
  await chat()
  for (let n = 0; n < 12; n++) await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES (?, 'me', 'c', ?, ?, ?)`, `m${n}`, n % 2 ? 'assistant' : 'user', `story${n} ${'long '.repeat(8_000)}`, 10 + n)
  await run(`UPDATE conversations SET titled = 1`)
  await run(`INSERT INTO user_settings (owner_sub, compact_at, updated_at) VALUES ('me', 64000, 1)`)
  const summary = heldSummary()
  const reply = say({ conversationId: 'c', content: 'go on' })
  await summary.asked()
  await context({ action: 'clear' })
  const before = await row()
  summary.finish()
  await reply
  expect(await row()).toEqual(before)
}, 20_000)

test('/compact keeps asides from the model that sums up', async () => {
  await chat()
  await message(0, 1)
  await message(1, 1)
  await stories(2, 9)
  expect(await (await context({ action: 'compact' })).json()).toMatchObject({ summarized: 7, kept: 0 })
  const asked = JSON.stringify(app.summaries.asked)
  expect(asked).toContain('story2')
  expect(asked).not.toMatch(/story[01]\b/)
})

test('a regenerated reply counts again, and copies, imports and deletions change nothing', async () => {
  const first = await say({ content: 'Hi' })
  const { conversationId } = (first.at(-1) as { message: { conversationId: string } }).message
  expect(await repliesToday(app.db, 'me')).toBe(1)
  const again = await say({ conversationId, regenerate: true })
  expect(again.at(-1)).toMatchObject({ type: 'done', usage: { used: 2 } })
  expect(await repliesToday(app.db, 'me')).toBe(2)
  await send(`/conversations/${conversationId}/duplicate`, {})
  const file = readChatFile(await new Response((await exportChat(app.env, app.db, 'me', conversationId))!.file).text())
  await importChat(app.env, app.db, 'me', file)
  expect(await repliesToday(app.db, 'me')).toBe(2)
  await app.request(`/conversations/${conversationId}`, { method: 'DELETE' })
  expect(await repliesToday(app.db, 'me')).toBe(2)
  app.fail(true)
  await say({ content: 'Refused' })
  expect(await repliesToday(app.db, 'me')).toBe(2)
})

test('a database from before the count starts with the replies of its day, once', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  await db.batch([db.prepare(`DELETE FROM generations`)])
  const at = Date.now()
  const old = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run()
  const reply = (id: string, conversation: string, when: number, scheduled = 0) => old(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at, scheduled) VALUES (?, 'me', ?, 'assistant', 'x', ?, ?)`, id, conversation, when, scheduled)
  for (const [id, began, imported] of [['own', 1, 0], ['copy', at + 5, 0], ['file', 1, at + 5]]) await old(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, imported_at) VALUES (?, 'me', '', '', ?, 1, ?)`, id, began, imported)
  await reply('a', 'own', at)
  await reply('b', 'own', at, 1)
  await reply('yesterday', 'own', at - 86_400_000)
  await reply('copied', 'copy', at)
  await reply('brought', 'file', at)
  await old(`INSERT INTO message_usage (message_id, owner_sub, model, conversation_id, spent_at) VALUES ('replaced', 'me', '', 'own', ?)`, at)
  await old(`INSERT INTO side_usage (id, owner_sub, conversation_id, kind, model, created_at) VALUES ('thrown', 'me', 'own', 'discarded', '', ?)`, at)
  /** The same database at the next start of the app. */
  const restarted = async () => {
    const next = { prepare: db.prepare, batch: db.batch } as D1Database
    await ensureSchema(next)
    return [await repliesToday(next, 'me'), await scheduledRepliesToday(next, 'me')]
  }
  expect(await restarted()).toEqual([4, 1])
  await reply('later', 'own', at)
  expect(await restarted()).toEqual([4, 1])
})

test('a copy made during a reply has neither its row nor a count of it, but the pictures of its directions', async () => {
  const goOn = app.hold()
  const reply = say({ content: 'Hi' })
  const running = await app.speaking()
  const steered = await send('/chat/steer', { conversationId: running.conversationId, replyId: running.replyId, content: 'look', images: [{ name: 'dot.png', dataUrl: PIXEL }] })
  expect(steered.status).toBe(200)
  const copy = (await duplicateConversation(app.env, app.db, 'me', running.conversationId))!
  expect(await all(`SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY created_at`, copy.id)).toEqual([{ role: 'user', content: 'Hi' }, { role: 'user', content: 'look' }])
  expect(await repliesToday(app.db, 'me')).toBe(1)
  // Nothing in the copy waits to be answered.
  expect(await all(`SELECT taken FROM turn_steering WHERE conversation_id = ?`, copy.id)).toEqual([{ taken: 1 }])
  expect(await new Response((await exportChat(app.env, app.db, 'me', copy.id))!.file).text()).toContain(PIXEL)
  goOn()
  await reply
  await app.settled()

  const done = (await duplicateConversation(app.env, app.db, 'me', running.conversationId))!
  const [direction] = await all<{ id: string; reply: string; words: string }>(
    `SELECT s.id, r.role AS reply, m.content AS words FROM turn_steering s JOIN messages r ON r.id = s.reply_id AND r.conversation_id = s.conversation_id JOIN messages m ON m.id = s.message_id AND m.conversation_id = s.conversation_id WHERE s.conversation_id = ?`,
    done.id,
  )
  expect(direction).toMatchObject({ reply: 'assistant', words: 'look' })
  const file = readChatFile(await new Response((await exportChat(app.env, app.db, 'me', done.id))!.file).text())
  expect(file.messages.find((item) => item.content === 'look')).toMatchObject({ joined: file.messages.findLast((item) => item.role === 'assistant')!.id, pictures: [{ dataUrl: PIXEL }] })
})

test('a copy of an empty chat keeps its marks', async () => {
  await chat()
  await context({ action: 'clear' })
  const copy = (await duplicateConversation(app.env, app.db, 'me', 'c'))!
  expect(await count(`FROM conversation_marks WHERE conversation_id = ? AND kind = 'clear'`, copy.id)).toBe(1)
})

test('what a copy brought is spent once in the reports', async () => {
  await chat()
  await stories(0, 2)
  await saveUsage(app.db, 'me', 'm1', 'glm-5.3', { prompt: 100, completion: 10 }, 0.5, { calls: 0, tokens: 0, requests: [{ prompt: 100, completion: 10 }] })
  const copy = (await duplicateConversation(app.env, app.db, 'me', 'c'))!
  const { totals } = JSON.parse((await runUsageTool(app.db, 'me', 'chat_usage', {}))!.output!) as { totals: object }
  expect(totals).toMatchObject({ replies: 1, totalTokens: 110, cost: 0.5 })
  expect(await conversationUsage(app.db, 'me', 'c', async () => 0)).toMatchObject({ tokens: 110, cost: 0.5 })
  expect(await conversationUsage(app.db, 'me', copy.id, async () => 0)).toMatchObject({ tokens: 0, cost: 0 })
})

test('a reply that ends after its chat was deleted leaves nothing', async () => {
  const goOn = app.hold()
  const reply = say({ content: 'Hi' })
  const { conversationId, replyId } = await app.speaking()
  // As when the reply did not stop in time.
  await app.db.batch(chatRows(app.db, 'me', conversationId))
  await run(`INSERT INTO background_tasks (id, owner_sub, conversation_id, reply_id, kind, title, started_at) VALUES ('t', 'me', ?, ?, 'chat', 'Late', 1)`, conversationId, replyId)
  goOn()
  await reply
  await app.settled()
  for (const table of ['messages', 'message_usage', 'message_meta', 'message_activity', 'side_usage', 'background_tasks', 'turn_steering', 'reply_drafts', 'conversations']) expect([table, await count(`FROM ${table}`)]).toEqual([table, 0])
  expect(await repliesToday(app.db, 'me')).toBe(1)
})

test('deleting all chats takes their rules, and leaves the others', async () => {
  await chat()
  for (const [scope, place] of [['chat', 'c'], ['everywhere', '']]) await run(`INSERT INTO permission_rules (id, owner_sub, effect, tool, scope, place, created_at) VALUES (?, 'me', 'allow', 'x', ?, ?, 1)`, scope, scope, place)
  const routes = new Hono<AppContext>()
  routes.use('*', async (c, next) => {
    c.set('db', app.db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  routes.route('/', account)
  expect((await routes.request('/account/conversations', { method: 'DELETE' }, app.env)).status).toBe(200)
  expect(await all(`SELECT scope FROM permission_rules`)).toEqual([{ scope: 'everywhere' }])
})

/** Runs `during` after the next read of the chat's row and before what follows. */
const interrupt = (during: () => Promise<unknown>) => {
  const { prepare } = app.db
  let done = false
  app.db.prepare = ((sql: string) => {
    if (!done && sql.startsWith('UPDATE conversations SET title')) {
      done = true
      const statement = prepare(sql)
      return { bind: (...args: unknown[]) => ({ run: async () => (await during(), statement.bind(...args).run()) }) }
    }
    return prepare(sql)
  }) as typeof prepare
}

test('two changes of a chat at once both stay', async () => {
  await chat()
  const now = () => all(`SELECT pinned, archived, workdir, project_id, model FROM conversations`)
  interrupt(() => run(`UPDATE conversations SET pinned = 1, archived = 1, project_id = 'p'`))
  expect((await send('/conversations/c', { workdir: '/tmp' }, 'PATCH')).status).toBe(200)
  expect(await now()).toEqual([{ pinned: 1, archived: 1, workdir: '/tmp', project_id: 'p', model: DEFAULT_MODEL }])
  interrupt(() => run(`UPDATE conversations SET workdir = '/a', project_id = 'q', model = 'other'`))
  await runChatTool({ db: app.db, env: app.env, owner: 'me', conversationId: 'x' } as never, 'update_chat', { id: 'c', pinned: false })
  expect(await now()).toEqual([{ pinned: 0, archived: 1, workdir: '/a', project_id: 'q', model: 'other' }])
  expect((await send('/conversations/c', { workdir: null, projectId: null, archived: false }, 'PATCH')).status).toBe(200)
  expect(await now()).toEqual([{ pinned: 0, archived: 0, workdir: null, project_id: null, model: 'other' }])
})
