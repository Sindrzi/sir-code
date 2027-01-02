// Conversation operations shared by the HTTP routes and the agent's chat
// tools, so both remove exactly the same rows and stop the same helpers.

import type { Conversation } from '../shared/types'
import { id, mapConversation, now } from './db'
import { dropTasks } from './backgroundTasks'
import { chatPlace } from '../shared/chatPlace'
import { copyChatFiles, forgetChatFiles } from './chatFolders'
import { askCheckpoints } from './checkpoints'
import type { Env } from './env'
import { dropGoals } from './goals'
import { stopAndWait } from './replyRegistry'
import { dropSecrets } from './secrets'
import { abortSubagentRun } from './subagents'

/**
 * Copies a chat and its visible history. Pending queue items, subagents and a
 * reply that is being written stay with the original; a copy is a fresh chat
 * with the same messages, marks and per-message usage, not a second running
 * session. Directions come along as done, for the pictures sent with them.
 */
export async function duplicateConversation(env: Env, db: D1Database, owner: string, conversationId: string): Promise<Conversation | null> {
  const row = await db
    .prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`)
    .bind(owner, conversationId)
    .first<Record<string, unknown>>()
  if (!row) return null

  const messages = (
    await db
      .prepare(
        `SELECT id, role, content, model, interrupted, created_at, aside, kind, meta, files_changed
         FROM messages WHERE owner_sub = ? AND conversation_id = ? AND NOT (role = 'assistant' AND content = '' AND interrupted = 0) ORDER BY created_at ASC, rowid ASC`,
      )
      .bind(owner, conversationId)
      .all<{
        id: string
        role: string
        content: string
        model: string | null
        interrupted: number
        created_at: number
        aside: number
        kind: string
        meta: string
        files_changed: number
      }>()
  ).results ?? []
  const oldIds = messages.map((message) => message.id)
  const ids = new Map(oldIds.map((oldId) => [oldId, id()]))
  // Newer than all it brings, which is how the usage reports tell it apart.
  const at = messages.reduce((newest, message) => Math.max(newest, Number(message.created_at) + 1), now())
  const nextId = id()
  // Its messages name the files by their path, which is another one in the copy.
  const [from, to] = [chatPlace(conversationId), chatPlace(nextId)]
  const copied = from && to && (await copyChatFiles(env, conversationId, nextId))
  const moved = (text: string) => (copied && text ? text.replaceAll(from, to) : text)
  const title = `${String(row.title).replace(/\s+$/, '').slice(0, 72)} (copy)`
  const statements = [
    db
      .prepare(
        `INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, project_id, workdir, pinned, titled, summary, summary_up_to, tokens, cost, imported_at, imported_from, approvals, effort, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, 0, 0, ?, ?, ?, ?, ?)`,
      )
      .bind(
        nextId,
        owner,
        title,
        row.model,
        at,
        at,
        row.project_id ?? null,
        typeof row.workdir === 'string' && row.workdir.trim() ? row.workdir.trim() : null,
        moved(String(row.summary ?? '')),
        Number(row.summary_up_to ?? 0),
        // Copying an imported chat makes nothing in it more trusted.
        Number(row.imported_at ?? 0),
        row.imported_from ?? '',
        row.imported_at ? 'ask' : '',
        row.effort ?? '',
        row.kind ?? '',
      ),
    db
      .prepare(`INSERT INTO chat_pictures (owner_sub, conversation_id, picture_id, part, media_type, data) SELECT owner_sub, ?, picture_id, part, media_type, data FROM chat_pictures WHERE owner_sub = ? AND conversation_id = ?`)
      .bind(nextId, owner, conversationId),
    ...messages.map((message) =>
      db
        .prepare(
          `INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, interrupted, created_at, aside, kind, meta, files_changed)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(ids.get(message.id), owner, nextId, message.role, moved(message.content), message.model, message.interrupted, message.created_at, message.aside, message.kind, message.meta, message.files_changed),
    ),
  ]
  // The database copies their pictures itself.
  const directions = await db
    .prepare(`SELECT id, reply_id, message_id FROM turn_steering WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC`)
    .bind(owner, conversationId)
    .all<{ id: string; reply_id: string; message_id: string }>()
  for (const direction of directions.results ?? []) {
    const messageId = ids.get(direction.message_id)
    if (!messageId) continue
    // Its reply may still be running, and then is not in the copy.
    if (!ids.has(direction.reply_id)) ids.set(direction.reply_id, id())
    statements.push(
      db
        .prepare(`INSERT INTO turn_steering (id, owner_sub, conversation_id, reply_id, message_id, images, created_at, taken, kind) SELECT ?, owner_sub, ?, ?, ?, images, created_at, 1, kind FROM turn_steering WHERE owner_sub = ? AND id = ?`)
        .bind(id(), nextId, ids.get(direction.reply_id), messageId, owner, direction.id),
    )
  }
  const marks = await db
    .prepare(`SELECT kind, text, created_at FROM conversation_marks WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC`)
    .bind(owner, conversationId)
    .all<{ kind: string; text: string; created_at: number }>()
  for (const mark of marks.results ?? []) {
    statements.push(
      db
        .prepare(`INSERT INTO conversation_marks (id, owner_sub, conversation_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(id(), owner, nextId, mark.kind, mark.text, mark.created_at),
    )
  }
  if (oldIds.length) {
    // One value for all: D1 takes at most 100 of them.
    const those = JSON.stringify(oldIds)
    const [meta, activity, usage] = await Promise.all([
      db
        .prepare(`SELECT message_id, reasoning, tools FROM message_meta WHERE owner_sub = ? AND message_id IN (SELECT value FROM json_each(?))`)
        .bind(owner, those)
        .all<{ message_id: string; reasoning: string; tools: string }>(),
      db
        .prepare(`SELECT message_id, steps, duration_ms FROM message_activity WHERE owner_sub = ? AND message_id IN (SELECT value FROM json_each(?))`)
        .bind(owner, those)
        .all<{ message_id: string; steps: string; duration_ms: number }>(),
      db
        .prepare(
          `SELECT message_id, model, prompt_tokens, completion_tokens, cached_tokens,
                  cache_write_tokens, reasoning_tokens, tool_calls, tool_tokens, cost, speed
           FROM message_usage WHERE owner_sub = ? AND message_id IN (SELECT value FROM json_each(?))`,
        )
        .bind(owner, those)
        .all<{
          message_id: string
          model: string
          prompt_tokens: number
          completion_tokens: number
          cached_tokens: number
          cache_write_tokens: number
          reasoning_tokens: number
          tool_calls: number
          tool_tokens: number
          cost: number
          speed: string
        }>(),
    ])
    for (const item of meta.results ?? []) {
      statements.push(
        db
          .prepare(`INSERT INTO message_meta (message_id, owner_sub, reasoning, tools) VALUES (?, ?, ?, ?)`)
          .bind(ids.get(item.message_id), owner, item.reasoning, moved(item.tools)),
      )
    }
    for (const item of activity.results ?? []) {
      statements.push(
        db
          .prepare(`INSERT INTO message_activity (message_id, owner_sub, steps, duration_ms) VALUES (?, ?, ?, ?)`)
          .bind(ids.get(item.message_id), owner, moved(item.steps), item.duration_ms),
      )
    }
    for (const item of usage.results ?? []) {
      statements.push(
        db
          .prepare(          `INSERT INTO message_usage (message_id, owner_sub, model, prompt_tokens, completion_tokens, cached_tokens,
             cache_write_tokens, reasoning_tokens, tool_calls, tool_tokens, cost, speed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(
            ids.get(item.message_id),
            owner,
            item.model,
            item.prompt_tokens,
            item.completion_tokens,
            item.cached_tokens,
            item.cache_write_tokens,
            item.reasoning_tokens,
            item.tool_calls,
            item.tool_tokens,
            item.cost,
            item.speed,
          ),
      )
    }
  }
  await db.batch(statements)
  return mapConversation({ ...row, id: nextId, title, created_at: at, updated_at: at, pinned: 0, archived: 0, tokens: 0, cost: 0, approvals: 'ask' })
}

