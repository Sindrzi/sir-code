// POST /api/phone-jobs/:id/take    the program and the files it may need; 409 when another phone has it
// POST /api/phone-jobs/:id/alive   the phone still works on it; 410 when nobody waits for it any more
// PUT  /api/phone-jobs/:id/file    a file the program wrote, ?path= in the chat's files
// POST /api/phone-jobs/:id/done    what it printed, how it failed and the pictures to look at
//
// Only the cloud has such jobs (electron/remote/routes.mjs, src/worker/cloud/door.ts).

import { Hono } from 'hono'

import type { AppContext } from '../env'
import { endJob, jobAlive, saveJobFile, takeJob } from '../phoneJobs'

export const phoneJobs = new Hono<AppContext>()

const OVER = { error: 'over', message: 'Nobody waits for this program any more.' }

phoneJobs.post('/:id/take', async (c) => {
  const job = await takeJob(c.env, c.req.param('id'))
  return job ? c.json(job) : c.json({ error: 'taken', message: 'Another phone runs it, or it is over.' }, 409)
})
phoneJobs.post('/:id/alive', (c) => (jobAlive(c.req.param('id')) ? c.json({ ok: true }) : c.json(OVER, 410)))
phoneJobs.put('/:id/file', async (c) => ((await saveJobFile(c.env, c.req.param('id'), c.req.query('path') ?? '', await c.req.arrayBuffer())) ? c.json({ ok: true }) : c.json(OVER, 410)))
phoneJobs.post('/:id/done', async (c) => (endJob(c.req.param('id'), await c.req.json().catch(() => null)) ? c.json({ ok: true }) : c.json(OVER, 410)))
