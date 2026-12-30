// What the assistant remembers about the person, edited from Settings as well
// as from a chat. Facts are small and always in the prompt; notes are longer,
// one topic each, and only their titles and descriptions are in the prompt.

import { Hono } from 'hono'

import { privateJson } from '../auth'
import { id, now } from '../db'
import type { AppContext } from '../env'

const MAX = { topic: 60, value: 800, title: 80, description: 300, content: 50_000 }

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')

type FactRow = { id: string; topic: string; value: string; updated_at: number }
type NoteRow = { id: string; title: string; description: string; content: string; updated_at: number }

const fact = (row: FactRow) => ({ id: row.id, topic: row.topic, value: row.value, updatedAt: Number(row.updated_at) })
const note = (row: NoteRow) => ({ id: row.id, title: row.title, description: row.description, updatedAt: Number(row.updated_at) })

export const memory = new Hono<AppContext>()

memory.get('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const [facts, notes] = await Promise.all([
    db.prepare(`SELECT id, topic, value, updated_at FROM user_facts WHERE owner_sub = ? ORDER BY updated_at DESC`).bind(owner).all<FactRow>(),
    db.prepare(`SELECT id, title, description, updated_at FROM user_notes WHERE owner_sub = ? ORDER BY updated_at DESC`).bind(owner).all<NoteRow>(),
  ])
  return privateJson(c, {
    facts: (facts.results ?? []).map(fact),
    notes: (notes.results ?? []).map(note),
  })
})

