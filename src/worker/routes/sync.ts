// What the desktop's sync (electron/sync) asks of the chats here:
//
// GET    /api/sync/chats            every chat, with a stamp that changes when it does
// GET    /api/sync/chats/:id        one chat as it travels: a line about it, then its file
// PUT    /api/sync/chats/:id        the same from another device, in its place here
// POST   /api/sync/chats/:id/copy   keeps what is here as a chat of its own
// POST   /api/sync/chats/:id/bring  a guest's chat comes into the account; nothing here is lost for it
// DELETE /api/sync/chats/:id        it was deleted on another device
// GET    /api/sync/state/:place     what a place had of each chat when both were last the same
// PUT    /api/sync/state/:place     the same, changed: {set: [...], drop: [names]}
// DELETE /api/sync/state/:place

import { Hono, type Context } from 'hono'

import { fuller } from '../../../electron/sync/fuller.mjs'
import { ChatFileError, readChatFile } from '../../shared/chatFile'
import { privateJson } from '../auth'
import { exportChat, mostChatFile, takeChat } from '../chatFiles'
import { deleteConversation, duplicateConversation } from '../conversationOps'
import { id, now } from '../db'
import type { AppContext, Env } from '../env'
import { replies } from '../replyRegistry'
import { WELCOME_CONVERSATION_ID } from '../seed'
import { bodyText } from './chatFiles'

export const sync = new Hono<AppContext>()

type Row = Record<string, unknown>
const ID = /^[\w-]{1,100}$/
const isPlace = (value: string) => ID.test(value)

/** Whether something in the chat still works; its rows are not touched then. */
async function works(db: D1Database, owner: string, chat: string): Promise<boolean> {
  if (replies.current(chat)) return true
  const row = await db
    .prepare(`SELECT 1 FROM subagents WHERE owner_sub = ?1 AND conversation_id = ?2 AND status = 'running' UNION ALL SELECT 1 FROM background_tasks WHERE owner_sub = ?1 AND conversation_id = ?2 AND status = 'running' LIMIT 1`)
    .bind(owner, chat)
    .first()
  return Boolean(row)
}

/** The chats with a message, each with its stamp; one of them with `only`. */
async function stamps(db: D1Database, owner: string, only: string | null = null) {
  const those = `WHERE owner_sub = ?1 AND (?2 IS NULL OR conversation_id = ?2)`
  const rows = await db
    .prepare(
      `SELECT c.id, c.title, c.model, c.effort, c.updated_at, c.pinned, c.archived, c.summary_up_to, c.cost, c.tokens, p.name AS project, m.n, m.last, m.stopped, k.n AS marks, h.n AS helpers, h.at AS helped, h.working, t.n AS tasks
       FROM conversations c
       LEFT JOIN projects p ON p.id = c.project_id AND p.owner_sub = c.owner_sub
       LEFT JOIN (SELECT conversation_id, COUNT(*) AS n, MAX(rowid) AS last, SUM(interrupted) AS stopped FROM messages ${those} GROUP BY conversation_id) m ON m.conversation_id = c.id
       LEFT JOIN (SELECT conversation_id, COUNT(*) AS n FROM conversation_marks ${those} GROUP BY conversation_id) k ON k.conversation_id = c.id
       LEFT JOIN (SELECT conversation_id, COUNT(*) AS n, MAX(updated_at) AS at, SUM(status = 'running') AS working FROM subagents ${those} GROUP BY conversation_id) h ON h.conversation_id = c.id
       LEFT JOIN (SELECT conversation_id, COUNT(*) AS n FROM background_tasks ${those} AND status = 'running' GROUP BY conversation_id) t ON t.conversation_id = c.id
       WHERE c.owner_sub = ?1 AND (?2 IS NULL OR c.id = ?2) AND m.n > 0`,
    )
    .bind(owner, only)
    .all<Row>()
  return rows.results.flatMap(({ id: chat, working, tasks, ...rest }) => {
    // The sample every copy of the app begins with.
    if (chat === WELCOME_CONVERSATION_ID && Number(rest.n) <= 4) return []
    return [{ id: String(chat), stamp: JSON.stringify(Object.values(rest)), busy: Boolean(replies.current(String(chat))) || Number(working ?? 0) > 0 || Number(tasks ?? 0) > 0 }]
  })
}

