// A whole chat out of the database into a file, and out of a file into the
// database (shared/chatFile.ts has the format). What comes in is content by
// others: it gets new ids, no folder, no project and no permission.

import { ChatFileError, MAX_CHAT_FILE, MAX_CHAT_ROWS, noticeOf, pictureData, speedOf, stepOf, toolOf, withoutFileKey, writeChatFile } from '../shared/chatFile'
import type { ChatFile, ChatFileAttachment, ChatFileHelper, ChatFileMessage, ChatFilePicture, ChatFileSpent, ChatFileTool, ChatFileUsage } from '../shared/chatFile'
import type { CheckpointList } from '../shared/checkpoints'
import { DEFAULT_MODEL, MODELS } from '../shared/config'
import { cleanLabel, replaceMentions } from '../shared/mentions'
import type { ActivityStep, Conversation, MessageAttachment, ToolCall } from '../shared/types'
import { resolveModel } from './ai'
import { toBase64 } from './apiTools'
import { askCheckpoints } from './checkpoints'
import { chatRows } from './conversationOps'
import { id, mapConversation, mapMessage, now } from './db'
import type { Env } from './env'
import { GONE_REF, KEPT_REF, keptPicture, openMention } from './mentionSources'
import { scopedValue } from './scope'
import { callService } from './service'
import { readSpeed } from './speed'

type Row = Record<string, unknown>
const num = (value: unknown) => Number(value ?? 0) || 0
const str = (value: unknown) => (typeof value === 'string' ? value : '')

// ---------------------------------------------------------------------------
// Out

/** Every text in it, also inside a tool's input. */
const clean = <T>(value: T): T => {
  const text = JSON.stringify(value)
  return text?.includes('/preview/') ? (JSON.parse(withoutFileKey(text)) as T) : value
}

const KEPT = 'kept:'
/** Finds the pictures of a chat, and keeps count of those it could not get or that no longer fit. */
function pictureSource(env: Env, db: D1Database, owner: string, conversationId: string, room: number) {
  let left = room
  let missing = 0
  const taken = (url: string | null): string | null => {
    if (!url || !pictureData(url) || url.length > left) {
      missing++
      return null
    }
    left -= url.length
    return url
  }
  const served = async (address: string): Promise<string | null> => {
    let path = ''
    try {
      path = new URL(address).pathname
    } catch {
      return null
    }
    // Only from the desktop service, whatever the stored address says.
    if (!path.startsWith('/preview/')) return null
    try {
      const response = await callService(env, path, { signal: AbortSignal.timeout(30_000) })
      if (!response.ok || Number(response.headers.get('content-length') ?? 0) > left) {
        await response.body?.cancel()
        return null
      }
      const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim()
      return `data:${type};base64,${toBase64(new Uint8Array(await response.arrayBuffer()))}`
    } catch {
      return null
    }
  }
  return {
    missing: () => missing,
    give: taken,
    kept: async (pictureId: string) => taken(await keptPicture(db, owner, conversationId, pictureId)),
    async attached(item: MessageAttachment): Promise<string | null> {
      const url = str(item.url)
      return taken(url.startsWith(KEPT) ? await keptPicture(db, owner, conversationId, url.slice(KEPT.length)) : await served(url))
    },
    async mentioned(ref: string, label: string): Promise<string | null> {
      const found = await openMention(env, db, owner, { conversationId, folder: null }, { kind: 'attachment', ref, label }, { image: true })
      return taken(found.dataUrl ?? null)
    },
  }
}
type Pictures = ReturnType<typeof pictureSource>

const isPicture = (name: string) => /\.(?:png|jpe?g|gif|webp)$/i.test(name)
const PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

