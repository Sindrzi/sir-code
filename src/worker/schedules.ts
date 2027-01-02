// Scheduled tasks. The desktop service calls tick() once a minute; what is due
// starts a chat through launchChat, like a chat the agent creates.
//
// next_run_at is the claim: whoever moves it on first starts the run, so two
// ticks at the same time start it once.

import { CLAUDE_AGENT_ONLY_CHATS, DEFAULT_APPROVALS, DEFAULT_EFFORT, DEFAULT_MODEL, MAX_MESSAGE_CHARS, effortLabel, effortNamed, isApprovalMode, isEffortLevel, parseClaudeAgentModelId } from '../shared/config'
import { isTimeZone, localTime, nextRun, zonedTime } from '../shared/cron'
import { MAX_FAILURES, repeatError, type Schedule, type ScheduleInput, type ScheduleStatus } from '../shared/schedules'
import { capabilitiesOf, missingChatgptModel, resolveModel } from './ai'
import type { TaskRuntime } from './backgroundTasks'
import { id, now, titleFrom } from './db'
import type { Env } from './env'
import { levelsOf, takesLevel } from './modelCatalog'
import { notifyPerson } from './notify'
import { replies } from './replyRegistry'
import { scoped } from './scope'
import { openFolder } from './service'
import { launchChat, type HeadlessResult } from './wake'

/** A run this late still happens, once; a later one is only marked missed. */
export const LATE_LIMIT = 24 * 60 * 60_000
const MAX_SCHEDULES = 100

type Row = Record<string, unknown>
const number = (value: unknown) => (value === null || value === undefined ? null : Number(value))

export function mapSchedule(r: Row): Schedule {
  const conversationId = (r.last_conversation_id as string | null) ?? null
  const status = String(r.last_status ?? '') as ScheduleStatus
  return {
    id: String(r.id),
    name: String(r.name),
    nameGiven: Boolean(r.name_given),
    prompt: String(r.prompt),
    cron: (r.cron as string | null) || null,
    runOnceAt: number(r.run_once_at),
    timezone: String(r.timezone),
    projectId: (r.project_id as string | null) ?? null,
    workdir: (r.workdir as string | null) || null,
    model: String(r.model ?? ''),
    effort: String(r.effort ?? ''),
    approvals: isApprovalMode(r.approvals) ? r.approvals : DEFAULT_APPROVALS,
    newChat: Boolean(r.new_chat),
    enabled: Boolean(r.enabled),
    nextRunAt: number(r.next_run_at),
    lastRunAt: number(r.last_run_at),
    lastStatus: status === 'running' && conversationId && replies.current(conversationId)?.waiting ? 'waiting' : status,
    lastError: String(r.last_error ?? ''),
    lastConversationId: conversationId,
    createdAt: Number(r.created_at),
  }
}

/** The columns, with the last chat only while it still exists. */
const SELECT = `SELECT s.*, (SELECT c.id FROM conversations c WHERE c.id = s.last_conversation_id AND c.owner_sub = s.owner_sub) AS last_conversation_id FROM schedules s`

export async function listSchedules(db: D1Database, owner: string): Promise<Schedule[]> {
  await settle(db, owner)
  const rows = await db.prepare(`${SELECT} WHERE s.owner_sub = ? ORDER BY s.next_run_at IS NULL, s.next_run_at, s.created_at DESC`).bind(owner).all<Row>()
  return rows.results.map(mapSchedule)
}

export async function loadSchedule(db: D1Database, owner: string, scheduleId: string): Promise<Schedule | null> {
  const row = await db.prepare(`${SELECT} WHERE s.owner_sub = ? AND s.id = ?`).bind(owner, scheduleId).first<Row>()
  return row ? mapSchedule(row) : null
}

// ---------------------------------------------------------------------------
// Creating and changing

