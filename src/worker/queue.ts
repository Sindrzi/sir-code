// The prompt queue for one chat: follow-up messages waiting for the current
// reply to finish. The app edits it in the Queued panel and the agent edits the
// same rows through its tools, so both see one ordered list. Rows are kept in
// D1 (not only in the browser) so a queued prompt survives a reload and can be
// managed while the chat is open in another window.

import { CLAUDE_AGENT_MIX, DEFAULT_MODEL, MAX_MESSAGE_CHARS, otherKind, type ApprovalMode, type EffortLevel } from '../shared/config'
import { isPromptEffort, joinPrompt, modeWord, splitPrompt, stricterMode } from '../shared/queuedPrompt'
import type { InputImage } from '../shared/types'
import { capabilitiesOf, missingChatgptModel, resolveModel } from './ai'
import { id, now } from './db'
import type { Env } from './env'
import { levelsOf, takesLevel } from './modelCatalog'
import type { ToolOutcome } from './tools'

export type QueuedPrompt = {
  id: string
  /** What it is sent with stands on top of it (shared/queuedPrompt.ts). */
  content: string
  images?: InputImage[]
  /** From a phone that may not use Auto: it is sent in no freer mode than this. */
  approvals?: 'ask'
  /** The agent wrote it, so it is sent in no freer mode than the chat has then. */
  byAgent?: true
  createdAt: number
  /** When it got the text it has now. */
  setAt: number
}

type QueueRow = {
  id: string
  content: string
  images: string
  approvals: string
  position: number
  created_at: number
  set_at: number
}

export const isQueueImage = (value: unknown): value is InputImage => {
  if (!value || typeof value !== 'object') return false
  const { name, dataUrl } = value as Record<string, unknown>
  return typeof name === 'string' && typeof dataUrl === 'string' && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)
}

const imagesOf = (raw: string): InputImage[] => {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter(isQueueImage) : []
  } catch {
    return []
  }
}

const map = (row: QueueRow): QueuedPrompt => ({
  id: row.id,
  content: row.content,
  ...(imagesOf(row.images).length ? { images: imagesOf(row.images) } : {}),
  ...(row.approvals === 'ask' ? { approvals: 'ask' as const } : {}),
  ...(row.approvals === 'agent' ? { byAgent: true as const } : {}),
  createdAt: Number(row.created_at),
  setAt: Number(row.set_at) || Number(row.created_at),
})

/** The queue in display order: top is the next prompt to send. */
export async function listPromptQueue(db: D1Database, owner: string, conversationId: string): Promise<QueuedPrompt[]> {
  const rows = await db
    .prepare(`SELECT id, content, images, approvals, position, created_at, set_at FROM prompt_queue WHERE owner_sub = ? AND conversation_id = ? ORDER BY position ASC, created_at ASC, rowid ASC`)
    .bind(owner, conversationId)
    .all<QueueRow>()
  return (rows.results ?? []).map(map)
}

/** Numbers the rows 1..n in the order they stand in. One statement, so nothing added meanwhile is misplaced. */
const renumber = (db: D1Database, owner: string, conversationId: string): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE prompt_queue SET position = numbered.place
       FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY position, created_at, rowid) AS place FROM prompt_queue WHERE owner_sub = ? AND conversation_id = ?) AS numbered
       WHERE prompt_queue.id = numbered.id`,
    )
    .bind(owner, conversationId)

const clean = (value: unknown): string => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '')

/** Who writes a prompt: the person, a phone that may not use Auto, or the agent. */
export type Writer = 'person' | 'ask' | 'agent'

function checkedText(content: string): string {
  const text = clean(content)
  const words = splitPrompt(text).text
  if (!words) throw new Error('The queued prompt cannot be empty.')
  if (words.length > MAX_MESSAGE_CHARS) throw new Error(`Queued prompts can be up to ${MAX_MESSAGE_CHARS.toLocaleString()} characters.`)
  return text
}

/** The model a prompt without one is sent to: that of the one before it which names one, or the chat's. */
async function modelBefore(db: D1Database, owner: string, conversationId: string, ahead: QueuedPrompt[]): Promise<string> {
  const named = ahead.map((item) => splitPrompt(item.content).model).findLast(Boolean)
  if (named) return named
  const chat = await db.prepare(`SELECT model FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<{ model: string }>()
  return chat?.model || DEFAULT_MODEL
}

type Place = { itemId: string } | { position?: number }

/**
 * The prompt as it is kept, once its model exists and takes its effort. Throws
 * with what to write instead.
 */