async function toolToFile(tool: ToolCall, pictures: Pictures): Promise<ChatFileTool[]> {
  const [call] = toolOf(clean({ ...tool, attachments: undefined }))
  if (!call) return []
  const attachments: ChatFileAttachment[] = []
  for (const item of Array.isArray(tool.attachments) ? tool.attachments : []) {
    if (!item || typeof item !== 'object') continue
    const { name, kind, bytes, mediaType, caption } = item
    const dataUrl = PICTURES.has(mediaType) ? await pictures.attached(item) : null
    attachments.push({ name, kind, bytes, mediaType, ...(caption ? { caption } : {}), ...(dataUrl ? { dataUrl } : {}) })
  }
  return [attachments.length ? { ...call, attachments } : call]
}

/** A text of the person, with its attachments named `local-1`, `local-2`… instead of by their place on this computer. */
async function attachmentsToFile(content: string, steered: { name: string; dataUrl?: string; picture?: string }[], pictures: Pictures): Promise<{ content: string; pictures: ChatFilePicture[] }> {
  const refs = new Map<string, { ref: string; label: string; name: string }>()
  const text = replaceMentions(content, (mention, token) => {
    if (mention.kind !== 'attachment') return token
    const named = refs.get(mention.ref) ?? { ref: mention.ref, label: mention.label, name: `local-${refs.size + 1}` }
    refs.set(mention.ref, named)
    return `${token.slice(0, token.lastIndexOf('](attachment:'))}](attachment:${named.name})`
  })
  const found: ChatFilePicture[] = []
  for (const { ref, label, name } of refs.values()) {
    if (ref.startsWith(KEPT_REF)) {
      const dataUrl = await pictures.kept(ref.slice(KEPT_REF.length))
      if (dataUrl) found.push({ ref: name, name: label, dataUrl })
    } else if (ref.startsWith('local-')) {
      const at = steered.findIndex((picture) => picture.name === label)
      const [picture] = at < 0 ? [] : steered.splice(at, 1)
      const dataUrl = picture?.dataUrl ? pictures.give(picture.dataUrl) : null
      if (dataUrl) found.push({ ref: name, name: label, dataUrl })
    } else if (isPicture(label)) {
      const dataUrl = await pictures.mentioned(ref, label)
      if (dataUrl) found.push({ ref: name, name: label, dataUrl })
    }
  }
  for (const picture of steered) {
    const dataUrl = picture.picture ? await pictures.kept(picture.picture) : pictures.give(picture.dataUrl ?? null)
    if (dataUrl) found.push({ ref: '', name: picture.name, dataUrl })
  }
  return { content: text, pictures: found }
}

const usageColumns = (row: Row) => ({
  model: str(row.model),
  prompt: num(row.prompt_tokens),
  completion: num(row.completion_tokens),
  cached: num(row.cached_tokens),
  cacheWrite: num(row.cache_write_tokens),
  reasoning: num(row.reasoning_tokens),
  cost: num(row.cost),
  requests: num(row.requests),
  effort: str(row.effort),
})
const usageToFile = (row: Row): ChatFileUsage => ({
  ...usageColumns(row),
  toolCalls: num(row.tool_calls),
  toolTokens: num(row.tool_tokens),
  firstPrompt: num(row.first_prompt),
  firstCached: num(row.first_cached),
  peakPrompt: num(row.peak_prompt),
  source: str(row.source),
})

const parsed = (value: unknown): unknown => {
  try {
    return JSON.parse(str(value) || 'null')
  } catch {
    return null
  }
}

/** The bytes a text takes, counted in pieces: a Blob holds at most 128 MB in the Worker, and one buffer would double a large file. */
export function utf8Size(text: string, piece = 4_000_000): number {
  const encoder = new TextEncoder()
  let size = 0
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + piece)
    // The two halves of one character stay together.
    if (end < text.length && (text.charCodeAt(end) & 0xfc00) === 0xdc00) end++
    size += encoder.encode(text.slice(at, end)).length
    at = end
  }
  return size
}

export const TOO_LARGE_CHAT = 'This chat is over 200 MB, too large for a file. Export it as Markdown instead.'

