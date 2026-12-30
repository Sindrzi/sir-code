// Searching the person's whole chat history, not just the current chat.
//
// search_chats is for finding material across conversations: a quick literal
// scan, an exact phrase, or ranked results that weigh the query terms, title
// matches and recency. It returns small snippets with stable citation ids.
// read_chat is the follow-up: exact messages by id, a window around one
// message, or a page of one chat, so the model can quote without guessing.
//
// Everything is owner-scoped in SQL, and the result format is deliberately
// compact: chat and message ids are citations the model can pass back.

import type { ToolOutcome } from './tools'

const MAX_LIMIT = 30
const CANDIDATES = 800
const OUTPUT_CHARS = 24_000
const READ_OUTPUT_CHARS = 30_000
const READ_MESSAGE_CHARS = 6_000
const SNIPPET_BEFORE = 140
const SNIPPET_AFTER = 220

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

const snippet = (content: string, terms: Terms): string => {
  const body = content.replace(/\s+/g, ' ').trim()
  const haystack = lower(body)
  const needles = [terms.phrase, ...terms.terms].filter(Boolean)
  let at = -1
  for (const needle of needles) {
    const found = haystack.indexOf(needle)
    if (found !== -1 && (at === -1 || found < at)) at = found
  }
  if (at === -1) return body.length > SNIPPET_BEFORE + SNIPPET_AFTER ? `${body.slice(0, SNIPPET_BEFORE + SNIPPET_AFTER)}…` : body
  const start = Math.max(0, at - SNIPPET_BEFORE)
  const end = Math.min(body.length, at + needles[0].length + SNIPPET_AFTER)
  return `${start > 0 ? '…' : ''}${body.slice(start, end)}${end < body.length ? '…' : ''}`
}

type MessageRow = {
  id: string
  conversation_id: string
  role: string
  content: string
  created_at: number
  title: string
  model: string
}

type Match = { row: MessageRow; score: number; snippet: string }