// A fact is one small, stable detail. The same topic replaces the old value.
memory.post('/facts', async (c) => {
  const input = await c.req.json<{ topic?: unknown; value?: unknown }>().catch(() => ({}) as { topic?: unknown; value?: unknown })
  const topic = text(input.topic, MAX.topic)
  const value = text(input.value, MAX.value)
  if (!topic) return c.json({ error: 'topic', message: 'Give the fact a short topic, e.g. "name".' }, 400)
  if (!value) return c.json({ error: 'value', message: 'The fact needs a value.' }, 400)
  const db = c.get('db')
  const owner = c.get('user').sub
  const at = now()
  // A topic differing only in case is the same fact, and gets corrected.
  const existing = await db.prepare(`SELECT id FROM user_facts WHERE owner_sub = ? AND topic = ? COLLATE NOCASE`).bind(owner, topic).first<{ id: string }>()
  if (existing) {
    await db.prepare(`UPDATE user_facts SET topic = ?, value = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(topic, value, at, owner, existing.id).run()
  } else {
    await db.prepare(`INSERT INTO user_facts (id, owner_sub, topic, value, updated_at) VALUES (?, ?, ?, ?, ?)`).bind(id(), owner, topic, value, at).run()
  }
  const row = await db.prepare(`SELECT id, topic, value, updated_at FROM user_facts WHERE owner_sub = ? AND topic = ? COLLATE NOCASE`).bind(owner, topic).first<FactRow>()
  if (!row) return c.json({ error: 'failed', message: 'The fact could not be saved.' }, 500)
  return c.json({ fact: fact(row) }, existing ? 200 : 201)
})

memory.patch('/facts/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const existing = await db.prepare(`SELECT id, topic, value, updated_at FROM user_facts WHERE owner_sub = ? AND id = ?`).bind(owner, c.req.param('id')).first<FactRow>()
  if (!existing) return c.json({ error: 'not_found', message: 'That fact is gone.' }, 404)
  const input = await c.req.json<{ topic?: unknown; value?: unknown }>().catch(() => ({}) as { topic?: unknown; value?: unknown })
  const topic = input.topic === undefined ? existing.topic : text(input.topic, MAX.topic)
  const value = input.value === undefined ? existing.value : text(input.value, MAX.value)
  if (!topic) return c.json({ error: 'topic', message: 'Give the fact a short topic.' }, 400)
  if (!value) return c.json({ error: 'value', message: 'The fact needs a value.' }, 400)
  const clash = await db.prepare(`SELECT id FROM user_facts WHERE owner_sub = ? AND topic = ? COLLATE NOCASE AND id <> ?`).bind(owner, topic, existing.id).first<{ id: string }>()
  if (clash) return c.json({ error: 'topic', message: 'There is already a fact with that topic.' }, 409)
  await db.prepare(`UPDATE user_facts SET topic = ?, value = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(topic, value, now(), owner, existing.id).run()
  return privateJson(c, { fact: { id: existing.id, topic, value, updatedAt: now() } })
})

memory.delete('/facts/:id', async (c) => {
  const result = await c.get('db').prepare(`DELETE FROM user_facts WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, c.req.param('id')).run()
  if (!result.meta.changes) return c.json({ error: 'not_found', message: 'That fact is gone.' }, 404)
  return privateJson(c, { ok: true })
})

// A note is one topic: hobbies, the current project, learning progress.
memory.get('/notes/:id', async (c) => {
  const row = await c
    .get('db')
    .prepare(`SELECT id, title, description, content, updated_at FROM user_notes WHERE owner_sub = ? AND id = ?`)
    .bind(c.get('user').sub, c.req.param('id'))
    .first<NoteRow>()
  if (!row) return c.json({ error: 'not_found', message: 'That note is gone.' }, 404)
  return privateJson(c, { note: { ...note(row), content: row.content } })
})

memory.post('/notes', async (c) => {
  const input = await c.req.json<{ title?: unknown; description?: unknown; content?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  const title = text(input.title, MAX.title)
  if (!title) return c.json({ error: 'title', message: 'Give the note a short title.' }, 400)
  const description = text(input.description, MAX.description)
  const content = text(input.content, MAX.content)
  const db = c.get('db')
  const owner = c.get('user').sub
  const existing = await db.prepare(`SELECT id FROM user_notes WHERE owner_sub = ? AND title = ? COLLATE NOCASE`).bind(owner, title).first<{ id: string }>()
  if (existing) return c.json({ error: 'title', message: 'A note with that title already exists.' }, 409)
  const noteId = id()
  const at = now()
  await db
    .prepare(`INSERT INTO user_notes (id, owner_sub, title, description, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(noteId, owner, title, description, content, at, at)
    .run()
  return c.json({ note: { id: noteId, title, description, updatedAt: at } }, 201)
})

memory.patch('/notes/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const existing = await db.prepare(`SELECT id, title, description, content, updated_at FROM user_notes WHERE owner_sub = ? AND id = ?`).bind(owner, c.req.param('id')).first<NoteRow>()
  if (!existing) return c.json({ error: 'not_found', message: 'That note is gone.' }, 404)
  const input = await c.req.json<{ title?: unknown; description?: unknown; content?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  const title = input.title === undefined ? existing.title : text(input.title, MAX.title)
  if (!title) return c.json({ error: 'title', message: 'Give the note a short title.' }, 400)
  const description = input.description === undefined ? existing.description : text(input.description, MAX.description)
  const content = input.content === undefined ? existing.content : text(input.content, MAX.content)
  const clash = await db.prepare(`SELECT id FROM user_notes WHERE owner_sub = ? AND title = ? COLLATE NOCASE AND id <> ?`).bind(owner, title, existing.id).first<{ id: string }>()
  if (clash) return c.json({ error: 'title', message: 'A note with that title already exists.' }, 409)
  const at = now()
  await db.prepare(`UPDATE user_notes SET title = ?, description = ?, content = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(title, description, content, at, owner, existing.id).run()
  return privateJson(c, { note: { id: existing.id, title, description, updatedAt: at } })
})

memory.delete('/notes/:id', async (c) => {
  const result = await c.get('db').prepare(`DELETE FROM user_notes WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, c.req.param('id')).run()
  if (!result.meta.changes) return c.json({ error: 'not_found', message: 'That note is gone.' }, 404)
  return privateJson(c, { ok: true })
})