/** The whole chat as the text of a file. Null when the person has no such chat. */
export async function exportChat(env: Env, db: D1Database, owner: string, conversationId: string): Promise<{ title: string; text: string; missingPictures: number } | null> {
  const chat = await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<Row>()
  if (!chat) return null
  const those = [owner, conversationId] as const
  const [sizes, marks, steered, spent, helpers, changes] = await Promise.all([
    // A reply that is being written is an empty row, and is left out.
    db
      .prepare(
        `SELECT msg.rowid AS n, LENGTH(msg.content) + COALESCE(LENGTH(act.steps), LENGTH(meta.tools) + LENGTH(meta.reasoning), 0) AS size
         FROM messages msg
         LEFT JOIN message_meta meta ON meta.message_id = msg.id AND meta.owner_sub = msg.owner_sub
         LEFT JOIN message_activity act ON act.message_id = msg.id AND act.owner_sub = msg.owner_sub
         WHERE msg.owner_sub = ? AND msg.conversation_id = ? AND NOT (msg.role = 'assistant' AND msg.content = '' AND msg.interrupted = 0)
         ORDER BY msg.created_at ASC, msg.rowid ASC`,
      )
      .bind(...those)
      .all<{ n: number; size: number }>(),
    db.prepare(`SELECT kind, text, created_at FROM conversation_marks WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC`).bind(...those).all<Row>(),
    db.prepare(`SELECT reply_id, message_id, images FROM turn_steering WHERE owner_sub = ? AND conversation_id = ? AND kind = ''`).bind(...those).all<Row>(),
    db.prepare(`SELECT * FROM side_usage WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC`).bind(...those).all<Row>(),
    db.prepare(`SELECT * FROM subagents WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC`).bind(...those).all<Row>(),
    askCheckpoints<CheckpointList>(env, 'list', { chat: conversationId }),
  ])
  const total = sizes.results.reduce((sum, row) => sum + num(row.size), 0)
  if (total > MAX_CHAT_FILE || sizes.results.length > MAX_CHAT_ROWS) throw new ChatFileError(TOO_LARGE_CHAT)
  // Characters and bytes are not the same, so the pictures leave some room.
  const pictures = pictureSource(env, db, owner, conversationId, Math.max(0, MAX_CHAT_FILE * 0.95 - total * 1.3))
  const joined = new Map(steered.results.map((row) => [str(row.message_id), row]))
  const changed = new Map((changes?.messages ?? []).filter((entry) => entry.kind === 'reply').map((entry) => [entry.messageId, entry.files]))

  const messages: ChatFileMessage[] = []
  const load = async (rows: number[]) => {
    const found = await db
      .prepare(
        `SELECT msg.*, meta.reasoning AS reasoning, meta.tools AS tools, act.steps AS activity_steps, act.duration_ms AS activity_duration,
                (SELECT json_object('model', u.model, 'prompt_tokens', u.prompt_tokens, 'completion_tokens', u.completion_tokens, 'cached_tokens', u.cached_tokens, 'cache_write_tokens', u.cache_write_tokens,
                   'reasoning_tokens', u.reasoning_tokens, 'tool_calls', u.tool_calls, 'tool_tokens', u.tool_tokens, 'cost', u.cost, 'requests', u.requests, 'first_prompt', u.first_prompt,
                   'first_cached', u.first_cached, 'peak_prompt', u.peak_prompt, 'effort', u.effort, 'source', u.source, 'speed', u.speed)
                 FROM message_usage u WHERE u.message_id = msg.id AND u.owner_sub = msg.owner_sub) AS spent
         FROM messages msg
         LEFT JOIN message_activity act ON act.message_id = msg.id AND act.owner_sub = msg.owner_sub
         LEFT JOIN message_meta meta ON meta.message_id = msg.id AND meta.owner_sub = msg.owner_sub AND act.message_id IS NULL
         WHERE msg.owner_sub = ? AND msg.rowid IN (SELECT value FROM json_each(?))
         ORDER BY msg.created_at ASC, msg.rowid ASC`,
      )
      .bind(owner, JSON.stringify(rows))
      .all<Row>()
    for (const row of found.results) messages.push(await messageToFile(row))
  }
  const messageToFile = async (row: Row): Promise<ChatFileMessage> => {
    const message = mapMessage(row)
    const direction = joined.get(message.id)
    const images = direction ? parsed(direction.images) : null
    const own = message.role === 'user' && !message.kind ? await attachmentsToFile(message.content, Array.isArray(images) ? (images as { name: string; dataUrl?: string; picture?: string }[]) : [], pictures) : { content: message.content, pictures: [] }
    const activity = []
    for (const step of message.activity ?? []) {
      if (step.kind !== 'tool') activity.push(...stepOf(clean(step)))
      else for (const tool of await toolToFile(step.tool, pictures)) activity.push({ kind: 'tool' as const, tool, startedAt: num(step.startedAt), ms: num(step.ms) })
    }
    const tools: ChatFileTool[] = []
    if (!activity.length) for (const tool of message.tools ?? []) tools.push(...(await toolToFile(tool, pictures)))
    const usage = parsed(row.spent) as Row | null
    const speed = speedOf(usage ? parsed(usage.speed) : null)
    const filesChanged = changed.get(message.id) ?? message.filesChanged
    return {
      id: message.id,
      role: message.role,
      content: withoutFileKey(own.content),
      model: message.model,
      createdAt: message.createdAt,
      ...(message.interrupted ? { interrupted: true } : {}),
      ...(message.aside ? { aside: true } : {}),
      ...clean(noticeOf(message.kind, message.meta)),
      ...(activity.length ? { activity } : {}),
      ...(activity.length && message.durationMs ? { durationMs: message.durationMs } : {}),
      ...(!activity.length && message.reasoning ? { reasoning: clean(message.reasoning) } : {}),
      ...(tools.length ? { tools } : {}),
      ...(usage ? { usage: usageToFile(usage) } : {}),
      ...(speed ? { speed } : {}),
      ...(direction ? { joined: str(direction.reply_id) } : {}),
      ...(own.pictures.length ? { pictures: own.pictures } : {}),
      ...(filesChanged ? { filesChanged } : {}),
    }
  }
  // A few at a time, however large they are.
  let rows: number[] = []
  let size = 0
  for (const row of sizes.results) {
    rows.push(row.n)
    size += num(row.size)
    if (rows.length < 500 && size < 8_000_000) continue
    await load(rows)
    rows = []
    size = 0
  }
  if (rows.length) await load(rows)

  const told: ChatFileHelper[] = []
  for (const row of helpers.results) {
    const said = await db.prepare(`SELECT role, content, meta, created_at FROM subagent_messages WHERE owner_sub = ? AND subagent_id = ? ORDER BY created_at ASC, rowid ASC`).bind(owner, str(row.id)).all<Row>()
    told.push(
      clean({
        id: str(row.id),
        parentId: str(row.parent_id) || null,
        title: str(row.title),
        task: str(row.task),
        model: str(row.model),
        effort: str(row.effort),
        // One that works now is a record in the file, like a reply that was stopped.
        status: row.status === 'idle' || row.status === 'error' ? row.status : ('stopped' as const),
        result: str(row.result),
        error: str(row.error),
        createdAt: num(row.created_at),
        updatedAt: num(row.updated_at),
        messages: said.results.map((message) => {
          const meta = (parsed(message.meta) ?? {}) as { tools?: { name: string; status: string; error?: string }[]; interrupted?: boolean; note?: string; notice?: { kind?: string; meta?: unknown } }
          return {
            role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
            content: str(message.content),
            createdAt: num(message.created_at),
            ...(meta.tools?.length ? { tools: meta.tools.map(({ name, status, error }) => ({ name, status, ...(error ? { error } : {}) })) } : {}),
            ...(meta.interrupted ? { interrupted: true } : {}),
            ...(meta.note ? { note: meta.note } : {}),
            ...noticeOf(meta.notice?.kind, meta.notice?.meta),
          }
        }),
      }),
    )
  }
  const text = writeChatFile({
    exportedAt: now(),
    chat: {
      id: conversationId,
      title: str(chat.title),
      model: str(chat.model),
      effort: str(chat.effort),
      createdAt: num(chat.created_at),
      updatedAt: num(chat.updated_at),
      summary: withoutFileKey(str(chat.summary)),
      summaryUpTo: num(chat.summary_up_to),
      tokens: num(chat.tokens),
      cost: num(chat.cost),
      spent: spent.results.map((row) => ({ kind: row.kind as ChatFileSpent['kind'], title: str(row.title), helper: str(row.ref_id), createdAt: num(row.created_at), ...usageColumns(row) })),
    },
    messages,
    marks: marks.results.map((mark) => ({ kind: mark.kind as ChatFile['marks'][number]['kind'], text: withoutFileKey(str(mark.text)), createdAt: num(mark.created_at) })),
    helpers: told,
  })
  // In UTF-8 a character takes up to three bytes.
  if (text.length > MAX_CHAT_FILE || (text.length > MAX_CHAT_FILE / 3 && utf8Size(text) > MAX_CHAT_FILE)) throw new ChatFileError(TOO_LARGE_CHAT)
  return { title: str(chat.title), text, missingPictures: pictures.missing() }
}

