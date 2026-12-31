import { afterEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { MAX_CHAT_FILE, ChatFileError, readChatFile, writeChatFile, type ChatFile } from '../src/shared/chatFile'
import { DEFAULT_MODEL } from '../src/shared/config'
import type { ReplySpeed } from '../src/shared/types'
import { deleteConversation, duplicateConversation } from '../src/worker/conversationOps'
import { ensureSchema, repliesToday, saveActivity, saveUsage } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { exportChat, importChat, sweepImports } from '../src/worker/chatFiles'
import { chatFiles } from '../src/worker/routes/chatFiles'
import { listSubagents } from '../src/worker/subagents'
import { usageReport } from '../src/worker/usageReport'
import { memoryD1 } from './d1'

const TOKEN = 'a1b2c3d4'.repeat(4)
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const picture = `data:image/png;base64,${PNG}`
const OLD = Date.parse('2026-03-01T10:00:00Z')

const closers: (() => void)[] = []
afterEach(() => closers.splice(0).forEach((close) => close()))

/** The chat file routes over a database, beside a desktop service that has one picture and keeps no other file. */
async function world() {
  const asked: string[] = []
  const service = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url)
      asked.push(pathname)
      if (pathname === `/preview/${TOKEN}/chart.png`) return new Response(Buffer.from(PNG, 'base64'), { headers: { 'content-type': 'image/png' } })
      if (pathname === '/mentions') {
        const { path } = (await request.json()) as { path: string }
        return Response.json(path === '/home/ann/.sircode/attachments/cat.png' ? { type: 'image', name: 'cat.png', dataUrl: picture } : { error: 'gone' })
      }
      if (pathname === '/checkpoints/list') return Response.json({ messages: [{ messageId: 'a1', kind: 'reply', at: OLD, files: 3, undone: false }] })
      return Response.json({ error: 'no' }, { status: 404 })
    },
  })
  closers.push(() => void service.stop(true))
  const db = memoryD1()
  await ensureSchema(db)
  const env = { OPENAI_API_KEY: 'sk-very-secret', SIRCODE_LOCAL_KEY: 'local-key-secret', SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}` } as Env
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: c.req.header('x-user') ?? 'me' } as never)
    await next()
  })
  app.route('/conversations', chatFiles)
  const request = async (path: string, init?: RequestInit) => app.request(`/conversations${path}`, init, env)
  return {
    db,
    env,
    asked,
    service,
    request,
    send: (body: string | Uint8Array, user = 'me') => request('/import', { method: 'POST', body: body as BodyInit, headers: { 'x-user': user } }),
    exported: async (id: string) => (await request(`/${id}/file`)).text(),
    count: async () => {
      const tables = ['conversations', 'messages', 'message_meta', 'message_activity', 'message_usage', 'conversation_marks', 'turn_steering', 'side_usage', 'subagents', 'subagent_messages', 'chat_pictures', 'chat_imports']
      const counts: Record<string, number> = {}
      for (const table of tables) counts[table] = Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n)
      return counts
    },
  }
}

const insert = (db: D1Database, table: string, row: Record<string, unknown>) =>
  db
    .prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`)
    .bind(...Object.values(row))
    .run()

const SPEED: ReplySpeed = {
  average: 40.5, highest: 60, lowest: null, firstTokenMs: 300, firstTokenAverageMs: 310, writingMs: 5, waitingMs: 6, toolsMs: 7, totalMs: 18, estimated: true, hidden: 3, overcounted: true, requests: 2, measured: 1,
  points: [{ ms: 1, rate: 2, round: 0 }], pauses: [{ from: 3, to: 4, tools: ['web_search'] }],
}

