import { afterEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { MAX_CHAT_ROWS, MAX_CLOUD_CHAT_FILE, MAX_HELPERS, readChatFile, strictTimes, withoutFileKey, type ChatFile } from '../src/shared/chatFile'
import { DEFAULT_MODEL } from '../src/shared/config'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { chatFiles } from '../src/worker/routes/chatFiles'
import { memoryD1 } from './d1'

const KEY = 'a1b2c3d4'.repeat(4)
const picture = 'data:image/png;base64,iVBORw0KGgo='
const OLD = Date.parse('2026-03-01T10:00:00Z')

const closers: (() => void)[] = []
afterEach(() => closers.splice(0).forEach((close) => close()))

async function world(cloud = false) {
  const service = Bun.serve({ port: 0, fetch: ({ url }) => (url.includes(KEY) ? new Response(Buffer.from('iVBORw0KGgo=', 'base64'), { headers: { 'content-type': 'image/png' } }) : Response.json({}, { status: 404 })) })
  closers.push(() => void service.stop(true))
  const db = memoryD1()
  await ensureSchema(db)
  const env = { OPENAI_API_KEY: 'sk-x', SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}`, ...(cloud ? { SERVICE: async () => Response.json({}, { status: 404 }) } : {}) } as Env
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' })
    await next()
  })
  app.route('/conversations', chatFiles)
  const request = async (path: string, init?: RequestInit) => app.request(`/conversations${path}`, init, env)
  const insert = (table: string, row: Record<string, unknown>) =>
    db
      .prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`)
      .bind(...Object.values(row))
      .run()
  const rows = async <T = Record<string, unknown>>(sql: string, ...args: unknown[]) => (await db.prepare(sql).bind(...args).all<T>()).results
  return {
    db,
    request,
    insert,
    rows,
    said: async (response: Response) => [response.status, ((await response.json()) as { message: string }).message] as const,
    chat: (over: object = {}) => insert('conversations', { id: 'c1', owner_sub: 'me', title: 'Chat', model: DEFAULT_MODEL, created_at: OLD, updated_at: OLD, ...over }),
    message: (row: object) => insert('messages', { owner_sub: 'me', conversation_id: 'c1', role: 'user', model: null, ...row }),
    exported: async (id: string) => (await request(`/${id}/file`)).text(),
    imported: async (file: unknown) => {
      const response = await request('/import', { method: 'POST', body: typeof file === 'string' ? file : JSON.stringify(file) })
      const body = (await response.json()) as { conversation?: { id: string }; message?: string }
      if (!body.conversation) throw new Error(body.message)
      return body.conversation.id
    },
  }
}

const small = (over: object = {}) => ({
  format: 'sir-code-chat',
  version: 1,
  exportedAt: OLD,
  chat: { id: 'x1', title: 'Small', model: DEFAULT_MODEL, createdAt: OLD, updatedAt: OLD },
  messages: [{ id: 'm1', role: 'user', content: 'Hi', createdAt: OLD }],
  marks: [],
  helpers: [],
  ...over,
})

/** A file without what an import has to change: the ids, and when it was made. */
const plain = (text: string) => {
  const file = JSON.parse(text) as ChatFile
  let out = JSON.stringify({ ...file, exportedAt: 0, chat: { ...file.chat, updatedAt: 0 } })
  for (const [n, id] of [file.chat.id, ...file.messages.map((message) => message.id), ...file.helpers.map((helper) => helper.id)].entries()) out = out.replaceAll(`"${id}"`, `"#${n}"`)
  return JSON.parse(out) as ChatFile
}

