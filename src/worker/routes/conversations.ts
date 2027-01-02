import { Hono } from 'hono'

import { CLAUDE_AGENT_MIX, DEFAULT_COMPACT_TOKENS, DEFAULT_EFFORT, effortNamed, isApprovalMode, isCostLimit, isEffortLevel, isModelMode, otherKind } from '../../shared/config'
import { AiError, capabilitiesOf, missingChatgptModel, resolveModel } from '../ai'
import { privateJson } from '../auth'
import { saveMode } from '../chatMode'
import { compactPoint, fromMessages, lastRequest, longestSummary, reserveOf, withLastWords, writeSummary } from '../compact'
import { messageForModel } from '../context'
import { deleteConversation, duplicateConversation } from '../conversationOps'
import { id, mapConversation, mapMessage, now } from '../db'
import type { AppContext } from '../env'
import { clearGoal, pauseGoal } from '../goals'
import { replies } from '../replyRegistry'
import { sideMeter } from '../sideUsage'
import { tellName } from '../title'
import { conversationUsage } from '../usage'

/** `/compact` keeps this many newest messages word for word. */

/** Roughly the prompt size in tokens, for the line a command leaves behind. */
const sizeOf = (texts: string[]) => Math.ceil(texts.reduce((total, text) => total + text.length, 0) / 4)
const short = (tokens: number) => (tokens >= 1_000 ? `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1)}k` : String(tokens))


/** The chats of the general list: the newest, and every pinned one however old. `?1` is the owner. */
export const LISTED_CHATS = `owner_sub = ?1 AND (pinned = 1 OR id IN (SELECT id FROM conversations WHERE owner_sub = ?1 ORDER BY updated_at DESC LIMIT 200))`

export const conversations = new Hono<AppContext>()

conversations.get('/', async (c) => {
  const owner = c.get('user').sub
  // A project's page also lists chats too old for the general list.
  const projectId = c.req.query('projectId')
  const found = projectId
    ? c.get('db').prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND project_id = ? ORDER BY updated_at DESC LIMIT 1000`).bind(owner, projectId)
    : c.get('db').prepare(`SELECT * FROM conversations WHERE ${LISTED_CHATS} ORDER BY updated_at DESC`).bind(owner)
  const rows = await found.all()
  const items = (rows.results as Record<string, unknown>[]).map(mapConversation).map((item) => {
    const reply = replies.current(item.id)
    return reply ? { ...item, working: true, needsApproval: reply.waiting } : item
  })
  return privateJson(c, { items })
})

// The person chose another permission mode in this chat. A running reply and
// the chat's helpers have it from their next call; Plan waits for the next
// message (chatMode.ts).
conversations.post('/:id/approvals', async (c) => {
  const owner = c.get('user').sub
  const conversationId = c.req.param('id')
  const { mode } = ((await c.req.json<unknown>().catch(() => null)) ?? {}) as { mode?: unknown }
  if (!isApprovalMode(mode)) return c.json({ error: 'mode', message: 'Choose Ask, Guarded, Auto or Plan.' }, 400)
  const row = await c.get('db').prepare(`SELECT id FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first()
  if (!row) return c.json({ error: 'not_found', message: 'This chat no longer exists.' }, 404)
  replies.choose(conversationId, mode)
  await saveMode(c.env, c.get('db'), owner, conversationId)
  return c.json({ mode })
})

// A reply row is created empty when generation starts (routes/chat.ts) and
// filled in at the end. One still empty this long after, with no draft of what
// it did (replyDrafts.ts), holds nothing; it is removed when the conversation is
// next read. A reply
// the user stopped is kept even without text: its timeline is what "continue"
// resumes from.
const ORPHAN_AFTER = 10 * 60_000