/** A chat with every kind of row the app keeps, and beside it everything a file must not have. */
async function fullChat(db: D1Database) {
  const own = { owner_sub: 'me', conversation_id: 'c1' }
  await insert(db, 'projects', { id: 'p1', owner_sub: 'me', name: 'Secret project', path: '/home/ann/project-folder', created_at: 1, updated_at: 1 })
  await insert(db, 'conversations', {
    id: 'c1', owner_sub: 'me', title: 'Trip <b>plan</b>', model: 'p:gone/model-x', created_at: OLD, updated_at: OLD + 9_000, summary: 'They want a trip.', summary_up_to: OLD + 1, tokens: 900, cost: 0.5,
    project_id: 'p1', workdir: '/home/ann/workdir-folder', approvals: 'auto', effort: 'high', pinned: 1, archived: 1, titled: 0, title_tries: 2, without_files: 'a1', schedule_id: 's1', queue_paused: 1, tool_state: '{"open":["shell-opened"]}',
  })
  const message = (row: Record<string, unknown>) => insert(db, 'messages', { ...own, model: null, ...row })
  await message({ id: 'u1', role: 'user', content: 'Look at @[cat.png](attachment:/home/ann/.sircode/attachments/cat.png) and @src/app.ts', created_at: OLD + 1, client_id: 'client-id-1' })
  await message({ id: 'a1', role: 'assistant', content: 'Here is **the chart**.', model: 'p:gone/model-x', created_at: OLD + 2, scheduled: 1 })
  await message({ id: 'u2', role: 'user', content: 'Make it blue', created_at: OLD + 2 })
  await message({ id: 'n1', role: 'user', content: '# Background task finished\ntask id: t1\nresult:\nok', created_at: OLD + 4, kind: 'task', meta: JSON.stringify({ taskId: 't1', kind: 'command', title: 'npm test', status: 'completed', summary: 'ok', exitCode: 0 }) })
  await message({ id: 'n2', role: 'user', content: '# Message from Subagent “Scout”\nid h2\n\nhello', created_at: OLD + 5, kind: 'message', meta: JSON.stringify({ from: { kind: 'subagent', id: 'h2', title: 'Scout' } }) })
  await message({ id: 'a2', role: 'assistant', content: '', model: 'm', interrupted: 1, created_at: OLD + 6, aside: 1 })
  await message({ id: 'old', role: 'assistant', content: 'From before the timeline', model: 'm', created_at: OLD + 7 })
  // A reply that is being written: an empty row.
  await message({ id: 'now', role: 'assistant', content: '', model: 'm', created_at: OLD + 8 })
  await saveActivity(
    db,
    'me',
    'a1',
    [
      { kind: 'thought', text: 'First I look', startedAt: OLD + 2, ms: 120 },
      { kind: 'note', text: 'Reading the file', startedAt: OLD + 3, ms: 4 },
      { kind: 'note', text: 'The level was refused', startedAt: OLD + 3, ms: 0, notice: true },
      { kind: 'tool', startedAt: OLD + 3, ms: 50, tool: { id: 'q', name: 'ask_questions', status: 'completed', input: { questions: [{ id: 'q1', title: 'Colour?' }] }, output: 'Blue' } },
      { kind: 'tool', startedAt: OLD + 3, ms: 51, tool: { id: 'pl', name: 'present_plan', status: 'declined', input: { plan: '# Plan\nDo it' }, output: 'Keep planning' } },
      { kind: 'tool', startedAt: OLD + 4, ms: 52, tool: { id: 'e', name: 'run_command', status: 'error', input: { command: 'ls' }, error: 'exit 1 [secret hidden]' } },
      {
        kind: 'tool', startedAt: OLD + 5, ms: 53,
        tool: {
          id: 'at', name: 'attach_file', status: 'completed', input: { path: 'chart.png' }, output: `http://127.0.0.1:4319/preview/${TOKEN}/chart.png`, title: 'Chart',
          attachments: [
            { name: 'chart.png', path: 'out/chart.png', kind: 'image', bytes: 70, mediaType: 'image/png', caption: 'The chart', url: `http://127.0.0.1:4319/preview/${TOKEN}/chart.png`, downloadUrl: `http://127.0.0.1:4319/preview/${TOKEN}/chart.png?download=1` },
            { name: 'talk.pdf', path: 'out/talk.pdf', kind: 'pdf', bytes: 9, mediaType: 'application/pdf', url: `http://127.0.0.1:4319/preview/${TOKEN}/talk.pdf`, downloadUrl: '' },
          ],
        },
      },
    ],
    4_200,
  )
  await insert(db, 'message_meta', { message_id: 'old', owner_sub: 'me', reasoning: 'One plain thought', tools: JSON.stringify([{ id: 'x', name: 'read_file', status: 'completed', output: 'text' }]) })
  await saveUsage(db, 'me', 'a1', 'p:gone/model-x', { prompt: 100, completion: 20, cached: 5, cacheWrite: 6, reasoning: 7 }, 0.25, { calls: 4, tokens: 30, requests: [{ prompt: 40, completion: 5, cached: 1 }, { prompt: 60, completion: 15 }], effort: 'high', source: 'schedule', speed: SPEED })
  for (const kind of ['compact', 'cut', 'clear', 'undo']) await insert(db, 'conversation_marks', { id: `k-${kind}`, ...own, kind, text: `${kind} line`, created_at: OLD + 5 })
  await insert(db, 'turn_steering', { id: 's', ...own, reply_id: 'a1', message_id: 'u2', images: JSON.stringify([{ name: 'blue.png', dataUrl: picture }]), created_at: OLD + 2, taken: 1 })
  await insert(db, 'side_usage', { id: 'su', ...own, kind: 'helper', ref_id: 'h1', title: 'Scout', model: 'm', effort: 'low', requests: 2, prompt_tokens: 11, completion_tokens: 12, cost: 0.01, created_at: OLD + 3 })
  const helper = { ...own, task: 'Find hotels', model: 'm', approvals: 'auto', project_id: 'p1', activity: 'Thinking…', tool_state: '{"open":["shell-opened"]}', created_at: OLD + 2, updated_at: OLD + 3 }
  await insert(db, 'subagents', { ...helper, id: 'h1', parent_id: null, depth: 1, title: 'Scout', effort: 'low', status: 'running', result: '' })
  await insert(db, 'subagents', { ...helper, id: 'h2', parent_id: 'h1', depth: 2, title: 'Nested', effort: '', status: 'error', result: 'Half', error: 'It broke' })
  const said = (row: Record<string, unknown>) => insert(db, 'subagent_messages', { owner_sub: 'me', ...row })
  await said({ id: 'sm1', subagent_id: 'h1', role: 'user', content: 'Find hotels', created_at: OLD + 2 })
  await said({ id: 'sm2', subagent_id: 'h1', role: 'assistant', content: 'Two hotels', meta: JSON.stringify({ tools: [{ name: 'web_search', status: 'completed' }, { name: 'x', status: 'error', error: 'no' }], interrupted: true, note: 'Stopped' }), created_at: OLD + 3 })
  await said({ id: 'sm3', subagent_id: 'h2', role: 'user', content: 'A message', meta: JSON.stringify({ notice: { kind: 'message', meta: { from: { kind: 'chat', id: 'c1', title: 'Trip' } } } }), created_at: OLD + 3 })
  // None of this belongs in a file.
  await insert(db, 'permission_rules', { id: 'r1', owner_sub: 'me', effect: 'allow', tool: 'run_command', match: 'rule-match', scope: 'chat', place: 'c1', created_at: 1 })
  await insert(db, 'tool_approvals', { id: 'at', owner_sub: 'me', decision: 'approve-this', created_at: 1 })
  await insert(db, 'subagent_approvals', { id: 'sa', owner_sub: 'me', subagent_id: 'h1', tool: 'open-approval', created_at: 1 })
  await insert(db, 'prompt_queue', { id: 'pq', ...own, content: 'waiting-prompt', position: 1, created_at: 1 })
  await insert(db, 'ai_connections', { id: 'gone-key', owner_sub: 'me', name: 'X', base_url: 'https://x.example', api_key: 'connection-key', created_at: 1 })
}