async function searchChats(db: D1Database, owner: string, _currentConversationId: string, input: unknown): Promise<ToolOutcome> {
  const query = clean(field(input, 'query'), 300)
  const requestedMode = field(input, 'mode')
  const mode: 'quick' | 'exact' | 'ranked' = requestedMode === 'quick' || requestedMode === 'exact' ? requestedMode : 'ranked'
  const match = field(input, 'match') === 'any' ? 'any' : 'all'
  const requestedRole = field(input, 'role')
  const role = requestedRole === 'user' || requestedRole === 'assistant' ? requestedRole : ''
  const conversationId = clean(field(input, 'conversationId'), 100)
  const from = bounds(field(input, 'from'))
  const to = bounds(field(input, 'to'))
  const askedLimit = Number(field(input, 'limit'))
  const limit = Number.isFinite(askedLimit) ? Math.min(MAX_LIMIT, Math.max(1, Math.trunc(askedLimit))) : 12
  const askedOffset = Number(field(input, 'offset'))
  const offset = Number.isFinite(askedOffset) ? Math.max(0, Math.trunc(askedOffset)) : 0
  if (mode === 'exact' && !query) return { error: 'Exact search needs a phrase in query.' }

  const parsed = parseTerms(query)
  const exactNeedle = parsed.phrase || query.replace(/^"|"$/g, '')
  const where = [`m.owner_sub = ?`, `m.content <> ''`]
  const bindings: unknown[] = [owner]
  if (conversationId) {
    where.push('m.conversation_id = ?')
    bindings.push(conversationId)
  }
  if (role) {
    where.push('m.role = ?')
    bindings.push(role)
  }
  if (from !== undefined) {
    where.push('m.created_at >= ?')
    bindings.push(from)
  }
  if (to !== undefined) {
    where.push('m.created_at <= ?')
    bindings.push(to)
  }
  const candidateTerms = [...new Set([...parsed.terms, ...(parsed.phrase ? [parsed.phrase] : [])])]
  if (mode === 'quick') {
    where.push(`m.content LIKE ? ESCAPE '\\'`)
    bindings.push(`%${escapeLike(query)}%`)
  } else if (mode === 'exact') {
    where.push(`m.content LIKE ? ESCAPE '\\'`)
    bindings.push(`%${escapeLike(exactNeedle)}%`)
  } else if (candidateTerms.length) {
    where.push(`(${candidateTerms.map(() => `m.content LIKE ? ESCAPE '\\'`).join(' OR ')})`)
    for (const term of candidateTerms) bindings.push(`%${escapeLike(term)}%`)
  }
  // An empty ranked query means "show recent messages": useful for a broad
  // scan before asking a narrower question.
  const rows = await db
    .prepare(
      `SELECT m.id, m.conversation_id, m.role, m.content, m.created_at,
              c.title, c.model
       FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.owner_sub = m.owner_sub
       WHERE ${where.join(' AND ')}
       ORDER BY m.created_at DESC, m.rowid DESC
       LIMIT ?`,
    )
    .bind(...bindings, CANDIDATES)
    .all<MessageRow>()
  const candidates = rows.results ?? []
  const found: Match[] = []
  const now = Date.now()
  for (const row of candidates) {
    const body = lower(row.content)
    const title = lower(row.title)
    if (mode !== 'quick' && mode !== 'exact' && parsed.terms.length) {
      const present = parsed.terms.filter((term) => body.includes(term)).length
      if (match === 'all' ? present !== parsed.terms.length : present === 0) continue
    }
    // A quoted phrase is a requirement, in ranked and exact searches alike.
    if (mode !== 'quick' && parsed.phrase && !body.includes(parsed.phrase)) continue
    if (mode === 'exact' && !body.includes(lower(exactNeedle))) continue
    let score = 1
    if (parsed.phrase) score += (body.includes(parsed.phrase) ? 30 : 0) + occurrences(body, parsed.phrase) * 4
    for (const term of parsed.terms) {
      score += Math.min(occurrences(body, term), 8) * 3
      if (title.includes(term)) score += 6
    }
    // A little recency, enough to break ties without hiding older facts.
    const ageDays = Math.max(0, (now - Number(row.created_at)) / 86_400_000)
    score += Math.max(0, 2 - ageDays / 60)
    found.push({ row, score, snippet: snippet(row.content, parsed) })
  }
  found.sort((a, b) => b.score - a.score || Number(b.row.created_at) - Number(a.row.created_at))

  if (!found.length) {
    return {
      output: query
        ? `No messages matched ${mode === 'exact' ? 'the exact phrase' : 'the query'} “${query}”${conversationId ? ' in that chat' : ' in any chat'}. Try a shorter query, mode "quick", or match "any".`
        : 'There are no messages to show in the chat history.',
    }
  }
  const chats = new Set(found.map((item) => item.row.conversation_id))
  const page = found.slice(offset, offset + limit)
  if (!page.length) {
    return { output: `Only ${found.length} matching message${found.length === 1 ? '' : 's'} were found; offset ${offset} is past the end.` }
  }
  const blocks: string[] = []
  let size = 0
  for (const [index, item] of page.entries()) {
    const row = item.row
    const block = [
      `${offset + index + 1}. “${row.title}” — ${row.role === 'user' ? 'User' : 'Assistant'}, ${when(Number(row.created_at))} — score ${Math.round(item.score)}`,
      `[chat:${row.conversation_id} msg:${row.id}]`,
      item.snippet,
    ].join('\n')
    if (blocks.length && size + block.length > OUTPUT_CHARS) break
    blocks.push(block)
    size += block.length
  }
  const shown = offset + blocks.length
  const left = found.length - shown
  const scanning = candidates.length >= CANDIDATES ? ` Searched the newest ${CANDIDATES} matching messages; narrow the query if the history is large.` : ''
  const header = query
    ? `${found.length} message${found.length === 1 ? '' : 's'} in ${chats.size} chat${chats.size === 1 ? '' : 's'} matched “${query}” (${mode}${mode === 'ranked' ? `, ${match} terms` : ''}). Showing ${offset + 1}–${shown} by relevance.${scanning}`
    : `Newest messages across ${chats.size} chat${chats.size === 1 ? '' : 's'}. Showing ${offset + 1}–${shown}.${scanning}`
  const footer = left > 0 ? `\n\n${left} more match${left === 1 ? '' : 'es'} found: call search_chats with offset ${shown}.` : ''
  return {
    output: `${header}\n\n${blocks.join('\n\n')}${footer}\n\nUse read_chat with a message id, or with around, to read its full text and surrounding messages.`,
  }
}

