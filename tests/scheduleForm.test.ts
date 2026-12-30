import { expect, test } from 'bun:test'

import { repeatError } from '../src/shared/schedules'
import { changedOnly, preview, scheduleOf, timingOf } from '../src/app/lib/schedules'

const W = 'Europe/Warsaw'
const now = Date.parse('2026-12-22T15:20:00Z')

test('a saved time comes back as the simple choice it was made with', () => {
  for (const [cron, repeat] of [
    ['30 7 * * *', 'day'],
    ['0 8 * * 1-5', 'weekdays'],
    ['5 21 * * 0', 'week'],
    ['15 * * * *', 'hour'],
    ['0 8 1 * *', 'custom'],
    ['*/10 * * * *', 'custom'],
  ]) {
    const timing = timingOf({ cron, runOnceAt: null, timezone: W }, now)
    expect({ repeat: timing.repeat, when: scheduleOf(timing, W) }).toEqual({ repeat: repeat as never, when: { cron, runOnceAt: null } })
  }
  const once = Date.parse('2026-12-24T17:00:00Z')
  expect(scheduleOf(timingOf({ cron: null, runOnceAt: once, timezone: W }, now), W)).toEqual({ cron: null, runOnceAt: once })
})

test('the next three times, or none for a time that is over or missing', () => {
  const timing = timingOf(null, now, W)
  expect(timing.once).toBe('2026-12-22T17:00')
  expect(preview(timing, W, now).map((time) => new Date(time).toISOString().slice(0, 16))).toEqual(['2026-12-23T08:00', '2026-12-24T08:00', '2026-12-25T08:00'])
  expect(preview({ ...timing, repeat: 'once' }, W, now)).toHaveLength(1)
  expect(preview({ ...timing, repeat: 'once', once: '2026-12-22T10:00' }, W, now)).toEqual([])
  expect(preview({ ...timing, repeat: 'once', once: '' }, W, now)).toEqual([])
  expect(preview({ ...timing, time: '' }, W, now)).toEqual([])
})

test('runs are at least 15 minutes apart, also over the hour and midnight', () => {
  for (const cron of ['*/15 * * * *', '0,30 * * * *', '0 8,20 * * *', '7 * * * *']) expect(repeatError(cron)).toBeNull()
  for (const cron of ['* * * * *', '*/14 * * * *', '0,50 * * * *', '0,50 0,23 * * *', '0,5 8 * * *']) expect(repeatError(cron)).toContain('15 minutes')
})

test('saving an edited task sends only what changed', () => {
  const task = { name: 'a', prompt: 'b', cron: '0 8 * * *', runOnceAt: null, timezone: W, projectId: null, workdir: null, model: '', approvals: 'auto' as const, newChat: true, enabled: true }
  expect(changedOnly(task, { ...task, name: 'c' })).toEqual({ name: 'c' })
  expect(changedOnly(task, { ...task, approvals: 'ask' })).toEqual({ approvals: 'ask' })
  // The time is one thing.
  expect(changedOnly(task, { ...task, cron: null, runOnceAt: 5 })).toEqual({ cron: null, runOnceAt: 5, timezone: W })
  expect(changedOnly(task, { name: 'a', enabled: true })).toEqual({})
})