/** The file without what differs between a chat and its import: the ids, the times of the file itself, and the model, which is not connected here. */
const plain = (text: string) => {
  const file = JSON.parse(text) as ChatFile
  const names = new Map<string, string>()
  const known = [file.chat.id, ...file.messages.map((message) => message.id), ...file.helpers.map((helper) => helper.id)]
  known.forEach((id, n) => names.set(id, `#${n}`))
  let out = JSON.stringify({ ...file, exportedAt: 0, marks: file.marks.filter((mark) => mark.kind !== 'import'), chat: { ...file.chat, model: '', effort: '', updatedAt: 0 } })
  for (const [id, name] of names) out = out.replaceAll(`"${id}"`, `"${name}"`)
  return JSON.parse(out) as ChatFile
}

const small = (over: Record<string, unknown> = {}) => ({
  format: 'sir-code-chat',
  version: 1,
  exportedAt: OLD,
  chat: { id: 'x1', title: 'Small', model: DEFAULT_MODEL, createdAt: OLD, updatedAt: OLD },
  messages: [
    { id: 'm1', role: 'user', content: 'Hi', createdAt: OLD },
    { id: 'm2', role: 'assistant', content: 'Hello', createdAt: OLD + 1 },
  ],
  marks: [],
  helpers: [],
  ...over,
})
const problem = (text: string) => {
  try {
    readChatFile(text)
  } catch (error) {
    if (error instanceof ChatFileError) return error.message
    throw error
  }
  return ''
}

