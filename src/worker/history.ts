// Looking back through the current chat.
//
// Compaction folds older turns into a summary, so their exact words leave the
// prompt. The messages themselves stay in D1, and this tool reads them:
// newest-first browsing, a page of ranked search, one exact message by id, or
// a window around that message. Every message in the answer carries its
// [msg:id], so a later read can ask for it exactly.

import { fold } from '../shared/fold'
import { authorAsked, authorOf, authorSql, clean, clipped, field, line, occurrences, parseTerms, part, period, when, whole, zoneNow, type Terms } from './historyQuery'
import { holds } from './textMatch'
import type { ToolOutcome } from './tools'

const MAX_LIMIT = 50
const MAX_LISTED = 200
const CANDIDATES = 600
const OUTPUT_CHARS = 24_000
/** A message of a person fits whole. */
const MESSAGE_CHARS = 8_000
const LINE_CHARS = 200

type Row = { id: string; role: string; kind: string; content: string; created_at: number }

const head = (row: Row, zone: string) => `${authorOf(row)} (${when(Number(row.created_at), zone)}) [msg:${row.id}]`
const block = (row: Row, zone: string) => `${head(row, zone)}:\n${clipped(row.content, MESSAGE_CHARS)}`
const listed = (row: Row, zone: string) => `- ${head(row, zone)} ${line(row.content, LINE_CHARS)}`

function score(row: Row, terms: Terms, mode: 'ranked' | 'quick' | 'exact', match: 'all' | 'any'): number | null {
  const body = fold(row.content)
  if (mode !== 'quick' && terms.terms.length) {
    const present = terms.terms.filter((term) => body.includes(term)).length
    if (match === 'all' ? present !== terms.terms.length : present === 0) return null
  }
  // A quoted phrase is a requirement in ranked and exact searches.
  if (mode !== 'quick' && terms.phrase && !body.includes(terms.phrase)) return null
  let value = 1
  if (terms.phrase) value += (body.includes(terms.phrase) ? 30 : 0) + occurrences(body, terms.phrase) * 4
  for (const term of terms.terms) value += Math.min(occurrences(body, term), 8) * 3
  const ageDays = Math.max(0, (Date.now() - Number(row.created_at)) / 86_400_000)
  return value + Math.max(0, 2 - ageDays / 60)
}

