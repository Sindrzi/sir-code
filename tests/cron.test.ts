import { expect, test } from 'bun:test'

import { cronError, describeCron, isTimeZone, localTime, nextRun, nextRuns, zonedTime } from '../src/shared/cron'

const W = 'Europe/Warsaw'
const at = (text: string) => Date.parse(text)
const iso = (time: number | null) => (time === null ? null : new Date(time).toISOString().replace(':00.000Z', 'Z'))

test('the next run, in the person’s own time', () => {
  const table: [cron: string, after: string, next: string | null, zone?: string][] = [
    // Every day, before and after today's time; a run at this very minute is over.
    ['0 8 * * *', '2026-12-22T06:59:00Z', '2026-12-22T07:00Z'],
    ['0 8 * * *', '2026-12-22T07:00:00Z', '2026-12-23T07:00Z'],
    ['0 8 * * *', '2026-07-01T06:30:00Z', '2026-07-02T06:00Z'],
    // Lists, ranges, steps, names
    ['*/15 * * * *', '2026-12-22T10:01:30Z', '2026-12-22T10:15Z'],
    ['5,35 9-17/4 * * *', '2026-12-22T08:35:00Z', '2026-12-22T12:05Z'],
    ['10/20 * * * *', '2026-12-22T10:31:00Z', '2026-12-22T10:50Z'],
    ['0 9 * * 1-5', '2026-12-25T09:00:00Z', '2026-12-28T08:00Z'],
    ['0 9 * * MON-FRI', '2026-12-25T09:00:00Z', '2026-12-28T08:00Z'],
    ['0 9 * * sat,sun', '2026-12-22T09:00:00Z', '2026-12-26T08:00Z'],
    ['0 9 * * 7', '2026-12-22T09:00:00Z', '2026-12-27T08:00Z'],
    ['0 9 * * fri-sun', '2026-12-26T09:00:00Z', '2026-12-27T08:00Z'],
    ['0 9 1 jan,jul *', '2027-01-02T00:00:00Z', '2027-07-01T07:00Z'],
    // Month ends and years
    ['0 0 31 * *', '2027-01-31T12:00:00Z', '2027-03-30T22:00Z'],
    ['0 12 30 * *', '2027-01-30T12:00:00Z', '2027-03-30T10:00Z'],
    ['0 12 29 2 *', '2026-12-22T00:00:00Z', '2028-02-29T11:00Z'],
    ['59 23 31 12 *', '2026-12-31T22:59:00Z', '2027-12-31T22:59Z'],
    ['0 12 30 2 *', '2026-12-22T00:00:00Z', null],
    // Day of month or day of week, when both are given
    ['0 12 13 * 5', '2026-12-22T00:00:00Z', '2026-12-25T11:00Z'],
    ['0 12 13 * 5', '2027-01-09T00:00:00Z', '2027-01-13T11:00Z'],
    // Other zones
    ['30 9 * * *', '2026-12-22T00:00:00Z', '2026-12-22T04:00Z', 'Asia/Kolkata'],
    ['0 0 * * *', '2026-12-22T00:00:00Z', '2026-12-22T05:00Z', 'America/New_York'],
    ['0 0 * * *', '2026-12-22T00:00:00Z', '2026-12-23T00:00Z', 'UTC'],
  ]
  for (const [cron, after, next, zone] of table) expect({ cron, after, next: iso(nextRun(cron, zone ?? W, at(after))) }).toEqual({ cron, after, next })
})

const runs = (cron: string, after: string, count: number) => nextRuns(cron, W, at(after), count).map(iso)

test('the clocks go forward: the hour that is skipped runs once, right after it', () => {
  // 28 March 2027, Warsaw: 01:59 is followed by 03:00 (01:00 UTC).
  expect(runs('30 2 * * *', '2027-03-26T12:00:00Z', 3)).toEqual(['2027-03-27T01:30Z', '2027-03-28T01:00Z', '2027-03-29T00:30Z'])
  expect(runs('0,30 2 * * *', '2027-03-27T12:00:00Z', 2)).toEqual(['2027-03-28T01:00Z', '2027-03-29T00:00Z'])
  // The time of day stays, whatever UTC does.
  expect(runs('0 8 * * *', '2027-03-27T00:00:00Z', 2)).toEqual(['2027-03-27T07:00Z', '2027-03-28T06:00Z'])
  // Every hour stays an hour apart.
  expect(runs('0 * * * *', '2027-03-27T23:30:00Z', 3)).toEqual(['2027-03-28T00:00Z', '2027-03-28T01:00Z', '2027-03-28T02:00Z'])
})