// ---------------------------------------------------------------------------
// In

/** One part of a picture, in base64 characters. */
const PART = 1_000_000
/** An import this old was cut off: the app was closed while it ran. */
const CUT_OFF = 3_600_000

/** Removes what an import left that never ended. */
export async function sweepImports(db: D1Database, owner: string): Promise<void> {
  const rows = await db.prepare(`SELECT id FROM chat_imports WHERE owner_sub = ? AND started_at < ?`).bind(owner, now() - CUT_OFF).all<{ id: string }>()
  for (const row of rows.results) await undoImport(db, owner, row.id)
}

const swept = scopedValue(() => false)
/** The same once per run of the app, with its first request. */
export async function sweepOnce(db: D1Database, owner: string): Promise<void> {
  if (swept.get()) return
  swept.set(true)
  await sweepImports(db, owner)
}

const undoImport = (db: D1Database, owner: string, chatId: string) => db.batch([...chatRows(db, owner, chatId), db.prepare(`DELETE FROM chat_imports WHERE owner_sub = ? AND id = ?`).bind(owner, chatId)])

const modelName = (model: string) => MODELS.find((known) => known.id === model)?.name ?? model.replace(/^(?:p:[^/]*\/|cg:)/, '')

type Rows = { insert: (table: string, row: Record<string, string | number | null>) => Promise<void>; add: (statement: D1PreparedStatement) => void; flush: () => Promise<void> }

