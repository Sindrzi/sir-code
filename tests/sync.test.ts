// The same chats on two computers, over each kind of place.
import { afterAll, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop app
import { syncRound } from '../electron/sync/engine.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { newLock, openLock, sealWith } from '../electron/sync/seal.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { folderStore } from '../electron/sync/stores.mjs'
import { computer, START, type Computer } from './syncFixture'

const dir = mkdtempSync(path.join(tmpdir(), 'sync-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

async function pair() {
  const folder = mkdtempSync(path.join(dir, 'place-'))
  const seal = sealWith(randomBytes(32))
  const [a, b] = [await computer(), await computer()]
  const round = (who: Computer, more = {}) => syncRound({ chats: who.chats, store: folderStore(folder), seal, place: 'p', device: who === a ? 'A' : 'B', ...more })
  return { folder, seal, a, b, round, files: () => readdirSync(folder).filter((file) => file.endsWith('.chat')) }
}
const done = (over = {}) => ({ sent: 0, taken: 0, removed: 0, copied: 0, waiting: 0, problems: [], ...over })

test('a chat comes to the other computer whole, and what follows too, both ways', async () => {
  const { a, b, round } = await pair()
  await a.insert('projects', { id: 'pa', owner_sub: 'me', name: 'Shop', path: '/home/a/shop', instructions: 'A only', created_at: 1, updated_at: 1 })
  await a.chat('c1', { title: 'Tea', project_id: 'pa', workdir: '/home/a/x', pinned: 1, kind: 'chat', approvals: 'auto' })
  await a.say('c1', 'm1', 'Hello @[me.png](attachment:C:/a/me.png)')
  await a.say('c1', 'm2', 'Hi', { role: 'assistant' })
  await a.insert('message_activity', { message_id: 'm2', owner_sub: 'me', steps: JSON.stringify([{ kind: 'thought', text: 'hm', startedAt: START, ms: 5 }]), duration_ms: 9 })
  await a.insert('message_usage', { message_id: 'm2', owner_sub: 'me', model: 'x', prompt_tokens: 7, completion_tokens: 3 })
  await a.insert('conversation_marks', { id: 'k', owner_sub: 'me', conversation_id: 'c1', kind: 'compact', text: 'kept', created_at: START + 1_500 })
  await a.insert('subagents', { id: 'h1', owner_sub: 'me', conversation_id: 'c1', title: 'Helper', task: 'look', model: 'x', status: 'completed', result: 'found', created_at: START + 1, updated_at: START + 2 })
  await a.insert('subagent_messages', { id: 'hm', owner_sub: 'me', subagent_id: 'h1', role: 'assistant', content: 'found', meta: '', created_at: START + 2 })

  expect(await round(a)).toEqual(done({ sent: 1 }))
  expect(await round(a)).toEqual(done())
  expect(await round(b)).toEqual(done({ taken: 1 }))
  expect(await round(b)).toEqual(done())
  expect(await round(a)).toEqual(done())

  expect(await b.rows(`SELECT id, title, pinned, kind, workdir, approvals, imported_at FROM conversations`)).toEqual([{ id: 'c1', title: 'Tea', pinned: 1, kind: 'chat', workdir: null, approvals: '', imported_at: 0 }])
  expect(await b.rows(`SELECT p.name, p.path, p.instructions FROM conversations c JOIN projects p ON p.id = c.project_id`)).toEqual([{ name: 'Shop', path: '', instructions: '' }])
  expect(await b.rows(`SELECT id, role FROM messages ORDER BY created_at`)).toEqual([{ id: 'm1', role: 'user' }, { id: 'm2', role: 'assistant' }])
  expect((await b.said('c1'))[0]).toBe('Hello @[me.png](attachment:local-gone-1)')
  expect(await b.rows(`SELECT message_id, duration_ms FROM message_activity`)).toEqual([{ message_id: 'm2', duration_ms: 9 }])
  expect(await b.rows(`SELECT message_id, prompt_tokens FROM message_usage`)).toEqual([{ message_id: 'm2', prompt_tokens: 7 }])
  expect(await b.rows(`SELECT s.id, m.content FROM subagents s JOIN subagent_messages m ON m.subagent_id = s.id`)).toEqual([{ id: 'h1', content: 'found' }])
  expect(await b.rows(`SELECT kind, text, conversation_id FROM conversation_marks`)).toEqual([{ kind: 'compact', text: 'kept', conversation_id: 'c1' }])
  expect(await b.rows(`SELECT * FROM chat_imports`)).toEqual([])

  await b.say('c1', 'm3', 'And B?', { created_at: START + 60_000 })
  expect(await round(b)).toEqual(done({ sent: 1 }))
  expect(await round(a)).toEqual(done({ taken: 1 }))
  // A's own file, folder, mode and the rows it had stay.
  expect(await a.said('c1')).toEqual(['Hello @[me.png](attachment:C:/a/me.png)', 'Hi', 'And B?'])
  expect(await a.rows(`SELECT workdir, approvals, project_id FROM conversations`)).toEqual([{ workdir: '/home/a/x', approvals: 'auto', project_id: 'pa' }])
  expect(await a.rows(`SELECT message_id FROM message_activity`)).toEqual([{ message_id: 'm2' }])
  expect(await round(b)).toEqual(done())
  expect(await round(a)).toEqual(done())
})

test('pictures of a chat come along, and a direction stays with its reply', async () => {
  const { a, b, round } = await pair()
  const picture = 'iVBORw0KGgo='
  await a.chat('c1')
  await a.insert('chat_pictures', { owner_sub: 'me', conversation_id: 'c1', picture_id: 'pic', part: 0, media_type: 'image/png', data: picture })
  await a.say('c1', 'm1', 'See @[x.png](attachment:local-kept-pic)')
  await a.say('c1', 'r1', 'Yes', { role: 'assistant' })
  await a.say('c1', 'd1', 'Also this', { created_at: START + 1_500 })
  await a.insert('turn_steering', { id: 's', owner_sub: 'me', conversation_id: 'c1', reply_id: 'r1', message_id: 'd1', images: '[]', created_at: START + 1_500, taken: 1 })
  await round(a)
  await round(b)
  expect(await b.rows(`SELECT conversation_id, media_type, data FROM chat_pictures`)).toEqual([{ conversation_id: 'c1', media_type: 'image/png', data: picture }])
  expect(await b.rows(`SELECT reply_id, message_id, conversation_id FROM turn_steering`)).toEqual([{ reply_id: 'r1', message_id: 'd1', conversation_id: 'c1' }])
  await b.say('c1', 'm2', 'Thanks', { created_at: START + 9_000 })
  await round(b)
  expect(await round(a)).toEqual(done({ taken: 1 }))
  expect(await a.rows(`SELECT picture_id FROM chat_pictures`)).toEqual([{ picture_id: 'pic' }])
  expect(await a.rows(`SELECT id, reply_id FROM turn_steering`)).toEqual([{ id: 's', reply_id: 'r1' }])
})

test('when both went on apart, both are kept; when one only has more, it wins', async () => {
  const { a, b, round } = await pair()
  await a.chat('c1', { title: 'Plan' })
  await a.say('c1', 'm1', 'one')
  await round(a)
  await round(b)
  await a.say('c1', 'a2', 'from A')
  await b.say('c1', 'b2', 'from B', { created_at: START + 5_000 })
  await round(a)
  expect(await round(b)).toEqual(done({ taken: 1, copied: 1 }))
  expect(await b.titles()).toEqual(['Plan', 'Plan (from B)'])
  expect(await b.said('c1')).toEqual(['one', 'from A'])
  expect(await round(b)).toEqual(done({ sent: 1 }))
  expect(await round(a)).toEqual(done({ taken: 1 }))
  expect(await a.titles()).toEqual(['Plan', 'Plan (from B)'])

  // A renames, B writes: nothing is lost and no copy is made.
  await a.run(`UPDATE conversations SET title = 'Better plan' WHERE id = 'c1'`)
  await b.say('c1', 'b3', 'more', { created_at: START + 9_000 })
  await round(a)
  expect(await round(b)).toEqual(done({ sent: 1 }))
  await round(a)
  expect(await a.said('c1')).toEqual(['one', 'from A', 'more'])
})

test('an edited message takes the place of the old one and of all after it', async () => {
  const { a, b, round } = await pair()
  await a.chat('c1')
  for (const [id, text] of [['m1', 'one'], ['m2', 'two'], ['m3', 'three']]) await a.say('c1', id!, text!)
  await round(a)
  await round(b)
  await a.run(`DELETE FROM messages WHERE id = 'm3'`)
  await a.run(`UPDATE messages SET content = 'two, better' WHERE id = 'm2'`)
  await a.run(`UPDATE conversations SET updated_at = updated_at + 1`)
  await round(a)
  await round(b)
  expect(await b.said('c1')).toEqual(['one', 'two, better'])
})

test('a deletion goes on, but not over something newer, and a file that is missing is none', async () => {
  const { a, b, round, files, folder } = await pair()
  for (const id of ['c1', 'c2', 'c3']) {
    await a.chat(id)
    await a.say(id, `${id}-m`, id)
  }
  await round(a)
  await round(b)
  await a.chats.remove('c1')
  await a.chats.remove('c2')
  await b.say('c2', 'late', 'still needed', { created_at: START + 9_000 })
  expect(await round(a)).toEqual(done({ removed: 2 }))
  expect(await round(b)).toEqual(done({ removed: 1, sent: 1 }))
  expect(await b.titles()).toEqual(['c2', 'c3'])
  expect(await round(a)).toEqual(done({ taken: 1 }))
  expect(await a.titles()).toEqual(['c2', 'c3'])
  expect(await round(a)).toEqual(done())

  for (const file of files()) rmSync(path.join(folder, file))
  expect(await round(a)).toEqual(done({ sent: 2 }))
  expect(await round(b)).toMatchObject({ removed: 0, problems: [] })
  expect(await b.titles()).toEqual(['c2', 'c3'])

  // A folder that is gone, as on a drive that is not connected, changes nothing.
  rmSync(folder, { recursive: true })
  await expect(round(a)).rejects.toThrow('Is the drive connected?')
  expect(await a.titles()).toEqual(['c2', 'c3'])
  mkdirSync(folder)
})

test('a chat that works now waits, and so does one that someone else just wrote', async () => {
  const { a, b, round, seal, folder } = await pair()
  await a.chat('c1')
  await a.say('c1', 'm1', 'one')
  await a.insert('background_tasks', { id: 't', owner_sub: 'me', conversation_id: 'c1', kind: 'command', title: 't', started_at: 1 })
  expect(await round(a)).toEqual(done({ waiting: 1 }))
  await a.run(`UPDATE background_tasks SET status = 'completed'`)
  const store = folderStore(folder)
  const raced = { ...store, put: async (...args: [string, Buffer, string | null]) => (await store.put(args[0], await seal.seal(args[0], 'x'), null), store.put(...args)) }
  expect(await round(a, { store: raced })).toEqual(done({ waiting: 1 }))
  expect(await b.titles()).toEqual([])
})

test('the place sees no text, no id and no title, and cannot swap, change or invent a chat', async () => {
  const { a, b, round, folder, files, seal } = await pair()
  for (const id of ['first-chat', 'second-chat']) {
    await a.chat(id, { title: 'Very secret title' })
    await a.say(id, `m-${id}`, 'Very secret words')
  }
  await round(a)
  const [one, two] = files().map((file) => path.join(folder, file)) as [string, string]
  for (const file of [one, two]) expect(readFileSync(file).toString('latin1') + file).not.toMatch(/secret|first-chat|second-chat|sir-code-chat/)
  const good = readFileSync(one)
  writeFileSync(one, readFileSync(two))
  const swapped = await round(b)
  expect([swapped.taken, swapped.problems.map((problem: { message: string }) => problem.message)]).toEqual([1, ['A file there was made with another password, or it is damaged.']])
  good[40]! ^= 1
  writeFileSync(one, good)
  expect((await round(b)).problems).toHaveLength(1)
  // Someone with the key, but a wrong name: it would write over another chat.
  const name = path.basename(one, '.chat')
  writeFileSync(one, await seal.seal(name, (await a.chats.get('first-chat')).toString().replaceAll('first-chat', 'third-chat')))
  expect((await round(b)).problems).toHaveLength(1)
  expect(await b.titles()).toHaveLength(1)
})

test('one password opens a place, another does not, and a weaker lock is refused', async () => {
  const lock = await newLock('correct horse')
  expect((await openLock('correct horse', lock.file)).key.equals(lock.key)).toBe(true)
  await expect(openLock('correct hors', lock.file)).rejects.toThrow('not the password')
  await expect(openLock('correct horse', JSON.stringify({ ...JSON.parse(lock.file), N: 2 }))).rejects.toThrow('lock file')
  await expect(openLock('correct horse', '{')).rejects.toThrow('lock file')
})

test('a first round of a long chat that stops half-way leaves no part of it', async () => {
  const { a, b, round } = await pair()
  await a.chat('c1')
  for (let n = 0; n < 30; n++) await a.say('c1', `m${n}`, `words ${n}`)
  await round(a)
  await b.run(`CREATE TRIGGER stop BEFORE INSERT ON conversations BEGIN SELECT RAISE(ABORT, 'full'); END`)
  expect((await round(b)).problems).toHaveLength(1)
  await b.run(`DROP TRIGGER stop`)
  expect(await round(b)).toEqual(done({ taken: 1 }))
  expect(await b.said('c1')).toHaveLength(30)
})
