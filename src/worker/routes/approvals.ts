// POST /api/approvals/:id: the person's answer to "may this tool run?". A reply
// that is waiting for it polls the row this writes, then runs or skips the tool.

import { Hono } from 'hono'

import { now } from '../db'
import type { AppContext } from '../env'

/** A yes from a phone: enough for one call, not for what the computer runs from then on. */
export const PHONE_APPROVED = 'approve-phone'

export const approvals = new Hono<AppContext>()

approvals.post('/:id', async (c) => {
  const owner = c.get('user').sub
  const approvalId = c.req.param('id')
  if (!approvalId || approvalId.length > 200) return c.json({ error: 'approval', message: 'Unknown approval.' }, 400)
  const body = await c.req.json<{ decision?: unknown; fromPhone?: unknown }>().catch(() => ({}) as { decision?: unknown; fromPhone?: unknown })
  const decision = body.decision === 'approve' ? (body.fromPhone ? PHONE_APPROVED : 'approve') : body.decision === 'deny' ? 'deny' : null
  if (!decision) return c.json({ error: 'decision', message: 'Choose approve or deny.' }, 400)

  await c
    .get('db')
    .prepare(
      `INSERT INTO tool_approvals (id, owner_sub, decision, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET decision = excluded.decision, created_at = excluded.created_at`,
    )
    .bind(approvalId, owner, decision, now())
    .run()
  return c.json({ ok: true })
})
