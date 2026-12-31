import { beforeEach, expect, test } from 'bun:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { Hono } from 'hono'

import { memoryNoteQuery } from '../src/app/lib/api'
import { noteChanges } from '../src/app/lib/memoryNote'
import { buildPalette, type PaletteItem } from '../src/app/lib/searchIndex'
import type { MemoryNoteFull, SearchHit } from '../src/shared/types'
import { runChatSearchTool } from '../src/worker/chatSearch'
import { ensureSchema } from '../src/worker/db'
import type { AppContext } from '../src/worker/env'
import { runHistoryTool } from '../src/worker/history'
import { runMemoryTool } from '../src/worker/memory'
import { memory } from '../src/worker/routes/memory'
import { search } from '../src/worker/routes/search'
import { memoryD1 } from './d1'

let db: D1Database
beforeEach(async () => {
  db = memoryD1()
  await ensureSchema(db)
})

const app = () => {
  const made = new Hono<AppContext>()
  made.use(async (c, next) => {
    c.set('user', { sub: 'me' } as never)
    c.set('db', db)
    await next()
  })
  made.route('/memory', memory)
  made.route('/search', search)
  return made
}
const send = async (method: string, path: string, json?: unknown) => {
  const response = await app().request(path, { method, ...(json ? { body: JSON.stringify(json), headers: { 'content-type': 'application/json' } } : {}) })
  return { status: response.status, body: (await response.json()) as any }
}
const list = async () => (await send('GET', '/memory')).body as { facts: { id: string; topic: string; value: string }[]; notes: { id: string; title: string }[] }
const readNote = async (id: string) => (await send('GET', `/memory/notes/${id}`)).body.note as MemoryNoteFull
const newNote = async (title: string, content = 'Original') => (await send('POST', '/memory/notes', { title, content })).body.note.id as string
const tool = (name: string, input: unknown) => runMemoryTool(db, 'me', name, input)

test('a topic in another case is the same fact, also with Polish letters', async () => {
  expect((await send('POST', '/memory/facts', { topic: 'Łódź', value: 'A' })).status).toBe(201)
  expect((await send('POST', '/memory/facts', { topic: 'łódź', value: 'B' })).status).toBe(200)
  await tool('save_fact', { topic: 'ŁÓDŹ', value: 'C' })
  expect((await list()).facts.map((fact) => [fact.topic, fact.value])).toEqual([['ŁÓDŹ', 'C']])
  await tool('delete_fact', { topic: 'łódź' })
  expect((await list()).facts).toEqual([])
})

test('a note title in another case is taken, and the tools find it', async () => {
  const id = await newNote('Żółw')
  expect((await send('POST', '/memory/notes', { title: 'żółw' })).status).toBe(409)
  const other = await newNote('Kot')
  expect((await send('PATCH', `/memory/notes/${other}`, { title: 'ŻÓŁW' })).status).toBe(409)
  await tool('append_note', { title: 'żółw', text: 'More' })
  expect((await readNote(id)).content).toBe('Original\nMore')
  expect((await tool('read_note', { title: 'ŻÓŁW' }))?.output).toContain('More')
})

test('two saves of one topic at once leave one fact, two of one title one note', async () => {
  const facts = await Promise.all([send('POST', '/memory/facts', { topic: 'Color', value: 'red' }), send('POST', '/memory/facts', { topic: 'color', value: 'blue' })])
  expect(facts.map((answer) => answer.status).sort()).toEqual([200, 201])
  expect((await list()).facts).toHaveLength(1)
  const notes = await Promise.all([send('POST', '/memory/notes', { title: 'Łąka' }), send('POST', '/memory/notes', { title: 'łąka' })])
  expect(notes.map((answer) => answer.status).sort()).toEqual([201, 409])
  expect((await list()).notes).toHaveLength(1)
})

