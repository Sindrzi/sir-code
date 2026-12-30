// Undoing what a reply did to files: what is kept, what an undo would do, and
// the undo itself. The files and the decisions are the desktop service's.

import { Hono, type Context } from 'hono'

import { undoMark, type CheckpointList, type CheckpointPlan, type CheckpointResult } from '../../shared/checkpoints'
import type { ConversationMark } from '../../shared/types'
import { privateJson } from '../auth'
import { askCheckpoints, chatFolder } from '../checkpoints'
import { id, now } from '../db'
import type { AppContext } from '../env'
import { pauseForUndo } from '../goals'
import { opened, replies } from '../replyRegistry'
import { listSubagents } from '../subagents'

const OFFLINE = { error: 'offline', message: 'Open the Sir Code desktop app to reach the files on this computer.' }

export const checkpoints = new Hono<AppContext>()

const ownChat = async (c: Context<AppContext>, chat: string) =>
  Boolean(await c.get('db').prepare(`SELECT 1 FROM conversations WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, chat).first())

checkpoints.get('/:conversationId', async (c) => {
  const chat = c.req.param('conversationId')
  if (!(await ownChat(c, chat))) return c.json({ error: 'not_found', message: 'That chat is gone.' }, 404)
  const list = await askCheckpoints<CheckpointList & { error?: string }>(c.env, 'list', { chat })
  // Without the desktop app there is simply nothing to offer.
  return privateJson(c, { messages: list?.messages ?? [], ...(list ? {} : { offline: true }) })
})

checkpoints.post('/:conversationId/restore', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const chat = c.req.param('conversationId')
  const root = await chatFolder(db, owner, chat)
  if (root === undefined) return c.json({ error: 'not_found', message: 'That chat is gone.' }, 404)
  const input = await c.req.json<{ messageId?: unknown; files?: unknown; dryRun?: unknown }>().catch(() => ({}) as { messageId?: unknown; files?: unknown; dryRun?: unknown })
  if (typeof input.messageId !== 'string' || (input.files !== undefined && !Array.isArray(input.files))) {
    return c.json({ error: 'input', message: 'Name the message, and files as a list.' }, 400)
  }
  const wanted = { message: input.messageId, ...(input.files ? { files: input.files } : {}) }
  if (input.dryRun === true) {
    const plan = await askCheckpoints<CheckpointPlan & { error?: string }>(c.env, 'restore', { chat, root, ...wanted, dryRun: true }, 60_000)
    if (!plan) return c.json(OFFLINE, 503)
    return plan.error ? c.json({ error: 'undo', message: plan.error }, 400) : privateJson(c, plan)
  }

  // Before the looks below, so that the goal starts nothing after them.
  const goOn = await pauseForUndo(db, owner, chat)
  let undone = false
  try {
    replies.overtake(chat)
    const running = replies.current(chat)
    if (running?.overtaken) await opened(running)
    if (replies.current(chat)) return c.json({ error: 'busy', message: 'This chat is replying. Stop the reply or wait for it, then undo.' }, 409)
    if ((await listSubagents(db, owner, chat)).some((helper) => helper.status === 'running')) {
      return c.json({ error: 'busy', message: 'A helper of this chat is still working. Stop it or wait for it, then undo.' }, 409)
    }
    const answer = await askCheckpoints<CheckpointResult & { error?: string }>(c.env, 'restore', { chat, root, ...wanted, dryRun: false }, 300_000)
    if (!answer) return c.json(OFFLINE, 503)
    if (answer.error) return c.json({ error: 'undo', message: answer.error }, 400)
    if (!answer.undoId) return privateJson(c, answer)
    undone = true
    const mark: ConversationMark = { id: id(), kind: 'undo', text: undoMark(input.messageId.startsWith('undo-') ? 'undo' : 'reply', answer.done), createdAt: now() }
    await db
      .prepare(`INSERT INTO conversation_marks (id, owner_sub, conversation_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(mark.id, owner, chat, mark.kind, mark.text, mark.createdAt)
      .run()
    return privateJson(c, { ...answer, mark })
  } finally {
    if (!undone) await goOn()
  }
})