type Fields = Required<ScheduleInput>
/** `reworked`: more than its name is new, so earlier failures say nothing about it. */
export type Draft = { fields: Fields; nameGiven: boolean; nextRunAt: number | null; retimed: boolean; reworked: boolean }

const has = (input: object, key: string) => (input as Record<string, unknown>)[key] !== undefined

/**
 * Checks what a person or the agent sent and fills in the rest from the task
 * being changed. Returns a sentence when something is wrong.
 */
export async function draftSchedule(env: Env, db: D1Database, owner: string, input: unknown, existing: Schedule | null): Promise<Draft | string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Give the task as an object.'
  const value = input as Record<string, unknown>
  const keep = <K extends keyof Fields>(key: K, fallback: Fields[K]): Fields[K] => (existing ? existing[key] : fallback)

  if (has(value, 'prompt') && typeof value.prompt !== 'string') return 'The prompt must be text.'
  const prompt = typeof value.prompt === 'string' ? value.prompt.replace(/\r\n?/g, '\n').trim() : keep('prompt', '')
  if (!prompt) return 'Write what the task should do.'
  if (prompt.length > MAX_MESSAGE_CHARS) return `The prompt can be up to ${MAX_MESSAGE_CHARS.toLocaleString('en-US')} characters.`
  if (has(value, 'name') && typeof value.name !== 'string') return 'The name must be text.'
  const given = typeof value.name === 'string' ? value.name.replace(/\s+/g, ' ').trim().slice(0, 80) : existing?.nameGiven ? existing.name : ''
  const name = given || titleFrom(prompt)

  const timezone = has(value, 'timezone') ? value.timezone : keep('timezone', 'UTC')
  if (!isTimeZone(timezone)) return 'Unknown time zone. Use a name such as Europe/Warsaw.'

  let cron = keep('cron', null)
  let runOnceAt = keep('runOnceAt', null)
  if (value.cron && value.runOnceAt) return 'Choose either a repeating schedule or one time, not both.'
  if (value.cron) {
    if (typeof value.cron !== 'string') return 'The schedule must be five cron fields.'
    const wrong = repeatError(value.cron)
    if (wrong) return wrong
    cron = value.cron.trim().replace(/\s+/g, ' ')
    runOnceAt = null
  } else if (value.runOnceAt) {
    runOnceAt = typeof value.runOnceAt === 'number' ? value.runOnceAt : typeof value.runOnceAt === 'string' ? (sameMoment(value.runOnceAt, timezone, existing) ?? moment(value.runOnceAt, timezone)) : null
    if (runOnceAt === null || !Number.isFinite(runOnceAt) || Math.abs(runOnceAt) > 8.64e15) return 'Give the time as a date and time, such as 2027-01-15T09:00.'
    runOnceAt = Math.floor(runOnceAt / 60_000) * 60_000
    cron = null
  }
  if (!cron && !runOnceAt) return 'Say when the task should run.'

  const folder: unknown = has(value, 'workdir') ? value.workdir : keep('workdir', null)
  if (folder !== null && (typeof folder !== 'string' || folder.length > 500 || folder.includes('\0'))) return 'That folder path is not valid.'
  const workdir = (folder ?? '').trim() || null

  const project = has(value, 'projectId') ? value.projectId : keep('projectId', null)
  if (project !== null && typeof project !== 'string') return 'This project no longer exists.'
  let projectId = project || null
  // Another folder is the answer to "its project was deleted", so the dead link goes.
  if (existing && projectId && projectId === existing.projectId && workdir && workdir !== existing.workdir && !(await projectPath(db, owner, projectId))) projectId = null
  // A task whose project is gone can still be changed and turned off, but not turned on.
  const kept = existing !== null && projectId === existing.projectId
  if (projectId !== null && !(kept && (existing.enabled || value.enabled !== true)) && !(await projectPath(db, owner, projectId))) {
    return kept ? 'Its project was deleted. Choose where the task should work.' : 'This project no longer exists.'
  }

  const model = has(value, 'model') ? (value.model ?? '') : keep('model', '')
  if (typeof model !== 'string' || (has(value, 'model') && model && !(await resolveModel(env, owner, model)))) return 'Unknown model.'
  if (parseClaudeAgentModelId(model)) return CLAUDE_AGENT_ONLY_CHATS
  const wanted = has(value, 'effort') ? effortNamed(String(value.effort ?? '')) : keep('effort', '')
  let effort = wanted === DEFAULT_EFFORT ? '' : wanted
  if (effort && !isEffortLevel(effort)) return 'Unknown thinking level.'
  if (isEffortLevel(effort) && (has(value, 'effort') || has(value, 'model'))) {
    const target = await resolveModel(env, owner, model || DEFAULT_MODEL)
    const thinking = target ? (await capabilitiesOf(env, target))?.thinking : undefined
    if (!takesLevel(thinking, effort)) {
      // Another model may not have the old level; one that was asked for is refused.
      if (has(value, 'effort')) return `This model does not take the thinking level ${effortLabel(effort)}.${levelsOf(thinking).length ? ` It takes ${levelsOf(thinking).map(effortLabel).join(', ')}.` : ''}`
      effort = ''
    }
  }
  const approvals = has(value, 'approvals') ? value.approvals : keep('approvals', DEFAULT_APPROVALS)
  if (!isApprovalMode(approvals)) return 'The mode must be ask, auto, all or plan.'
  const newChat = has(value, 'newChat') ? value.newChat : keep('newChat', true)
  const enabled = has(value, 'enabled') ? value.enabled : keep('enabled', true)
  if (typeof newChat !== 'boolean' || typeof enabled !== 'boolean') return 'newChat and enabled must be true or false.'

  const retimed = !existing || cron !== existing.cron || runOnceAt !== existing.runOnceAt || timezone !== existing.timezone || enabled !== existing.enabled
  const at = now()
  // A one-time task is written for "now" by the minute, so the current minute still counts.
  if (runOnceAt && enabled && retimed && runOnceAt <= at - 60_000) return 'That time has already passed. Choose a later one.'
  const nextRunAt = !enabled ? null : cron ? nextRun(cron, timezone, at) : runOnceAt
  const fields: Fields = { name, prompt, cron, runOnceAt, timezone, projectId, workdir, model, effort, approvals, newChat, enabled }
  const reworked = !existing || (Object.keys(fields) as (keyof Fields)[]).some((key) => key !== 'name' && fields[key] !== existing[key])
  return { fields, nameGiven: Boolean(given), nextRunAt, retimed, reworked }
}