/** Rows on their way to the database, sent in batches of a size it takes. */
function rowWriter(db: D1Database, limits: { rows?: number; size?: number }): Rows {
  let batch: D1PreparedStatement[] = []
  let size = 0
  const flush = async () => {
    const statements = batch
    batch = []
    size = 0
    if (statements.length) await db.batch(statements)
  }
  return {
    flush,
    add: (statement) => void batch.push(statement),
    async insert(table, row) {
      const columns = Object.keys(row)
      batch.push(db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).bind(...Object.values(row)))
      for (const value of Object.values(row)) if (typeof value === 'string') size += value.length
      if (batch.length >= (limits.rows ?? 500) || size >= (limits.size ?? 8_000_000)) await flush()
    },
  }
}

/** New ids for the names in a file: an id of the file is only a name inside it. */
function newIds(file: ChatFile, chatId: string) {
  const names = new Map<string, string>()
  for (const { id: known } of [...file.messages, ...file.helpers]) if (known && !names.has(known)) names.set(known, id())
  if (file.chat.id) names.set(file.chat.id, chatId)
  const used = new Set<string>()
  return {
    of: (known: string | null | undefined) => (known ? names.get(known) : undefined),
    /** The id of a row. A second one of the same name gets an id of its own. */
    row(known: string) {
      const wanted = names.get(known)
      if (!wanted || used.has(wanted) || wanted === chatId) return id()
      used.add(wanted)
      return wanted
    },
  }
}

