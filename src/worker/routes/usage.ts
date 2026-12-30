// What /usage shows: GET /api/usage/report and GET /api/usage/limits. The plan's
// limits come from OpenCode, so they are asked for apart from the report.

import { Hono } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { planLimits } from '../planLimits'
import { usageReport } from '../usageReport'

export const usage = new Hono<AppContext>()

const DAY = 86_400_000

usage.get('/report', async (c) => {
  const now = Date.now()
  // The person's own midnight, first day of the week and of the month.
  const start = (name: string, days: number) => {
    const at = Number(c.req.query(name))
    return Number.isFinite(at) && at > now - 40 * DAY && at <= now ? at : now - days * DAY
  }
  return privateJson(
    c,
    await usageReport(c.env, c.get('db'), c.get('user').sub, { chat: c.req.query('chat') ?? null, day: start('day', 1), week: start('week', 7), month: start('month', 30) }),
  )
})

usage.get('/limits', async (c) => privateJson(c, { limits: await planLimits(c.env, c.get('user').sub) }))
