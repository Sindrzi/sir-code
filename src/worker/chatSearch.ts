// Searching the person's whole chat history, not just the current chat.
//
// search_chats is for finding material across conversations: a quick literal
// scan, an exact phrase, or ranked results that weigh the query terms, title
// matches and recency. It returns small snippets with stable citation ids.
// read_chat is the follow-up: exact messages by id, a window around one
// message, or a page of one chat, so the model can quote without guessing.
// What was done, not said, is in the tool calls of the replies: search_chats
// finds those with in "work", and read_chat shows them with work.
//
// Everything is owner-scoped in SQL, and the result format is deliberately
// compact: chat and message ids are citations the model can pass back.

import { fold } from '../shared/fold'
import type { ActivityStep, ToolCall } from '../shared/types'
import { authorAsked, authorOf, authorSql, clean, field, line, occurrences, parseTerms, part, period, when, whole, zoneNow, type Terms } from './historyQuery'
import { holds } from './textMatch'
import type { ToolOutcome } from './tools'

const MAX_LIMIT = 30
const MAX_LISTED = 200
const CANDIDATES = 800
/** The work of a reply can be megabytes, and it is read whole. */
const WORK_CANDIDATES = 60
const OUTPUT_CHARS = 24_000
const READ_OUTPUT_CHARS = 30_000
const READ_MESSAGE_CHARS = 8_000
const LINE_CHARS = 200
const SNIPPET_BEFORE = 140
const SNIPPET_AFTER = 220

const lower = fold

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
  kind: string
  content: string
  created_at: number
  title: string
  model: string
}

type Match = { row: MessageRow; score: number; snippet: string }

/** The project somebody means, by its id or its name. */
async function projectNamed(db: D1Database, owner: string, asked: string): Promise<{ id: string; name: string } | string> {
  const all = (await db.prepare(`SELECT id, name FROM projects WHERE owner_sub = ?`).bind(owner).all<{ id: string; name: string }>()).results ?? []
  const name = fold(asked)
  const found = all.find((project) => project.id === asked) ?? all.find((project) => fold(project.name) === name)
  if (found) return found
  const near = all.filter((project) => fold(project.name).includes(name))
  if (near.length === 1) return near[0]
  const names = (near.length ? near : all).slice(0, 20).map((project) => `“${project.name}”`)
  return `${near.length ? 'Several projects match' : 'There is no project'} “${asked}”${names.length ? `. ${near.length ? 'They are' : 'The projects are'}: ${names.join(', ')}` : ''}.`
}

