// Undoing file changes, from the Worker's side: which reply a change belongs
// to, and the requests to the desktop service that keeps the earlier files.

import type { Message } from '../shared/types'
import { replies } from './replyRegistry'
import { scoped } from './scope'
import { callService, type ServiceEnv } from './service'

/** Where the changes of a tool call are kept: its chat and the reply it works for. */
export type CheckpointRef = { chat: string; message: string }

/** One request to the desktop service; null when it does not answer. */
export async function askCheckpoints<T>(env: ServiceEnv, action: 'list' | 'restore' | 'forget', body: unknown, timeout = 10_000): Promise<T | null> {
  try {
    const response = await callService(env, `/checkpoints/${action}`, {
      json: body,
      signal: AbortSignal.timeout(timeout),
    })
    return response.ok ? ((await response.json()) as T) : null
  } catch {
    return null
  }
}

/** The folder a chat works in now: its own, else its project's; null for the whole computer. Undefined: no such chat. */
export async function chatFolder(db: D1Database, owner: string, chat: string): Promise<string | null | undefined> {
  const row = await db
    .prepare(`SELECT c.workdir, p.path FROM conversations c LEFT JOIN projects p ON p.id = c.project_id AND p.owner_sub = c.owner_sub WHERE c.owner_sub = ? AND c.id = ?`)
    .bind(owner, chat)
    .first<{ workdir: string | null; path: string | null }>()
  return row ? row.workdir?.trim() || row.path?.trim() || null : undefined
}

/** The replies that helpers in this isolate work for. */
const helperReplies = scoped(() => new Map<string, string>())

/**
 * The reply a helper's run belongs to: its parent helper's, else the one that
 * is running in the chat, else the chat's last. Kept for the whole run, which
 * may outlive that reply.
 */
export async function helperCheckpoint(db: D1Database, owner: string, helper: { id: string; conversation_id: string; parent_id?: string | null }): Promise<CheckpointRef | undefined> {
  const chat = helper.conversation_id
  const parent = helper.parent_id ? helperReplies.get(helper.parent_id) : undefined
  const message =
    parent ??
    replies.current(chat)?.replyId ??
    (
      await db
        .prepare(`SELECT id FROM messages WHERE owner_sub = ? AND conversation_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1`)
        .bind(owner, chat)
        .first<{ id: string }>()
    )?.id
  if (!message) return undefined
  helperReplies.set(helper.id, message)
  return { chat, message }
}

/**
 * What the model must know: files it wrote are not as it left them. Each undo
 * is told with the first message after it, so the text of older turns stays.
 */
export async function undoNotes(db: D1Database, owner: string, conversationId: string, messages: Message[]): Promise<Map<string, string>> {
  const asked = messages.filter((message) => message.role === 'user')
  const notes = new Map<string, string>()
  if (!asked.length) return notes
  const marks = await db
    .prepare(`SELECT text, created_at FROM conversation_marks WHERE owner_sub = ? AND conversation_id = ? AND kind = 'undo' AND created_at >= ? ORDER BY created_at ASC, rowid ASC`)
    .bind(owner, conversationId, messages[0].createdAt)
    .all<{ text: string; created_at: number }>()
  for (const mark of marks.results ?? []) {
    const next = asked.find((message) => message.createdAt >= Number(mark.created_at)) ?? asked[asked.length - 1]
    const line = `[Before this message the person used Undo in the app. ${mark.text}. Those files are not as you left them: read them again before you rely on them, and do not repeat a change they undid unless they ask.]`
    notes.set(next.id, [notes.get(next.id), line].filter(Boolean).join('\n'))
  }
  return notes
}