sync.get('/chats', async (c) => privateJson(c, { items: await stamps(c.get('db'), c.get('user').sub) }))

/** The chat as it travels, or null when it is not here. */
async function travelling(env: Env, db: D1Database, owner: string, chat: string, later: (work: Promise<unknown>) => void): Promise<ReadableStream<Uint8Array> | null> {
  const row = await db
    .prepare(`SELECT c.pinned, c.archived, c.imported_at, c.imported_from, p.name AS project FROM conversations c LEFT JOIN projects p ON p.id = c.project_id AND p.owner_sub = c.owner_sub WHERE c.owner_sub = ? AND c.id = ?`)
    .bind(owner, chat)
    .first<Row>()
  const found = row && (await exportChat(env, db, owner, chat, undefined, 0))
  if (!found) return null
  const more = { pinned: Boolean(row.pinned), archived: Boolean(row.archived), project: row.project ?? null, importedAt: Number(row.imported_at ?? 0), importedFrom: String(row.imported_from ?? '') }
  const head = new TextEncoder().encode(`${JSON.stringify(more)}\n`)
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const write = async () => {
    const writer = writable.getWriter()
    await writer.write(head)
    writer.releaseLock()
    await found.file.pipeTo(writable)
  }
  later(write().catch(() => {}))
  return readable
}

