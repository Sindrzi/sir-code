// The agent's tools for scheduled tasks. They may set up no more than the chat
// itself is allowed: a task made in ask mode asks too.

import { EFFORT_LEVELS, type ApprovalMode } from '../shared/config'
import { isTimeZone } from '../shared/cron'
import { describeWhen, runTime, type Schedule } from '../shared/schedules'
import type { Env } from './env'
import { MODES, placeOf, reaches, WIDTH } from './reach'
import { CHANGED, createSchedule, deleteSchedule, draftSchedule, folderOf, listSchedules, loadSchedule, untilSaved, updateSchedule, type Draft } from './schedules'
import type { ToolDef, ToolOutcome } from './tools'

const CHANGES = new Set(['schedule_task', 'update_schedule', 'delete_schedule'])
export const isScheduleTool = (name: string) => CHANGES.has(name) || name === 'list_schedules'

export type ScheduleToolContext = {
  env: Env
  db: D1Database
  owner: string
  approvals: ApprovalMode
  projectId: string | null
  workdir: string | null
  /** Where this chat works, its own folder or its project's; null for the whole computer. */
  folder: string | null
  /** The person's time zone, as the browser sent it. */
  timezone: string
  /** This chat was started by a scheduled task. */
  scheduled: boolean
  /** Nobody wrote the message this reply answers: a wake-up or another chat started it. */
  unattended: boolean
}

/** The time zone in what the app sends along with a message. */
export function timezoneOf(context: unknown): string {
  const zone = context && typeof context === 'object' ? (context as { timezone?: unknown }).timezone : undefined
  return isTimeZone(zone) ? zone : 'UTC'
}

type Args = Record<string, unknown>
const args = (input: unknown): Args => (input && typeof input === 'object' && !Array.isArray(input) ? (input as Args) : {})

type Plan = { existing: Schedule | null; draft: Draft; capped: boolean; folder: string | null | undefined; ask: boolean }

/** Some models fill every optional field; an empty one means nothing. */
const given = (field: unknown) => (field === null || field === '' ? undefined : field)

/** Only turns the task off, which any chat may do. */
const onlyStops = (value: Args) => value.enabled === false && Object.entries(value).every(([key, field]) => key === 'id' || key === 'enabled' || given(field) === undefined)

const idOf = (input: unknown) => (typeof args(input).id === 'string' ? String(args(input).id).trim() : '')
const missing = (scheduleId: string) => `There is no scheduled task "${scheduleId}". Use list_schedules to see the ids.`

/** What a create or update call would save, or why it cannot. */
async function planChange(ctx: ScheduleToolContext, name: string, input: unknown): Promise<Plan | string> {
  const value = args(input)
  const existing = name === 'update_schedule' ? await loadSchedule(ctx.db, ctx.owner, idOf(input)) : null
  if (name === 'update_schedule' && !existing) return missing(idOf(input))
  const { name: title, prompt, cron, run_at, timezone, model, effort, new_chat, enabled } = value
  const asked = given(value.approvals)
  const draft = await draftSchedule(
    ctx.env,
    ctx.db,
    ctx.owner,
    {
      name: given(title),
      prompt: given(prompt),
      cron: given(cron),
      runOnceAt: given(run_at),
      timezone: given(timezone) ?? (existing ? undefined : ctx.timezone),
      model: given(model),
      effort: given(effort),
      approvals: asked,
      newChat: given(new_chat),
      enabled: given(enabled),
      ...(existing ? {} : { projectId: ctx.projectId, workdir: ctx.workdir }),
    },
    existing,
  )
  if (typeof draft === 'string') return draft
  const { fields } = draft
  const folder = await folderOf(ctx.db, ctx.owner, fields)
  const within = reaches(ctx.folder, folder)
  if (existing && onlyStops(value)) return { existing, draft, capped: false, folder, ask: !within }
  if (!within) return 'This task works outside this chat’s folder, so this chat can only turn it off or delete it. The person can change it on the Scheduled page.'
  const capped = WIDTH[fields.approvals] > WIDTH[ctx.approvals]
  if (capped && existing) return 'This task works without asking, and this chat does not. Set approvals to "ask" along with the change, or the person can change it on the Scheduled page.'
  if (capped) fields.approvals = ctx.approvals
  const ask = !existing || fields.prompt !== existing.prompt || fields.model !== existing.model || fields.effort !== existing.effort || fields.approvals !== existing.approvals
  return { existing, draft, capped, folder, ask }
}

const CAPPED = 'It asks before each change, because this chat does. The person can switch it to Guarded or Auto mode on the Scheduled page.'

const timing = ({ fields, nextRunAt }: Draft) =>
  fields.enabled && nextRunAt ? `${describeWhen(fields)}${fields.cron ? `. Next run: ${runTime(nextRunAt, fields.timezone)}` : ''} (${fields.timezone})` : `${describeWhen(fields)} (${fields.timezone}), turned off`

/**
 * Looks at a call before the person is asked about it: a reason to refuse it,
 * or the lines for the approval card, and whether to ask in Auto as well. Null
 * for every other tool.
 */
