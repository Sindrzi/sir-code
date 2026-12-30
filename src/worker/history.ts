// Looking back through the current chat.
//
// Compaction folds older turns into a summary, so their exact words leave the
// prompt. The messages themselves stay in D1, and this tool reads them:
// newest-first browsing, a page of ranked search, one exact message by id, or
// a window around that message. Every message in the answer carries its
// [msg:id], so a later read can ask for it exactly.

import type { ToolOutcome } from './tools'

const MAX_LIMIT = 50
const CANDIDATES = 600
const OUTPUT_CHARS = 24_000
const MESSAGE_CHARS = 4_000

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')
const field = (input: unknown, key: string) => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined)
const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`)
const lower = (value: string) => value.toLocaleLowerCase()
const when = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

const occurrences = (haystack: string, needle: string) => {
  if (!needle) return 0
  let count = 0
  let at = 0
  while ((at = haystack.indexOf(needle, at)) !== -1) {
    count++
    at += needle.length
    if (count > 20) break
  }
  return count
}

const bounds = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

type Terms = { phrase: string; terms: string[] }

/** Quoted parts stay together; the remaining words are the ranked terms. */
const parseTerms = (query: string): Terms => {
  const quoted = [...query.matchAll(/"([^"]{2,160})"/g)].map((match) => lower(match[1].trim()))
  const phrase = quoted[0] ?? ''
  const rest = query.replace(/"[^"]*"/g, ' ')
  const terms = [...new Set(rest.split(/\s+/).map((term) => lower(term.trim())).filter((term) => term.length >= 2))].slice(0, 8)
  return { phrase, terms }
}

type Row = { id: string; role: string; content: string; created_at: number }

const block = (row: Row) => {
  const body = row.content.length > MESSAGE_CHARS ? `${row.content.slice(0, MESSAGE_CHARS).trimEnd()}…` : row.content.trim()
  return `${row.role === 'user' ? 'User' : 'Assistant'} (${when(Number(row.created_at))}) [msg:${row.id}]:\n${body}`
}

function score(row: Row, terms: Terms, mode: 'ranked' | 'quick' | 'exact', match: 'all' | 'any'): number | null {
  const body = lower(row.content)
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
): Promise<ToolOutcome> {
  if (!context) {
    const row = await db
      .prepare(`SELECT id, role, content, created_at FROM messages WHERE owner_sub = ? AND conversation_id = ? AND id = ?`)
      .bind(owner, conversationId, messageId)
      .first<Row>()
    if (!row) return { output: `No message with id ${messageId} is in this chat. Use search_chats or read_history to find its id.` }
    return { output: `Exact message from this chat:\n\n${block(row)}` }
  }

  const target = await db
    .prepare(`SELECT id, created_at, rowid AS rid FROM messages WHERE owner_sub = ? AND conversation_id = ? AND id = ?`)
    .bind(owner, conversationId, messageId)
    .first<{ id: string; created_at: number; rid: number }>()
  if (!target) return { output: `No message with id ${messageId} is in this chat. Use search_chats or read_history to find its id.` }
  const before = (
    await db
      .prepare(
        `SELECT id, role, content, created_at, rowid AS rid FROM messages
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
        `SELECT id, role, content, created_at, rowid AS rid FROM messages
         WHERE owner_sub = ? AND conversation_id = ? AND content <> ''
           AND (created_at > ? OR (created_at = ? AND rowid > ?))
         ORDER BY created_at ASC, rowid ASC LIMIT ?`,
      )
      .bind(owner, conversationId, target.created_at, target.created_at, target.rid, context)
      .all<Row & { rid: number }>()
  ).results ?? []
  const rows = [...before.reverse(), ...after]
  return {
    output: `Message ${messageId} with ${context} message${context === 1 ? '' : 's'} of context on each side:\n\n${rows.map(block).join('\n\n')}`,
  }
}

