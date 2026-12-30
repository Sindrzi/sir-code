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

/** The next times it would run. */
export function preview(timing: Timing, timezone: string, now: number): number[] {
  const when = scheduleOf(timing, timezone)
  if (!when) return []
  if (when.cron !== null) return nextRuns(when.cron, timezone, now, 3)
  return when.runOnceAt > now ? [when.runOnceAt] : []
}