/** The task's own moment, when the text only repeats it: a time that comes twice must not move to the first one. */
const sameMoment = (text: string, timezone: string, existing: Schedule | null): number | null =>
  existing?.runOnceAt && timezone === existing.timezone && localTime(existing.runOnceAt, timezone) === text.trim().replace(' ', 'T').slice(0, 16) && !hasOffset(text) ? existing.runOnceAt : null

const hasOffset = (text: string) => /(Z|[+-]\d{2}:?\d{2})$/i.test(text.trim())

/** A time as the model or a form writes it: local to the zone, unless it names its offset. */
function moment(text: string, timezone: string): number | null {
  if (!hasOffset(text)) return zonedTime(text, timezone)
  const time = Date.parse(text.trim())
  return Number.isNaN(time) ? null : time
}

const projectPath = (db: D1Database, owner: string, projectId: string) =>
  db.prepare(`SELECT path FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, projectId).first<{ path: string | null }>()

/** The folder a task works in: null is the whole computer, undefined a project that is gone. */
export async function folderOf(db: D1Database, owner: string, task: Pick<Schedule, 'projectId' | 'workdir'>): Promise<string | null | undefined> {
  const project = task.projectId ? await projectPath(db, owner, task.projectId) : null
  if (task.projectId && !project) return undefined
  return task.workdir || project?.path?.trim() || null
}

export async function createSchedule(db: D1Database, owner: string, { fields: f, nameGiven, nextRunAt }: Draft): Promise<Schedule | string> {
  const scheduleId = id()
  // Counted in the insert itself, so two at once cannot both take the last place.
  const added = await db
    .prepare(
      `INSERT INTO schedules (id, owner_sub, name, prompt, cron, timezone, run_once_at, project_id, workdir, model, effort, approvals, new_chat, enabled, next_run_at, created_at, name_given)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM schedules WHERE owner_sub = ?) < ? RETURNING id`,
    )
    .bind(scheduleId, owner, f.name, f.prompt, f.cron, f.timezone, f.runOnceAt, f.projectId, f.workdir, f.model, f.effort, f.approvals, f.newChat ? 1 : 0, f.enabled ? 1 : 0, nextRunAt, now(), nameGiven ? 1 : 0, owner, MAX_SCHEDULES)
    .first()
  if (!added) return `There are already ${MAX_SCHEDULES} scheduled tasks. Delete one first.`
  return (await loadSchedule(db, owner, scheduleId))!
}

/** The task was changed by somebody else since it was read. */
export const CHANGED = Symbol('changed')

/**
 * Saves a draft in one write, only onto the task it was made from: a draft fills
 * in what was not sent, so on a newer task it would undo another edit, or leave
 * a next run that the rule does not give. Null when the task is gone.
 */
export async function updateSchedule(db: D1Database, owner: string, existing: Schedule, { fields: f, nameGiven, nextRunAt, retimed, reworked }: Draft): Promise<Schedule | null | typeof CHANGED> {
  const saved = await db
    .prepare(
      `UPDATE schedules SET name = ?, name_given = ?, prompt = ?, cron = ?, timezone = ?, run_once_at = ?, project_id = ?, workdir = ?, model = ?, effort = ?, approvals = ?, new_chat = ?, enabled = ?,
         next_run_at = CASE WHEN ? THEN ? ELSE next_run_at END, failures = CASE WHEN ? THEN 0 ELSE failures END
       WHERE owner_sub = ? AND id = ? AND name = ? AND name_given = ? AND prompt = ? AND NULLIF(cron, '') IS ? AND timezone = ? AND run_once_at IS ? AND project_id IS ? AND NULLIF(workdir, '') IS ?
         AND model = ? AND effort = ? AND approvals = ? AND new_chat = ? AND enabled = ? RETURNING id`,
    )
    .bind(
      ...columns(f, nameGiven),
      // Kept when the time did not change: a tick may have claimed the old one meanwhile.
      retimed ? 1 : 0, nextRunAt, reworked ? 1 : 0,
      owner, existing.id, ...columns(existing, existing.nameGiven),
    )
    .first()
  const current = await loadSchedule(db, owner, existing.id)
  return saved || !current ? current : CHANGED
}

const columns = (f: Fields, nameGiven: boolean) => [f.name, nameGiven ? 1 : 0, f.prompt, f.cron, f.timezone, f.runOnceAt, f.projectId, f.workdir, f.model, f.effort, f.approvals, f.newChat ? 1 : 0, f.enabled ? 1 : 0]

/** Reads, drafts and saves again while another edit came in between. */
export async function untilSaved<T>(attempt: () => Promise<T | typeof CHANGED>): Promise<T | string> {
  for (let tries = 0; tries < 10; tries++) {
    const result = await attempt()
    if (result !== CHANGED) return result as T
  }
  return 'This task is being changed somewhere else. Try again.'
}

export const deleteSchedule = async (db: D1Database, owner: string, scheduleId: string): Promise<boolean> =>
  Boolean(await db.prepare(`DELETE FROM schedules WHERE owner_sub = ? AND id = ? RETURNING id`).bind(owner, scheduleId).first())

// ---------------------------------------------------------------------------
// Running

/** Runs whose reply is still being prepared, so it is not in the registry yet. */
const starting = scoped(() => new Set<string>())

/** A run whose reply is gone without a word was cut off by a restart. */
async function settle(db: D1Database, owner: string): Promise<void> {
  const rows = await db.prepare(`SELECT id, last_conversation_id FROM schedules WHERE owner_sub = ? AND last_status = 'running'`).bind(owner).all<{ id: string; last_conversation_id: string | null }>()
  for (const row of rows.results) {
    if (starting.has(row.id) || (row.last_conversation_id && replies.current(row.last_conversation_id))) continue
    await db
      .prepare(`UPDATE schedules SET last_status = 'stopped', last_error = 'The app closed before it finished.' WHERE owner_sub = ? AND id = ? AND last_status = 'running' AND last_conversation_id IS ?`)
      .bind(owner, row.id, row.last_conversation_id)
      .run()
  }
}

/** Starts what is due. Safe to call at any time and from several places at once. */
export async function tick(runtime: TaskRuntime): Promise<{ started: number; missed: number }> {
  const { db, owner } = runtime
  await settle(db, owner)
  const at = now()
  const due = (await db.prepare(`${SELECT} WHERE s.owner_sub = ? AND s.enabled = 1 AND s.next_run_at <= ? ORDER BY s.next_run_at`).bind(owner, at).all<Row>()).results.map(mapSchedule)
  // A clock that was ahead for a while left times that are too far away.
  const ahead = (await db.prepare(`${SELECT} WHERE s.owner_sub = ? AND s.enabled = 1 AND s.cron IS NOT NULL AND s.next_run_at > ?`).bind(owner, at).all<Row>()).results.map(mapSchedule)
  for (const { id: scheduleId, cron, timezone, nextRunAt } of ahead) {
    const next = nextRun(cron!, timezone, at)
    if (next === null || next >= nextRunAt!) continue
    await db.prepare(`UPDATE schedules SET next_run_at = ? WHERE owner_sub = ? AND id = ? AND enabled = 1 AND next_run_at = ? AND cron = ? AND timezone = ?`).bind(next, owner, scheduleId, nextRunAt, cron, timezone).run()
  }
  let started = 0
  let missed = 0
  let before: Promise<unknown> = Promise.resolve()
  for (const schedule of due) {
    const { cron, timezone } = schedule
    // Its one time comes during a Run now: it waits for that run instead of being lost.
    if (!cron && (schedule.lastStatus === 'running' || schedule.lastStatus === 'waiting')) continue
    // A repeating task may have missed many runs; the newest one decides.
    const slot = cron ? nextRun(cron, timezone, at - LATE_LIMIT) : schedule.nextRunAt
    const late = slot === null || slot > at || at - slot >= LATE_LIMIT
    const next = cron ? nextRun(cron, timezone, at) : null
    const claimed = await db
      .prepare(`UPDATE schedules SET next_run_at = ?, enabled = ? WHERE owner_sub = ? AND id = ? AND enabled = 1 AND next_run_at = ? RETURNING id`)
      .bind(next, cron ? 1 : 0, owner, schedule.id, schedule.nextRunAt)
      .first()
    if (!claimed) continue
    if (late) {
      missed++
      await db
        .prepare(`UPDATE schedules SET last_status = 'missed', last_run_at = ?, last_error = 'The app was not open at this time.', last_conversation_id = NULL WHERE owner_sub = ? AND id = ? AND last_status != 'running'`)
        .bind(schedule.nextRunAt, owner, schedule.id)
        .run()
      continue
    }
    // One after another, so that each sees the replies the ones before it used.
    const run = await startRun(runtime, schedule, before, () => reopen(db, owner, schedule, next))
    if (!run) continue
    before = run.settled
    started++
  }
  return { started, missed }
}

/** Gives a claimed time back, unless the task was changed meanwhile, so the next tick tries again. */
const reopen = (db: D1Database, owner: string, schedule: Schedule, claimed: number | null) =>
  db
    .prepare(`UPDATE schedules SET next_run_at = ?, enabled = 1 WHERE owner_sub = ? AND id = ? AND enabled = ? AND next_run_at IS ? AND cron IS ? AND run_once_at IS ?`)
    .bind(schedule.nextRunAt, owner, schedule.id, schedule.cron ? 1 : 0, claimed, schedule.cron, schedule.runOnceAt)
    .run()

/** Run now, whatever the time and whether it is on. False when it is running already. */
export async function runNow(runtime: TaskRuntime, schedule: Schedule): Promise<boolean> {
  await settle(runtime.db, runtime.owner)
  return (await startRun(runtime, schedule)) !== null
}

/**
 * Starts one run, unless the last one is still going: a task that waits for
 * the person must not pile up chats. Null when it is, otherwise a promise that
 * ends once the reply runs or could not start.
 */
async function startRun(runtime: TaskRuntime, schedule: Schedule, before: Promise<unknown> = Promise.resolve(), retry?: () => Promise<unknown>): Promise<{ settled: Promise<void> } | null> {
  const { db, owner } = runtime
  const kept = schedule.newChat ? null : await db
    .prepare(`SELECT c.id FROM schedules s JOIN conversations c ON c.id = s.conversation_id AND c.owner_sub = s.owner_sub WHERE s.owner_sub = ? AND s.id = ?`)
    .bind(owner, schedule.id)
    .first<{ id: string }>()
  const conversationId = kept?.id ?? id()
  if (starting.has(schedule.id)) return null
  starting.add(schedule.id)
  const begun = await db
    .prepare(
      `UPDATE schedules SET last_status = 'running', last_run_at = ?, last_error = '', last_conversation_id = ?, conversation_id = ?
       WHERE owner_sub = ? AND id = ? AND last_status != 'running' RETURNING id`,
    )
    .bind(now(), conversationId, schedule.newChat ? null : conversationId, owner, schedule.id)
    .first()
    .catch((error) => {
      starting.delete(schedule.id)
      throw error
    })
  if (!begun) {
    starting.delete(schedule.id)
    return null
  }
  const settled = before
    .then(() => launch(runtime, schedule, conversationId, !kept))
    .catch((error) => {
      console.error('Could not start a scheduled task', error)
      return { reason: 'The reply could not start.', skipped: false }
    })
    .then(async (failure) => {
      if (!failure) return
      if (!kept) await db.prepare(`DELETE FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).run()
      const { reason, skipped } = failure
      if (!skipped) return void (await finishRun(runtime.env, db, owner, schedule.id, conversationId, 'error', reason))
      await finishRun(runtime.env, db, owner, schedule.id, conversationId, 'missed', reason)
      if (failure === FAILURES.busy && retry) return void (await retry())
      // Not the task's fault, and the same for hours: told once.
      if (schedule.lastError !== reason) await notifyPerson(runtime.env, { kind: 'error', conversationId: kept ? conversationId : '', title: schedule.name, body: `The scheduled task did not run: ${reason}` })
    })
    .finally(() => starting.delete(schedule.id))
  runtime.waitUntil(settled)
  return { settled }
}