/** What the parts of an import share. */
type Import = {
  rows: Rows
  ids: ReturnType<typeof newIds>
  owner: string
  own: { owner_sub: string; conversation_id: string }
  /** Everything in the file is older than its import, so that the two can be told apart. */
  before: (time: number) => number
}

const noticeIn = ({ ids }: Import, { kind, meta }: Pick<ChatFileMessage, 'kind' | 'meta'>) =>
  kind ? { kind, meta: meta && 'from' in meta ? { ...meta, from: { ...meta.from, id: ids.of(meta.from.id) ?? '' } } : meta } : null

async function writePicture({ rows, own }: Import, dataUrl: string): Promise<string | null> {
  const picture = pictureData(dataUrl)
  if (!picture) return null
  const pictureId = id()
  for (let part = 0; part * PART < picture.base64.length; part++) {
    await rows.insert('chat_pictures', { ...own, picture_id: pictureId, part, media_type: picture.mediaType, data: picture.base64.slice(part * PART, (part + 1) * PART) })
  }
  return pictureId
}

/** A tool call as the app keeps it, with its pictures written and its other files named as missing. */
async function readTool(into: Import, tool: ChatFileTool, callId: string): Promise<ToolCall> {
  const { attachments, ...call } = tool
  if (!attachments) return { id: callId, ...call }
  const items: MessageAttachment[] = []
  for (const [n, { dataUrl, ...item }] of attachments.entries()) {
    const kept = dataUrl ? await writePicture(into, dataUrl) : null
    items.push({ ...item, path: '', url: kept ? `${KEPT}${kept}` : `missing:${callId}-${n}`, downloadUrl: '' })
  }
  return { id: callId, ...call, attachments: items }
}

/** What a reply did, in the three forms the app keeps it in. */
async function readWork(into: Import, message: ChatFileMessage, messageId: string): Promise<{ steps: ActivityStep[]; tools: ToolCall[]; reasoning: string[] }> {
  let calls = 0
  const steps: ActivityStep[] = []
  for (const step of message.activity ?? []) steps.push(step.kind === 'tool' ? { ...step, tool: await readTool(into, step.tool, `${messageId}-${calls++}`) } : step)
  const tools = steps.flatMap((step) => (step.kind === 'tool' ? [step.tool] : []))
  for (const tool of message.tools ?? []) tools.push(await readTool(into, tool, `${messageId}-${calls++}`))
  return { steps, tools, reasoning: steps.length ? steps.flatMap((step) => (step.kind === 'thought' ? [step.text] : [])) : (message.reasoning ?? []) }
}

type KeptPicture = { name: string; picture: string }

/** The pictures of a message, written: those its text shows by their name in it, and those beside it. */
async function readPictures(into: Import, message: ChatFileMessage): Promise<{ all: KeptPicture[]; shown: Map<string, string>; beside: KeptPicture[] }> {
  const all: KeptPicture[] = []
  const shown = new Map<string, string>()
  const beside: KeptPicture[] = []
  for (const { ref, name, dataUrl } of message.pictures ?? []) {
    const picture = await writePicture(into, dataUrl)
    if (!picture) continue
    all.push({ name, picture })
    if (ref) shown.set(ref, picture)
    else beside.push({ name, picture })
  }
  return { all, shown, beside }
}

/** The words of the person, where an attachment is only what the file itself holds, never a file of this computer. */
function readText(content: string, { all, shown, beside }: Awaited<ReturnType<typeof readPictures>>, joins: boolean): string {
  const named = (label: string, ref: string) => `@[${cleanLabel(label).replace(/[\\[\]]/g, '\\$&')}](attachment:${ref})`
  // One that the text does not name goes under it. Beside a direction it has its own place.
  const placed = new Set(joins ? beside.map(({ picture }) => picture) : [])
  let gone = 0
  const text = replaceMentions(content, (mention, token) => {
    if (mention.kind !== 'attachment') return token
    const kept = shown.get(mention.ref)
    if (kept) placed.add(kept)
    return named(mention.label, kept ? `${KEPT_REF}${kept}` : `${GONE_REF}${++gone}`)
  })
  const loose = all.filter(({ picture }) => !placed.has(picture)).map(({ name, picture }) => named(name, `${KEPT_REF}${picture}`))
  return [text, loose.join(' ')].filter(Boolean).join('\n\n')
}