test('no text of a file has the key of the preview addresses, whatever its field and letters', async () => {
  const { chat, message, insert, exported } = await world()
  const url = `http://127.0.0.1:4319/preview/${KEY}/secret.png`
  await chat({ title: url.replace('127.0.0.1', 'h'), summary: url })
  await message({ id: 'u', content: `${url.toUpperCase()} and http://h/preview/${KEY}`, created_at: OLD })
  await message({ id: 'a', role: 'assistant', content: `http%3A%2F%2Fh%2Fpreview%2F${KEY}%2Fx.png`, created_at: OLD + 1 })
  const tool = { id: 't', name: `x ${url}`, status: 'completed', input: { [url]: [url], raw: `{"a":"http:\\/\\/h\\/preview\\/${KEY}\\/x"}` }, output: url, title: url, attachments: [{ name: `h/preview/${KEY}/x`, kind: 'image', bytes: 1, mediaType: 'image/png', caption: `A picture of ${url}`, url }] }
  await insert('message_activity', { message_id: 'a', owner_sub: 'me', steps: JSON.stringify([{ kind: 'thought', text: url, startedAt: 1, ms: 1 }, { kind: 'tool', startedAt: 1, ms: 1, tool }]), duration_ms: 1 })
  await insert('turn_steering', { id: 's', owner_sub: 'me', conversation_id: 'c1', reply_id: 'a', message_id: 'u', images: JSON.stringify([{ name: url, dataUrl: picture }]), created_at: OLD, taken: 1 })
  await insert('conversation_marks', { id: 'k', owner_sub: 'me', conversation_id: 'c1', kind: 'cut', text: url, created_at: OLD })
  await insert('side_usage', { id: 'su', owner_sub: 'me', conversation_id: 'c1', kind: 'title', title: url, model: url, prompt_tokens: 1, created_at: OLD })
  await insert('subagents', { id: 'h', owner_sub: 'me', conversation_id: 'c1', depth: 1, title: url, task: url, model: 'm', status: 'idle', result: url, created_at: OLD, updated_at: OLD })
  const text = await exported('c1')
  expect(text.toLowerCase()).not.toContain(KEY)
  const file = readChatFile(text)
  expect(file.chat.title).toBe('http://h:4319/preview/…/secret.png')
  const step = file.messages[1]!.activity![1]!
  expect(step.kind === 'tool' && step.tool.attachments).toEqual([{ name: 'h/preview/…/x', kind: 'image', bytes: 1, mediaType: 'image/png', caption: 'A picture of http://127.0.0.1:4319/preview/…/secret.png', dataUrl: picture }])
  // Other addresses stay, and a long run of backslashes takes no time.
  for (const same of ['/preview/readme/x', `/previews/${KEY}`, '\\'.repeat(300_000)]) expect(withoutFileKey(same)).toBe(same)
})

