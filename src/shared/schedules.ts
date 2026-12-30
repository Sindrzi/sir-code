// Scheduled tasks: a prompt that starts a chat by itself, at a time or again
// and again.

import { DAILY_MESSAGE_LIMIT, type ApprovalMode } from './config'
import { cronError, describeCron, shortestGap } from './cron'

/** Minutes between two runs of a task, at least. */
export const SHORTEST_INTERVAL = 15
/** After this many failed runs in a row a task turns itself off. */
export const MAX_FAILURES = 3
/** Replies a day that tasks may use together; the rest is always left to the person. */
export const SCHEDULED_REPLIES = Math.floor(DAILY_MESSAGE_LIMIT / 2)

/** What is wrong with a task's cron line, or null. */
export const repeatError = (cron: string): string | null =>
  cronError(cron) ?? (shortestGap(cron) < SHORTEST_INTERVAL ? `A task can run every ${SHORTEST_INTERVAL} minutes at most. Choose times further apart.` : null)

/**
 * How the last run went. 'running' and 'waiting' (for the person) while it
 * goes on, 'missed' when the app was closed at its time and for a day after.
 */
export type ScheduleStatus = '' | 'running' | 'waiting' | 'done' | 'error' | 'stopped' | 'missed'

export type Schedule = {
  id: string
  /** The beginning of the prompt when no name was given. */
  name: string
  nameGiven: boolean
  prompt: string
  /** When it repeats; null for one that runs once, at runOnceAt. */
  cron: string | null
  runOnceAt: number | null
  timezone: string
  projectId: string | null
  workdir: string | null
  /** Empty for the app's default model. */
  model: string
  /** The thinking level; empty for the model's default. */
  effort: string
  approvals: ApprovalMode
  /** A new chat for each run, or one chat they all continue. */
  newChat: boolean
  enabled: boolean
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: ScheduleStatus
  /** Why the last run did not work, in a sentence. */
  lastError: string
  /** The chat of the last run, while it exists. */
  lastConversationId: string | null
  createdAt: number
}

/** What the form and the tools send. A field that is left out keeps its value. */
export type ScheduleInput = Partial<Pick<Schedule, 'name' | 'prompt' | 'cron' | 'runOnceAt' | 'timezone' | 'projectId' | 'workdir' | 'model' | 'effort' | 'approvals' | 'newChat' | 'enabled'>>

/** "Wed 23 Dec, 08:00", with the year when it is another one. */
export function runTime(time: number, timezone: string, now = Date.now()): string {
  const year = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric' }).format(at)
  const part: Record<string, string> = {}
  const format = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hourCycle: 'h23', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  for (const { type, value } of format.formatToParts(time)) part[type] = value
  return `${part.weekday} ${part.day} ${part.month}${year(time) === year(now) ? '' : ` ${part.year}`}, ${part.hour}:${part.minute}`
}

/** When it runs, in words. */
export const describeWhen = (schedule: Pick<Schedule, 'cron' | 'runOnceAt' | 'timezone'>): string =>
  schedule.cron ? describeCron(schedule.cron) : schedule.runOnceAt ? `Once, ${runTime(schedule.runOnceAt, schedule.timezone)}` : 'Never'