/** Removes every row of a chat, the chat's own last. */
export const chatRows = (db: D1Database, owner: string, conversationId: string): D1PreparedStatement[] => [
  db.prepare(`DELETE FROM subagent_queue WHERE owner_sub = ? AND subagent_id IN (SELECT id FROM subagents WHERE owner_sub = ? AND conversation_id = ?)`).bind(owner, owner, conversationId),
  db.prepare(`DELETE FROM subagent_approvals WHERE owner_sub = ? AND subagent_id IN (SELECT id FROM subagents WHERE owner_sub = ? AND conversation_id = ?)`).bind(owner, owner, conversationId),
  db.prepare(`DELETE FROM subagent_messages WHERE owner_sub = ? AND subagent_id IN (SELECT id FROM subagents WHERE owner_sub = ? AND conversation_id = ?)`).bind(owner, owner, conversationId),
  db.prepare(`DELETE FROM subagents WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db
    .prepare(`DELETE FROM message_activity WHERE owner_sub = ? AND message_id IN (SELECT id FROM messages WHERE owner_sub = ? AND conversation_id = ?)`)
    .bind(owner, owner, conversationId),
  db
    .prepare(`DELETE FROM message_meta WHERE owner_sub = ? AND message_id IN (SELECT id FROM messages WHERE owner_sub = ? AND conversation_id = ?)`)
    .bind(owner, owner, conversationId),
  db
    .prepare(`DELETE FROM message_usage WHERE owner_sub = ? AND message_id IN (SELECT id FROM messages WHERE owner_sub = ? AND conversation_id = ?)`)
    .bind(owner, owner, conversationId),
  db.prepare(`DELETE FROM message_usage WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM side_usage WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM messages WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM reply_drafts WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM claude_turns WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM conversation_marks WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM prompt_queue WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM turn_steering WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM chat_pictures WHERE owner_sub = ? AND conversation_id = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM permission_rules WHERE owner_sub = ? AND scope = 'chat' AND place = ?`).bind(owner, conversationId),
  db.prepare(`DELETE FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId),
]