async function writeMessage(into: Import, message: ChatFileMessage): Promise<void> {
  const { rows, ids, owner, own, before } = into
  const messageId = ids.row(message.id)
  const { steps, tools, reasoning } = await readWork(into, message, messageId)
  const pictures = await readPictures(into, message)
  const card = noticeIn(into, message)
  const typed = message.role === 'user' && !card
  const joins = typed ? ids.of(message.joined) : undefined
  const content = typed ? readText(message.content, pictures, Boolean(joins)) : message.content
  await rows.insert('messages', {
    id: messageId,
    ...own,
    role: message.role,
    content,
    model: message.model,
    // An empty reply that nobody stopped would be taken for one that never came.
    interrupted: message.interrupted || (message.role === 'assistant' && !content) ? 1 : 0,
    created_at: before(message.createdAt),
    aside: message.aside ? 1 : 0,
    kind: card?.kind ?? '',
    meta: card?.meta ? JSON.stringify(card.meta) : '',
    files_changed: message.filesChanged ?? 0,
  })
  if (reasoning.length || tools.length || steps.length) await rows.insert('message_meta', { message_id: messageId, owner_sub: owner, reasoning: JSON.stringify(reasoning), tools: JSON.stringify(tools) })
  if (steps.length) await rows.insert('message_activity', { message_id: messageId, owner_sub: owner, steps: JSON.stringify(steps), duration_ms: message.durationMs ?? 0 })
  if (message.usage) {
    const { usage } = message
    const speed = readSpeed(message.speed)
    await rows.insert('message_usage', {
      message_id: messageId,
      owner_sub: owner,
      ...spentColumns(usage),
      tool_calls: usage.toolCalls,
      tool_tokens: usage.toolTokens,
      first_prompt: usage.firstPrompt,
      first_cached: usage.firstCached,
      peak_prompt: usage.peakPrompt,
      source: usage.source,
      speed: speed ? JSON.stringify(speed) : '',
    })
  }
  if (joins) await rows.insert('turn_steering', { id: id(), ...own, reply_id: joins, message_id: messageId, images: JSON.stringify(pictures.beside), created_at: before(message.createdAt), taken: 1 })
}

async function writeHelpers(into: Import, helpers: ChatFileHelper[]): Promise<void> {
  const { rows, ids, owner, own, before } = into
  const byName = new Map(helpers.map((helper) => [helper.id, helper]))
  /** How deep it stood; 0 for one whose parents run in a circle, which then belongs to the chat. */
  const depthOf = (helper: ChatFileHelper) => {
    let depth = 1
    for (let parent = helper.parentId ? byName.get(helper.parentId) : undefined; parent; parent = parent.parentId ? byName.get(parent.parentId) : undefined) if (++depth > 20) return 0
    return depth
  }
  for (const helper of helpers) {
    const helperId = ids.row(helper.id)
    const depth = depthOf(helper)
    await rows.insert('subagents', {
      id: helperId,
      ...own,
      parent_id: depth > 1 ? (ids.of(helper.parentId) ?? null) : null,
      depth: depth || 1,
      title: helper.title,
      task: helper.task,
      model: helper.model,
      effort: helper.effort,
      approvals: 'ask',
      status: helper.status,
      result: helper.result,
      error: helper.error,
      created_at: before(helper.createdAt),
      updated_at: before(helper.updatedAt),
    })
    for (const message of helper.messages) {
      const card = noticeIn(into, message)
      const { tools, interrupted, note } = message
      const meta = { ...(tools ? { tools } : {}), ...(interrupted ? { interrupted } : {}), ...(note ? { note } : {}), ...(card ? { notice: card } : {}) }
      await rows.insert('subagent_messages', {
        id: id(),
        owner_sub: owner,
        subagent_id: helperId,
        role: message.role,
        content: message.content,
        meta: Object.keys(meta).length ? JSON.stringify(meta) : '',
        created_at: before(message.createdAt),
      })
    }
  }
}