const text = (value: unknown): string => {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

const callsOf = (steps: unknown): ToolCall[] => {
  try {
    const parsed = JSON.parse(String(steps || '[]')) as ActivityStep[]
    return Array.isArray(parsed) ? parsed.flatMap((step) => (step?.kind === 'tool' && step.tool ? [step.tool] : [])) : []
  } catch {
    return []
  }
}

/** A word as it stands in JSON, where a backslash or a quote has another backslash before it. */
const inJson = (needle: string) => JSON.stringify(needle).slice(1, -1)

/** Finds the tool calls whose name, input or result hold the words: the file, the command, the error. */
async function searchWork(db: D1Database, input: { where: string[]; bindings: unknown[]; needles: string[]; any: boolean; terms: Terms; query: string; limit: number; offset: number; zone: string }): Promise<ToolOutcome> {
  const { needles, any, zone } = input
  if (!needles.length) return { error: 'Searching the work needs a query: a file name, a command, or words of a result.' }
  const wanted = needles.map((needle) => {
    const match = holds('a.steps', inJson(needle))
    input.bindings.push(...match.values)
    return match.sql
  })
  const rows =
    (
      await db
        .prepare(
          `SELECT m.id, m.conversation_id, m.created_at, c.title, a.steps
           FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.owner_sub = m.owner_sub
           JOIN message_activity a ON a.message_id = m.id AND a.owner_sub = m.owner_sub
           WHERE ${[...input.where, `(${wanted.join(any ? ' OR ' : ' AND ')})`].join(' AND ')}
           ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
        )
        .bind(...input.bindings, WORK_CANDIDATES)
        .all<{ id: string; conversation_id: string; created_at: number; title: string; steps: string }>()
    ).results ?? []
  const found: string[] = []
  for (const row of rows) {
    for (const call of callsOf(row.steps).reverse()) {
      const asked = text(call.input)
      const result = text(call.error || call.output)
      const body = lower(`${call.name}\n${asked}\n${result}`)
      const has = (needle: string) => body.includes(needle) || body.includes(inJson(needle))
      if (!(any ? needles.some(has) : needles.every(has))) continue
      found.push(
        [
          `${call.name} (${call.status}) in “${row.title}”, ${when(Number(row.created_at), zone)}`,
          `[chat:${row.conversation_id} msg:${row.id}]`,
          asked && `Input: ${snippet(asked, { phrase: inJson(input.terms.phrase), terms: input.terms.terms.map(inJson) })}`,
          result && `${call.error ? 'Error' : 'Result'}: ${snippet(result, input.terms)}`,
        ]
          .filter(Boolean)
          .join('\n'),
      )
    }
  }
  if (!found.length) return { output: `No tool call matched “${input.query}”. Try a shorter query or match "any".` }
  const page: string[] = []
  let size = 0
  for (const item of found.slice(input.offset, input.offset + input.limit)) {
    if (page.length && size + item.length > OUTPUT_CHARS) break
    page.push(`${input.offset + page.length + 1}. ${item}`)
    size += item.length
  }
  if (!page.length) return { output: `Only ${found.length} matching tool calls were found; offset ${input.offset} is past the end.` }
  const shown = input.offset + page.length
  const scanned = rows.length >= WORK_CANDIDATES ? ` Only the newest ${WORK_CANDIDATES} replies that match were read; narrow the dates for older ones.` : ''
  return {
    output: `${found.length} tool call${found.length === 1 ? '' : 's'} matched “${input.query}”. Showing ${input.offset + 1}–${shown}, newest first. Times are ${zone}.${scanned}\n\n${page.join('\n\n')}${found.length > shown ? `\n\n${found.length - shown} more: call search_chats with offset ${shown}.` : ''}\n\nUse read_chat with messageIds and work true for all of a reply's calls.`,
  }
}

async function searchChats(db: D1Database, owner: string, currentConversationId: string, input: unknown, zone: string): Promise<ToolOutcome> {
  const query = clean(field(input, 'query'), 300)
  const requestedMode = field(input, 'mode')
  const mode: 'quick' | 'exact' | 'ranked' = requestedMode === 'quick' || requestedMode === 'exact' ? requestedMode : 'ranked'
  const match = field(input, 'match') === 'any' ? 'any' : 'all'
  const author = authorAsked(field(input, 'role'))
  const askedChat = clean(field(input, 'conversationId'), 100)
  const conversationId = askedChat === 'this' ? currentConversationId : askedChat
  const within = period(input, zone)
  if ('error' in within) return within
  const { from, to } = within
  const work = field(input, 'in') === 'work'
  const list = !work && field(input, 'view') === 'list'
  const askedOrder = field(input, 'order')
  const order: 'ranked' | 'newest' | 'oldest' = askedOrder === 'newest' || askedOrder === 'oldest' ? askedOrder : query ? 'ranked' : 'newest'
  const limit = whole(field(input, 'limit'), 1, list ? MAX_LISTED : MAX_LIMIT, list ? 100 : 12)
  const offset = whole(field(input, 'offset'), 0, Number.MAX_SAFE_INTEGER, 0)
  const askedProject = clean(field(input, 'project'), 200)
  const project = askedProject ? await projectNamed(db, owner, askedProject) : null
  if (typeof project === 'string') return { error: project }
  if (mode === 'exact' && !query) return { error: 'Exact search needs a phrase in query.' }

  const parsed = parseTerms(query)
  const exactNeedle = parsed.phrase || query.replace(/^"|"$/g, '')
  const where = [`m.owner_sub = ?`, ...(work ? [] : [`m.content <> ''`])]
  const bindings: unknown[] = [owner]
  if (conversationId) {
    where.push('m.conversation_id = ?')
    bindings.push(conversationId)
  }
  if (project) {
    where.push('c.project_id = ?')
    bindings.push(project.id)
  }
  if (author && !work) where.push(authorSql(author, 'm.'))
  if (from !== undefined) {
    where.push('m.created_at >= ?')
    bindings.push(from)
  }
  if (to !== undefined) {
    where.push('m.created_at <= ?')
    bindings.push(to)
  }
  const candidateTerms = [...new Set([...parsed.terms, ...(parsed.phrase ? [parsed.phrase] : [])])]
  if (work) {
    const needles = mode === 'quick' ? [lower(query)] : mode === 'exact' ? [lower(exactNeedle)] : candidateTerms
    return searchWork(db, { where, bindings, needles: needles.filter(Boolean), any: match === 'any', terms: mode === 'ranked' ? parsed : { phrase: needles[0] ?? '', terms: [] }, query, limit, offset, zone })
  }
  const wanted = (needle: string) => {
    const match = holds('m.content', needle)
    bindings.push(...match.values)
    return match.sql
  }
  if (mode === 'quick') where.push(wanted(query))
  else if (mode === 'exact') where.push(wanted(exactNeedle))
  else if (candidateTerms.length) where.push(`(${candidateTerms.map(wanted).join(match === 'all' ? ' AND ' : ' OR ')})`)
  // An empty query lists messages, so the database counts them and turns the pages.
  const paged = !query
  const direction = order === 'oldest' ? 'ASC' : 'DESC'
  const source = `FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.owner_sub = m.owner_sub WHERE ${where.join(' AND ')}`
  const candidates =
    (
      await db
        .prepare(`SELECT m.id, m.conversation_id, m.role, m.kind, m.content, m.created_at, c.title, c.model ${source} ORDER BY m.created_at ${direction}, m.rowid ${direction} LIMIT ? OFFSET ?`)
        .bind(...bindings, paged ? limit : CANDIDATES, paged ? offset : 0)
        .all<MessageRow>()
    ).results ?? []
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
  if (order === 'ranked') found.sort((a, b) => b.score - a.score || Number(b.row.created_at) - Number(a.row.created_at))
  const counted = paged ? await db.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT m.conversation_id) AS chats ${source}`).bind(...bindings).first<{ n: number; chats: number }>() : null
  const total = counted ? Number(counted.n) : found.length
  const chats = counted ? Number(counted.chats) : new Set(found.map((item) => item.row.conversation_id)).size
  const place = `${conversationId ? ' in that chat' : project ? ` in the project “${project.name}”` : ' in any chat'}`

  if (!total) {
    return {
      output: query
        ? `No messages matched ${mode === 'exact' ? 'the exact phrase' : 'the query'} “${query}”${place}. Try a shorter query, mode "quick", or match "any".`
        : `There are no messages to show${place}${author || from !== undefined || to !== undefined ? ' for that role and time' : ''}.`,
    }
  }
  const page = paged ? found : found.slice(offset, offset + limit)
  if (!page.length) {
    return { output: `Only ${total} matching message${total === 1 ? '' : 's'} were found; offset ${offset} is past the end.` }
  }
  const blocks: string[] = []
  let size = 0
  let inside = ''
  for (const [index, item] of page.entries()) {
    const row = item.row
    const written = `${authorOf(row)}, ${when(Number(row.created_at), zone)}`
    // A list names the chat once, above its messages.
    const block = list
      ? `${inside === row.conversation_id ? '' : `${inside ? '\n' : ''}“${row.title}” [chat:${row.conversation_id}]\n`}- ${written} [msg:${row.id}] ${line(row.content, LINE_CHARS)}`
      : [`${offset + index + 1}. “${row.title}” — ${written}${query ? ` — score ${Math.round(item.score)}` : ''}`, `[chat:${row.conversation_id} msg:${row.id}]`, item.snippet].join('\n')
    if (blocks.length && size + block.length > OUTPUT_CHARS) break
    blocks.push(block)
    size += block.length
    inside = row.conversation_id
  }
  const shown = offset + blocks.length
  const left = total - shown
  const sorted = order === 'ranked' ? 'by relevance' : order === 'newest' ? 'newest first' : 'oldest first'
  const scanning = !paged && candidates.length >= CANDIDATES ? ` Searched the ${order === 'oldest' ? 'oldest' : 'newest'} ${CANDIDATES} matching messages; narrow the query or the dates for the rest.` : ''
  const amount = `${total} message${total === 1 ? '' : 's'} in ${chats} chat${chats === 1 ? '' : 's'}`
  const header = `${amount}${query ? ` matched “${query}” (${mode}${mode === 'ranked' ? `, ${match} terms` : ''})` : ''}. Showing ${offset + 1}–${shown}, ${sorted}. Times are ${zone}.${scanning}`
  const footer = left > 0 ? `\n\n${left} more: call search_chats with offset ${shown}.` : ''
  return {
    output: `${header}\n\n${blocks.join(list ? '\n' : '\n\n')}${footer}\n\nUse read_chat with a message id, or with around, to read its full text and surrounding messages.`,
  }
}

async function readChat(db: D1Database, owner: string, currentConversationId: string, input: unknown, zone: string): Promise<ToolOutcome> {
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
  const limit = whole(field(input, 'limit'), 1, 40, 20)
  const offset = whole(field(input, 'offset'), 0, Number.MAX_SAFE_INTEGER, 0)
  const before = whole(field(input, 'before'), 0, 20, 4)
  const after = whole(field(input, 'after'), 0, 20, 4)
  const author = authorAsked(field(input, 'role'))
  const oldest = field(input, 'order') === 'oldest'
  const work = field(input, 'work') === true
  const within = period(input, zone)
  if ('error' in within) return within

  const columns = `id, role, kind, content, created_at, model`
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
    const match = query ? holds('content', query) : undefined
    const filter = match ? ` AND ${match.sql}` : ''
    const limits = [...(author ? [authorSql(author)] : []), ...(within.from !== undefined ? ['created_at >= ?'] : []), ...(within.to !== undefined ? ['created_at <= ?'] : [])].map((sql) => ` AND ${sql}`).join('')
    const bindings: unknown[] = [owner, conversationId, ...(match?.values ?? []), ...[within.from, within.to].filter((at) => at !== undefined)]
    const direction = oldest ? 'ASC' : 'DESC'
    rows = (
      await db
        .prepare(
          `SELECT ${columns} FROM messages
           WHERE owner_sub = ? AND conversation_id = ? AND content <> ''${filter}${limits}
           ORDER BY created_at ${direction}, rowid ${direction} LIMIT ? OFFSET ?`,
        )
        .bind(...bindings, limit, offset)
        .all<Record<string, unknown>>()
    ).results ?? []
    label = query ? `Messages in “${chat.title}” containing “${query}”.` : `Messages in “${chat.title}”.`
    order = oldest ? 'oldest first' : 'newest first'
  }

  if (!rows.length) return { output: `No messages matched in “${chat.title}” (${conversationId}).` }
  const works = new Map<string, string>()
  if (work) {
    const found = await db.prepare(`SELECT message_id, steps FROM message_activity WHERE owner_sub = ? AND message_id IN (${rows.map(() => '?').join(', ')})`).bind(owner, ...rows.map((row) => row.id)).all<{ message_id: string; steps: string }>()
    for (const row of found.results ?? []) {
      const calls = callsOf(row.steps).map((call) => `- ${call.name} (${call.status}) ${text(call.input)}${call.error ? `\n  Error: ${text(call.error)}` : call.output ? `\n  Result: ${text(call.output)}` : ''}`)
      if (calls.length) works.set(row.message_id, `\n\nTool calls:\n${calls.join('\n')}`)
    }
  }
  const blocks: string[] = []
  let size = 0
  // One message is read in parts when it is long; of several, each shows its beginning.
  const alone = messageIds.length === 1
  for (const row of rows) {
    const content = String(row.content ?? '').trim() + (works.get(String(row.id)) ?? '')
    const body = alone
      ? part(content, offset, OUTPUT_CHARS)
      : content.length > READ_MESSAGE_CHARS
        ? `${content.slice(0, READ_MESSAGE_CHARS).trimEnd()}…\n[Cut: ${READ_MESSAGE_CHARS} of ${content.length} characters. Read this message alone, by messageIds, for the rest.]`
        : content
    const block = `${authorOf({ role: String(row.role), kind: String(row.kind ?? '') })} (${when(Number(row.created_at), zone)}) [msg:${String(row.id)}]:\n${body}`
    if (blocks.length && size + block.length > READ_OUTPUT_CHARS) break
    blocks.push(block)
    size += block.length
  }
  const paged = !messageIds.length && !around
  const more = blocks.length < rows.length || (paged && rows.length === limit)
  const footer = !more ? '' : paged ? `\n\nThere may be more: ask again with offset ${offset + blocks.length}.` : `\n\n${rows.length - blocks.length} more did not fit; ask for them by messageIds.`
  const header = `${label} ${blocks.length} shown, ${order}. Times are ${zone}. Chat: “${chat.title}” [chat:${conversationId}].`
  return { output: `${header}\n\n${blocks.join('\n\n')}${footer}` }
}

/**
 * Runs a history-search tool. Returns null for any other name so the route can
 * fall through to the prompt queue, memory or desktop tools.
 */
export async function runChatSearchTool(db: D1Database, owner: string, currentConversationId: string, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (name === 'search_chats') {
    try {
      return await searchChats(db, owner, currentConversationId, input, zoneNow())
    } catch (error) {
      return { error: error instanceof Error ? `Could not search chats: ${error.message}` : 'Could not search chats.' }
    }
  }
  if (name === 'read_chat') {
    try {
      return await readChat(db, owner, currentConversationId, input, zoneNow())
    } catch (error) {
      return { error: error instanceof Error ? `Could not read that chat: ${error.message}` : 'Could not read that chat.' }
    }
  }
  return null
}
