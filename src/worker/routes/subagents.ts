// The app's read-only window into subagents: the list for a chat, one
// transcript, and the answer to a helper's tool request. Everything that
// changes a subagent (start, stop, resume, new task, delete) is done by the
// agent through its tools, not from here.

import { Hono } from 'hono'

import { now } from '../db'
import type { AppContext } from '../env'
import { getSubagent, listSubagents } from '../subagents'

export const subagents = new Hono<AppContext>()

subagents.get('/', async (c) => {
  const owner = c.get('user').sub
  const conversationId = c.req.query('conversationId') ?? ''
  if (!conversationId) return c.json({ error: 'conversation', message: 'Say which chat.' }, 400)
  const items = await listSubagents(c.get('db'), owner, conversationId)
  c.header('Cache-Control', 'private, no-store')
  return c.json({ items })
})

subagents.get('/:id', async (c) => {
  const detail = await getSubagent(c.get('db'), c.get('user').sub, c.req.param('id'))
  if (!detail) return c.json({ error: 'not_found', message: 'That subagent is not here any more.' }, 404)
  c.header('Cache-Control', 'private, no-store')
  return c.json(detail)
})

// POST /api/subagents/:id/approvals/:approvalId: the person's answer to a
// helper's dangerous tool. The waiting run polls the row and then continues.
subagents.post('/:id/approvals/:approvalId', async (c) => {
  const owner = c.get('user').sub
  const subagentId = c.req.param('id')
  const approvalId = c.req.param('approvalId')
  const body = await c.req.json<{ decision?: unknown }>().catch(() => ({}) as { decision?: unknown })
  const decision = body.decision === 'approve' ? 'approve' : body.decision === 'deny' ? 'deny' : null
  if (!decision) return c.json({ error: 'decision', message: 'Choose approve or deny.' }, 400)
  const result = await c
    .get('db')
    .prepare(
      `UPDATE subagent_approvals SET decision = ?, decided_at = ?
       WHERE owner_sub = ? AND subagent_id = ? AND id = ? AND decision IS NULL`,
    )
    .bind(decision, now(), owner, subagentId, approvalId)
    .run()
  if (!result.meta.changes) return c.json({ error: 'not_found', message: 'That request is no longer waiting.' }, 404)
  return c.json({ ok: true })
})
