// /api/schedules: the Scheduled page, and the desktop service's tick.

import { Hono, type Context } from 'hono'

import { privateJson } from '../auth'
import type { TaskRuntime } from '../backgroundTasks'
import type { AppContext } from '../env'
import { tickGoals } from '../goals'
import { refusePhoneFolders } from '../phoneFolders'
import type { Schedule } from '../../shared/schedules'
import { createSchedule, deleteSchedule, draftSchedule, folderOf, listSchedules, loadSchedule, runNow, tick, untilSaved, updateSchedule } from '../schedules'

export const schedules = new Hono<AppContext>()

const runtimeOf = (c: Context<AppContext>): TaskRuntime => ({
  env: c.env,
  db: c.get('db'),
  owner: c.get('user').sub,
  waitUntil: (promise) => c.executionCtx.waitUntil(promise),
})
const body = (c: Context<AppContext>) => c.req.json<unknown>().catch(() => null)
const invalid = (c: Context<AppContext>, message: string) => c.json({ error: 'schedule', message }, 400)
const gone = (c: Context<AppContext>) => c.json({ error: 'not_found', message: 'This scheduled task no longer exists.' }, 404)

/** What to answer a phone that names a folder it may not; one the task has already is no question. */
async function refuseFolders(c: Context<AppContext>, input: unknown, { projectId, workdir }: Pick<Schedule, 'projectId' | 'workdir'>, existing: Schedule | null) {
  if (!(input as { startedBy?: unknown } | null)?.startedBy) return null
  const [db, { sub: owner }] = [c.get('db'), c.get('user')]
  const project = projectId && projectId !== existing?.projectId ? await folderOf(db, owner, { projectId, workdir: null }) : null
  return await refusePhoneFolders(c.env, db, owner, [workdir === existing?.workdir ? null : workdir, project])
}

schedules.get('/', async (c) => privateJson(c, { items: await listSchedules(c.get('db'), c.get('user').sub) }))

schedules.post('/', async (c) => {
  const input = await body(c)
  const draft = await draftSchedule(c.env, c.get('db'), c.get('user').sub, input, null)
  if (typeof draft === 'string') return invalid(c, draft)
  const refused = await refuseFolders(c, input, draft.fields, null)
  if (refused) return c.json(refused.body, refused.status)
  const schedule = await createSchedule(c.get('db'), c.get('user').sub, draft)
  return typeof schedule === 'string' ? invalid(c, schedule) : privateJson(c, { schedule })
})

schedules.post('/tick', async (c) => {
  const runtime = runtimeOf(c)
  runtime.waitUntil(tickGoals(runtime).catch((error) => console.error('Could not look at the goals', error)))
  return privateJson(c, await tick(runtime))
})

schedules.patch('/:id', async (c) => {
  const { sub: owner } = c.get('user')
  const input = await body(c)
  const answer = await untilSaved(async () => {
    const existing = await loadSchedule(c.get('db'), owner, c.req.param('id'))
    if (!existing) return gone(c)
    const draft = await draftSchedule(c.env, c.get('db'), owner, input, existing)
    if (typeof draft === 'string') return invalid(c, draft)
    const refused = await refuseFolders(c, input, draft.fields, existing)
    if (refused) return c.json(refused.body, refused.status)
    const schedule = await updateSchedule(c.get('db'), owner, existing, draft)
    return typeof schedule === 'symbol' ? schedule : schedule ? privateJson(c, { schedule }) : gone(c)
  })
  return typeof answer === 'string' ? c.json({ error: 'busy', message: answer }, 409) : answer
})

schedules.post('/:id/run', async (c) => {
  const schedule = await loadSchedule(c.get('db'), c.get('user').sub, c.req.param('id'))
  if (!schedule) return gone(c)
  if (!(await runNow(runtimeOf(c), schedule))) return c.json({ error: 'running', message: 'This task is still running.' }, 409)
  return privateJson(c, { schedule: await loadSchedule(c.get('db'), c.get('user').sub, schedule.id) })
})

schedules.delete('/:id', async (c) => ((await deleteSchedule(c.get('db'), c.get('user').sub, c.req.param('id'))) ? privateJson(c, { ok: true }) : gone(c)))