export async function checkScheduleCall(ctx: ScheduleToolContext, name: string, input: unknown): Promise<{ refusal: string } | { detail: string; ask: boolean } | null> {
  if (!CHANGES.has(name)) return null
  if (ctx.scheduled) {
    return { refusal: 'A scheduled task started this chat, and such a chat cannot create or change scheduled tasks. Tell the person what you suggest; they can do it on the Scheduled page or ask for it in another chat.' }
  }
  if (ctx.unattended) return { refusal: 'The person did not start this reply, so it cannot create or change scheduled tasks. Tell them what you suggest and do it when they ask.' }
  if (name === 'delete_schedule') {
    const schedule = await loadSchedule(ctx.db, ctx.owner, idOf(input))
    if (!schedule) return { refusal: missing(idOf(input)) }
    const folder = await folderOf(ctx.db, ctx.owner, schedule)
    return { detail: [`“${schedule.name}” ${MODES[schedule.approvals]}`, placeOf(folder), `${describeWhen(schedule)} (${schedule.timezone})`].join('\n'), ask: !reaches(ctx.folder, folder) }
  }
  const plan = await planChange(ctx, name, input)
  if (typeof plan === 'string') return { refusal: plan }
  const { fields } = plan.draft
  return { detail: [`“${fields.name}” ${MODES[fields.approvals]}`, placeOf(plan.folder), timing(plan.draft), fields.prompt].join('\n'), ask: plan.ask }
}

const line = (schedule: Schedule) => {
  const next = schedule.enabled && schedule.nextRunAt ? `next ${runTime(schedule.nextRunAt, schedule.timezone)}` : 'off'
  const last = schedule.lastStatus && schedule.lastRunAt ? ` · last ${runTime(schedule.lastRunAt, schedule.timezone)}: ${schedule.lastStatus}${schedule.lastError ? ` (${schedule.lastError})` : ''}` : ''
  const chat = schedule.lastConversationId ? ` · chat ${schedule.lastConversationId}` : ''
  return `- ${schedule.id} — “${schedule.name}” · ${describeWhen(schedule)} (${schedule.timezone}) · ${next} · ${schedule.approvals} mode${last}${chat}\n  ${schedule.prompt.replace(/\s+/g, ' ').slice(0, 200)}`
}

/** Runs one of the schedule tools; null for any other name. */
export async function runScheduleTool(ctx: ScheduleToolContext, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (!isScheduleTool(name)) return null
  if (name === 'list_schedules') {
    const schedules = await listSchedules(ctx.db, ctx.owner)
    return { output: schedules.length ? schedules.map(line).join('\n') : 'There are no scheduled tasks yet.' }
  }
  const check = await checkScheduleCall(ctx, name, input)
  if (check && 'refusal' in check) return { error: check.refusal }
  if (name === 'delete_schedule') {
    return (await deleteSchedule(ctx.db, ctx.owner, idOf(input))) ? { output: 'Deleted the scheduled task. Chats it started stay.' } : { error: missing(idOf(input)) }
  }
  const outcome = await untilSaved(async (): Promise<ToolOutcome | typeof CHANGED> => {
    const plan = await planChange(ctx, name, input)
    if (typeof plan === 'string') return { error: plan }
    const saved = plan.existing ? await updateSchedule(ctx.db, ctx.owner, plan.existing, plan.draft) : await createSchedule(ctx.db, ctx.owner, plan.draft)
    if (saved === CHANGED) return saved
    if (!saved) return { error: missing(idOf(input)) }
    if (typeof saved === 'string') return { error: saved }
    return { output: [`${plan.existing ? 'Updated' : 'Scheduled'} “${saved.name}” (${saved.id}). ${timing(plan.draft)}. It ${MODES[saved.approvals]}.`, ...(plan.capped ? [CAPPED] : [])].join('\n') }
  })
  return typeof outcome === 'string' ? { error: outcome } : outcome
}

const WHEN = {
  cron: { type: 'string', description: 'For a repeating task: five cron fields in the task’s time zone, e.g. "0 8 * * 1-5" for weekdays at 08:00. At least 15 minutes between runs.' },
  run_at: { type: 'string', description: 'For a task that runs once: the local date and time, e.g. "2027-01-15T09:00". Leave out cron.' },
  timezone: { type: 'string', description: 'IANA name, e.g. "Europe/Warsaw". Leave it out for the person’s own.' },
}
const HOW = {
  model: { type: 'string', description: 'Model id from list_models. Leave it out for the default model.' },
  effort: { type: 'string', enum: [...EFFORT_LEVELS], description: 'Thinking level the model accepts (list_models); none is Off. Leave it out for the model’s own.' },
  approvals: { type: 'string', enum: ['ask', 'auto', 'all', 'plan'], description: 'ask (default): waits for the person before a change. auto: Guarded, works without asking. all: Auto mode, asks about nothing. Neither can be wider than this chat. plan: only reads.' },
  new_chat: { type: 'boolean', description: 'true (default): a new chat for each run. false: all runs continue one chat of its own.' },
}
const schedule = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDef => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
})

export const SCHEDULE_TOOLS: ToolDef[] = [
  schedule(
    'schedule_task',
    'Schedules a prompt that starts a chat by itself, once or again and again, in this chat’s folder. Use it only when the person asks for something later or regularly. It runs only while the app is open.',
    {
      name: { type: 'string', description: 'A short name; the chats it starts are called that.' },
      prompt: { type: 'string', description: 'The whole task. The new chat knows nothing of this one, so say what to do, with paths and what to report.' },
      ...WHEN,
      ...HOW,
    },
    ['name', 'prompt'],
  ),
  schedule('list_schedules', 'Lists the scheduled tasks with their ids, times, next run and how the last run went.', {}, []),
  schedule(
    'update_schedule',
    'Changes a scheduled task or turns it on or off. Give its id and only what changes.',
    {
      id: { type: 'string', description: 'The id from list_schedules.' },
      name: { type: 'string', description: 'A new name.' },
      prompt: { type: 'string', description: 'A new prompt, whole.' },
      ...WHEN,
      ...HOW,
      enabled: { type: 'boolean', description: 'false turns it off without deleting it.' },
    },
    ['id'],
  ),
  schedule('delete_schedule', 'Deletes a scheduled task. The chats it started stay.', { id: { type: 'string', description: 'The id from list_schedules.' } }, ['id']),
]