test('rows that already repeat a name are all kept, and one of them holds it', async () => {
  db = memoryD1()
  await db.prepare(`CREATE TABLE user_facts (id TEXT PRIMARY KEY, owner_sub TEXT NOT NULL, topic TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(owner_sub, topic))`).run()
  await db.prepare(`INSERT INTO user_facts VALUES ('old', 'me', 'Łódź', 'A', 1), ('new', 'me', 'łódź', 'B', 2)`).run()
  await ensureSchema(db)
  expect((await list()).facts.map((fact) => fact.id)).toEqual(['new', 'old'])
  // The older one can still be edited.
  expect((await send('PATCH', '/memory/facts/old', { topic: 'Łódź', value: 'A2' })).status).toBe(200)
  await send('POST', '/memory/facts', { topic: 'ŁÓDŹ', value: 'B2' })
  expect((await list()).facts.map((fact) => fact.value).sort()).toEqual(['A2', 'B2'])
  // With the holder gone, the other one takes the name.
  await send('DELETE', '/memory/facts/new')
  expect((await send('POST', '/memory/facts', { topic: 'łÓdŹ', value: 'A3' })).status).toBe(200)
  expect((await list()).facts.map((fact) => [fact.id, fact.value])).toEqual([['old', 'A3']])
})

test('a change writes only what was sent', async () => {
  const id = await newNote('Plan')
  const both = await Promise.all([send('PATCH', `/memory/notes/${id}`, { title: 'New plan' }), send('PATCH', `/memory/notes/${id}`, { content: 'New text' })])
  expect(both.map((answer) => answer.status)).toEqual([200, 200])
  expect(await readNote(id)).toMatchObject({ title: 'New plan', content: 'New text' })
  await Promise.all([tool('append_note', { title: 'New plan', text: 'one' }), tool('append_note', { title: 'New plan', text: 'two' })])
  expect((await readNote(id)).content).toBe('New text\none\ntwo')
  await send('POST', '/memory/facts', { topic: 'city', value: 'A' })
  const factId = (await list()).facts[0]!.id
  await Promise.all([send('PATCH', `/memory/facts/${factId}`, { topic: 'town' }), send('PATCH', `/memory/facts/${factId}`, { value: 'B' })])
  expect((await list()).facts[0]).toMatchObject({ topic: 'town', value: 'B' })
})

test('a text that is too long is refused, not cut', async () => {
  const long = `${'x'.repeat(50_000)}END`
  const answer = await send('POST', '/memory/notes', { title: 'Big', content: long })
  expect(answer.status).toBe(400)
  expect(answer.body.message).toContain('50000')
  expect((await list()).notes).toEqual([])
  const id = await newNote('Small')
  expect((await send('PATCH', `/memory/notes/${id}`, { content: long })).status).toBe(400)
  expect((await send('POST', '/memory/facts', { topic: 'a', value: 'v'.repeat(801) })).status).toBe(400)
  expect((await tool('save_note', { title: 'Small', content: long }))?.error).toContain('too long')
  expect((await tool('save_fact', { topic: 't'.repeat(61), value: 'v' }))?.error).toContain('too long')
  expect((await tool('append_note', { title: 'Small', text: 'y'.repeat(20_001) }))?.error).toContain('too long')
  await tool('save_note', { title: 'Full', content: 'x'.repeat(49_999) })
  expect((await tool('append_note', { title: 'Full', text: 'more' }))?.error).toContain('limit')
  expect((await readNote(id)).content).toBe('Original')
})

test('saving over a version changed elsewhere is refused; an older app still saves', async () => {
  const id = await newNote('Plan', 'Version 1')
  const read = await readNote(id)
  await send('PATCH', `/memory/notes/${id}`, { content: 'Version 2' })
  const form = { title: 'My plan', description: read.description, content: read.content }
  const answer = await send('PATCH', `/memory/notes/${id}`, noteChanges(read, form))
  expect([answer.status, answer.body.error]).toEqual([409, 'conflict'])
  expect((await readNote(id)).content).toBe('Version 2')
  const again = await readNote(id)
  expect((await send('PATCH', `/memory/notes/${id}`, noteChanges(again, { ...again, title: 'My plan' }))).status).toBe(200)
  expect(await readNote(id)).toMatchObject({ title: 'My plan', content: 'Version 2' })
  expect((await send('PATCH', `/memory/notes/${id}`, { content: 'Old app' })).status).toBe(200)
})