sync.get('/chats/:id', async (c) => {
  try {
    const chat = await travelling(c.env, c.get('db'), c.get('user').sub, c.req.param('id'), (work) => c.executionCtx.waitUntil(work))
    if (!chat) return c.json({ error: 'not_found', message: 'This chat no longer exists.' }, 404)
    return c.body(chat, 200, { 'content-type': 'application/octet-stream', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' })
  } catch (error) {
    if (error instanceof ChatFileError) return c.json({ error: 'too_large', message: error.message }, 413)
    throw error
  }
})

/** The project of that name here; one that is not here yet is made, without a folder. */
async function projectNamed(db: D1Database, owner: string, name: unknown): Promise<string | null> {
  const wanted = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 80) : ''
  if (!wanted) return null
  const found = await db.prepare(`SELECT id FROM projects WHERE owner_sub = ? AND name = ? ORDER BY created_at LIMIT 1`).bind(owner, wanted).first<{ id: string }>()
  if (found) return found.id
  const made = id()
  await db.prepare(`INSERT INTO projects (id, owner_sub, name, path, instructions, created_at, updated_at) VALUES (?, ?, ?, '', '', ?, ?)`).bind(made, owner, wanted, now(), now()).run()
  return made
}

const busy = { error: 'busy', message: 'This chat is working now.' } as const

/** `before` sees the text once it is known to be this chat, and may keep it from being taken with an answer of its own. */
async function take(c: Context<AppContext>, chat: string, before?: (text: string) => Promise<Response | null>): Promise<Response> {
  const db = c.get('db')
  const owner = c.get('user').sub
  const text = await bodyText(c.req.raw, mostChatFile(c.env))
  const end = text?.indexOf('\n') ?? -1
  if (!text || end < 0) return c.json({ error: 'file', message: 'This chat could not be read.' }, 400)
  try {
    const more = JSON.parse(text.slice(0, end)) as Row
    const file = readChatFile(text.slice(end + 1))
    const names = [chat, ...file.messages.map((message) => message.id), ...file.helpers.map((helper) => helper.id)]
    if (file.chat.id !== chat || names.some((name) => !ID.test(name))) return c.json({ error: 'file', message: 'This chat could not be read.' }, 400)
    if (await works(db, owner, chat)) return c.json(busy, 409)
    const said = await before?.(text)
    if (said) return said
    const here = await db.prepare(`SELECT p.id, p.name FROM conversations c JOIN projects p ON p.id = c.project_id WHERE c.owner_sub = ? AND c.id = ?`).bind(owner, chat).first<{ id: string; name: string }>()
    const projectId = here && here.name === more.project ? here.id : await projectNamed(db, owner, more.project)
    await takeChat(c.env, db, owner, file, {
      pinned: more.pinned === true,
      archived: more.archived === true,
      projectId,
      importedAt: Math.max(0, Number(more.importedAt) || 0),
      importedFrom: typeof more.importedFrom === 'string' ? more.importedFrom.slice(0, 100) : '',
    })
    return privateJson(c, { stamp: (await stamps(db, owner, chat))[0]?.stamp ?? '' })
  } catch (error) {
    if (error instanceof ChatFileError || error instanceof SyntaxError) return c.json({ error: 'file', message: error instanceof ChatFileError ? error.message : 'This chat could not be read.' }, 400)
    throw error
  }
}

sync.put('/chats/:id', (c) => take(c, c.req.param('id')))

/** Keeps what is here as a chat of its own, and gives its id. */
async function copy(env: Env, db: D1Database, owner: string, chat: string, title: unknown): Promise<string | null> {
  const made = await duplicateConversation(env, db, owner, chat)
  if (made && typeof title === 'string' && title.trim()) await db.prepare(`UPDATE conversations SET title = ? WHERE owner_sub = ? AND id = ?`).bind(title.trim().slice(0, 80), owner, made.id).run()
  return made?.id ?? null
}

sync.post('/chats/:id/copy', async (c) => {
  const { title } = ((await c.req.json<unknown>().catch(() => null)) ?? {}) as { title?: unknown }
  const made = await copy(c.env, c.get('db'), c.get('user').sub, c.req.param('id'), title)
  return made ? privateJson(c, { id: made }) : c.json({ error: 'not_found', message: 'This chat no longer exists.' }, 404)
})

// It may have come before and gone on here since. What holds more stays, and
// when both went on, what is here is kept as a copy.
sync.post('/chats/:id/bring', (c) => {
  const chat = c.req.param('id')
  return take(c, chat, async (given) => {
    const [db, owner] = [c.get('db'), c.get('user').sub]
    const found = await travelling(c.env, db, owner, chat, (work) => c.executionCtx.waitUntil(work))
    if (!found) return null
    const here = await new Response(found).text()
    const holds = fuller(here, given)
    if (holds === 'here') return privateJson(c, { stamp: (await stamps(db, owner, chat))[0]?.stamp ?? '', kept: true })
    if (holds === null) {
      const row = await db.prepare(`SELECT title FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, chat).first<{ title: string }>()
      await copy(c.env, db, owner, chat, `${(row?.title ?? '').slice(0, 50)} (from the cloud)`)
    }
    return null
  })
})

sync.delete('/chats/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  if (await works(db, owner, c.req.param('id'))) return c.json(busy, 409)
  await deleteConversation(c.env, db, owner, c.req.param('id'))
  return privateJson(c, { ok: true })
})

sync.get('/state/:place', async (c) => {
  const rows = await c.get('db').prepare(`SELECT name, chat, etag, digest, stamp FROM sync_state WHERE owner_sub = ? AND place = ?`).bind(c.get('user').sub, c.req.param('place')).all()
  return privateJson(c, { items: rows.results })
})

sync.put('/state/:place', async (c) => {
  const place = c.req.param('place')
  const { set = [], drop = [] } = ((await c.req.json<unknown>().catch(() => null)) ?? {}) as { set?: Row[]; drop?: string[] }
  if (!isPlace(place) || !Array.isArray(set) || !Array.isArray(drop)) return c.json({ error: 'state', message: 'This could not be saved.' }, 400)
  const db = c.get('db')
  const owner = c.get('user').sub
  const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 2_000) : '')
  const statements = [
    ...set.map((row) =>
      db
        .prepare(`INSERT INTO sync_state (owner_sub, place, name, chat, etag, digest, stamp) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_sub, place, name) DO UPDATE SET chat = excluded.chat, etag = excluded.etag, digest = excluded.digest, stamp = excluded.stamp`)
        .bind(owner, place, text(row.name), text(row.chat), text(row.etag), text(row.digest), text(row.stamp)),
    ),
    ...drop.map((name) => db.prepare(`DELETE FROM sync_state WHERE owner_sub = ? AND place = ? AND name = ?`).bind(owner, place, text(name))),
  ]
  if (statements.length) await db.batch(statements)
  return privateJson(c, { ok: true })
})

sync.delete('/state/:place', async (c) => {
  await c.get('db').prepare(`DELETE FROM sync_state WHERE owner_sub = ? AND place = ?`).bind(c.get('user').sub, c.req.param('place')).run()
  return privateJson(c, { ok: true })
})
