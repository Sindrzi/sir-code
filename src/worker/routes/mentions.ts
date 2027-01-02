// GET  /api/mentions          what the @ menu offers for the typed text
// GET  /api/mentions/open     one mention, ready to show in the app
// POST /api/mentions/upload   keeps a pasted or dropped file for the chat

import { Hono, type Context } from 'hono'

import { fuzzyScore } from '../../../electron/mention-rules.mjs'
import type { MentionItem, MentionKind, MentionResults } from '../../shared/mentions'
import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { askService, attachmentsOf, chatFolderOf, openMention } from '../mentionSources'
import { envFor, kindOfChat } from '../chatTools'
import { callService } from '../service'

export const mentions = new Hono<AppContext>()

const PER_GROUP = 8
/** With nothing typed yet, a few of each show what there is to pick. */
const PER_GROUP_EMPTY = 5
const score = fuzzyScore as (query: string, name: string, path?: string) => number

/**
 * The folder to look in. A saved chat's comes from its row; a new chat has not
 * been saved, so the app says what was picked. The service only opens folders
 * the person opened in the app, whatever is asked here.
 */
async function folderFor(c: Context<AppContext>): Promise<string | null> {
  const db = c.get('db')
  const owner = c.get('user').sub
  const conversationId = c.req.query('conversationId')
  if (conversationId) return chatFolderOf(db, owner, conversationId)
  if (c.req.query('kind') === 'chat') return null
  const workdir = c.req.query('workdir')?.trim()
  if (workdir) return workdir.slice(0, 500)
  const projectId = c.req.query('projectId')
  if (!projectId) return null
  const project = await db.prepare(`SELECT path FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, projectId).first<{ path: string }>()
  return project?.path?.trim() || null
}

/** A new chat's files are already under the id it will have. */
const chatOf = (c: Context<AppContext>) => c.req.query('conversationId') || (c.req.query('chat') ?? '')

/** The app as this chat has it: in Chat mode there are only its own files. A new chat says its kind and the id it will have. */
async function envOf(c: Context<AppContext>) {
  const chat = c.req.query('conversationId')
  return chat ? envFor(c.env, await kindOfChat(c.get('db'), c.get('user').sub, chat), chat) : envFor(c.env, c.req.query('kind'), c.req.query('chat') ?? '')
}

const ranked = <T>(items: T[], query: string, nameOf: (item: T) => string, limit: number, detailOf?: (item: T) => string | undefined) => {
  if (!query) return items.slice(0, limit)
  return items
    .map((item, at) => ({ item, at, score: score(query, nameOf(item), detailOf?.(item)) }))
    // Letters scattered over a title match almost any sentence; a whole piece
    // of it has to be there.
    .filter((entry) => entry.score >= 40)
    // The list arrives in its natural order, which settles close matches.
    .sort((a, b) => Math.floor(b.score) - Math.floor(a.score) || a.at - b.at)
    .slice(0, limit)
    .map((entry) => entry.item)
}

type AttachmentRow = { id: string; conversation_id: string; role: string; content: string; created_at: number; steps: string | null; title: string }

mentions.get('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const conversationId = c.req.query('conversationId') ?? ''
  const query = (c.req.query('q') ?? '').trim().slice(0, 100)
  const limit = query ? PER_GROUP : PER_GROUP_EMPTY
  const [folder, env] = await Promise.all([folderFor(c), envOf(c)])

  const [found, chats, rows] = await Promise.all([
    askService<{
      files?: { path: string; dir: boolean }[]
      artifacts?: { id: string; title: string; kind: string; updatedAt: number; where: 'workspace' | 'chat' }[]
      truncated?: boolean
      error?: string
    }>(env, { action: 'search', root: folder, chat: chatOf(c), q: query, limit }, 5_000),
    db
      .prepare(`SELECT id, title, updated_at, archived FROM conversations WHERE owner_sub = ? AND id <> ? ORDER BY updated_at DESC LIMIT 1000`)
      .bind(owner, conversationId)
      .all<{ id: string; title: string; updated_at: number; archived: number }>(),
    db
      .prepare(
        `SELECT m.id, m.conversation_id, m.role, m.content, m.created_at, a.steps, c.title
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id AND c.owner_sub = m.owner_sub
         LEFT JOIN message_activity a ON m.role = 'assistant' AND a.message_id = m.id AND a.owner_sub = m.owner_sub AND a.steps LIKE '%"attachments":[{%'
         WHERE m.owner_sub = ? AND m.created_at >= c.imported_at
           AND (a.steps IS NOT NULL
             OR (m.role = 'user' AND (m.content LIKE '%](attachment:%' OR m.content LIKE '%Attached file: %' OR m.content LIKE '%Added to the workspace: %')))
         ORDER BY m.conversation_id = ? DESC, m.created_at DESC LIMIT 300`,
      )
      .bind(owner, conversationId)
      .all<AttachmentRow>(),
  ])

  const attachments: MentionItem[] = []
  const seen = new Set<string>()
  for (const row of rows.results ?? []) {
    for (const item of attachmentsOf(row)) {
      const ref = 'ref' in item ? item.ref : `${row.id}.${item.n}`
      if (seen.has(ref)) continue
      seen.add(ref)
      attachments.push({ kind: 'attachment', ref, label: item.name, detail: row.conversation_id === conversationId ? 'This chat' : row.title, updatedAt: Number(row.created_at) })
    }
  }
  const files = 'files' in found ? (found.files ?? []) : []
  const artifacts = 'artifacts' in found ? (found.artifacts ?? []) : []
  const body: MentionResults = {
    files: files.map(({ path, dir }) => {
      const parts = path.replace(/\/$/, '').split('/')
      return { kind: dir ? 'folder' : 'file', ref: path, label: parts.at(-1) ?? path, detail: parts.slice(0, -1).join('/') }
    }),
    attachments: ranked(attachments, query, (item) => item.label, limit),
    artifacts: artifacts.map((item) => ({
      kind: 'artifact',
      ref: item.where === 'chat' ? `chat/${item.id}` : item.id,
      label: item.title,
      detail: item.kind,
      updatedAt: item.updatedAt,
    })),
    chats: ranked(
      (chats.results ?? []).filter((chat) => query || !chat.archived),
      query,
      (chat) => chat.title,
      limit,
    ).map((chat) => ({ kind: 'chat', ref: chat.id, label: chat.title, updatedAt: Number(chat.updated_at) })),
    ...('truncated' in found && found.truncated ? { truncated: true } : {}),
  }
  return privateJson(c, body)
})

const KINDS = new Set<string>(['file', 'folder', 'attachment', 'artifact'])

mentions.get('/open', async (c) => {
  const kind = c.req.query('kind') ?? ''
  const ref = c.req.query('ref') ?? ''
  if (!KINDS.has(kind) || !ref) return c.json({ error: 'mention', message: 'Say what to open.' }, 400)
  const context = { conversationId: chatOf(c), folder: await folderFor(c) }
  const { error, dataUrl: _dataUrl, ...found } = await openMention(await envOf(c), c.get('db'), c.get('user').sub, context, { kind: kind as MentionKind, ref, label: ref }, { content: true })
  if (error) return c.json({ error: 'not_found', message: error.charAt(0).toUpperCase() + error.slice(1) }, 404)
  return privateJson(c, found)
})

mentions.post('/upload', async (c) => {
  const name = c.req.query('name') ?? ''
  const body = c.req.raw.body
  const params = new URLSearchParams({ name, root: (await folderFor(c)) ?? '', chat: c.req.query('chat') ?? '', modified: c.req.query('modified') ?? '' })
  try {
    const response = await callService(c.env, `/mentions/upload?${params}`, { method: 'POST', body: body ?? '' })
    const saved = (await response.json()) as { error?: string }
    if (saved.error) return c.json({ error: 'refused', message: saved.error }, 400)
    return privateJson(c, saved)
  } catch {
    return c.json({ error: 'offline', message: 'The local file service is not running, so this file cannot be kept.' }, 503)
  }
})