test('what is exported can be imported again and exports as the same', async () => {
  const { chat, message, insert, rows, exported, imported } = await world()
  await chat({ title: 'Trip 😀 “x”', summary_up_to: OLD + 5 })
  const own = { owner_sub: 'me', conversation_id: 'c1' }
  const ahead = Date.now() + 3_600_000
  const shown = (label: string, ref: string) => `@[${label}](attachment:${ref})`
  await message({ id: 'u1', content: `\u0000\ud800 "quotes" \\ \u2028 ${shown('n'.repeat(120), 'gone.0')} ${shown('a\\]b.png', 'local-7')} and ${shown('again', 'gone.0')}`, created_at: OLD })
  // The same times, as the parts of a fast reply have them.
  await message({ id: 'a1', role: 'assistant', content: 'One', model: 'm', created_at: OLD })
  await insert('message_usage', { message_id: 'a1', owner_sub: 'me', model: 'm' })
  await insert('message_activity', { message_id: 'a1', owner_sub: 'me', duration_ms: 5, steps: JSON.stringify([
    { kind: 'tool', startedAt: 1, ms: 1, tool: { id: 'x', name: 'n'.repeat(300), status: 'running', input: null, title: 't'.repeat(2_000), attachments: [null, { name: 'a\nb', kind: 'odd', bytes: -1, mediaType: 'x', caption: 'c'.repeat(3_000) }, { name: 'p.png', kind: 'image', bytes: 6, mediaType: 'image/webp', url: `http://h/preview/${KEY}/p.png` }] } },
    { kind: 'later kind', text: 'x' },
  ]) })
  await message({ id: 'u2', content: 'Bluer', created_at: OLD })
  await message({ id: 'u3', content: '', created_at: OLD + 1 })
  await message({ id: 'u4', content: 'A lost direction', created_at: OLD + 6 })
  await message({ id: 'n1', content: 'A card', kind: 'message', meta: JSON.stringify({ from: { kind: 'chat', id: 'c1', title: 'Me' } }), created_at: ahead })
  await message({ id: 'n2', content: 'A card', kind: 'task', meta: 'broken', created_at: ahead })
  await message({ id: 'a2', role: 'assistant', content: '', interrupted: 1, created_at: ahead + 5 })
  const steer = (id: string, reply_id: string, message_id: string) => insert('turn_steering', { id, ...own, reply_id, message_id, images: JSON.stringify([{ name: `${'long '.repeat(30)}[x].png`, dataUrl: picture }]), created_at: OLD, taken: 1 })
  await steer('s1', 'a1', 'u2')
  // The reply of this one is gone.
  await steer('s2', 'nobody', 'u4')
  for (const [n, at] of [OLD, OLD + 5, ahead + 9].entries()) await insert('conversation_marks', { id: `k${n}`, ...own, kind: 'clear', text: `${n} ${'z'.repeat(5_000)}`, created_at: at })
  await insert('subagents', { id: 'h', ...own, parent_id: 'gone', depth: 2, title: '', task: '', model: 'm', effort: 'odd', status: 'waiting', created_at: OLD, updated_at: ahead })
  await insert('subagent_messages', { id: 'hm', owner_sub: 'me', subagent_id: 'h', role: 'assistant', content: 'x', meta: '{"tools":"no","notice":null}', created_at: ahead })

  const first = await exported('c1')
  const id = await imported(first)
  const second = await exported(id)
  expect(plain(second).messages).toEqual(plain(first).messages)
  // A parent that is not in the file is no parent.
  expect({ ...plain(second), helpers: [] }).toEqual({ ...plain(first), helpers: [] })
  expect(plain(await exported(await imported(second)))).toEqual(plain(second))

  const file = readChatFile(first)
  expect(file.messages.map((entry) => entry.pictures?.length ?? 0)).toEqual([0, 0, 1, 0, 1, 0, 0, 0])
  expect(file.messages[2]!.joined).toBe('a1')
  expect(file.messages[4]).not.toHaveProperty('joined')
  expect(file.messages[4]!.content).toContain('A lost direction\n\n@[')
  // The direction is still one after the import, with its picture beside it.
  const [steered, ...others] = await rows(`SELECT s.kind, s.reply_id = r.id AS joins, s.images FROM turn_steering s JOIN messages r ON r.conversation_id = s.conversation_id AND r.content = 'One' WHERE s.conversation_id = ?`, id)
  expect(others).toEqual([])
  expect(steered).toMatchObject({ kind: '', joins: 1, images: expect.stringContaining('"picture"') })
})

test('a picture beside a direction is not taken for one of the same name that was gone', async () => {
  const { exported, imported } = await world()
  const messages = [
    { id: 'a', role: 'assistant', content: 'x', createdAt: OLD },
    { id: 'u', role: 'user', content: 'Like @[a.png](attachment:local-1)', createdAt: OLD + 1, joined: 'a', pictures: [{ ref: '', name: 'a.png', dataUrl: picture }] },
  ]
  const second = readChatFile(await exported(await imported(small({ messages })))).messages[1]!
  expect([second.content, second.pictures]).toEqual([messages[1]!.content, messages[1]!.pictures!])
})

test('what was cleared or cut stays out of the prompt after an import', async () => {
  const { chat, message, rows, exported, imported } = await world()
  await chat({ summary: '', summary_up_to: OLD + 1 })
  for (const n of [0, 1, 2]) await message({ id: `u${n}`, content: `${n}`, created_at: OLD + n })
  const left = async () => rows(`SELECT m.content FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.id = ? AND m.created_at > c.summary_up_to`, await imported(await exported('c1')))
  expect(await left()).toEqual([{ content: '2' }])
  await message({ id: 'u3', content: '3', created_at: OLD + 2 })
  expect(await left()).toEqual([{ content: '2' }, { content: '3' }])
})