export async function runHistoryTool(db: D1Database, owner: string, conversationId: string, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (name !== 'read_history') return null

  const messageId = clean(field(input, 'messageId'), 100)
  if (messageId) {
    const askedContext = Number(field(input, 'context'))
    const context = Number.isFinite(askedContext) ? Math.min(10, Math.max(0, Math.trunc(askedContext))) : 0
    return exactMessage(db, owner, conversationId, messageId, context)
  }

  const query = clean(field(input, 'query'), 300)
  const requestedMode = field(input, 'mode')
  const mode: 'ranked' | 'quick' | 'exact' =
    requestedMode === 'quick' || requestedMode === 'exact' ? requestedMode : 'ranked'
  const match = field(input, 'match') === 'any' ? 'any' : 'all'
  const requestedRole = field(input, 'role')
  const role = requestedRole === 'user' || requestedRole === 'assistant' ? requestedRole : ''
  const from = bounds(field(input, 'from'))
  const to = bounds(field(input, 'to'))
  const requestedOrder = field(input, 'order')
  const order: 'ranked' | 'newest' | 'oldest' =
    requestedOrder === 'newest' || requestedOrder === 'oldest' || requestedOrder === 'ranked'
      ? requestedOrder
      : query
        ? 'ranked'
        : 'newest'
  const askedLimit = Number(field(input, 'limit'))
  const limit = Number.isFinite(askedLimit) ? Math.min(MAX_LIMIT, Math.max(1, Math.trunc(askedLimit))) : 20
  const askedOffset = Number(field(input, 'offset'))
  const offset = Number.isFinite(askedOffset) ? Math.max(0, Math.trunc(askedOffset)) : 0
  if (mode === 'exact' && !query) return { error: 'Exact search needs a phrase in query.' }

  const parsed = parseTerms(query)
  const exactNeedle = parsed.phrase || query.replace(/^"|"$/g, '')
  const where = [`owner_sub = ?`, `conversation_id = ?`, `content <> ''`]
  const bindings: unknown[] = [owner, conversationId]
  if (role) {
    where.push('role = ?')
    bindings.push(role)
  }
  if (from !== undefined) {
    where.push('created_at >= ?')
    bindings.push(from)
  }
  if (to !== undefined) {
    where.push('created_at <= ?')
    bindings.push(to)
  }
  const candidates = [...new Set([...parsed.terms, ...(parsed.phrase ? [parsed.phrase] : [])])]
  if (mode === 'quick') {
    where.push(`content LIKE ? ESCAPE '\\'`)
    bindings.push(`%${escapeLike(query)}%`)
  } else if (mode === 'exact') {
    where.push(`content LIKE ? ESCAPE '\\'`)
    bindings.push(`%${escapeLike(exactNeedle)}%`)
  } else if (candidates.length) {
    where.push(`(${candidates.map(() => `content LIKE ? ESCAPE '\\'`).join(' OR ')})`)
    for (const term of candidates) bindings.push(`%${escapeLike(term)}%`)
  }

  const rows = await db
    .prepare(
      `SELECT id, role, content, created_at FROM messages
       WHERE ${where.join(' AND ')}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .bind(...bindings, CANDIDATES)
    .all<Row>()
  const scored: Array<{ row: Row; score: number }> = []
  for (const row of rows.results ?? []) {
    const value = query ? score(row, parsed, mode, match) : 1
    if (value === null) continue
    scored.push({ row, score: value })
  }
  if (order === 'ranked') scored.sort((a, b) => b.score - a.score || Number(b.row.created_at) - Number(a.row.created_at))
  else if (order === 'oldest') scored.sort((a, b) => Number(a.row.created_at) - Number(b.row.created_at))
  else scored.sort((a, b) => Number(b.row.created_at) - Number(a.row.created_at))

  if (!scored.length) {
    return {
      output: query
        ? `No message in this chat matched ${mode === 'exact' ? 'the exact phrase' : 'the query'} “${query}”. Try mode "quick", match "any", or a shorter phrase.`
        : 'There are no earlier messages in this chat.',
    }
  }
  const page = scored.slice(offset, offset + limit)
  if (!page.length) {
    return { output: `Only ${scored.length} matching message${scored.length === 1 ? '' : 's'} were found; offset ${offset} is past the end.` }
  }
  const blocks: string[] = []
  let size = 0
  for (const item of page) {
    const next = block(item.row)
    if (blocks.length && size + next.length > OUTPUT_CHARS) break
    blocks.push(next)
    size += next.length
  }
  const shown = offset + blocks.length
  const left = scored.length - shown
  const orderLabel = order === 'ranked' ? 'best match first' : order === 'newest' ? 'newest first' : 'oldest first'
  const scanning = (rows.results?.length ?? 0) >= CANDIDATES ? ` Scanned the newest ${CANDIDATES} matching messages; narrow the query for older material.` : ''
  const header = query
    ? `${scored.length} message${scored.length === 1 ? '' : 's'} in this chat matched “${query}” (${mode}${mode === 'ranked' ? `, ${match} terms` : ''}). Showing ${offset + 1}–${shown}, ${orderLabel}.${scanning}`
    : `${scored.length} message${scored.length === 1 ? '' : 's'} in this chat. Showing ${offset + 1}–${shown}, ${orderLabel}.${scanning}`
  const footer = left > 0 ? `\n\n${left} more: call read_history again with offset ${shown}.` : ''
  return { output: `${header}\n\n${blocks.join('\n\n')}${footer}` }
}
