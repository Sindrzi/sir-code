// The agent's search through this chat and the others: whole days on the
// person's clock, only their own words, long messages in parts, and the work.
import { beforeEach, expect, test } from 'bun:test'

import { runChatSearchTool } from '../src/worker/chatSearch'
import { ensureSchema } from '../src/worker/db'
import { runHistoryTool } from '../src/worker/history'
import { period, seeZone } from '../src/worker/historyQuery'
import { memoryD1 } from './d1'

let db: D1Database
const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run()
const at = (iso: string) => Date.parse(iso)
const say = (id: string, chat: string, role: string, content: string, when: string, kind = '') =>
  run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at, kind) VALUES (?, 'me', ?, ?, ?, ?, ?)`, id, chat, role, content, at(when), kind)
const history = async (input: object) => (await runHistoryTool(db, 'me', 'c1', 'read_history', input))!
const search = async (name: string, input: object) => (await runChatSearchTool(db, 'me', 'c1', name, input))!
const ids = (output = '') => [...output.matchAll(/msg:(\w+)/g)].map((match) => match[1])

beforeEach(async () => {
  seeZone('Europe/Warsaw')
  db = memoryD1()
  await ensureSchema(db)
  await run(`INSERT INTO projects (id, owner_sub, name, created_at, updated_at) VALUES ('p1', 'me', 'Garden', 1, 1), ('p2', 'me', 'Garden shed', 1, 1)`)
  await run(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, project_id) VALUES ('c1', 'me', 'First', 'm', 1, 1, 'p1'), ('c2', 'me', 'Second', 'm', 1, 1, NULL)`)
  // In Warsaw 23:30Z is half past midnight of the next day.
  await say('a', 'c1', 'user', 'plant the roses', '2026-12-29T23:30:00Z')
  await say('b', 'c1', 'assistant', 'roses planted', '2026-12-30T10:00:00Z')
  await say('n', 'c1', 'user', 'A task ended: roses', '2026-12-30T11:00:00Z', 'task')
  await say('d', 'c1', 'user', 'water them', '2026-12-31T21:00:00Z')
  await say('e', 'c2', 'user', 'new year roses', '2026-12-31T23:30:00Z')
})

test('a day counts whole, on the clock of the person', async () => {
  expect(ids((await history({ to: '2026-12-31', order: 'oldest' })).output)).toEqual(['a', 'b', 'n', 'd'])
  expect(ids((await history({ from: '2026-12-30', to: '2026-12-30', order: 'oldest' })).output)).toEqual(['a', 'b', 'n'])
  expect(ids((await search('search_chats', { from: '2026-12-31', to: '2026-12-31' })).output)).toEqual(['d'])
  expect(ids((await search('search_chats', { from: '2027-01' })).output)).toEqual(['e'])
  expect((await history({ messageId: 'a' })).output).toContain('2026-12-30 00:30')
  seeZone('UTC')
  expect(ids((await history({ from: '2026-12-30', to: '2026-12-30', order: 'oldest' })).output)).toEqual(['b', 'n'])
})

test('times, offsets, and a date nobody can read', () => {
  expect(period({ from: '2026-12-31T18:30', to: '2026-12-31T18:30' }, 'Europe/Warsaw')).toEqual({ from: at('2026-12-31T17:30:00Z'), to: at('2026-12-31T17:30:59.999Z') })
  expect(period({ from: '2026-12-31T18:30:00Z' }, 'Europe/Warsaw')).toEqual({ from: at('2026-12-31T18:30:00Z') })
  expect(period({ to: String(at('2026-12-31T18:30:00Z')) }, 'UTC')).toEqual({ to: at('2026-12-31T18:30:00Z') })
  expect(period({ to: '2026-02' }, 'UTC')).toEqual({ to: at('2026-03-01T00:00:00Z') - 1 })
  expect(period({ from: '' }, 'UTC')).toEqual({})
  for (const wrong of ['yesterday', '2026-13-01', '2026-02-30']) expect(period({ from: wrong }, 'UTC')).toHaveProperty('error')
  expect(period({ from: '2026-12-31', to: '2026-12-30' }, 'UTC')).toHaveProperty('error')
})