test('messages keep their order in times that differ, also those from a clock that is ahead', async () => {
  const { rows, imported } = await world()
  const now = Date.now()
  const file = (times: number[], over: object = {}) => small({ messages: times.map((createdAt, n) => ({ id: `m${n}`, role: n % 2 ? 'assistant' : 'user', content: `${n}`, createdAt })), ...over })
  for (const times of [[1, 2, 3, 4].map((n) => now + n * 60_000), [OLD, OLD, OLD, OLD], [0, 0, 0, 0], [OLD, now + 1e6, now + 1e6, now + 2e6], [now, now, now, now]]) {
    const id = await imported(file(times))
    const found = await rows<{ content: string; created_at: number }>(`SELECT content, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC`, id)
    expect(found.map((row) => row.content)).toEqual(['3', '2', '1', '0'])
    expect(new Set(found.map((row) => row.created_at)).size).toBe(4)
    expect(found[0]!.created_at).toBeLessThan(Date.now())
    // The first one is where an edit removes everything after it.
    expect(await rows(`SELECT 1 FROM messages WHERE conversation_id = ? AND created_at > ?`, id, found[3]!.created_at)).toHaveLength(3)
  }
  // Times that are good stay as they are.
  const good = [OLD, OLD + 1, OLD + 60_000]
  expect(readChatFile(JSON.stringify(file(good))).messages.map((entry) => entry.createdAt)).toEqual(good)
  // A summary and a mark stay between the same two messages.
  const moved = readChatFile(JSON.stringify(file([now + 10, now + 20, now + 20, now + 30], { chat: { id: 'x', title: 'T', summary: 's', summaryUpTo: now + 20 }, marks: [{ kind: 'cut', text: 'c', createdAt: now + 15 }] })))
  const at = moved.messages.map((entry) => entry.createdAt)
  expect(moved.chat.summaryUpTo).toBe(at[2]!)
  expect(moved.marks[0]!.createdAt).toBe(at[0]!)
})

test('strict times move as little as they can', () => {
  expect(strictTimes([5, 5, 9], 100).times).toEqual([4, 5, 9])
  expect(strictTimes([0, 0, 500, 600], 100).times).toEqual([1, 2, 98, 99])
  const { place } = strictTimes([10, 20], 100)
  expect([0, 5, 10, 15, 20, 500].map(place)).toEqual([0, 5, 10, 15, 20, 99])
  expect(strictTimes([], 100).place(500)).toBe(99)
})

test('an id is only a name among its own kind', async () => {
  const { rows, imported } = await world()
  const helper = (id: string, parentId: string | null) => ({ id, parentId, title: `${id} of ${parentId}`, task: 't', model: 'm', status: 'idle', createdAt: OLD, updatedAt: OLD, messages: [] })
  const card = (id: string, kind: string, from: string) => ({ id, role: 'user', content: id, createdAt: OLD, kind: 'message', meta: { from: { kind, id: from, title: 'F' } } })
  const id = await imported(small({
    chat: { id: 'x', title: 'T', model: DEFAULT_MODEL, createdAt: OLD, updatedAt: OLD, spent: [{ kind: 'helper', helper: 'x', prompt: 1, createdAt: OLD }] },
    messages: [{ id: 'x', role: 'assistant', content: 'reply', createdAt: OLD }, { id: 'u', role: 'user', content: 'direction', createdAt: OLD, joined: 'x' }, card('c1', 'subagent', 'x'), card('c2', 'chat', 'x'), card('c3', 'chat', 'u')],
    helpers: [helper('y', 'x'), helper('x', null), helper('u', 'c1')],
  }))
  const one = async (sql: string) => Object.values((await rows(sql, id))[0]!)[0]
  const reply = await one(`SELECT id FROM messages WHERE conversation_id = ? AND content = 'reply'`)
  const scout = await one(`SELECT id FROM subagents WHERE conversation_id = ? AND title = 'x of null'`)
  expect(new Set([reply, scout, id]).size).toBe(3)
  expect(await one(`SELECT parent_id FROM subagents WHERE conversation_id = ? AND title = 'y of x'`)).toBe(scout)
  expect(await one(`SELECT parent_id FROM subagents WHERE conversation_id = ? AND title = 'u of c1'`)).toBeNull()
  expect(await one(`SELECT ref_id FROM side_usage WHERE conversation_id = ?`)).toBe(scout)
  expect(await one(`SELECT reply_id FROM turn_steering WHERE conversation_id = ?`)).toBe(reply)
  const cards = await rows<{ meta: string }>(`SELECT meta FROM messages WHERE conversation_id = ? AND kind = 'message' ORDER BY created_at`, id)
  expect(cards.map(({ meta }) => JSON.parse(meta).from.id)).toEqual([scout, id, ''])
})

