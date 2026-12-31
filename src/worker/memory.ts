// What the assistant remembers about the person, kept between chats.
//
// Two kinds, deliberately different:
// - facts: a handful of small, stable details (name, age, language, how they
//   like answers). Small enough to be added to every system prompt, so they
//   always travel with the user.
// - notes: longer pieces, one topic each: hobbies, the current project, all
//   projects, past and current work, learning progress. They are not put in
//   the prompt; only their titles and one-line descriptions are. The model
//   reads and edits a note with the note tools when it matters.

import { fold } from '../shared/fold'
import { id, keyMemory, now } from './db'
import type { ToolOutcome } from './tools'

export type UserFact = { topic: string; value: string }
export type NoteSummary = { title: string; description: string; updatedAt: number }

type NoteRow = { id: string; title: string; description: string; content: string; updated_at: number }

/** The memory tools are answered here, from D1, never by the desktop service. */
const MEMORY_TOOLS = new Set(['save_fact', 'delete_fact', 'list_notes', 'read_note', 'save_note', 'append_note', 'delete_note'])

export const isMemoryTool = (name: string) => MEMORY_TOOLS.has(name)

/** The longest texts taken. Longer ones are refused, never cut. */
export const MEMORY_MAX = { topic: 60, value: 800, title: 80, description: 300, content: 50_000, added: 20_000 }

export const memoryText = (value: unknown) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '')

/** Why a text is not taken, or nothing. */
export const tooLong = (name: keyof typeof MEMORY_MAX, value: string, max = MEMORY_MAX[name]) =>
  value.length > max ? `The ${name === 'added' ? 'text' : name} is too long: ${value.length} characters, and the limit is ${max}.` : undefined

const field = (input: unknown, key: string) => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined)

export async function loadFacts(db: D1Database, owner: string): Promise<UserFact[]> {
  const rows = await db.prepare(`SELECT topic, value FROM user_facts WHERE owner_sub = ? ORDER BY updated_at DESC LIMIT 200`).bind(owner).all<UserFact>()
  return rows.results ?? []
}

/** Titles and descriptions only: the text of a note is read on demand. */
export async function loadNotes(db: D1Database, owner: string): Promise<NoteSummary[]> {
  const rows = await db
    .prepare(`SELECT title, description, updated_at FROM user_notes WHERE owner_sub = ? ORDER BY updated_at DESC LIMIT 200`)
    .bind(owner)
    .all<{ title: string; description: string; updated_at: number }>()
  return (rows.results ?? []).map((row) => ({ title: row.title, description: row.description, updatedAt: Number(row.updated_at) }))
}

export type FactRow = { id: string; topic: string; value: string; updated_at: number }

// A name matches whatever its case. Where two rows share one from before that
// was kept, the one spelled exactly so comes first.
const findFact = (db: D1Database, owner: string, topic: string) =>
  db
    .prepare(`SELECT id FROM user_facts WHERE owner_sub = ? AND (topic = ? OR topic_key = ?) ORDER BY topic = ? DESC LIMIT 1`)
    .bind(owner, topic, fold(topic), topic)
    .first<{ id: string }>()

const findNote = (db: D1Database, owner: string, title: string) =>
  db
    .prepare(`SELECT id, title, description, content, updated_at FROM user_notes WHERE owner_sub = ? AND (title = ? OR title_key = ?) ORDER BY title = ? DESC LIMIT 1`)
    .bind(owner, title, fold(title), title)
    .first<NoteRow>()