test('only what the person wrote, as a list', async () => {
  const own = await history({ role: 'user', view: 'list', order: 'oldest' })
  expect(ids(own.output)).toEqual(['a', 'd'])
  expect(own.output).toContain('2 messages')
  expect(ids((await history({ role: 'app' })).output)).toEqual(['n'])
  const all = (await search('search_chats', { role: 'user', view: 'list', order: 'oldest' })).output!
  expect(ids(all)).toEqual(['a', 'd', 'e'])
  expect(all.match(/chat:c1/g)).toHaveLength(1)
})

test('a list goes on past what one answer holds, and counts everything', async () => {
  for (let n = 0; n < 700; n++) await say(`x${n}`, 'c1', 'user', `prompt ${n}`, new Date(at('2026-11-01T00:00:00Z') + n * 1000).toISOString())
  const first = (await history({ role: 'user', view: 'list', limit: 200, order: 'oldest' })).output!
  expect(first).toContain('702 messages')
  expect(ids(first)).toHaveLength(200)
  expect(ids((await history({ role: 'user', view: 'list', limit: 200, order: 'oldest', offset: 600 })).output)).toHaveLength(102)
})

test('a long message is read in parts, to its end', async () => {
  const long = Array.from({ length: 9_000 }, (_, n) => `w${n}`).join(' ')
  await say('long', 'c1', 'user', long, '2026-12-31T10:00:00Z')
  for (const read of [(offset: number) => history({ messageId: 'long', offset }), (offset: number) => search('read_chat', { messageIds: ['long'], offset })]) {
    let text = ''
    for (let offset: number | null = 0; offset !== null; ) {
      const output: string = (await read(offset)).output!
      text += output.slice(output.indexOf(']\n', output.indexOf('[Characters')) + 2)
      offset = Number(/with offset (\d+)/.exec(output)?.[1]) || null
    }
    expect(text).toBe(long)
  }
  expect((await history({ query: 'w10' })).output).toContain('Read this message alone')
})

test('only the chats of a project, by its name', async () => {
  expect(ids((await search('search_chats', { query: 'roses', project: 'garden', order: 'oldest' })).output)).toEqual(['a', 'b', 'n'])
  expect((await search('search_chats', { project: 'gard' })).error).toContain('Several projects')
  expect((await search('search_chats', { project: 'kitchen' })).error).toContain('no project')
})

test('the work is found by a path, a command or a result', async () => {
  const tool = (name: string, input: object, output: string) => ({ kind: 'tool', startedAt: 1, ms: 1, tool: { id: name, name, status: 'completed', input, output } })
  await run(`INSERT INTO message_activity (message_id, owner_sub, steps) VALUES ('b', 'me', ?)`, JSON.stringify([tool('edit_file', { path: 'C:\\Garden\\Ogród.ts' }, 'saved'), tool('run_command', { command: 'bun test' }, '3 pass')]))
  const file = (await search('search_chats', { in: 'work', query: 'C:\\garden\\OGRÓD.ts', mode: 'exact' })).output!
  expect(file).toContain('edit_file (completed)')
  expect(file).not.toContain('run_command')
  expect(ids(file)).toEqual(['b'])
  expect((await search('search_chats', { in: 'work', query: 'bun pass', conversationId: 'this' })).output).toContain('run_command')
  expect((await search('search_chats', { in: 'work', query: 'nothing' })).output).toContain('No tool call')
  expect((await search('read_chat', { messageIds: ['b'], work: true })).output).toContain('bun test')
})

test('read_chat takes days, a role and an order', async () => {
  expect(ids((await search('read_chat', { role: 'user', order: 'oldest', to: '2026-12-30' })).output)).toEqual(['a'])
})