test('the clocks go back: a time of day runs once, every hour runs in both', () => {
  // 31 October 2027, Warsaw: 02:59 is followed by 02:00 again (01:00 UTC).
  expect(runs('30 2 * * *', '2027-10-30T12:00:00Z', 2)).toEqual(['2027-10-31T00:30Z', '2027-11-01T01:30Z'])
  expect(runs('30 2 * * *', '2027-10-31T00:30:00Z', 1)).toEqual(['2027-11-01T01:30Z'])
  expect(runs('0 * * * *', '2027-10-30T23:30:00Z', 4)).toEqual(['2027-10-31T00:00Z', '2027-10-31T01:00Z', '2027-10-31T02:00Z', '2027-10-31T03:00Z'])
  expect(runs('*/30 * * * *', '2027-10-31T00:00:00Z', 4)).toEqual(['2027-10-31T00:30Z', '2027-10-31T01:00Z', '2027-10-31T01:30Z', '2027-10-31T02:00Z'])
})

test('what is not a schedule is refused with a reason', () => {
  for (const cron of ['', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '5-1 * * * *', '*/0 * * * *', '1,,2 * * * *', 'a * * * *', '* * * foo *', '1.5 * * * *', '-1 * * * *', '1-2-3 * * * *', '*/5/2 * * * *'])
    expect({ cron, error: typeof cronError(cron), next: nextRun(cron, W, 0) }).toEqual({ cron, error: 'string', next: null })
  expect(cronError('0 8 * * mon')).toBe(null)
  expect(cronError('0 12 30 2 *')).toContain('never')
  expect(nextRun('0 8 * * *', 'Mars/Base', 0)).toBe(null)
  expect(isTimeZone('Europe/Warsaw')).toBe(true)
  expect(isTimeZone('Mars/Base')).toBe(false)
})

test('a schedule in words', () => {
  const table: Record<string, string> = {
    '0 8 * * *': 'Every day at 08:00',
    '30 7 * * 1-5': 'Every weekday at 07:30',
    '0 9 * * mon': 'Every Monday at 09:00',
    '0 9 * * 6,0': 'Every Saturday and Sunday at 09:00',
    '0 9,18 * * *': 'Every day at 09:00 and 18:00',
    '0 * * * *': 'Every hour',
    '15 * * * *': 'Every hour at :15',
    '*/10 * * * *': 'Every 10 minutes',
    '* * * * *': 'Every minute',
    '0 9 1 * *': 'On day 1 of the month at 09:00',
    '0 9 24 12 *': 'On day 24 of December at 09:00',
    '0 12 13 * 5': 'On day 13 of the month or on Friday at 12:00',
    '0 */2 * * *': 'Every 2 hours',
    '*/10 9-17 * * 1-5': 'Custom: */10 9-17 * * 1-5',
  }
  for (const [cron, words] of Object.entries(table)) expect({ cron, words: describeCron(cron) }).toEqual({ cron, words })
})

test('a date and time as the person writes it', () => {
  expect(iso(zonedTime('2026-12-23T09:00', W))).toBe('2026-12-23T08:00Z')
  expect(iso(zonedTime('2026-07-01 09:00', W))).toBe('2026-07-01T07:00Z')
  // Skipped by the clocks: the first moment after it. Repeated: the first one.
  expect(iso(zonedTime('2027-03-28T02:30', W))).toBe('2027-03-28T01:00Z')
  expect(iso(zonedTime('2027-10-31T02:30', W))).toBe('2027-10-31T00:30Z')
  for (const bad of ['tomorrow', '2026-02-30T09:00', '2026-13-01T09:00', '2026-12-23T25:00', '']) expect({ bad, time: zonedTime(bad, W) }).toEqual({ bad, time: null })
  expect(localTime(at('2026-12-23T08:00:00Z'), W)).toBe('2026-12-23T09:00')
})

test('a range from a day to the same day is that day', () => {
  expect(describeCron('0 8 * * sun-sun')).toBe('Every Sunday at 08:00')
  expect(describeCron('0 8 * * mon-sun')).toBe('Every day at 08:00')
})
