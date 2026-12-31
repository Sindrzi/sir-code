// Scheduled tasks for the Scheduled page, and the simple choices its form
// offers in place of cron.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { localTime, nextRuns, zonedTime } from '../../shared/cron'
import type { Schedule, ScheduleInput } from '../../shared/schedules'
import { api } from './api'

const active = (schedule: Schedule) => schedule.lastStatus === 'running' || schedule.lastStatus === 'waiting'

export const useSchedules = () =>
  useQuery({
    queryKey: ['schedules'],
    queryFn: () => api<{ items: Schedule[] }>('/schedules'),
    // Tasks start by themselves, so the page looks again.
    refetchInterval: (query) => (query.state.data?.items.some(active) ? 2_000 : 10_000),
    staleTime: 0,
  })

function useChange<Input, Output>(send: (input: Input) => Promise<Output>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: send,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['conversations'] })
      return client.invalidateQueries({ queryKey: ['schedules'] })
    },
  })
}

export const useSaveSchedule = () =>
  useChange(({ id, ...json }: ScheduleInput & { id?: string }) => api<{ schedule: Schedule }>(id ? `/schedules/${id}` : '/schedules', { method: id ? 'PATCH' : 'POST', json }))
export const useRunSchedule = () => useChange((id: string) => api<{ schedule: Schedule }>(`/schedules/${id}/run`, { method: 'POST' }))
export const useDeleteSchedule = () => useChange((id: string) => api(`/schedules/${id}`, { method: 'DELETE' }))

/**
 * What an edited task sends: only what differs, so that a new name does not
 * count as a change to what the task does. The time goes as a whole.
 */
export function changedOnly(schedule: ScheduleInput, input: ScheduleInput): ScheduleInput {
  const differs = (key: string) => input[key as keyof ScheduleInput] !== schedule[key as keyof ScheduleInput]
  const time = ['cron', 'runOnceAt', 'timezone']
  const retimed = time.some((key) => key in input && differs(key))
  return Object.fromEntries(Object.entries(input).filter(([key]) => (time.includes(key) ? retimed : differs(key))))
}

export const REPEATS = [
  { id: 'day', label: 'Every day' },
  { id: 'weekdays', label: 'Weekdays' },
  { id: 'week', label: 'Every week' },
  { id: 'hour', label: 'Every hour' },
  { id: 'once', label: 'Once' },
  { id: 'custom', label: 'Custom' },
] as const
export type Repeat = (typeof REPEATS)[number]['id']

export type Timing = { repeat: Repeat; time: string; weekday: number; minute: number; once: string; cron: string }

/** The form's choices for a task; a cron line they cannot say is Custom. */
export function timingOf(schedule: Pick<Schedule, 'cron' | 'runOnceAt' | 'timezone'> | null, now = Date.now(), timezone = 'UTC'): Timing {
  // A new one-time task starts from the next full hour.
  const next = localTime(Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000, schedule?.timezone ?? timezone)
  const timing: Timing = { repeat: 'day', time: '09:00', weekday: 1, minute: 0, once: next, cron: '0 9 * * *' }
  if (!schedule) return timing
  if (!schedule.cron) return { ...timing, repeat: 'once', once: schedule.runOnceAt ? localTime(schedule.runOnceAt, schedule.timezone) : next }
  timing.cron = schedule.cron
  const [minute, hour, day, month, weekday] = schedule.cron.split(' ')
  const plain = /^\d+$/.test(minute) && day === '*' && month === '*'
  if (plain && hour === '*' && weekday === '*') return { ...timing, repeat: 'hour', minute: Number(minute) }
  if (!plain || !/^\d+$/.test(hour)) return { ...timing, repeat: 'custom' }
  timing.time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  if (weekday === '*') return { ...timing, repeat: 'day' }
  if (weekday === '1-5') return { ...timing, repeat: 'weekdays' }
  if (/^[0-6]$/.test(weekday)) return { ...timing, repeat: 'week', weekday: Number(weekday) }
  return { ...timing, repeat: 'custom' }
}