/** The row of the chat itself. Its rights are these, whatever the file says. */
const chatRow = ({ chat }: ChatFile, { own, before }: Import, at: number, known: boolean) => ({
  id: own.conversation_id,
  owner_sub: own.owner_sub,
  title: chat.title,
  model: known ? chat.model : DEFAULT_MODEL,
  created_at: before(chat.createdAt || at),
  updated_at: at,
  summary: chat.summary,
  summary_up_to: before(chat.summaryUpTo),
  tokens: chat.tokens,
  cost: chat.cost,
  effort: known ? chat.effort : '',
  approvals: 'ask',
  project_id: null,
  workdir: null,
  // The name is kept: 1 stands for a chat that has one.
  titled: 1,
  imported_at: at,
  imported_from: chat.id,
})

/**
 * Writes the chat of a file as a new one. Its rows go in before the chat
 * itself, so a chat is never seen in part, and a failure removes them all.
 */
export async function importChat(env: Env, db: D1Database, owner: string, file: ChatFile, limits: { rows?: number; size?: number } = {}): Promise<Conversation> {
  await sweepImports(db, owner)
  const chatId = id()
  const at = now()
  const rows = rowWriter(db, limits)
  const into: Import = { rows, ids: newIds(file, chatId), owner, own: { owner_sub: owner, conversation_id: chatId }, before: (time) => Math.min(time, at - 1) }
  const { own, before } = into
  try {
    await db.prepare(`INSERT INTO chat_imports (id, owner_sub, started_at) VALUES (?, ?, ?)`).bind(chatId, owner, at).run()
    for (const message of file.messages) await writeMessage(into, message)
    for (const mark of file.marks) await rows.insert('conversation_marks', { id: id(), ...own, kind: mark.kind, text: mark.text, created_at: before(mark.createdAt) })
    for (const { kind, title, helper, createdAt, ...usage } of file.chat.spent) {
      await rows.insert('side_usage', { id: id(), ...own, kind, ref_id: into.ids.of(helper) ?? '', title, ...spentColumns(usage), created_at: before(createdAt) })
    }
    await writeHelpers(into, file.helpers)

    const known = await resolveModel(env, owner, file.chat.model).catch(() => null)
    if (!known) {
      const was = file.chat.model ? `${modelName(file.chat.model)} is not connected here` : 'The file names no model'
      await rows.insert('conversation_marks', { id: id(), ...own, kind: 'import', text: `Imported. ${was}, so this chat goes on with ${modelName(DEFAULT_MODEL)}.`, created_at: at })
    }
    await rows.flush()
    // All chats may have been deleted meanwhile, and with them what this import wrote.
    if (!(await db.prepare(`SELECT 1 FROM chat_imports WHERE id = ?`).bind(chatId).first())) throw new ChatFileError('The import was stopped, because all chats were deleted.')
    const chat = chatRow(file, into, at, Boolean(known))
    await rows.insert('conversations', chat)
    rows.add(db.prepare(`DELETE FROM chat_imports WHERE id = ?`).bind(chatId))
    await rows.flush()
    return mapConversation(chat)
  } catch (error) {
    await undoImport(db, owner, chatId).catch(() => {})
    if (/too ?big/i.test(String((error as Error)?.message ?? error))) throw new ChatFileError('One message in this chat is too large to be saved here.')
    throw error
  }
}

const spentColumns = (usage: Pick<ChatFileUsage, 'model' | 'prompt' | 'completion' | 'cached' | 'cacheWrite' | 'reasoning' | 'cost' | 'requests' | 'effort'>) => ({
  model: usage.model,
  prompt_tokens: usage.prompt,
  completion_tokens: usage.completion,
  cached_tokens: usage.cached,
  cache_write_tokens: usage.cacheWrite,
  reasoning_tokens: usage.reasoning,
  cost: usage.cost,
  requests: usage.requests,
  effort: usage.effort,
})