/** A topic that is already there gets corrected, also when it was saved a moment ago. */
export async function saveFact(db: D1Database, owner: string, topic: string, value: string): Promise<{ row: FactRow; created: boolean }> {
  const at = now()
  const existing = await findFact(db, owner, topic)
  if (existing) {
    await db.prepare(`UPDATE user_facts SET topic = ?, value = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(topic, value, at, owner, existing.id).run()
    return { row: { id: existing.id, topic, value, updated_at: at }, created: false }
  }
  const fresh = id()
  const saved = await db
    .prepare(
      `INSERT INTO user_facts (id, owner_sub, topic, topic_key, value, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET topic = excluded.topic, value = excluded.value, updated_at = excluded.updated_at
       RETURNING id`,
    )
    .bind(fresh, owner, topic, fold(topic), value, at)
    .first<{ id: string }>()
  return { row: { id: saved!.id, topic, value, updated_at: at }, created: saved!.id === fresh }
}

/** Null when a note of that title is already there. */
export async function createNote(db: D1Database, owner: string, note: { title: string; description: string; content: string }): Promise<{ id: string; at: number } | null> {
  const at = now()
  return db
    .prepare(
      `INSERT INTO user_notes (id, owner_sub, title, title_key, description, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING RETURNING id, updated_at AS at`,
    )
    .bind(id(), owner, note.title, fold(note.title), note.description, note.content, at, at)
    .first<{ id: string; at: number }>()
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10)

/**
 * Runs one memory tool call. Returns null when the name is not a memory tool,
 * so the caller can pass it on to the desktop service.
 */
export async function runMemoryTool(db: D1Database, owner: string, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (!MEMORY_TOOLS.has(name)) return null
  const at = now()

  switch (name) {
    case 'save_fact': {
      const topic = memoryText(field(input, 'topic'))
      const value = memoryText(field(input, 'value'))
      if (!topic) return { error: 'Give the fact a short topic, e.g. "name", "timezone" or "answer style".' }
      if (!value) return { error: 'The fact needs a value. To forget it instead, use delete_fact.' }
      const long = tooLong('topic', topic) ?? tooLong('value', value)
      if (long) return { error: `${long} Nothing was saved: shorten it, or keep the detail in a note.` }
      await saveFact(db, owner, topic, value)
      return { output: `Saved: ${topic} — ${value}` }
    }

    case 'delete_fact': {
      const topic = memoryText(field(input, 'topic'))
      if (!topic) return { error: 'Say which fact to forget (its topic).' }
      // Every row of the topic: forgetting one spelling must not leave another.
      const rows = await db.prepare(`SELECT id, topic FROM user_facts WHERE owner_sub = ?`).bind(owner).all<{ id: string; topic: string }>()
      const ids = (rows.results ?? []).filter((row) => fold(row.topic) === fold(topic)).map((row) => row.id)
      if (ids.length) await db.prepare(`DELETE FROM user_facts WHERE owner_sub = ? AND id IN (SELECT value FROM json_each(?))`).bind(owner, JSON.stringify(ids)).run()
      return { output: ids.length ? `Forgot "${topic}".` : `There was no saved fact called "${topic}".` }
    }

    case 'list_notes': {
      const notes = await loadNotes(db, owner)
      if (!notes.length) return { output: 'No notes yet. Create one with save_note: one topic per note.' }
      const lines = notes.map((note) => `- ${note.title}${note.description ? ` — ${note.description}` : ''} (updated ${day(note.updatedAt)})`)
      return { output: `${notes.length} note${notes.length === 1 ? '' : 's'}:\n${lines.join('\n')}` }
    }

    case 'read_note': {
      const title = memoryText(field(input, 'title'))
      if (!title) return { error: 'Say which note to read. list_notes shows the titles.' }
      const note = await findNote(db, owner, title)
      if (!note) return { error: `There is no note called "${title}". Use list_notes to see the titles, or save_note to create it.` }
      const header = `# ${note.title}${note.description ? `\n${note.description}` : ''}\nLast updated: ${day(Number(note.updated_at))}`
      return { output: `${header}\n\n${note.content || '(This note is empty.)'}` }
    }

    case 'save_note': {
      const title = memoryText(field(input, 'title'))
      const description = memoryText(field(input, 'description'))
      const content = memoryText(field(input, 'content'))
      if (!title) return { error: 'Give the note a short title, e.g. "Current project" or "Hobbies".' }
      const long = tooLong('title', title) ?? tooLong('description', description) ?? tooLong('content', content)
      if (long) return { error: `${long} Nothing was saved: shorten it, or split it into more notes.` }
      let existing = await findNote(db, owner, title)
      if (!existing) {
        if (!content && !description) return { error: 'A new note needs some text. Send content.' }
        if (await createNote(db, owner, { title, description, content })) return { output: `Created note "${title}".` }
        // Made a moment ago by someone else: it is updated instead.
        existing = await findNote(db, owner, title)
        if (!existing) return { error: 'The note could not be saved.' }
      }
      // Omitted parts keep what the note already had.
      const sent = typeof field(input, 'content') === 'string'
      await db
        .prepare(`UPDATE user_notes SET description = COALESCE(?, description), content = COALESCE(?, content), updated_at = MAX(?, updated_at + 1) WHERE owner_sub = ? AND id = ?`)
        .bind(description || null, sent ? content : null, at, owner, existing.id)
        .run()
      return { output: `Updated note "${existing.title}".` }
    }

    case 'append_note': {
      const title = memoryText(field(input, 'title'))
      const text = memoryText(field(input, 'text'))
      if (!title) return { error: 'Say which note to add to. list_notes shows the titles.' }
      if (!text) return { error: 'There is nothing to add. Send the text.' }
      const long = tooLong('added', text)
      if (long) return { error: `${long} Nothing was added.` }
      const existing = await findNote(db, owner, title)
      if (!existing) return { error: `There is no note called "${title}". Create it with save_note first.` }
      // Added inside the database, so two additions at once both stay.
      const result = await db
        .prepare(
          `UPDATE user_notes SET content = CASE WHEN content = '' THEN ?1 ELSE content || char(10) || ?1 END, updated_at = MAX(?2, updated_at + 1)
           WHERE owner_sub = ?3 AND id = ?4 AND length(content) + length(?1) + 1 <= ?5`,
        )
        .bind(text, at, owner, existing.id, MEMORY_MAX.content)
        .run()
      if (!result.meta.changes) return { error: `Note "${existing.title}" would pass the limit of ${MEMORY_MAX.content} characters. Nothing was added: shorten it with save_note, or start another note.` }
      return { output: `Added to note "${existing.title}".` }
    }

    case 'delete_note': {
      const title = memoryText(field(input, 'title'))
      if (!title) return { error: 'Say which note to delete. list_notes shows the titles.' }
      const note = await findNote(db, owner, title)
      if (note) {
        await db.prepare(`DELETE FROM user_notes WHERE owner_sub = ? AND id = ?`).bind(owner, note.id).run()
        await keyMemory(db, owner)
      }
      return { output: note ? `Deleted note "${title}".` : `There was no note called "${title}".` }
    }
  }
  return null
}