conversations.get('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const conversationId = c.req.param('id')
  // The reply being written now is empty too, however long it takes.
  const running = replies.current(conversationId)?.replyId ?? ''
  const orphaned = `SELECT id FROM messages WHERE owner_sub = ? AND conversation_id = ? AND role = 'assistant' AND content = '' AND interrupted = 0 AND created_at < ? AND id != ? AND id NOT IN (SELECT id FROM reply_drafts)`
  const [, , , , conversation, messages] = await db.batch([
    db.prepare(`DELETE FROM message_activity WHERE owner_sub = ? AND message_id IN (${orphaned})`).bind(owner, owner, conversationId, now() - ORPHAN_AFTER, running),
    db.prepare(`DELETE FROM message_meta WHERE owner_sub = ? AND message_id IN (${orphaned})`).bind(owner, owner, conversationId, now() - ORPHAN_AFTER, running),
    db.prepare(`DELETE FROM message_usage WHERE owner_sub = ? AND message_id IN (${orphaned})`).bind(owner, owner, conversationId, now() - ORPHAN_AFTER, running),
    db
      .prepare(`DELETE FROM messages WHERE owner_sub = ? AND conversation_id = ? AND role = 'assistant' AND content = '' AND interrupted = 0 AND created_at < ? AND id != ? AND id NOT IN (SELECT id FROM reply_drafts)`)
      .bind(owner, conversationId, now() - ORPHAN_AFTER, running),
    db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId),
    // The model's reasoning and tool calls come along, when the reply had any.
    db
      .prepare(
        `SELECT msg.*, meta.reasoning AS reasoning, meta.tools AS tools,
                act.steps AS activity_steps, act.duration_ms AS activity_duration,
                usage.prompt_tokens AS usage_prompt, usage.completion_tokens AS usage_completion,
                usage.cached_tokens AS usage_cached, usage.cache_write_tokens AS usage_cache_write,
                usage.reasoning_tokens AS usage_reasoning, usage.cost AS usage_cost, usage.speed AS usage_speed
         FROM messages msg
         LEFT JOIN message_meta meta ON meta.message_id = msg.id AND meta.owner_sub = msg.owner_sub
         LEFT JOIN message_activity act ON act.message_id = msg.id AND act.owner_sub = msg.owner_sub
         LEFT JOIN message_usage usage ON usage.message_id = msg.id AND usage.owner_sub = msg.owner_sub
         WHERE msg.owner_sub = ? AND msg.conversation_id = ?
           AND NOT (msg.role = 'assistant' AND msg.content = '' AND msg.interrupted = 0)
         ORDER BY msg.created_at ASC, msg.rowid ASC`,
      )
      .bind(owner, conversationId),
  ])
  if (!conversation.results[0]) return c.json({ error: 'Not found.' }, 404)
  const marks = await db
    .prepare(`SELECT id, kind, text, created_at FROM conversation_marks WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC`)
    .bind(owner, conversationId)
    .all<{ id: string; kind: string; text: string; created_at: number }>()
  return privateJson(c, {
    conversation: mapConversation(conversation.results[0] as Record<string, unknown>),
    messages: (messages.results as Record<string, unknown>[]).map(mapMessage),
    marks: (marks.results ?? []).map((mark) => ({ id: mark.id, kind: mark.kind, text: mark.text, createdAt: Number(mark.created_at) })),
  })
})

// What the chat has spent and how full its context is, for the meter in its header.
conversations.get('/:id/usage', async (c) => {
  // The window comes from the models list. A slow API must not hold the meter
  // up: without it the limit is the one chosen in Settings.
  const windowOf = async (model: string) => {
    const known = resolveModel(c.env, c.get('user').sub, model).then((target) => (target ? capabilitiesOf(c.env, target) : undefined))
    return (await Promise.race([known, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1_500))]))?.context ?? 0
  }
  const usage = await conversationUsage(c.get('db'), c.get('user').sub, c.req.param('id'), windowOf)
  return usage ? privateJson(c, usage) : c.json({ error: 'Not found.' }, 404)
})

conversations.post('/:id/duplicate', async (c) => {
  const [db, owner] = [c.get('db'), c.get('user').sub]
  // The copy may go on with a model of the other kind: Claude Agent, or one of this app's own.
  const input = await c.req.json<{ model?: unknown }>().catch(() => ({ model: undefined }))
  const target = input.model === undefined ? null : await resolveModel(c.env, owner, input.model)
  if (input.model !== undefined && !target) return c.json({ error: 'model', message: 'Unknown model.' }, 400)
  const conversation = await duplicateConversation(c.env, db, owner, c.req.param('id'))
  if (!conversation) return c.json({ error: 'Not found.' }, 404)
  if (target) {
    conversation.model = target.id
    await db.prepare(`UPDATE conversations SET model = ?, effort = '' WHERE owner_sub = ? AND id = ?`).bind(target.id, owner, conversation.id).run()
  }
  return privateJson(c, { conversation })
})

