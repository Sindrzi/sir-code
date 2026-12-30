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

import { id, now } from './db'
import type { ToolOutcome } from './tools'

export type UserFact = { topic: string; value: string }
export type NoteSummary = { title: string; description: string; updatedAt: number }

type NoteRow = { id: string; title: string; description: string; content: string; updated_at: number }

/** The memory tools are answered here, from D1, never by the desktop service. */
const MEMORY_TOOLS = new Set(['save_fact', 'delete_fact', 'list_notes', 'read_note', 'save_note', 'append_note', 'delete_note'])

export const isMemoryTool = (name: string) => MEMORY_TOOLS.has(name)

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')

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

const findNote = (db: D1Database, owner: string, title: string) =>
  db
    .prepare(`SELECT id, title, description, content, updated_at FROM user_notes WHERE owner_sub = ? AND title = ? COLLATE NOCASE`)
    .bind(owner, title)
    .first<NoteRow>()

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
      const topic = clean(field(input, 'topic'), 60)
      const value = clean(field(input, 'value'), 800)
      if (!topic) return { error: 'Give the fact a short topic, e.g. "name", "timezone" or "answer style".' }
      if (!value) return { error: 'The fact needs a value. To forget it instead, use delete_fact.' }
      // A topic differing only in case is the same fact, and gets corrected.
      const existing = await db.prepare(`SELECT id FROM user_facts WHERE owner_sub = ? AND topic = ? COLLATE NOCASE`).bind(owner, topic).first<{ id: string }>()
      if (existing) {
        await db.prepare(`UPDATE user_facts SET topic = ?, value = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(topic, value, at, owner, existing.id).run()
      } else {
        await db.prepare(`INSERT INTO user_facts (id, owner_sub, topic, value, updated_at) VALUES (?, ?, ?, ?, ?)`).bind(id(), owner, topic, value, at).run()
      }
      return { output: `Saved: ${topic} — ${value}` }
    }

    case 'delete_fact': {
      const topic = clean(field(input, 'topic'), 60)
      if (!topic) return { error: 'Say which fact to forget (its topic).' }
      const result = await db.prepare(`DELETE FROM user_facts WHERE owner_sub = ? AND topic = ? COLLATE NOCASE`).bind(owner, topic).run()
      return { output: result.meta.changes ? `Forgot "${topic}".` : `There was no saved fact called "${topic}".` }
    }

    case 'list_notes': {
      const notes = await loadNotes(db, owner)
      if (!notes.length) return { output: 'No notes yet. Create one with save_note: one topic per note.' }
      const lines = notes.map((note) => `- ${note.title}${note.description ? ` — ${note.description}` : ''} (updated ${day(note.updatedAt)})`)
      return { output: `${notes.length} note${notes.length === 1 ? '' : 's'}:\n${lines.join('\n')}` }
    }

    case 'read_note': {
      const title = clean(field(input, 'title'), 80)
      if (!title) return { error: 'Say which note to read. list_notes shows the titles.' }
      const note = await findNote(db, owner, title)
      if (!note) return { error: `There is no note called "${title}". Use list_notes to see the titles, or save_note to create it.` }
      const header = `# ${note.title}${note.description ? `\n${note.description}` : ''}\nLast updated: ${day(Number(note.updated_at))}`
      return { output: `${header}\n\n${note.content || '(This note is empty.)'}` }
    }

    case 'save_note': {
      const title = clean(field(input, 'title'), 80)
      const description = clean(field(input, 'description'), 300)
      const content = clean(field(input, 'content'), 50_000)
      if (!title) return { error: 'Give the note a short title, e.g. "Current project" or "Hobbies".' }
      const existing = await findNote(db, owner, title)
      if (!existing && !content && !description) return { error: 'A new note needs some text. Send content.' }
      if (existing) {
        // Omitted parts keep what the note already had.
        const nextDescription = description || existing.description
        const nextContent = typeof field(input, 'content') === 'string' ? content : existing.content
        await db
          .prepare(`UPDATE user_notes SET description = ?, content = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`)
          .bind(nextDescription, nextContent, at, owner, existing.id)
          .run()
        return { output: `Updated note "${existing.title}".` }
      }
      await db
        .prepare(`INSERT INTO user_notes (id, owner_sub, title, description, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(id(), owner, title, description, content, at, at)
        .run()
      return { output: `Created note "${title}".` }
    }

    case 'append_note': {
      const title = clean(field(input, 'title'), 80)
      const text = clean(field(input, 'text'), 20_000)
      if (!title) return { error: 'Say which note to add to. list_notes shows the titles.' }
      if (!text) return { error: 'There is nothing to add. Send the text.' }
      const existing = await findNote(db, owner, title)
      if (!existing) return { error: `There is no note called "${title}". Create it with save_note first.` }
      const content = existing.content ? `${existing.content}\n${text}` : text
      await db.prepare(`UPDATE user_notes SET content = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(content, at, owner, existing.id).run()
      return { output: `Added to note "${existing.title}".` }
    }

    case 'delete_note': {
      const title = clean(field(input, 'title'), 80)
      if (!title) return { error: 'Say which note to delete. list_notes shows the titles.' }
      const result = await db.prepare(`DELETE FROM user_notes WHERE owner_sub = ? AND title = ? COLLATE NOCASE`).bind(owner, title).run()
      return { output: result.meta.changes ? `Deleted note "${title}".` : `There was no note called "${title}".` }
    }
  }
  return null
}