async function readChat(db: D1Database, owner: string, currentConversationId: string, input: unknown): Promise<ToolOutcome> {
  const conversationId = clean(field(input, 'id') ?? field(input, 'conversationId'), 100) || currentConversationId
  if (!conversationId) return { error: 'Give the chat id, from search_chats or list_chats.' }
  const chat = await db
    .prepare(`SELECT id, title, model FROM conversations WHERE owner_sub = ? AND id = ?`)
    .bind(owner, conversationId)
    .first<{ id: string; title: string; model: string }>()
  if (!chat) return { error: 'That chat does not exist in this account.' }

  const messageIds = Array.isArray(field(input, 'messageIds'))
    ? [...new Set((field(input, 'messageIds') as unknown[]).map((value) => clean(value, 100)).filter(Boolean))].slice(0, 10)
    : []
  const around = clean(field(input, 'around'), 100)
  const query = clean(field(input, 'query'), 300)
  const askedLimit = Number(field(input, 'limit'))
  const limit = Number.isFinite(askedLimit) ? Math.min(40, Math.max(1, Math.trunc(askedLimit))) : 20
  const askedOffset = Number(field(input, 'offset'))
  const offset = Number.isFinite(askedOffset) ? Math.max(0, Math.trunc(askedOffset)) : 0
  const askedBefore = Number(field(input, 'before'))
  const before = Number.isFinite(askedBefore) ? Math.min(20, Math.max(1, Math.trunc(askedBefore))) : 4
  const askedAfter = Number(field(input, 'after'))
  const after = Number.isFinite(askedAfter) ? Math.min(20, Math.max(1, Math.trunc(askedAfter))) : 4

  const columns = `id, role, content, created_at, model`
  let rows: Array<Record<string, unknown>> = []
  let label = ''
  let order = 'oldest first'

  if (messageIds.length) {
    const marks = messageIds.map(() => '?').join(', ')
    rows = (
      await db
        .prepare(`SELECT ${columns} FROM messages WHERE owner_sub = ? AND conversation_id = ? AND id IN (${marks}) ORDER BY created_at ASC, rowid ASC`)
        .bind(owner, conversationId, ...messageIds)
        .all<Record<string, unknown>>()
    ).results ?? []
    const missing = messageIds.filter((id) => !rows.some((row) => row.id === id))
    label = `Exact message${messageIds.length === 1 ? '' : 's'} from “${chat.title}”${missing.length ? ` (${missing.length} id${missing.length === 1 ? '' : 's'} not found)` : ''}.`
  } else if (around) {
    const target = await db
      .prepare(`SELECT id, created_at, rowid AS rid FROM messages WHERE owner_sub = ? AND conversation_id = ? AND id = ?`)
      .bind(owner, conversationId, around)
      .first<{ id: string; created_at: number; rid: number }>()
    if (!target) return { error: `Message ${around} is not in “${chat.title}”.` }
    const beforeRows = (
      await db
        .prepare(
          `SELECT ${columns}, rowid AS rid FROM messages
           WHERE owner_sub = ? AND conversation_id = ? AND content <> ''
             AND (created_at < ? OR (created_at = ? AND rowid <= ?))
           ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        )
        .bind(owner, conversationId, target.created_at, target.created_at, target.rid, before + 1)
        .all<Record<string, unknown>>()
    ).results ?? []
    const afterRows = (
      await db
        .prepare(
          `SELECT ${columns}, rowid AS rid FROM messages
           WHERE owner_sub = ? AND conversation_id = ? AND content <> ''
             AND (created_at > ? OR (created_at = ? AND rowid > ?))
           ORDER BY created_at ASC, rowid ASC LIMIT ?`,
        )
        .bind(owner, conversationId, target.created_at, target.created_at, target.rid, after)
        .all<Record<string, unknown>>()
    ).results ?? []
    rows = [...beforeRows.reverse(), ...afterRows]
    label = `Context around message ${around} in “${chat.title}”.`
  } else {
    const filter = query ? ` AND content LIKE ? ESCAPE '\\'` : ''
    const bindings: unknown[] = query ? [owner, conversationId, `%${escapeLike(query)}%`] : [owner, conversationId]
    rows = (
      await db
        .prepare(
          `SELECT ${columns} FROM messages
           WHERE owner_sub = ? AND conversation_id = ? AND content <> ''${filter}
           ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
        )
        .bind(...bindings, limit, offset)
        .all<Record<string, unknown>>()
    ).results ?? []
    label = query ? `Messages in “${chat.title}” containing “${query}”.` : `Newest messages in “${chat.title}”.`
    order = 'newest first'
  }

  if (!rows.length) return { output: `No messages matched in “${chat.title}” (${conversationId}).` }
  const blocks: string[] = []
  let size = 0
  for (const row of rows) {
    const content = String(row.content ?? '')
    const body = content.length > READ_MESSAGE_CHARS ? `${content.slice(0, READ_MESSAGE_CHARS).trimEnd()}…` : content.trim()
    const block = `${String(row.role) === 'user' ? 'User' : 'Assistant'} (${when(Number(row.created_at))}) [msg:${String(row.id)}]:\n${body}`
    if (blocks.length && size + block.length > READ_OUTPUT_CHARS) break
    blocks.push(block)
    size += block.length
  }
  const header = `${label} ${blocks.length} shown, ${order}. Chat: “${chat.title}” [chat:${conversationId}].`
  return { output: `${header}\n\n${blocks.join('\n\n')}` }
}

/**
 * Runs a history-search tool. Returns null for any other name so the route can
 * fall through to the prompt queue, memory or desktop tools.
 */
export async function runChatSearchTool(db: D1Database, owner: string, currentConversationId: string, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (name === 'search_chats') {
    try {
      return await searchChats(db, owner, currentConversationId, input)
    } catch (error) {
      return { error: error instanceof Error ? `Could not search chats: ${error.message}` : 'Could not search chats.' }
    }
  }
  if (name === 'read_chat') {
    try {
      return await readChat(db, owner, currentConversationId, input)
    } catch (error) {
      return { error: error instanceof Error ? `Could not read that chat: ${error.message}` : 'Could not read that chat.' }
    }
  }
  return null
}