conversations.patch('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const conversationId = c.req.param('id')
  const input = await c.req.json<{ title?: unknown; model?: unknown; effort?: unknown; modelMode?: unknown; costLimit?: unknown; pinned?: unknown; projectId?: unknown; archived?: unknown; workdir?: unknown }>().catch(() => ({}) as {
    title?: unknown
    model?: unknown
    effort?: unknown
    modelMode?: unknown
    costLimit?: unknown
    pinned?: unknown
    projectId?: unknown
    archived?: unknown
    workdir?: unknown
  })
  const existing = await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<Record<string, unknown>>()
  if (!existing) return c.json({ error: 'Not found.' }, 404)
  // Null leaves it: the chat may be getting its name right now.
  let title: string | null = null
  if (input.title !== undefined) {
    if (typeof input.title !== 'string') return c.json({ error: 'Invalid title.' }, 400)
    title = input.title.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!title) return c.json({ error: 'Give the chat a title.' }, 400)
  }
  let model = existing.model as string
  if (input.model !== undefined) {
    const known = await resolveModel(c.env, owner, input.model)
    if (!known) return c.json({ error: 'Unknown model.' }, 400)
    if (otherKind(known.id, model) && (await db.prepare(`SELECT 1 FROM messages WHERE owner_sub = ? AND conversation_id = ? AND role = 'assistant' LIMIT 1`).bind(owner, existing.id).first())) return c.json({ error: 'model', message: CLAUDE_AGENT_MIX }, 400)
    model = known.id
  }
  // Chosen while a reply runs, it counts from the next one on.
  let effort = String(existing.effort ?? '')
  if (input.effort !== undefined) {
    const level = typeof input.effort === 'string' ? effortNamed(input.effort) : ''
    if (level !== DEFAULT_EFFORT && !isEffortLevel(level)) return c.json({ error: 'effort', message: 'Unknown thinking effort.' }, 400)
    effort = level === DEFAULT_EFFORT ? '' : level
  }
  // Another model goes on with Fast where it has that, and never by itself with persistent.
  let modelMode = isModelMode(existing.model_mode) ? existing.model_mode : ''
  let costLimit = Number(existing.cost_limit ?? 0)
  if (input.modelMode !== undefined) {
    if (input.modelMode !== '' && !isModelMode(input.modelMode)) return c.json({ error: 'mode', message: 'Unknown way to work.' }, 400)
    if (input.costLimit !== undefined && input.costLimit !== 0 && !isCostLimit(input.costLimit)) return c.json({ error: 'limit', message: 'Give the limit in dollars, above 0.' }, 400)
    modelMode = input.modelMode
    costLimit = modelMode === 'persistent' && isCostLimit(input.costLimit) ? input.costLimit : 0
  }
  const setsMode = input.modelMode !== undefined || (Boolean(modelMode) && model !== existing.model)
  if (setsMode && modelMode) {
    const target = await resolveModel(c.env, owner, model)
    const can = target && (await capabilitiesOf(c.env, target))
    if (!(modelMode === 'fast' ? can?.fast : input.modelMode === 'persistent' && can?.persistent)) {
      if (input.modelMode) return c.json({ error: 'mode', message: `${can?.name ?? target?.name ?? model} does not have this.` }, 400)
      modelMode = ''
    }
  }
  const chosenAt = input.model !== undefined || input.effort !== undefined ? now() : Number(existing.model_at ?? 0)
  // Null leaves these too: another request may be changing them.
  let pinned: boolean | null = null
  if (input.pinned !== undefined) {
    if (typeof input.pinned !== 'boolean') return c.json({ error: 'pinned', message: 'Pinned must be true or false.' }, 400)
    pinned = input.pinned
  }
  let archived: boolean | null = null
  if (input.archived !== undefined) {
    if (typeof input.archived !== 'boolean') return c.json({ error: 'archived', message: 'Archived must be true or false.' }, 400)
    archived = input.archived
  }
  let projectId: string | null = null
  if (input.projectId !== undefined) {
    if (input.projectId === null) projectId = null
    else if (typeof input.projectId === 'string') {
      const known = await db.prepare(`SELECT 1 FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, input.projectId).first()
      if (!known) return c.json({ error: 'project', message: 'This project no longer exists.' }, 404)
      projectId = input.projectId
    } else return c.json({ error: 'project', message: 'Invalid project.' }, 400)
  }
  // The folder this chat works in. Null clears it, which means the project's
  // folder, and with no project the whole computer.
  let workdir: string | null = null
  if (input.workdir !== undefined) {
    if (input.workdir === null) workdir = null
    else if (typeof input.workdir === 'string') {
      const folder = input.workdir.trim()
      if (!folder || folder.length > 500 || folder.includes('\0')) return c.json({ error: 'workdir', message: 'That folder path is not valid.' }, 400)
      workdir = folder
    } else return c.json({ error: 'workdir', message: 'Invalid folder.' }, 400)
  }
  await db
    .prepare(`UPDATE conversations SET title = COALESCE(?, title), titled = MAX(titled, ?), model = CASE WHEN ? THEN ? ELSE model END, effort = CASE WHEN ? THEN ? ELSE effort END, model_mode = CASE WHEN ? THEN ? ELSE model_mode END, cost_limit = CASE WHEN ? THEN ? ELSE cost_limit END, model_at = MAX(model_at, ?), pinned = COALESCE(?, pinned), project_id = CASE WHEN ? THEN ? ELSE project_id END, archived = COALESCE(?, archived), workdir = CASE WHEN ? THEN ? ELSE workdir END WHERE owner_sub = ? AND id = ?`)
    .bind(title, title === null ? 0 : 1, input.model === undefined ? 0 : 1, model, input.effort === undefined ? 0 : 1, effort, setsMode ? 1 : 0, modelMode, setsMode ? 1 : 0, modelMode === 'persistent' ? costLimit : 0, chosenAt, pinned === null ? null : Number(pinned), input.projectId === undefined ? 0 : 1, projectId, archived === null ? null : Number(archived), input.workdir === undefined ? 0 : 1, workdir, owner, conversationId)
    .run()
  if (title !== null) tellName(conversationId, title)
  // Put away with its goal: the reply that works on it stops too.
  if (archived && !existing.archived && (await pauseGoal(db, owner, conversationId, 'archived'))) replies.stop(conversationId)
  const row = await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<Record<string, unknown>>()
  return privateJson(c, { conversation: mapConversation(row!) })
})

// What the next reply may see. The messages themselves are never deleted, so
// read_history keeps working after any of these.
conversations.post('/:id/context', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const conversationId = c.req.param('id')
  const row = await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<Record<string, unknown>>()
  if (!row) return c.json({ error: 'Not found.' }, 404)
  const input = await c.req.json<{ action?: unknown; keep?: unknown; focus?: unknown }>().catch(() => ({}) as { action?: unknown; keep?: unknown; focus?: unknown })
  const action = input.action
  if (action !== 'compact' && action !== 'cut' && action !== 'clear') return c.json({ error: 'Unknown context action.' }, 400)

  // Work as well as words: a compacted message's thinking and tool calls are
  // folded into the summary, not silently dropped.
  const messageRows = (
    await db
      .prepare(
        `SELECT msg.*, meta.reasoning AS reasoning, meta.tools AS tools,
                act.steps AS activity_steps, act.duration_ms AS activity_duration
         FROM messages msg
         LEFT JOIN message_meta meta ON meta.message_id = msg.id AND meta.owner_sub = msg.owner_sub
         LEFT JOIN message_activity act ON act.message_id = msg.id AND act.owner_sub = msg.owner_sub
         WHERE msg.owner_sub = ? AND msg.conversation_id = ?
           AND (msg.content <> '' OR act.message_id IS NOT NULL OR meta.message_id IS NOT NULL)
         ORDER BY msg.created_at ASC, msg.rowid ASC`,
      )
      .bind(owner, conversationId)
      .all<Record<string, unknown>>()
  ).results ?? []
  const messages = messageRows.map(mapMessage)
  const summaryText = typeof row.summary === 'string' ? row.summary : ''
  const summaryUpTo = Number(row.summary_up_to ?? 0)
  // What the model still sees word for word: not what was summed up, cut or
  // cleared, and no asides.
  const active = messages.filter((message) => !message.aside && message.createdAt > summaryUpTo)
  const before = sizeOf([summaryText, ...active.map((message) => messageForModel(message))])
  const mark = (kind: string, text: string) =>
    db
      .prepare(`INSERT INTO conversation_marks (id, owner_sub, conversation_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(id(), owner, conversationId, kind, text, now())
      .run()

  if (action === 'clear') {
    await clearGoal(db, owner, conversationId)
    // Everything said so far leaves the prompt; the newest of it is the floor.
    const floor = messages.reduce((newest, message) => Math.max(newest, message.createdAt), Math.max(now(), summaryUpTo)) + 1
    await db.prepare(`UPDATE conversations SET summary = '', summary_up_to = ? WHERE owner_sub = ? AND id = ?`).bind(floor, owner, conversationId).run()
    await mark('clear', `Context cleared · ${short(before)} in → 0 out`)
    const updated = await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<Record<string, unknown>>()
    return privateJson(c, { conversation: mapConversation(updated!), cleared: active.length })
  }

  if (action === 'cut') {
    const keep = typeof input.keep === 'number' && Number.isFinite(input.keep) ? Math.trunc(input.keep) : NaN
    if (!Number.isFinite(keep) || keep < 1) return c.json({ error: 'usage', message: 'Use /cut <n>, where n is 1 or more.' }, 400)
    if (keep >= active.length) {
      return privateJson(c, { conversation: mapConversation(row), cut: 0, kept: active.length })
    }
    // The newest dropped message becomes the floor: everything up to it leaves.
    const boundary = active[active.length - keep - 1]
    const floor = boundary.createdAt
    // Another window may have moved it further.
    const cut = await db.prepare(`UPDATE conversations SET summary = '', summary_up_to = ? WHERE owner_sub = ? AND id = ? AND summary_up_to = ?`).bind(floor, owner, conversationId, summaryUpTo).run()
    if (!cut.meta.changes) return c.json({ error: 'changed', message: 'Nothing was cut, because the context changed meanwhile. Try again.' }, 409)
    const after = sizeOf(active.slice(-keep).map((message) => messageForModel(message)))
    await mark('cut', `Cut ${active.length - keep} messages · ${short(before)} in → ${short(after)} out`)
    const updated = await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<Record<string, unknown>>()
    return privateJson(c, { conversation: mapConversation(updated!), cut: active.length - keep, kept: keep })
  }

  // compact: the chat's own model sums everything up, and the next reply goes on from there.
  if (active.length < 2) return privateJson(c, { conversation: mapConversation(row), summarized: 0, kept: active.length })
  const model = await resolveModel(c.env, owner, row.model)
  if (!model) return c.json({ error: 'summary', message: (await missingChatgptModel(c.env, owner, row.model)) ?? 'This chat\'s model is no longer connected. Choose another model, then compact.' }, 400)
  if (model.kind === 'agent') return c.json({ error: 'summary', message: 'Claude keeps its own record of this chat and compacts it by itself when it gets long.' }, 400)
  const window = (await capabilitiesOf(c.env, model))?.context ?? 0
  const settings = await db.prepare(`SELECT compact_at FROM user_settings WHERE owner_sub = ?`).bind(owner).first<{ compact_at: number }>()
  const covered = active.at(-1)!.createdAt
  // Its last request, with the results of its tools and in the provider's cache; out of the database after a restart.
  const last = lastRequest(conversationId, model.id, summaryUpTo, active)
  let written: string
  try {
    const text = await writeSummary(c.env, {
      model, messages: last?.messages ?? fromMessages(active, summaryText), tools: last?.tools, session: conversationId,
      effort: last ? last.effort : isEffortLevel(row.effort) ? row.effort : undefined,
      focus: typeof input.focus === 'string' ? input.focus : '',
      room: window && window - Math.min(20_000, Math.round(reserveOf(window) * 0.6)),
      longest: longestSummary(compactPoint(Number(settings?.compact_at) || DEFAULT_COMPACT_TOKENS, window)),
      spent: sideMeter(c.env, db, owner, { conversationId, kind: 'summary', model: model.id }),
    })
    written = withLastWords(text, active)
  } catch (error) {
    if (!(error instanceof AiError)) throw error
    return c.json({ error: 'summary', message: `The chat was not compacted. ${error.message}` }, 502)
  }
  // Writing the summary takes a while. A context cleared, cut or compacted
  // meanwhile stands, and so does an edit of what was summed up.
  const still = new Map(
    (
      await db
        .prepare(`SELECT id, content FROM messages WHERE owner_sub = ? AND id IN (SELECT value FROM json_each(?))`)
        .bind(owner, JSON.stringify(active.map((message) => message.id)))
        .all<{ id: string; content: string }>()
    ).results.map((message) => [message.id, message.content]),
  )
  const saved =
    active.every((message) => still.get(message.id) === message.content) &&
    (await db.prepare(`UPDATE conversations SET summary = ?, summary_up_to = ? WHERE owner_sub = ? AND id = ? AND summary = ? AND summary_up_to = ?`).bind(written, covered, owner, conversationId, summaryText, summaryUpTo).run()).meta.changes
  if (!saved) return c.json({ error: 'changed', message: 'The chat was not compacted. Its context changed while the summary was being written, and that change stands.' }, 409)
  const after = sizeOf([written])
  await mark('compact', `${short(before)} in → ${short(after)} out`)
  const updated = await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<Record<string, unknown>>()
  return privateJson(c, { conversation: mapConversation(updated!), summarized: active.length, kept: 0 })
})

conversations.delete('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const conversationId = c.req.param('id')
  await deleteConversation(c.env, db, owner, conversationId)
  return privateJson(c, { ok: true, at: now() })
})