async function exactMessage(
  db: D1Database,
  owner: string,
  conversationId: string,
  messageId: string,
  context: number,
  offset: number,
  zone: string,
): Promise<ToolOutcome> {
  if (!context) {
    const row = await db
      .prepare(`SELECT id, role, kind, content, created_at FROM messages WHERE owner_sub = ? AND conversation_id = ? AND id = ?`)
      .bind(owner, conversationId, messageId)
      .first<Row>()
    if (!row) return { output: `No message with id ${messageId} is in this chat. Use search_chats or read_history to find its id.` }
    return { output: `Exact message from this chat:\n\n${head(row, zone)}:\n${part(row.content, offset, OUTPUT_CHARS)}` }
  }

  const target = await db
    .prepare(`SELECT id, created_at, rowid AS rid FROM messages WHERE owner_sub = ? AND conversation_id = ? AND id = ?`)
    .bind(owner, conversationId, messageId)
    .first<{ id: string; created_at: number; rid: number }>()
  if (!target) return { output: `No message with id ${messageId} is in this chat. Use search_chats or read_history to find its id.` }
  const before = (
    await db
      .prepare(
        `SELECT id, role, kind, content, created_at, rowid AS rid FROM messages
         WHERE owner_sub = ? AND conversation_id = ? AND content <> ''
           AND (created_at < ? OR (created_at = ? AND rowid <= ?))
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .bind(owner, conversationId, target.created_at, target.created_at, target.rid, context + 1)
      .all<Row & { rid: number }>()
  ).results ?? []
  const after = (
    await db
      .prepare(
        `SELECT id, role, kind, content, created_at, rowid AS rid FROM messages
         WHERE owner_sub = ? AND conversation_id = ? AND content <> ''
           AND (created_at > ? OR (created_at = ? AND rowid > ?))
         ORDER BY created_at ASC, rowid ASC LIMIT ?`,
      )
      .bind(owner, conversationId, target.created_at, target.created_at, target.rid, context)
      .all<Row & { rid: number }>()
  ).results ?? []
  const rows = [...before.reverse(), ...after]
  return {
    output: `Message ${messageId} with ${context} message${context === 1 ? '' : 's'} of context on each side:\n\n${rows.map((row) => block(row, zone)).join('\n\n')}`,
  }
}

export async function runHistoryTool(db: D1Database, owner: string, conversationId: string, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (name !== 'read_history') return null
  const zone = zoneNow()
  const offset = whole(field(input, 'offset'), 0, Number.MAX_SAFE_INTEGER, 0)

  const messageId = clean(field(input, 'messageId'), 100)
  if (messageId) {
    return exactMessage(db, owner, conversationId, messageId, whole(field(input, 'context'), 0, 10, 0), offset, zone)
  }

  const query = clean(field(input, 'query'), 300)
  const requestedMode = field(input, 'mode')
  const mode: 'ranked' | 'quick' | 'exact' =
    requestedMode === 'quick' || requestedMode === 'exact' ? requestedMode : 'ranked'
  const match = field(input, 'match') === 'any' ? 'any' : 'all'
  const author = authorAsked(field(input, 'role'))
  const within = period(input, zone)
  if ('error' in within) return within
  const { from, to } = within
  const requestedOrder = field(input, 'order')
  const order: 'ranked' | 'newest' | 'oldest' =
    requestedOrder === 'newest' || requestedOrder === 'oldest' || requestedOrder === 'ranked'
      ? requestedOrder
      : query
        ? 'ranked'
        : 'newest'
  const list = field(input, 'view') === 'list'
  const limit = whole(field(input, 'limit'), 1, list ? MAX_LISTED : MAX_LIMIT, list ? 100 : 20)
  if (mode === 'exact' && !query) return { error: 'Exact search needs a phrase in query.' }

  const parsed = parseTerms(query)
  const exactNeedle = parsed.phrase || query.replace(/^"|"$/g, '')
  const where = [`owner_sub = ?`, `conversation_id = ?`, `content <> ''`]
  const bindings: unknown[] = [owner, conversationId]
  if (author) where.push(authorSql(author))
  if (from !== undefined) {
    where.push('created_at >= ?')
    bindings.push(from)
  }
  if (to !== undefined) {
    where.push('created_at <= ?')
    bindings.push(to)
  }
  const candidates = [...new Set([...parsed.terms, ...(parsed.phrase ? [parsed.phrase] : [])])]
  const wanted = (needle: string) => {
    const match = holds('content', needle)
    bindings.push(...match.values)
    return match.sql
  }
  if (mode === 'quick') where.push(wanted(query))
  else if (mode === 'exact') where.push(wanted(exactNeedle))
  else if (candidates.length) where.push(`(${candidates.map(wanted).join(match === 'all' ? ' AND ' : ' OR ')})`)

  // Without a query every message counts, so the database counts and turns the pages.
  const paged = !query
  const direction = order === 'oldest' ? 'ASC' : 'DESC'
  const rows =
    (
      await db
        .prepare(
          `SELECT id, role, kind, content, created_at FROM messages
           WHERE ${where.join(' AND ')}
           ORDER BY created_at ${direction}, rowid ${direction} LIMIT ? OFFSET ?`,
        )
        .bind(...bindings, paged ? limit : CANDIDATES, paged ? offset : 0)
        .all<Row>()
    ).results ?? []
  const scored: Array<{ row: Row; score: number }> = []
  for (const row of rows) {
    const value = query ? score(row, parsed, mode, match) : 1
    if (value === null) continue
    scored.push({ row, score: value })
  }
  if (order === 'ranked') scored.sort((a, b) => b.score - a.score || Number(b.row.created_at) - Number(a.row.created_at))
  const total = paged
    ? Number((await db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE ${where.join(' AND ')}`).bind(...bindings).first<{ n: number }>())?.n ?? 0)
    : scored.length

  if (!total) {
    return {
      output: query
        ? `No message in this chat matched ${mode === 'exact' ? 'the exact phrase' : 'the query'} “${query}”. Try mode "quick", match "any", or a shorter phrase.`
        : author || from !== undefined || to !== undefined ? 'No message in this chat fits that role and time.' : 'There are no earlier messages in this chat.',
    }
  }
  const page = paged ? scored : scored.slice(offset, offset + limit)
  if (!page.length) {
    return { output: `Only ${total} matching message${total === 1 ? '' : 's'} were found; offset ${offset} is past the end.` }
  }
  const blocks: string[] = []
  let size = 0
  for (const item of page) {
    const next = list ? listed(item.row, zone) : block(item.row, zone)
    if (blocks.length && size + next.length > OUTPUT_CHARS) break
    blocks.push(next)
    size += next.length
  }
  const shown = offset + blocks.length
  const left = total - shown
  const orderLabel = order === 'ranked' ? 'best match first' : order === 'newest' ? 'newest first' : 'oldest first'
  const scanning = !paged && rows.length >= CANDIDATES ? ` Scanned the ${order === 'oldest' ? 'oldest' : 'newest'} ${CANDIDATES} matching messages; narrow the query or the dates for the rest.` : ''
  const header = query
    ? `${total} message${total === 1 ? '' : 's'} in this chat matched “${query}” (${mode}${mode === 'ranked' ? `, ${match} terms` : ''}). Showing ${offset + 1}–${shown}, ${orderLabel}.${scanning}`
    : `${total} message${total === 1 ? '' : 's'} in this chat. Showing ${offset + 1}–${shown}, ${orderLabel}. Times are ${zone}.${scanning}`
  const footer = left > 0 ? `\n\n${left} more: call read_history again with offset ${shown}.` : ''
  return { output: `${header}\n\n${blocks.join(list ? '\n' : '\n\n')}${footer}` }
}
