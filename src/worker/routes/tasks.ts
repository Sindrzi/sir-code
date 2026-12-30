// POST /api/tasks/detach: the person moves one running tool call to the
// background. The reply sees the mark within a moment and goes on without it.

import { Hono } from 'hono'

import type { AppContext } from '../env'
import { replies } from '../replyRegistry'

export const tasks = new Hono<AppContext>()

tasks.post('/detach', async (c) => {
  const input = await c.req.json<{ replyId?: unknown; callId?: unknown }>().catch(() => ({}) as { replyId?: unknown; callId?: unknown })
  if (typeof input.replyId !== 'string' || typeof input.callId !== 'string' || !replies.detach(input.replyId, input.callId)) {
    return c.json({ error: 'finished', message: 'This has already finished or cannot run in the background.' }, 409)
  }
  return c.json({ ok: true })
})
