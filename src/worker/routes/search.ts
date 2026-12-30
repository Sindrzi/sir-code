// Searching every chat from the app's own search box. The agent has richer
// ranked search through search_chats; this endpoint is the fast path for the
// sidebar: it finds messages, returns a small snippet and points at the exact
// message so the app can scroll to it.

import { Hono } from 'hono'

import type { SearchHit } from '../../shared/types'
import { messageLabel, type AgentMessageMeta } from '../../shared/agentMessage'
import { namedMentions } from '../../shared/mentions'
import { goalLabel, type GoalNoticeMeta } from '../../shared/goal'
import { noticeBody, noticeLabel, type TaskNoticeMeta } from '../../shared/taskNotice'
import { privateJson } from '../auth'
import type { AppContext } from '../env'

export const search = new Hono<AppContext>()

const MAX_TERMS = 8
const CANDIDATES = 200

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`)
const clean = (value: string) => value.replace(/\s+/g, ' ').trim()

const termsOf = (query: string) => {
  const words = clean(query)
    .toLocaleLowerCase()
    .split(' ')
    .filter((word) => word.length >= 2)
  return [...new Set(words)].slice(0, MAX_TERMS)
}

const snippet = (content: string, terms: string[]) => {
  const body = clean(content)
  const lower = body.toLocaleLowerCase()
  const at = terms.reduce((found, term) => {
    const index = lower.indexOf(term)
    return index >= 0 && (found < 0 || index < found) ? index : found
  }, -1)
  if (at < 0) return body.length > 220 ? `${body.slice(0, 220)}…` : body
  const start = Math.max(0, at - 100)
  const end = Math.min(body.length, at + 260)
  return `${start > 0 ? '…' : ''}${body.slice(start, end)}${end < body.length ? '…' : ''}`
}

type Row = {
  id: string
  conversation_id: string
  role: string
  content: string
  kind: string
  meta: string
  created_at: number
  title: string
  archived: number
}

/** The words the person sees in the chat, without what is stored for the model. */
const readable = (row: Row): Row => {
  if (!row.kind) return row.role === 'user' ? { ...row, content: namedMentions(row.content) } : row
  let title = ''
  let meta: TaskNoticeMeta | AgentMessageMeta | GoalNoticeMeta | undefined
  try {
    meta = JSON.parse(row.meta) as TaskNoticeMeta | AgentMessageMeta | GoalNoticeMeta
    title = 'goal' in meta ? goalLabel({ ...meta, reason: '' }) : 'from' in meta ? messageLabel(meta.from.kind, meta.from.title) : noticeLabel(meta)
  } catch {
    /* an old notice has only its text */
  }
  return { ...row, content: `${title}\n${noticeBody({ ...row, meta }).text}` }
}

search.get('/', async (c) => {
  const query = clean(c.req.query('q') ?? '').slice(0, 200)
  const terms = termsOf(query)
  if (terms.length === 0) return privateJson(c, { items: [] })

  const owner = c.get('user').sub
  const like = terms.map(() => `m.content LIKE ? ESCAPE '\\'`)
  const rows = await c
    .get('db')
    .prepare(
      `SELECT m.id, m.conversation_id, m.role, m.content, m.kind, m.meta, m.created_at, c.title, c.archived
       FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.owner_sub = m.owner_sub
       WHERE m.owner_sub = ? AND m.content <> '' AND ${like.join(' AND ')}
       -- Notices last: they also match on words the person never sees.
       ORDER BY m.kind <> '', m.created_at DESC, m.rowid DESC LIMIT ?`,
    )
    .bind(owner, ...terms.map((term) => `%${escapeLike(term)}%`), CANDIDATES)
    .all<Row>()

  // A title hit should find the chat even when its newest message does not
  // repeat the words. Show the latest message as the snippet; dedupe below.
  const titleMatches = await c
    .get('db')
    .prepare(
      `SELECT m.id, m.conversation_id, m.role, m.content, m.kind, m.meta, m.created_at, c.title, c.archived
       FROM conversations c
       JOIN messages m ON m.id = (
         SELECT m2.id FROM messages m2
         WHERE m2.owner_sub = c.owner_sub AND m2.conversation_id = c.id AND m2.content <> ''
         ORDER BY m2.created_at DESC, m2.rowid DESC LIMIT 1
       )
       WHERE c.owner_sub = ? AND ${terms.map(() => `c.title LIKE ? ESCAPE '\\'`).join(' AND ')}
       ORDER BY c.updated_at DESC LIMIT 10`,
    )
    .bind(owner, ...terms.map((term) => `%${escapeLike(term)}%`))
    .all<Row>()

  const candidates = new Map<string, Row>()
  for (const row of (rows.results ?? []).map(readable)) {
    const text = row.content.toLocaleLowerCase()
    if (terms.every((term) => text.includes(term))) candidates.set(row.id, row)
  }
  const matchedChats = new Set([...candidates.values()].map((row) => row.conversation_id))
  for (const row of (titleMatches.results ?? []).map(readable)) {
    if (!matchedChats.has(row.conversation_id)) candidates.set(row.id, row)
  }
  const now = Date.now()
  const scored = [...candidates.values()]
    .map((row) => {
      const body = row.content.toLocaleLowerCase()
      const title = row.title.toLocaleLowerCase()
      let score = 0
      for (const term of terms) {
        let at = 0
        let count = 0
        while ((at = body.indexOf(term, at)) !== -1 && count < 12) {
          count++
          at += term.length
        }
        score += count * 3 + (title.includes(term) ? 8 : 0)
      }
      const ageDays = Math.max(0, (now - Number(row.created_at)) / 86_400_000)
      score += Math.max(0, 2 - ageDays / 60)
      return { row, score }
    })
    .sort((a, b) => b.score - a.score || Number(b.row.created_at) - Number(a.row.created_at))
    .slice(0, 20)

  const items: SearchHit[] = scored.map(({ row, score }) => ({
    conversationId: row.conversation_id,
    title: row.title,
    messageId: row.id,
    role: row.role === 'user' ? 'user' : 'assistant',
    snippet: snippet(row.content, terms),
    createdAt: Number(row.created_at),
    score,
    archived: Boolean(row.archived),
  }))
  return privateJson(c, { items })
})