/**
 * Deletes a chat and everything that belongs to it. The chat's subagent runs
 * are stopped first; their queue, approvals, transcripts and sessions go with
 * the chat, as do messages, context marks and the prompt queue.
 */
export async function deleteConversation(env: Env, db: D1Database, owner: string, conversationId: string): Promise<void> {
  // Before its reply ends, which would start the next one.
  await dropGoals(db, owner, conversationId)
  // One that does not stop in time clears up after itself (sweepDeleted).
  await stopAndWait(conversationId)
  await clearChat(env, db, owner, conversationId)
}

/** For a reply that ended after its chat was deleted: removes what it has written since. */
export async function sweepDeleted(env: Env, db: D1Database, owner: string, conversationId: string): Promise<void> {
  if (await db.prepare(`SELECT 1 FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first()) return
  await clearChat(env, db, owner, conversationId)
}

async function clearChat(env: Env, db: D1Database, owner: string, conversationId: string): Promise<void> {
  await dropTasks(env, db, owner, conversationId)
  await askCheckpoints(env, 'forget', { chat: conversationId }, 5_000)
  const helpers = await db
    .prepare(`SELECT id FROM subagents WHERE owner_sub = ? AND conversation_id = ?`)
    .bind(owner, conversationId)
    .all<{ id: string }>()
  for (const helper of helpers.results ?? []) abortSubagentRun(helper.id)
  await db.batch(chatRows(db, owner, conversationId))
  await dropSecrets(env, 'chat', conversationId)
  await forgetChatFiles(env, [conversationId])
}