/** Why a reply does not run; skipped when the task itself is fine. */
type Failure = { reason: string; skipped: boolean }
const broken = (reason: string): Failure => ({ reason, skipped: false })
const FAILURES: Record<Exclude<HeadlessResult, 'ok'>, Failure> = {
  busy: { reason: 'Its chat was busy with another reply.', skipped: true },
  limit: { reason: "Today's share of replies for scheduled tasks is used up.", skipped: true },
  error: broken('The reply could not start. Check the model under Settings → AI providers.'),
}

/** Null once the reply runs, otherwise why it does not. */
async function launch(runtime: TaskRuntime, schedule: Schedule, conversationId: string, create: boolean): Promise<Failure | null> {
  const { env, db, owner } = runtime
  // Without its project the chat would have no folder, which opens the whole computer to it.
  const folder = await folderOf(db, owner, schedule)
  if (folder === undefined) return broken('Its project was deleted. Edit the task and choose where it should work.')
  if (schedule.model && !(await resolveModel(env, owner, schedule.model))) return broken((await missingChatgptModel(env, owner, schedule.model)) ?? 'Its model is no longer connected. Edit the task and choose another.')
  if (folder) {
    const open = await openFolder(env, folder)
    if (open === null) return broken('The desktop app did not answer, so the folder could not be opened.')
    if (!open) return broken(`There is no folder at ${folder}. Edit the task and choose where it should work.`)
  }
  const model = schedule.model || DEFAULT_MODEL
  const at = now()
  await (create
    ? db
        .prepare(`INSERT INTO conversations (id, owner_sub, title, model, project_id, workdir, created_at, updated_at, titled, schedule_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(conversationId, owner, schedule.name, model, schedule.projectId, schedule.workdir, at, at, schedule.nameGiven ? 1 : 0, schedule.id)
    : db.prepare(`UPDATE conversations SET project_id = ?, workdir = ? WHERE owner_sub = ? AND id = ?`).bind(schedule.projectId, schedule.workdir, owner, conversationId)
  ).run()
  const result = await launchChat(runtime, {
    conversationId,
    content: schedule.prompt,
    model,
    ...(schedule.effort ? { effort: schedule.effort } : {}),
    approvals: schedule.approvals,
    schedule: schedule.id,
    context: { timezone: schedule.timezone },
  })
  return result === 'ok' ? null : FAILURES[result]
}

/**
 * The end of a run. A newer run is left alone, and then this returns false.
 * The first failure in a row is told, and the one that turns the task off.
 */
export async function finishRun(env: Env, db: D1Database, owner: string, scheduleId: string, conversationId: string, status: 'done' | 'error' | 'stopped' | 'missed', error = ''): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE schedules SET last_status = ?1, last_error = ?2, failures = CASE ?1 WHEN 'error' THEN failures + 1 WHEN 'done' THEN 0 ELSE failures END
       WHERE owner_sub = ?3 AND id = ?4 AND last_conversation_id = ?5 RETURNING name, cron, enabled, failures`,
    )
    .bind(status, error.slice(0, 300), owner, scheduleId, conversationId)
    .first<{ name: string; cron: string | null; enabled: number; failures: number }>()
  if (!row || status !== 'error') return row !== null
  const repeats = Boolean(row.cron && row.enabled)
  const off = repeats && row.failures >= MAX_FAILURES
  const said = off ? `${error.slice(0, 300)} It failed ${row.failures} times in a row and turned itself off.` : error
  if (off) await db.prepare(`UPDATE schedules SET enabled = 0, next_run_at = NULL, last_error = ? WHERE owner_sub = ? AND id = ?`).bind(said, owner, scheduleId).run()
  if (off || !repeats || row.failures === 1) {
    const exists = await db.prepare(`SELECT 1 FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first()
    // The end comes first: a long reason would push it out of the notification.
    const body = off ? `The scheduled task failed ${row.failures} times in a row and turned itself off. ${error}` : `The scheduled task failed: ${error}`
    await notifyPerson(env, { kind: 'error', conversationId: exists ? conversationId : '', title: row.name, body })
  }
  return true
}

/** What the model is told in a reply that a schedule started. */
export const SCHEDULED_PROMPT = `# Scheduled run
A scheduled task of the person started this reply; they may not be at the computer. Do the task from the message completely and end with the result itself, most important first. Make sensible choices yourself and state them; use ask_questions only when a wrong choice would do harm, because the reply then waits until the person is back. A tool that needs permission waits for them too. You cannot create or change scheduled tasks here.`