/** What the form saves; null for a time that is not complete or does not exist. */
export function scheduleOf(timing: Timing, timezone: string): { cron: string; runOnceAt: null } | { cron: null; runOnceAt: number } | null {
  if (timing.repeat === 'once') {
    const runOnceAt = zonedTime(timing.once, timezone)
    return runOnceAt === null ? null : { cron: null, runOnceAt }
  }
  if (timing.repeat === 'custom') return { cron: timing.cron.trim(), runOnceAt: null }
  if (timing.repeat === 'hour') return { cron: `${timing.minute} * * * *`, runOnceAt: null }
  const match = /^(\d{2}):(\d{2})$/.exec(timing.time)
  if (!match) return null
  const days = timing.repeat === 'weekdays' ? '1-5' : timing.repeat === 'week' ? String(timing.weekday) : '*'
  return { cron: `${Number(match[2])} ${Number(match[1])} * * ${days}`, runOnceAt: null }
}

/**
 * When an edited task runs. Choices nobody touched keep the task's own time:
 * written out and read back, a moment that the clock shows twice would become
 * the first of the two.
 */
export function whenOf(schedule: Pick<Schedule, 'cron' | 'runOnceAt' | 'timezone'> | null, timing: Timing, timezone: string): Pick<Schedule, 'cron' | 'runOnceAt'> | null {
  const when = scheduleOf(timing, timezone)
  if (!schedule || !when || timezone !== schedule.timezone) return when
  const shown = scheduleOf(timingOf(schedule), timezone)
  return shown?.cron === when.cron && shown.runOnceAt === when.runOnceAt ? { cron: schedule.cron, runOnceAt: schedule.runOnceAt } : when
}

/** The two choices of place that are not a project. */
export const WHOLE = 'computer'
export const FOLDER = 'folder'

/** Where a task works, as the form shows it. A project that is gone is shown even beside a folder, because the task fails until it is let go. */
export const placeOf = (schedule: Pick<Schedule, 'projectId' | 'workdir'> | null, gone: boolean): string => (schedule?.workdir && !gone ? FOLDER : (schedule?.projectId ?? WHOLE))

/** What the form's choice of place saves. `gone`: the task's project was deleted. */
export function whereOf(schedule: Pick<Schedule, 'projectId' | 'workdir'> | null, gone: boolean, place: string, folder: string): Pick<Schedule, 'projectId' | 'workdir'> {
  if (schedule && gone && place === schedule.projectId) return { projectId: schedule.projectId, workdir: schedule.workdir }
  if (place === WHOLE) return { projectId: null, workdir: null }
  if (place !== FOLDER) return { projectId: place, workdir: null }
  // A folder of its own wins over the project, whose instructions still apply.
  return { projectId: gone ? null : (schedule?.projectId ?? null), workdir: folder.trim() }
}

/** A one-time task whose time is over can only run again at a new one, so a new time turns it on. One turned off before its time stays off. */
export const revived = (schedule: Pick<Schedule, 'cron' | 'runOnceAt' | 'timezone' | 'enabled'>, when: Pick<Schedule, 'cron' | 'runOnceAt'>, now: number): boolean =>
  !schedule.enabled && !schedule.cron && (schedule.runOnceAt ?? 0) <= now && (when.cron !== null || when.runOnceAt !== schedule.runOnceAt)

/** The next times it would run. */
export function preview(timing: Timing, timezone: string, now: number, schedule: Pick<Schedule, 'cron' | 'runOnceAt' | 'timezone'> | null = null): number[] {
  const when = whenOf(schedule, timing, timezone)
  if (!when) return []
  if (when.cron !== null) return nextRuns(when.cron, timezone, now, 3)
  return (when.runOnceAt ?? 0) > now ? [when.runOnceAt!] : []
}