export async function checkPrompt(env: Env, db: D1Database, owner: string, conversationId: string, content: string, place: Place): Promise<string> {
  const { text, badMode, ...settings } = splitPrompt(clean(content))
  if (badMode !== undefined) throw new Error(`There is no mode “${badMode}”. Write /mode auto, guarded, ask or plan on a line of its own.`)
  if (settings.model !== undefined) {
    const gone = await missingChatgptModel(env, owner, settings.model)
    if (gone) throw new Error(gone)
    const known = await resolveModel(env, owner, settings.model)
    if (!known) throw new Error(`Unknown model “${settings.model}”. Write /model on a line of its own with an id from the list of models (list_models).`)
    const chat = await db.prepare(`SELECT model FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<{ model: string }>()
    if (chat && otherKind(known.id, chat.model)) throw new Error(CLAUDE_AGENT_MIX)
  }
  if (settings.effort !== undefined) {
    if (!isPromptEffort(settings.effort)) throw new Error(`Unknown thinking effort “${settings.effort}”. Write /effort on a line of its own with a level the model has, or default.`)
    if (settings.effort !== 'default') {
      let model = settings.model
      if (model === undefined) {
        const items = await listPromptQueue(db, owner, conversationId)
        const at = 'itemId' in place ? items.findIndex((item) => item.id === place.itemId) : place.position === undefined ? items.length : Math.max(0, place.position - 1)
        model = await modelBefore(db, owner, conversationId, items.slice(0, Math.max(0, at)))
      }
      const target = await resolveModel(env, owner, model)
      const thinking = target ? (await capabilitiesOf(env, target))?.thinking : undefined
      if (!takesLevel(thinking, settings.effort as EffortLevel)) {
        const accepted = levelsOf(thinking).map((level) => (level === 'none' ? 'off' : level))
        const said = settings.effort === 'none' ? 'off' : settings.effort
        throw new Error(`${model} does not accept the ${said} thinking effort. ${accepted.length ? `It accepts ${accepted.join(', ')}; without /effort it uses its default.` : 'It has none to choose; leave /effort out.'}`)
      }
    }
  }
  return joinPrompt(settings, text)
}

/**
 * Adds a prompt. Without a position it goes to the end; with one it is
 * inserted there (1 is the front). Returns the whole queue after the change.
 */
export async function addPromptToQueue(
  db: D1Database,
  owner: string,
  conversationId: string,
  content: string,
  images: InputImage[] = [],
  position?: number,
  writer: Writer = 'person',
  /** Chosen by the app, so adding again after a lost answer adds nothing. */
  rowId: string = id(),
): Promise<QueuedPrompt[]> {
  const text = checkedText(content)
  // Every statement looks again, so the same prompt sent twice at once is added once.
  const isNew = `NOT EXISTS (SELECT 1 FROM prompt_queue WHERE owner_sub = ?1 AND conversation_id = ?2 AND id = ?3)
    AND NOT EXISTS (SELECT 1 FROM messages WHERE owner_sub = ?1 AND conversation_id = ?2 AND client_id = ?3)`
  const at = position === undefined ? null : Math.max(1, Math.trunc(position) || 1)
  await db.batch([
    // A pause belongs to the queue it held, not to a new one.
    db
      .prepare(`UPDATE conversations SET queue_paused = 0 WHERE owner_sub = ?1 AND id = ?2 AND NOT EXISTS (SELECT 1 FROM prompt_queue WHERE owner_sub = ?1 AND conversation_id = ?2) AND ${isNew}`)
      .bind(owner, conversationId, rowId),
    // Sending the first one leaves the others at 2 and up; a place is counted from 1.
    renumber(db, owner, conversationId),
    ...(at === null ? [] : [
      db.prepare(`UPDATE prompt_queue SET position = position + 1 WHERE owner_sub = ?1 AND conversation_id = ?2 AND position >= ?4 AND ${isNew}`).bind(owner, conversationId, rowId, at),
    ]),
    db
      .prepare(
        `INSERT INTO prompt_queue (id, owner_sub, conversation_id, content, images, approvals, position, created_at, set_at)
         SELECT ?3, ?1, ?2, ?4, ?5, ?6, COALESCE(?7, (SELECT COALESCE(MAX(position), 0) + 1 FROM prompt_queue WHERE owner_sub = ?1 AND conversation_id = ?2)), ?8, ?8 WHERE ${isNew}`,
      )
      .bind(owner, conversationId, rowId, text, JSON.stringify(images), writer === 'person' ? '' : writer, at, now()),
    renumber(db, owner, conversationId),
  ])
  return listPromptQueue(db, owner, conversationId)
}

/** Holds a queue that has something in it, for every window and device. */
export const pauseQueue = (db: D1Database, owner: string, conversationId: string) =>
  db
    .prepare(`UPDATE conversations SET queue_paused = 1 WHERE owner_sub = ? AND id = ? AND EXISTS (SELECT 1 FROM prompt_queue WHERE owner_sub = ? AND conversation_id = ?)`)
    .bind(owner, conversationId, owner, conversationId)
    .run()

export const resumeQueue = (db: D1Database, owner: string, conversationId: string): D1PreparedStatement =>
  db.prepare(`UPDATE conversations SET queue_paused = 0 WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId)

export const isQueuePaused = async (db: D1Database, owner: string, conversationId: string): Promise<boolean> =>
  Boolean((await db.prepare(`SELECT queue_paused FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<{ queue_paused: number }>())?.queue_paused)

/** Part of the write that saves a message: the queued one with its id leaves the queue at the same moment. */
export const takeFromQueue = (db: D1Database, owner: string, conversationId: string, rowId: string): D1PreparedStatement =>
  db.prepare(`DELETE FROM prompt_queue WHERE owner_sub = ? AND conversation_id = ? AND id = ?`).bind(owner, conversationId, rowId)

export async function editPromptInQueue(
  db: D1Database,
  owner: string,
  conversationId: string,
  itemId: string,
  content: string,
  writer: Writer = 'person',
): Promise<QueuedPrompt[] | null> {
  const text = checkedText(content)
  const result = await db
    .prepare(`UPDATE prompt_queue SET content = ?, set_at = ?, approvals = CASE WHEN approvals = 'ask' OR ? = 'ask' THEN 'ask' WHEN ? = 'agent' THEN 'agent' ELSE '' END WHERE owner_sub = ? AND conversation_id = ? AND id = ?`)
    .bind(text, now(), writer, writer, owner, conversationId, itemId)
    .run()
  if (!result.meta.changes) return null
  return listPromptQueue(db, owner, conversationId)
}

export async function removePromptFromQueue(
  db: D1Database,
  owner: string,
  conversationId: string,
  itemId: string,
): Promise<QueuedPrompt[] | null> {
  const result = await db
    .prepare(`DELETE FROM prompt_queue WHERE owner_sub = ? AND conversation_id = ? AND id = ?`)
    .bind(owner, conversationId, itemId)
    .run()
  if (!result.meta.changes) return null
  await renumber(db, owner, conversationId).run()
  return listPromptQueue(db, owner, conversationId)
}

/** Moves one prompt to a 1-based position, keeping every other item in order. */
export async function movePromptInQueue(
  db: D1Database,
  owner: string,
  conversationId: string,
  itemId: string,
  position: number,
): Promise<QueuedPrompt[] | null> {
  const items = await listPromptQueue(db, owner, conversationId)
  const from = items.findIndex((item) => item.id === itemId)
  if (from < 0) return null
  const [item] = items.splice(from, 1)
  const at = Math.max(0, Math.min(items.length, Math.trunc(position) - 1 || 0))
  items.splice(at, 0, item)
  await db.batch(
    items.map((entry, index) =>
      db.prepare(`UPDATE prompt_queue SET position = ? WHERE owner_sub = ? AND id = ?`).bind(index + 1, owner, entry.id),
    ),
  )
  return listPromptQueue(db, owner, conversationId)
}

/** Applies an explicit order, e.g. after dragging rows in the app. */
export async function reorderPromptQueue(
  db: D1Database,
  owner: string,
  conversationId: string,
  ids: string[],
): Promise<QueuedPrompt[]> {
  const items = await listPromptQueue(db, owner, conversationId)
  const byId = new Map(items.map((item) => [item.id, item]))
  const ordered = ids.map((value) => byId.get(value)).filter((item): item is QueuedPrompt => Boolean(item))
  for (const item of items) if (!ids.includes(item.id)) ordered.push(item)
  if (ordered.length) {
    await db.batch(
      ordered.map((entry, index) =>
        db.prepare(`UPDATE prompt_queue SET position = ? WHERE owner_sub = ? AND id = ?`).bind(index + 1, owner, entry.id),
      ),
    )
  }
  return listPromptQueue(db, owner, conversationId)
}

export async function clearPromptQueue(db: D1Database, owner: string, conversationId: string): Promise<void> {
  await db.prepare(`DELETE FROM prompt_queue WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId).run()
}

// ---------------------------------------------------------------------------
// Agent tools

const QUEUE_TOOLS = new Set([
  'list_prompt_queue',
  'add_prompt_to_queue',
  'update_queued_prompt',
  'remove_queued_prompt',
])

const clipped = (text: string) => (text.length > 2_000 ? `${text.slice(0, 2_000)}…` : text)

const describe = (items: QueuedPrompt[]) =>
  items.length
    ? [
        `${items.length} queued prompt${items.length === 1 ? '' : 's'} (top sends first):`,
        ...items.map(
          (item, at) =>
            `${at + 1}. id=${item.id}${item.images?.length ? ` (${item.images.length} image${item.images.length === 1 ? '' : 's'})` : ''}\n${clipped(item.content)}`,
        ),
      ].join('\n')
    : 'The prompt queue is empty.'

const args = (input: unknown): Record<string, unknown> => (input && typeof input === 'object' ? (input as Record<string, unknown>) : {})

/**
 * Runs one of the agent's prompt-queue tools. Returns null for any other tool
 * name, so the chat route can fall through to the file and subagent tools.
 */
export async function runQueueTool(
  db: D1Database,
  owner: string,
  conversationId: string,
  name: string,
  input: unknown,
  /** `mode`: the one the reply works in now. */
  { env, mode }: { env: Env; mode: ApprovalMode },
): Promise<ToolOutcome | null> {
  if (!QUEUE_TOOLS.has(name)) return null
  const value = args(input)
  const itemId = typeof value.id === 'string' ? value.id : ''
  const position = typeof value.position === 'number' ? value.position : undefined
  /** More permissions are the person's to give. */
  const noFreer = (content: string) => {
    const wanted = splitPrompt(content).mode
    if (wanted && stricterMode(wanted, mode) !== wanted) throw new Error(`This chat is in ${modeWord(mode)} mode, and a prompt of yours cannot have more permissions than that. Leave /mode out, or write a stricter one.`)
  }
  try {
    switch (name) {
      case 'list_prompt_queue':
        return { output: describe(await listPromptQueue(db, owner, conversationId)) }
      case 'add_prompt_to_queue': {
        noFreer(clean(value.content))
        const content = await checkPrompt(env, db, owner, conversationId, clean(value.content), { position })
        const items = await addPromptToQueue(db, owner, conversationId, content, [], position, 'agent')
        return {
          output:
            position === undefined
              ? `Added to the end of the queue.\n\n${describe(items)}`
              : `Inserted at position ${Math.max(1, Math.trunc(position))}.\n\n${describe(items)}`,
        }
      }
      case 'update_queued_prompt': {
        if (!itemId) return { error: 'Say which queued prompt to update; list_prompt_queue shows its id.' }
        const hasContent = typeof value.content === 'string' && value.content.trim().length > 0
        if (!hasContent && position === undefined) return { error: 'Send new content, a new position, or both.' }
        if (hasContent) {
          const before = (await listPromptQueue(db, owner, conversationId)).find((item) => item.id === itemId)
          if (!before) return { error: 'There is no queued prompt with that id.' }
          noFreer(clean(value.content))
          // Lines it does not write stay: a rewritten text does not lose the model the person chose.
          const [was, wanted] = [splitPrompt(before.content), splitPrompt(clean(value.content))]
          const merged = wanted.badMode === undefined ? joinPrompt({ model: wanted.model ?? was.model, effort: wanted.effort ?? (wanted.model === undefined ? was.effort : undefined), mode: wanted.mode ?? was.mode }, wanted.text || was.text) : clean(value.content)
          const edited = await editPromptInQueue(db, owner, conversationId, itemId, await checkPrompt(env, db, owner, conversationId, merged, { itemId }), 'agent')
          if (!edited) return { error: 'There is no queued prompt with that id.' }
        }
        if (position === undefined) {
          return { output: `Edited the queued prompt.\n\n${describe(await listPromptQueue(db, owner, conversationId))}` }
        }
        const items = await movePromptInQueue(db, owner, conversationId, itemId, position)
        if (!items) return { error: 'There is no queued prompt with that id.' }
        return { output: `Updated it at position ${Math.max(1, Math.trunc(position))}.\n\n${describe(items)}` }
      }
      case 'remove_queued_prompt': {
        if (!itemId) {
          await clearPromptQueue(db, owner, conversationId)
          return { output: 'The prompt queue is empty.' }
        }
        const items = await removePromptFromQueue(db, owner, conversationId, itemId)
        if (!items) return { error: 'There is no queued prompt with that id.' }
        return { output: `Removed it.\n\n${describe(items)}` }
      }
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'The prompt queue could not be changed.' }
  }
  return null
}
