// POST /api/plans/:id: the person's decision on a plan the model presented.
// The waiting reply polls the row this writes, then switches mode or keeps
// planning.

import { Hono } from 'hono'

import type { PlanDecision } from '../../shared/types'
import { now } from '../db'
import type { AppContext } from '../env'
import { parsePlanDecision } from '../planMode'

export const plans = new Hono<AppContext>()

plans.post('/:id', async (c) => {
  const owner = c.get('user').sub
  const requestId = c.req.param('id')
  if (!requestId || requestId.length > 200) return c.json({ error: 'plans', message: 'Unknown plan.' }, 400)
  const answer = parsePlanDecision(await c.req.json<unknown>().catch(() => null))
  if (!answer) return c.json({ error: 'decision', message: 'Choose what to do with the plan.' }, 400)

  await c
    .get('db')
    .prepare(
      `INSERT INTO plan_decisions (id, owner_sub, decision, feedback, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET decision = excluded.decision, feedback = excluded.feedback, created_at = excluded.created_at
       WHERE plan_decisions.owner_sub = excluded.owner_sub`,
    )
    .bind(requestId, owner, answer.decision, answer.feedback, now())
    .run()
  return c.json({ ok: true })
})

/** The decision for one plan, once: the row goes when the reply has it. Null while there is none. */
export async function takePlanDecision(db: D1Database, owner: string, requestId: string): Promise<{ decision: PlanDecision; feedback: string; at: number } | null> {
  const row = await db
    .prepare(`DELETE FROM plan_decisions WHERE owner_sub = ? AND id = ? RETURNING decision, feedback, created_at`)
    .bind(owner, requestId)
    .first<{ decision: string; feedback: string; created_at: number }>()
  const answer = row && parsePlanDecision(row)
  return answer ? { ...answer, at: Number(row.created_at) } : null
}