test('a renamed title sends no text', () => {
  const read = { id: 'n', title: 'A', description: '', content: 'Original', updatedAt: 5 }
  expect(noteChanges(read, { title: 'B', description: '', content: 'Original' })).toEqual({ id: 'n', title: 'B', expectedUpdatedAt: 5 })
})

test('each opening of a note reads it again', async () => {
  let version = 1
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000 } } })
  const open = () => {
    const observer = new QueryObserver(client, { ...memoryNoteQuery('n'), queryFn: async () => `Version ${version}` as never })
    const seen: unknown[] = []
    const close = observer.subscribe((result) => seen.push(result.data))
    return { observer, close }
  }
  const first = open()
  await Bun.sleep(5)
  first.close()
  version = 2
  await Bun.sleep(5)
  const second = open()
  // Nothing from the last opening is shown meanwhile.
  expect(second.observer.getCurrentResult().data).toBeUndefined()
  await Bun.sleep(5)
  expect(second.observer.getCurrentResult().data as unknown).toBe('Version 2')
  second.close()
})

const chat = async (title: string, ...messages: string[]) => {
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c1', 'me', ?, 'm', 1, 1)`).bind(title).run()
  let n = 0
  for (const content of messages) await db.prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES (?, 'me', 'c1', 'user', ?, 1)`).bind(`m${n++}`, content).run()
}
const hits = async (query: string) => ((await send('GET', `/search?q=${encodeURIComponent(query)}`)).body.items as SearchHit[]).map((hit) => hit.messageId)

test('search ignores case beyond ASCII, in stored chats and titles', async () => {
  await chat('ŚWIĘTA', 'Łódź i ŻÓŁW oraz kolor', 'ΟΔΟΣ', 'plik z maca: Żółć'.normalize('NFD'))
  for (const query of ['Łódź', 'łódź', 'ŻÓŁW', 'żółw', 'kolor']) expect(await hits(query)).toEqual(['m0'])
  expect(await hits('οδος')).toEqual(['m1'])
  expect(await hits('żółć')).toEqual(['m2'])
  expect(await hits('zolw')).toEqual([])
  expect(await hits('święta')).toHaveLength(1)
  // Longer than a LIKE pattern may be on D1.
  expect(await hits('ź'.repeat(60))).toEqual([])
  for (const mode of ['quick', 'exact', 'ranked']) {
    expect((await runChatSearchTool(db, 'me', 'c1', 'search_chats', { query: 'żółw', mode }))?.output).toContain('msg:m0')
    expect((await runHistoryTool(db, 'me', 'c1', 'read_history', { query: 'ŁÓDŹ', mode }))?.output).toContain('msg:m0')
  }
  expect((await runChatSearchTool(db, 'me', 'c1', 'read_chat', { id: 'c1', query: 'żółw' }))?.output).toContain('msg:m0')
})

test('the palette shows what the server found, also outside the snippet', async () => {
  await chat('Release', `banan ${'x'.repeat(360)} kiwi`)
  const found = ((await send('GET', '/search?q=banan%20kiwi')).body.items as SearchHit[]).map((hit): PaletteItem => ({ kind: 'chats', id: hit.messageId, title: hit.title, subtitle: hit.snippet, href: `/c/c1?m=${hit.messageId}` }))
  const palette = (tab: 'all' | 'models') => buildPalette({ query: 'banan kiwi', tab, active: [], recent: [], actions: [], sources: [], found })
  expect(palette('all').flatMap((group) => group.items.map((item) => item.id))).toEqual(['m0'])
  expect(palette('models')).toEqual([])
})