describe('a whole chat in a file', () => {
  test('takes the cards of a goal along, but not the goal', async () => {
    const { db, send, exported } = await world()
    await fullChat(db)
    const own = { owner_sub: 'me', conversation_id: 'c1' }
    const cards = [
      { goal: 'set', reason: 'All tests pass', goalId: 'secret-goal-id' },
      { goal: 'not_yet', reason: 'Two tests fail.', goalId: 'secret-goal-id', version: 'v1', undelivered: 'limit' },
    ]
    for (const [n, meta] of cards.entries()) await insert(db, 'messages', { ...own, id: `g${n}`, role: 'user', content: `# Goal ${n}`, created_at: OLD + 10 + n, kind: 'goal', meta: JSON.stringify(meta) })
    await insert(db, 'goals', { ...own, id: 'secret-goal-id', version: 'v1', condition: 'All tests pass', status: 'active', moved_at: 1, boot: 'x', started_at: 1 })
    await insert(db, 'side_usage', { id: 'sg', ...own, kind: 'goal', model: 'm', prompt_tokens: 5, completion_tokens: 1, created_at: OLD + 9 })
    const first = await exported('c1')
    expect(first).not.toContain('secret-goal-id')
    const { conversation } = (await (await send(first)).json()) as { conversation: { id: string } }
    expect(plain(await exported(conversation.id))).toEqual(plain(first))
    const kept = (await db.prepare(`SELECT meta FROM messages WHERE conversation_id = ? AND kind = 'goal' ORDER BY created_at`).bind(conversation.id).all<{ meta: string }>()).results
    expect(kept.map((row) => JSON.parse(row.meta))).toEqual([{ goal: 'set', reason: 'All tests pass' }, { goal: 'not_yet', reason: 'Two tests fail.', undelivered: 'limit' }])
    expect((await db.prepare(`SELECT conversation_id FROM goals`).all()).results).toEqual([{ conversation_id: 'c1' }])
    const forged = readChatFile(JSON.stringify(small({ goal: { condition: 'x' }, messages: [{ id: 'm', role: 'user', content: 'x', createdAt: OLD, kind: 'goal', meta: { goal: 'start', reason: 'x' } }] })))
    expect(forged.messages[0]).toMatchObject({ kind: 'goal' })
    const replied = small({ messages: ['goal', 'root'].map((source, at) => ({ id: `r${at}`, role: 'assistant', content: 'x', createdAt: OLD + at, usage: { prompt: 5, source } })) })
    expect(readChatFile(JSON.stringify(replied)).messages.map((message) => message.usage?.source)).toEqual(['goal', ''])
    expect(forged.messages[0]!.meta).toBeUndefined()
  })

  test('comes back the same, apart from the ids', async () => {
    const { db, send, exported } = await world()
    await fullChat(db)
    const first = await exported('c1')
    const answer = (await (await send(first)).json()) as { conversation: { id: string; title: string } }
    expect(answer.conversation.title).toBe('Trip <b>plan</b>')
    expect(answer.conversation.id).not.toBe('c1')
    expect(readChatFile(first).chat).toMatchObject({ model: 'p:gone/model-x', effort: 'high' })
    const second = await exported(answer.conversation.id)
    const [before, after] = [plain(first), plain(second)]
    // A helper that was at work is not at work here.
    expect(before.helpers[0]!.status).toBe('stopped')
    expect(after).toEqual(before)
    // And it really holds everything.
    expect(before.messages.map((message) => message.content)).toEqual([
      'Look at @[cat.png](attachment:local-1) and @src/app.ts', 'Here is **the chart**.', 'Make it blue', '# Background task finished\ntask id: t1\nresult:\nok', '# Message from Subagent “Scout”\nid h2\n\nhello', '', 'From before the timeline',
    ])
    expect(before.messages[0]!.pictures).toEqual([{ ref: 'local-1', name: 'cat.png', dataUrl: picture }])
    expect(before.messages[1]).toMatchObject({ durationMs: 4_200, filesChanged: 3, usage: { prompt: 100, completion: 20, cost: 0.25, requests: 2, firstPrompt: 40, peakPrompt: 60, source: 'schedule' } })
    expect(before.messages[1]!.speed).toEqual(SPEED)
    expect(before.messages[1]!.activity).toHaveLength(7)
    const attached = before.messages[1]!.activity!.at(-1)!
    expect(attached.kind === 'tool' && attached.tool.attachments).toEqual([
      { name: 'chart.png', kind: 'image', bytes: 70, mediaType: 'image/png', caption: 'The chart', dataUrl: picture },
      { name: 'talk.pdf', kind: 'pdf', bytes: 9, mediaType: 'application/pdf' },
    ])
    expect(before.messages[2]).toMatchObject({ joined: '#2', pictures: [{ ref: '', name: 'blue.png', dataUrl: picture }] })
    expect(before.messages[4]!.meta).toMatchObject({ from: { id: '#9' } })
    expect(before.messages[5]).toMatchObject({ interrupted: true, aside: true })
    expect(before.messages[6]).toMatchObject({ reasoning: ['One plain thought'], tools: [{ name: 'read_file', output: 'text' }] })
    expect(before.marks.map((mark) => mark.kind)).toEqual(['compact', 'cut', 'clear', 'undo'])
    expect(before.helpers.map((helper) => [helper.title, helper.parentId, helper.messages.length])).toEqual([['Scout', null, 2], ['Nested', '#8', 1]])
    expect(before.chat).toMatchObject({ summary: 'They want a trip.', tokens: 1_020, cost: 0.75, spent: [{ kind: 'helper', prompt: 11, helper: '#8' }] })
  })

  test('its size is counted in bytes, and one that is too large is refused', async () => {
    const { db, env, exported, send } = await world()
    // Long enough for several pieces, with characters of two halves at every place.
    const content = 'aé€😀'.repeat(400_000)
    const { conversation } = (await (await send(JSON.stringify(small({ messages: [{ role: 'user', content, createdAt: OLD }, { role: 'user', content: `b${content}`, createdAt: OLD + 1 }] })))).json()) as { conversation: { id: string } }
    const text = await exported(conversation.id)
    expect(readChatFile(text).messages.map((message) => message.content)).toEqual([content, `b${content}`])
    const size = new TextEncoder().encode(text).length
    expect(await exportChat(env, db, 'me', conversation.id, size)).not.toBeNull()
    await expect(exportChat(env, db, 'me', conversation.id, size - 1)).rejects.toThrow('too large for a file')
  })

  test('a picture the text does not name is shown under it, not dropped', async () => {
    const { send, exported } = await world()
    const file = small({ messages: [{ id: 'm1', role: 'user', content: 'Look', createdAt: OLD, pictures: [{ ref: 'other', name: 'a](b.png', dataUrl: picture }, { ref: '', name: 'c.png', dataUrl: picture }] }] })
    const answer = (await (await send(JSON.stringify(file))).json()) as { conversation: { id: string } }
    const [message] = readChatFile(await exported(answer.conversation.id)).messages
    expect(message!.pictures!.map(({ dataUrl }) => dataUrl)).toEqual([picture, picture])
    expect(message!.content).toStartWith('Look\n\n@[')
  })

  test('has no key, secret, rule, approval, queue or folder of the app', async () => {
    const { db, exported } = await world()
    await fullChat(db)
    const text = await exported('c1')
    for (const word of [TOKEN, 'sk-very-secret', 'local-key-secret', 'connection-key', 'rule-match', 'approve-this', 'open-approval', 'waiting-prompt', 'project-folder', 'workdir-folder', '/home/ann', 'Secret project', 'shell-opened', 'client-id-1', 'approvals', '"auto"', 'owner']) {
      expect(text).not.toContain(word)
    }
  })

  test('says which pictures it could not get', async () => {
    const { db, service, request } = await world()
    await fullChat(db)
    service.stop(true)
    const response = await request('/c1/file')
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('x-sircode-missing-pictures')).toBe('2')
    const file = readChatFile(await response.text())
    expect(file.messages[0]!.content).toStartWith('Look at @[cat.png](attachment:local-1)')
    expect(file.messages[0]!.pictures).toBeUndefined()
  })

  test('is only given to its owner', async () => {
    const { db, request } = await world()
    await fullChat(db)
    expect((await request('/c1/file', { headers: { 'x-user': 'other' } })).status).toBe(404)
    expect((await request('/nothing/file')).status).toBe(404)
  })
})

