// What a running reply has done so far, kept in the database while it works.
// The reply's own row stays empty until it ends, and the app can end first: the
// window is closed, the computer loses power. The next start finds the draft
// and puts it in the chat as an interrupted reply, which "Continue" goes on from.

import type { ActivityStep, TokenUsage } from '../shared/types'
import { bootId } from './backgroundTasks'
import { id, now, saveActivity, saveUsage, uncountReply, UNFINISHED_PART, type ReplyWork } from './db'
import { scopedValue } from './scope'

export type ReplyDraft = { text: string; steps: ActivityStep[]; durationMs: number; model: string; usage: TokenUsage; cost: number; work: ReplyWork }

const EVERY = 2_000
/** A long reply takes longer to write down; it may spend this part of its time on it. */
const SHARE = 20
const CUT_OFF = 'Sir Code was closed before this finished. It may have done part of its work.'

/**
 * Goes in with the reply's row. `replaces`: the reply is to take the place of an
 * earlier one. `asked`: the question, when the chat does not end with it as it was asked.
 */
export const openDraft = (db: D1Database, owner: string, reply: { id: string; conversationId: string; replaces: boolean; asked?: string }) =>
  db
    .prepare(`INSERT INTO reply_drafts (id, owner_sub, conversation_id, boot, replaces, saved_at, asked) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(reply.id, owner, reply.conversationId, bootId(), reply.replaces ? 1 : 0, now(), reply.asked ?? '')

/**
 * Puts the question right before a reply that broke off and now stands at the
 * end of the chat, below the answer it was to replace. The reply's row must still be empty.
 */
export const askAgain = (db: D1Database, owner: string, replyId: string, messageId: string, asked: string) =>
  db
    .prepare(
      `INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at, aside)
       SELECT ?, owner_sub, conversation_id, 'user', ?, NULL, created_at - 1, aside FROM messages WHERE owner_sub = ? AND id = ? AND content = '' AND interrupted = 0`,
    )
    .bind(messageId, asked, owner, replyId)

export const dropDraft = (db: D1Database, owner: string, replyId: string) => db.prepare(`DELETE FROM reply_drafts WHERE owner_sub = ? AND id = ?`).bind(owner, replyId)

/** Writes down what `read` gives, as often as is cheap, until it is closed. */
export function keepDraft(db: D1Database, owner: string, replyId: string, read: () => ReplyDraft, every = EVERY): { close: () => Promise<void> } {
  let closed = false
  let last = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: Promise<void> = Promise.resolve()
  const write = async () => {
    const began = Date.now()
    try {
      const { text, steps, durationMs, ...spent } = read()
      const kept = JSON.stringify(steps)
      const seen = `${text}\n${kept}`
      if (seen !== last) {
        // Only an update: a chat that was deleted meanwhile must not leave its words here.
        await db
          .prepare(`UPDATE reply_drafts SET text = ?, steps = ?, duration_ms = ?, spent = ?, saved_at = ? WHERE owner_sub = ? AND id = ?`)
          .bind(text, kept, durationMs, JSON.stringify(spent), now(), owner, replyId)
          .run()
        last = seen
      }
    } catch (error) {
      console.error('Could not keep a running reply', error)
    }
    if (!closed) plan(Math.max(every, (Date.now() - began) * SHARE))
  }
  const plan = (ms: number) => {
    timer = setTimeout(() => (writing = write()), ms)
  }
  plan(every)
  return {
    async close() {
      closed = true
      clearTimeout(timer)
      await writing
      await dropDraft(db, owner, replyId).run()
    },
  }
}

const parse = <T>(value: string, otherwise: T): T => {
  try {
    return JSON.parse(value) as T
  } catch {
    return otherwise
  }
}
const ended = (step: ActivityStep): ActivityStep =>
  step.kind === 'tool' && (step.tool.status === 'running' || step.tool.status === 'pending') ? { ...step, tool: { ...step.tool, status: 'error', error: CUT_OFF } } : step

type DraftRow = { id: string; conversation_id: string; replaces: number; text: string; steps: string; duration_ms: number; spent: string; saved_at: number; asked: string; waiting: number; parted: number }

/** Puts the replies an earlier run of the app left unfinished into their chats, and says which chats got one. */
export async function recoverReplies(db: D1Database, owner: string): Promise<string[]> {
  const chats = new Set<string>()
  const rows = (
    await db
      .prepare(
        `SELECT d.*, EXISTS (SELECT 1 FROM messages m WHERE m.id = d.id AND m.owner_sub = d.owner_sub AND m.content = '' AND m.interrupted = 0) AS waiting,
           EXISTS (SELECT 1 FROM messages p JOIN messages m ON m.id = d.id WHERE p.owner_sub = d.owner_sub AND p.conversation_id = m.conversation_id AND p.meta = '${UNFINISHED_PART}' AND p.created_at >= m.created_at) AS parted
         FROM reply_drafts d WHERE d.owner_sub = ? AND d.boot != ?`,
      )
      .bind(owner, bootId())
      .all<DraftRow>()
  ).results
  for (const row of rows) {
    try {
      // The reply was saved, or its chat deleted, just before the end.
      if (!row.waiting) {
        await dropDraft(db, owner, row.id).run()
        continue
      }
      const steps = parse<ActivityStep[]>(row.steps, []).map(ended)
      // Nothing came of an attempt to replace an answer: that answer stands. Neither is ever removed here.
      if (row.replaces && !row.text.trim() && !steps.length) {
        // Text it wrote before a direction is in the chat already, and gets its question.
        await db.batch([...(row.parted && row.asked ? [askAgain(db, owner, row.id, id(), row.asked)] : []), db.prepare(`DELETE FROM messages WHERE owner_sub = ? AND id = ?`).bind(owner, row.id), ...(row.parted ? [] : [uncountReply(db, owner, row.id)]), dropDraft(db, owner, row.id)])
        continue
      }
      await saveActivity(db, owner, row.id, steps, row.duration_ms)
      const spent = parse<Omit<ReplyDraft, 'text' | 'steps' | 'durationMs'> | null>(row.spent, null)
      if (spent) await saveUsage(db, owner, row.id, spent.model, spent.usage, spent.cost, spent.work)
      await db.batch([
        ...(row.asked ? [askAgain(db, owner, row.id, id(), row.asked)] : []),
        db.prepare(`UPDATE messages SET content = ?, interrupted = 1, created_at = MAX(created_at, ?) WHERE owner_sub = ? AND id = ? AND content = '' AND interrupted = 0`).bind(row.text, row.saved_at, owner, row.id),
        dropDraft(db, owner, row.id),
      ])
      chats.add(row.conversation_id)
    } catch (error) {
      // It stays, and the next start tries again.
      console.error('Could not bring back an interrupted reply', error)
    }
  }
  return [...chats]
}

const recovered = scopedValue(() => false)

/** The same, before the first requests of a run are answered. Requests that come together may each do it, and each chat is named to one of them. */
export async function recoverOnce(db: D1Database, owner: string): Promise<string[]> {
  if (recovered.get()) return []
  const chats = await recoverReplies(db, owner)
  recovered.set(true)
  return chats
}