test('a picture that no message can show is not stored', async () => {
  const { rows, imported } = await world()
  const pictures = [{ ref: '', name: 'a.png', dataUrl: picture }]
  const id = await imported(small({
    messages: [
      { id: 'a', role: 'assistant', content: 'x', createdAt: OLD, pictures },
      { id: 'n', role: 'user', content: 'x', createdAt: OLD, kind: 'task', meta: {}, pictures },
      { id: 'u', role: 'user', content: 'x', createdAt: OLD, pictures },
    ],
  }))
  const kept = await rows<{ picture_id: string }>(`SELECT picture_id FROM chat_pictures WHERE conversation_id = ?`, id)
  expect(kept).toHaveLength(1)
  expect(await rows(`SELECT 1 FROM messages WHERE conversation_id = ? AND content LIKE ?`, id, `%${kept[0]!.picture_id}%`)).toHaveLength(1)
})

test('a chat of more rows or helpers than can be imported is not exported', async () => {
  const { chat, db, insert, request, imported, said } = await world()
  await chat()
  const many = (table: string, columns: string, values: string, n: number) => db.prepare(`WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ?) INSERT INTO ${table} (${columns}) SELECT ${values} FROM c`).bind(n).run()
  await many('messages', 'id, owner_sub, conversation_id, role, content, created_at', `'m' || n, 'me', 'c1', 'user', 'x', n`, MAX_CHAT_ROWS - 1)
  await insert('conversation_marks', { id: 'k1', owner_sub: 'me', conversation_id: 'c1', kind: 'cut', text: 'x', created_at: OLD })
  const most = await request('/c1/file')
  expect(most.status).toBe(200)
  await imported(await most.text())
  await insert('conversation_marks', { id: 'k2', owner_sub: 'me', conversation_id: 'c1', kind: 'cut', text: 'x', created_at: OLD })
  const says = 'This chat has more than 100,000 messages or 1,000 helpers, too many for a file. Export it as Markdown instead.'
  expect(await said(await request('/c1/file'))).toEqual([413, says])

  await db.prepare(`DELETE FROM messages`).run()
  await many('subagents', 'id, owner_sub, conversation_id, depth, title, task, model, status, created_at, updated_at', `'h' || n, 'me', 'c1', 1, 'T', 't', 'm', 'idle', n, n`, MAX_HELPERS)
  expect((await request('/c1/file')).status).toBe(200)
  await insert('subagents', { id: 'h', owner_sub: 'me', conversation_id: 'c1', depth: 1, title: 'T', task: 't', model: 'm', status: 'idle', created_at: 1, updated_at: 1 })
  expect(await said(await request('/c1/file'))).toEqual([413, says])
}, 30_000)

test('in the cloud a file is only as large as a Worker can hold, and nothing of a larger one stays', async () => {
  const { chat, message, request, said, rows } = await world(true)
  await chat()
  const half = 'x'.repeat(MAX_CLOUD_CHAT_FILE / 2)
  await message({ id: 'u1', content: half, created_at: OLD })
  expect((await request('/c1/file')).status).toBe(200)
  // Under the limit in the database, over it once the quotes are written as a file has them.
  await message({ id: 'u2', content: '"'.repeat(MAX_CLOUD_CHAT_FILE / 3), created_at: OLD + 1 })
  const chatSays = 'This chat is over 25 MB, too large for a file. Export it as Markdown instead.'
  expect(await said(await request('/c1/file'))).toEqual([413, chatSays])
  await message({ id: 'u3', content: half, created_at: OLD + 2 })
  expect(await said(await request('/c1/file'))).toEqual([413, chatSays])

  // One that does not say its size is read only as far as it may go.
  let sent = 0
  const endless = new ReadableStream<Uint8Array>({ pull: (controller) => (sent++, controller.enqueue(new Uint8Array(1_000_000).fill(32))) }, { highWaterMark: 0 })
  expect(await said(await request('/import', { method: 'POST', body: endless, duplex: 'half' } as RequestInit))).toEqual([413, 'This file is over 25 MB, the most a chat file can be.'])
  expect(sent).toBeLessThan(30)
  expect(await rows(`SELECT id FROM conversations`)).toEqual([{ id: 'c1' }])
  expect(await rows(`SELECT id FROM chat_imports`)).toEqual([])
}, 30_000)