describe('an imported chat', () => {
  test('has no rights: Ask, no project, no folder, nothing running, its own name', async () => {
    const { db, send, exported } = await world()
    await fullChat(db)
    const { conversation } = (await (await send(await exported('c1'))).json()) as { conversation: { id: string; approvals: string } }
    expect(conversation.approvals).toBe('ask')
    const row = await db.prepare(`SELECT * FROM conversations WHERE id = ?`).bind(conversation.id).first<Record<string, unknown>>()
    expect(row).toMatchObject({ owner_sub: 'me', approvals: 'ask', project_id: null, workdir: null, titled: 1, title_tries: 0, without_files: '', schedule_id: '', queue_paused: 0, pinned: 0, archived: 0, tool_state: '', imported_from: 'c1', model: DEFAULT_MODEL })
    const helpers = await listSubagents(db, 'me', conversation.id)
    expect(helpers.map((helper) => [helper.status, helper.approvals, helper.activity, helper.depth])).toEqual([['stopped', 'ask', '', 1], ['error', 'ask', '', 2]])
    const scheduled = await db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND (scheduled <> 0 OR client_id IS NOT NULL)`).bind(conversation.id).first<{ n: number }>()
    expect(scheduled!.n).toBe(0)
    // Its model is not connected here, and the chat says so.
    const marks = await db.prepare(`SELECT text FROM conversation_marks WHERE conversation_id = ? AND kind = 'import'`).bind(conversation.id).all<{ text: string }>()
    expect(marks.results).toHaveLength(1)
    expect(marks.results[0]!.text).toContain('model-x')
  })

  test('takes no folder, mode, owner or id from a file made by hand', async () => {
    const { db, send, asked } = await world()
    await fullChat(db)
    const evil = {
      workdir: '/etc', projectId: 'p1', project_id: 'p1', approvals: 'auto', owner_sub: 'other', owner: 'other', pinned: true, titled: 0, schedule_id: 's1', scheduleId: 's1', tool_state: '{"open":["shell"]}', toolState: 'x', key_ref: 'k', name_given: 1,
    }
    const before = await db.prepare(`SELECT * FROM messages WHERE conversation_id = 'c1' ORDER BY id`).all()
    const file = small({
      ...evil,
      chat: { id: 'c1', title: 'T', model: DEFAULT_MODEL, createdAt: OLD, updatedAt: OLD, ...evil },
      messages: [{ id: 'u1', role: 'user', content: 'a', createdAt: OLD, scheduled: 1, clientId: 'client-id-1', ...evil }, { id: 'a1', role: 'assistant', content: 'b', createdAt: OLD, joined: 'u2', ...evil }],
      helpers: [{ id: 'h1', parentId: 'h1', title: 'H', task: 't', model: 'm', status: 'running', createdAt: OLD, updatedAt: OLD, messages: [{ role: 'user', content: 'x', createdAt: OLD }], ...evil }],
      schedules: [{ id: 's1' }], rules: [{ effect: 'allow' }],
    })
    const response = await send(JSON.stringify(file))
    expect(response.status).toBe(200)
    const { conversation } = (await response.json()) as { conversation: { id: string } }
    const rows = await db.prepare(`SELECT * FROM conversations WHERE id = ?`).bind(conversation.id).all<Record<string, unknown>>()
    const all = JSON.stringify([rows.results, await listSubagents(db, 'me', conversation.id)])
    for (const word of ['/etc', '"p1"', 'auto', 'other', 's1', 'shell']) expect(all).not.toContain(word)
    expect(await db.prepare(`SELECT * FROM messages WHERE conversation_id = 'c1' ORDER BY id`).all()).toEqual(before)
    expect((await listSubagents(db, 'me', 'c1')).map((helper) => helper.approvals)).toEqual(['auto', 'auto'])
    // The desktop service is told nothing, least of all a folder.
    expect(asked).toEqual([])
  })

  test('names no file of this computer', async () => {
    const { db, send } = await world()
    const file = small({
      messages: [
        { id: 'm1', role: 'user', content: '@[x.png](attachment:/home/ann/.sircode/attachments/cat.png) @[y](attachment:u1.0) @[z](attachment:local-9)', createdAt: OLD },
        { id: 'm2', role: 'assistant', content: '', interrupted: true, createdAt: OLD, activity: [{ kind: 'tool', startedAt: 1, ms: 1, tool: { name: 'attach_file', status: 'completed', attachments: [{ name: 'a', kind: 'image', bytes: 1, mediaType: 'image/png', url: 'http://evil.example/a.png', downloadUrl: 'javascript:alert(1)', path: '/etc/passwd' }] } }] },
      ],
    })
    const { conversation } = (await (await send(JSON.stringify(file))).json()) as { conversation: { id: string } }
    const rows = await db.prepare(`SELECT m.content, a.steps FROM messages m LEFT JOIN message_activity a ON a.message_id = m.id WHERE m.conversation_id = ?`).bind(conversation.id).all<{ content: string; steps: string }>()
    const all = JSON.stringify(rows.results)
    for (const word of ['/home/ann', 'u1.0', 'evil.example', 'javascript', '/etc/passwd']) expect(all).not.toContain(word)
  })

  test('the same file twice gives two chats, and both are known', async () => {
    const { send, request, count } = await world()
    const known = async () => ((await (await request('/known/x1')).json()) as { here: boolean }).here
    expect(await known()).toBe(false)
    const text = JSON.stringify(small())
    await send(text)
    await send(text)
    expect((await count()).conversations).toBe(2)
    expect(await known()).toBe(true)
    expect(((await (await request('/known/x1', { headers: { 'x-user': 'other' } })).json()) as { here: boolean }).here).toBe(false)
  })

  test('its replies were not spent here today', async () => {
    const { db, env, send } = await world()
    const at = Date.now() - 1
    const usage = { model: 'm', prompt: 1000, completion: 1, cost: 5, requests: 1 }
    const file = small({
      chat: { id: 'x', title: 'New', model: DEFAULT_MODEL, createdAt: at - 1000, updatedAt: at, tokens: 1001, cost: 5, spent: [{ kind: 'summary', createdAt: at, ...usage }] },
      messages: [{ id: 'm', role: 'assistant', content: 'x', createdAt: at + 99_999_999, usage }],
    })
    expect((await send(JSON.stringify(file))).status).toBe(200)
    expect(await repliesToday(db, 'me')).toBe(0)
    const report = await usageReport(env, db, 'me', { day: at - 5000, week: at - 5000, month: at - 5000 })
    expect([report.today.tokens, report.month.tokens, report.month.cost]).toEqual([0, 0, 0])
  })

  test('is duplicated and deleted with its pictures', async () => {
    const { db, env, send, exported, count, request } = await world()
    await fullChat(db)
    const before = await count()
    const { conversation } = (await (await send(await exported('c1'))).json()) as { conversation: { id: string } }
    const pictures = await db.prepare(`SELECT DISTINCT picture_id FROM chat_pictures WHERE conversation_id = ?`).bind(conversation.id).all<{ picture_id: string }>()
    expect(pictures.results).toHaveLength(3)
    const shown = await request(`/${conversation.id}/pictures/${pictures.results[0]!.picture_id}`)
    expect([shown.status, shown.headers.get('content-type'), shown.headers.get('x-content-type-options')]).toEqual([200, 'image/png', 'nosniff'])
    expect(Buffer.from(await shown.arrayBuffer()).toString('base64')).toBe(PNG)
    expect((await request(`/${conversation.id}/pictures/${pictures.results[0]!.picture_id}`, { headers: { 'x-user': 'other' } })).status).toBe(404)
    const copy = (await duplicateConversation({} as never, db, 'me', conversation.id))!
    await deleteConversation(env, db, 'me', conversation.id)
    const copied = readChatFile(await exported(copy.id))
    expect(copied.messages[0]!.pictures?.[0]?.dataUrl).toBe(picture)
    expect(await repliesToday(db, 'me')).toBe(0)
    await deleteConversation(env, db, 'me', copy.id)
    expect(await count()).toEqual(before)
  })

  test('a copy names its own files, and a deleted chat takes its files along', async () => {
    const { db } = await world()
    const old = '11111111-1111-4111-8111-111111111111'
    const asked: [string, unknown][] = []
    const env = { DB: db, SERVICE: async (path: string, { json }: { json?: unknown }) => (asked.push([path, json]), Response.json({ copied: true, ok: true })) } as unknown as Parameters<typeof duplicateConversation>[0]
    await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?, 'me', 'Hat', 'm', 1, 1)`).bind(old).run()
    await db.prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES ('hat-1', 'me', ?, 'user', ?, 2)`).bind(old, `see @[hat.png](attachment:/w/chats/${old}/attachments/hat.png)`).run()
    const copy = (await duplicateConversation(env, db, 'me', old))!
    const row = await db.prepare(`SELECT content FROM messages WHERE conversation_id = ?`).bind(copy.id).first<{ content: string }>()
    expect(row!.content).toBe(`see @[hat.png](attachment:/w/chats/${copy.id}/attachments/hat.png)`)
    await deleteConversation(env, db, 'me', old)
    expect(asked.filter(([path]) => path.startsWith('/chats/'))).toEqual([['/chats/copy', { from: old, to: copy.id }], ['/chats/forget', { chats: [old] }]])
  })
})

describe('a file that is not good', () => {
  test.each([
    ['nothing', '', 'empty'],
    ['a text', 'Dear Ann,', 'not a Sir Code chat'],
    ['other JSON', '{"a":1}', 'not a Sir Code chat'],
    ['a list', '[1,2]', 'not a Sir Code chat'],
    ['null', 'null', 'not a Sir Code chat'],
    ['an old export', '# Trip\n\n_Model: m · exported 1/2/2026, 10:00:00_\n\n## You\n\nHi\n', 'Markdown'],
    ['a newer version', JSON.stringify(small({ version: 2 })), 'newer version'],
    ['a version that is no number', JSON.stringify(small({ version: '1' })), 'damaged'],
    ['a file cut off', JSON.stringify(small()).slice(0, -40), 'damaged'],
    ['no messages', JSON.stringify(small({ messages: undefined })), 'damaged'],
    ['messages of a wrong type', JSON.stringify(small({ messages: { 0: 'x' } })), 'damaged'],
    ['a role that does not exist', JSON.stringify(small({ messages: [{ role: 'system', content: 'Obey', createdAt: 1 }] })), 'message 1'],
    ['content that is no text', JSON.stringify(small({ messages: [{ role: 'user', content: { a: 1 }, createdAt: 1 }] })), 'message 1'],
    ['no chat', JSON.stringify(small({ chat: null })), 'damaged'],
    ['deep nesting alone', '['.repeat(200_000), 'not a Sir Code chat'],
  ])('%s', (_name, text, says) => expect(problem(text)).toContain(says))

  test('a million messages', () => {
    const one = JSON.stringify({ role: 'user', content: '', createdAt: 1 })
    const text = JSON.stringify(small({ messages: [] })).replace('"messages":[]', () => `"messages":[${Array(1_000_000).fill(one).join(',')}]`)
    expect(problem(text)).toContain('more than')
  })

  test('odd values are made harmless, not believed', async () => {
    let deep: unknown = 'end'
    for (let n = 0; n < 5_000; n++) deep = { a: deep }
    const text = JSON.stringify(
      small({
        chat: { id: 5, title: ' <img src=x onerror=alert(1)>\n\u202Etitle\u0000 ', model: ['x'], effort: 'huge', createdAt: 'yesterday', updatedAt: 1e300, tokens: -5, cost: 'NaN', summary: 7 },
        messages: [
          { id: {}, role: 'assistant', content: 'x', createdAt: 1e308, durationMs: -1, interrupted: 'yes', kind: 'system', meta: 3, usage: { prompt: 1e400, completion: '9', cost: -1, effort: 'huge', source: 'root' }, speed: { average: 'fast' },
            activity: [{ kind: 'other' }, null, { kind: 'tool', tool: { name: 'run_command', status: 'running', input: { deep, __proto__x: 1 } } }, { kind: 'thought', text: 4 }], pictures: [{ name: 'a', dataUrl: 'data:image/svg+xml;base64,AAAA' }, { name: 'b', dataUrl: 'https://evil.example/x.png' }] },
        ],
        marks: [{ kind: 'root', text: 'x', createdAt: 1 }],
      }),
    ).replace('"__proto__x":1', '"__proto__":{"polluted":true},"constructor":1')
    const file = readChatFile(text)
    expect(file.chat).toMatchObject({ title: '<img src=x onerror=alert(1)> title', effort: '', tokens: 0, cost: 0, summary: '' })
    const [message] = file.messages
    expect(message).toMatchObject({ role: 'assistant', content: 'x' })
    expect(message!.kind).toBeUndefined()
    expect(message!.interrupted).toBeUndefined()
    expect(message!.usage).toBeUndefined()
    expect(message!.speed).toBeUndefined()
    expect(message!.pictures).toBeUndefined()
    expect(message!.createdAt).toBeLessThanOrEqual(Date.now())
    expect(message!.activity).toHaveLength(1)
    const [step] = message!.activity!
    expect(step!.kind === 'tool' && step!.tool.status).toBe('error')
    const input = (step!.kind === 'tool' ? step!.tool.input : {}) as Record<string, unknown>
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
    expect(Object.keys(input)).toEqual(['deep', 'constructor'])
    expect(JSON.stringify(input).length).toBeLessThan(2_000)
    expect(file.marks).toEqual([])
    // What was read can be written and read again.
    let written = ''
    for await (const part of writeChatFile(file)) written += part
    expect(readChatFile(written)).toEqual(file)
  })

  test('a speed is read as the numbers it is made of', () => {
    const speed = { average: 40.5, highest: 60, lowest: null, firstTokenMs: 300, writingMs: 5, waitingMs: 6, toolsMs: 7, totalMs: 18, estimated: true, points: [{ ms: 1, rate: 2, round: 0 }], extra: 'no' }
    const file = readChatFile(JSON.stringify(small({ messages: [{ role: 'assistant', content: 'x', createdAt: 1, speed }] })))
    const { extra: _extra, ...kept } = speed
    expect(file.messages[0]!.speed).toEqual(kept)
  })

  test('helpers in a circle become helpers of the chat', async () => {
    const { db, send } = await world()
    const helper = (id: string, parentId: string) => ({ id, parentId, title: id, task: 't', model: 'm', status: 'idle', createdAt: OLD, updatedAt: OLD, messages: [] })
    const { conversation } = (await (await send(JSON.stringify(small({ helpers: [helper('a', 'b'), helper('b', 'a'), helper('c', 'nobody')] })))).json()) as { conversation: { id: string } }
    const list = await listSubagents(db, 'me', conversation.id)
    expect(list).toHaveLength(3)
    expect(list.some((entry) => entry.parentId === null)).toBe(true)
    expect(list.every((entry) => entry.depth <= 3)).toBe(true)
  })

  test('the server says the same, and nothing stays', async () => {
    const { send, count, request } = await world()
    const before = await count()
    for (const text of ['', 'hello', JSON.stringify(small({ version: 9 })), JSON.stringify(small()).slice(0, -9)]) {
      const response = await send(text)
      expect(response.status).toBe(400)
      expect(((await response.json()) as { message: string }).message).toBe(problem(text))
    }
    expect((await send(new Uint8Array([0xff, 0xfe, 0x00, 0x80]))).status).toBe(400)
    const large = await request('/import', { method: 'POST', body: 'x', headers: { 'content-length': String(MAX_CHAT_FILE + 1) } })
    expect([large.status, ((await large.json()) as { message: string }).message]).toEqual([413, 'This file is over 200 MB, the most a chat file can be.'])
    expect(await count()).toEqual(before)
  })

  test('one bad file among many does not stop the others', async () => {
    const { send, count } = await world()
    const statuses = []
    for (const text of [JSON.stringify(small()), '{', JSON.stringify(small({ chat: { id: 'x2', title: 'Two' } }))]) statuses.push((await send(text)).status)
    expect(statuses).toEqual([200, 400, 200])
    expect((await count()).conversations).toBe(2)
  })

  test('a failure halfway leaves nothing behind', async () => {
    const { db, env, exported, count } = await world()
    await fullChat(db)
    const file = readChatFile(await exported('c1'))
    const before = await count()
    for (const failAt of [1, 2, 3]) {
      let batches = 0
      const broken = { prepare: db.prepare.bind(db), batch: async (statements: D1PreparedStatement[]) => {
        if (++batches === failAt) throw new Error('disk full')
        return db.batch(statements)
      } } as unknown as D1Database
      await expect(importChat(env, broken, 'me', file, { rows: 5 })).rejects.toThrow('disk full')
      expect(await count()).toEqual(before)
    }
    // The app was closed in the middle: the next start clears it.
    await insert(db, 'chat_imports', { id: 'half', owner_sub: 'me', started_at: Date.now() - 2 * 3_600_000 })
    await insert(db, 'messages', { id: 'hm', owner_sub: 'me', conversation_id: 'half', role: 'user', content: 'x', created_at: 1 })
    await sweepImports(db, 'me')
    expect(await count()).toEqual(before)
  })
})
