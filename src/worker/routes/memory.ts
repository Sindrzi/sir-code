// What the assistant remembers about the person, edited from Settings as well
// as from a chat. Facts are small and always in the prompt; notes are longer,
// one topic each, and only their titles and descriptions are in the prompt.

import { Hono } from 'hono'

import { fold } from '../../shared/fold'
import { privateJson } from '../auth'
import { keyMemory, now } from '../db'
import type { AppContext } from '../env'
import { createNote, MEMORY_MAX, memoryText, saveFact, tooLong, type FactRow } from '../memory'

const taken = (error: unknown) => /unique/i.test(String((error as Error)?.message ?? error))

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
  const topic = memoryText(input.topic)
  const value = memoryText(input.value)
  if (!topic) return c.json({ error: 'topic', message: 'Give the fact a short topic, e.g. "name".' }, 400)
  if (!value) return c.json({ error: 'value', message: 'The fact needs a value.' }, 400)
  const long = tooLong('topic', topic) ?? tooLong('value', value)
  if (long) return c.json({ error: 'too_long', message: long }, 400)
  const { row, created } = await saveFact(c.get('db'), c.get('user').sub, topic, value)
  return c.json({ fact: fact(row) }, created ? 201 : 200)
})

memory.patch('/facts/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const existing = await db.prepare(`SELECT id, topic, value, updated_at FROM user_facts WHERE owner_sub = ? AND id = ?`).bind(owner, c.req.param('id')).first<FactRow>()
  if (!existing) return c.json({ error: 'not_found', message: 'That fact is gone.' }, 404)
  const input = await c.req.json<{ topic?: unknown; value?: unknown }>().catch(() => ({}) as { topic?: unknown; value?: unknown })
  // Only what was sent is written, so a change made meanwhile to the rest stays.
  const topic = input.topic === undefined ? undefined : memoryText(input.topic)
  const value = input.value === undefined ? undefined : memoryText(input.value)
  if (topic === '') return c.json({ error: 'topic', message: 'Give the fact a short topic.' }, 400)
  if (value === '') return c.json({ error: 'value', message: 'The fact needs a value.' }, 400)
  const long = tooLong('topic', topic ?? '') ?? tooLong('value', value ?? '')
  if (long) return c.json({ error: 'too_long', message: long }, 400)
  const renamed = topic !== undefined && fold(topic) !== fold(existing.topic)
  let row: FactRow | null
  try {
    row = await db
      .prepare(
        `UPDATE user_facts SET topic = COALESCE(?, topic), topic_key = COALESCE(?, topic_key), value = COALESCE(?, value), updated_at = ?
         WHERE owner_sub = ? AND id = ? RETURNING id, topic, value, updated_at`,
      )
      .bind(topic ?? null, renamed ? fold(topic) : null, value ?? null, now(), owner, existing.id)
      .first<FactRow>()
  } catch (error) {
    if (!taken(error)) throw error
    return c.json({ error: 'topic', message: 'There is already a fact with that topic.' }, 409)
  }
  if (!row) return c.json({ error: 'not_found', message: 'That fact is gone.' }, 404)
  if (renamed) await keyMemory(db, owner)
  return privateJson(c, { fact: fact(row) })
})

memory.delete('/facts/:id', async (c) => {
  const result = await c.get('db').prepare(`DELETE FROM user_facts WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, c.req.param('id')).run()
  if (!result.meta.changes) return c.json({ error: 'not_found', message: 'That fact is gone.' }, 404)
  await keyMemory(c.get('db'), c.get('user').sub)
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

type NoteInput = { title?: unknown; description?: unknown; content?: unknown; expectedUpdatedAt?: unknown }

const TITLE_TAKEN = { error: 'title', message: 'A note with that title already exists.' } as const

memory.post('/notes', async (c) => {
  const input = await c.req.json<NoteInput>().catch(() => ({}) as NoteInput)
  const title = memoryText(input.title)
  if (!title) return c.json({ error: 'title', message: 'Give the note a short title.' }, 400)
  const description = memoryText(input.description)
  const content = memoryText(input.content)
  const long = tooLong('title', title) ?? tooLong('description', description) ?? tooLong('content', content)
  if (long) return c.json({ error: 'too_long', message: long }, 400)
  const made = await createNote(c.get('db'), c.get('user').sub, { title, description, content })
  if (!made) return c.json(TITLE_TAKEN, 409)
  return c.json({ note: { id: made.id, title, description, updatedAt: Number(made.at) } }, 201)
})

memory.patch('/notes/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const existing = await db.prepare(`SELECT id, title, description, content, updated_at FROM user_notes WHERE owner_sub = ? AND id = ?`).bind(owner, c.req.param('id')).first<NoteRow>()
  if (!existing) return c.json({ error: 'not_found', message: 'That note is gone.' }, 404)
  const input = await c.req.json<NoteInput>().catch(() => ({}) as NoteInput)
  // Only what was sent is written, so a change made meanwhile to the rest stays.
  const title = input.title === undefined ? undefined : memoryText(input.title)
  if (title === '') return c.json({ error: 'title', message: 'Give the note a short title.' }, 400)
  const description = input.description === undefined ? undefined : memoryText(input.description)
  const content = input.content === undefined ? undefined : memoryText(input.content)
  // A note that is already longer may still be saved while it does not grow.
  const long = tooLong('title', title ?? '') ?? tooLong('description', description ?? '') ?? tooLong('content', content ?? '', Math.max(MEMORY_MAX.content, existing.content.length))
  if (long) return c.json({ error: 'too_long', message: long }, 400)
  // The version the sender read. An older app sends none, and writes over any.
  const expected = typeof input.expectedUpdatedAt === 'number' ? input.expectedUpdatedAt : null
  const renamed = title !== undefined && fold(title) !== fold(existing.title)
  let row: NoteRow | null
  try {
    row = await db
      .prepare(
        `UPDATE user_notes SET title = COALESCE(?1, title), title_key = COALESCE(?2, title_key), description = COALESCE(?3, description),
           content = COALESCE(?4, content), updated_at = MAX(?5, updated_at + 1)
         WHERE owner_sub = ?6 AND id = ?7 AND (?8 IS NULL OR updated_at = ?8)
         RETURNING id, title, description, content, updated_at`,
      )
      .bind(title ?? null, renamed ? fold(title) : null, description ?? null, content ?? null, now(), owner, existing.id, expected)
      .first<NoteRow>()
  } catch (error) {
    if (!taken(error)) throw error
    return c.json(TITLE_TAKEN, 409)
  }
  if (!row) return c.json({ error: 'conflict', message: 'This note was changed elsewhere, so yours was not saved. Copy your text, then open the note again.' }, 409)
  if (renamed) await keyMemory(db, owner)
  return privateJson(c, { note: note(row) })
})

memory.delete('/notes/:id', async (c) => {
  const result = await c.get('db').prepare(`DELETE FROM user_notes WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, c.req.param('id')).run()
  if (!result.meta.changes) return c.json({ error: 'not_found', message: 'That note is gone.' }, 404)
  await keyMemory(c.get('db'), c.get('user').sub)
  return privateJson(c, { ok: true })
})
