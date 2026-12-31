// When a schedule runs: five cron fields (minute, hour, day of month, month,
// day of week) read in a time zone.
//
// When the clocks change, a time of day still happens once a day: one that is
// skipped runs right after the jump, one that comes twice runs the first time.
// A schedule for every hour follows the real hours instead. A run that only the
// change brings too close to another one is left out.

const MINUTE = 60_000
const DAY = 86_400_000
/** Minutes between two runs of a task, at least. */
export const SHORTEST_INTERVAL = 15
/** How far ahead to look: 29 February on a given weekday comes every 28 years, or 40 around 2100. */
const MAX_DAYS = 41 * 366

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

type Field = { name: string; min: number; max: number; names?: string[] }
const FIELDS: Field[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of the month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS },
  { name: 'day of the week', min: 0, max: 7, names: DAYS },
]

type Schedule = { minutes: number[]; hours: number[]; days: Set<number>; months: Set<number>; weekdays: Set<number>; anyDay: boolean; anyWeekday: boolean }

const numberIn = (text: string, field: Field, last = false): number => {
  if (/^\d{1,2}$/.test(text)) return Number(text)
  const at = field.names?.findIndex((name) => name.slice(0, 3).toLowerCase() === text.toLowerCase()) ?? -1
  if (at < 0) return Number.NaN
  // Sunday closes a range such as fri-sun.
  return field.min + (last && at === 0 && field.max === 7 ? 7 : at)
}

function parseField(text: string, field: Field): Set<number> | string {
  const wrong = `“${text}” is not a valid ${field.name}.`
  const values = new Set<number>()
  for (const part of text.split(',')) {
    const match = /^(\*|[a-z0-9]+)(?:-([a-z0-9]+))?(?:\/(\d{1,2}))?$/i.exec(part)
    if (!match) return wrong
    const [, first, last, step] = match
    if (first === '*' && last !== undefined) return wrong
    const from = first === '*' ? field.min : numberIn(first, field)
    const highest = field.max === 7 ? 6 : field.max
    const to = first === '*' ? highest : last !== undefined ? (last.toLowerCase() === first.toLowerCase() ? from : numberIn(last, field, true)) : step !== undefined ? highest : from
    const by = step === undefined ? 1 : Number(step)
    if (!(from >= field.min && to <= field.max && from <= to && by > 0)) return wrong
    for (let value = from; value <= to; value += by) values.add(field.max === 7 ? value % 7 : value)
  }
  return values
}

function parse(cron: string): Schedule | string {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) return 'A schedule has five fields: minute, hour, day of the month, month, day of the week.'
  const sets: Set<number>[] = []
  for (const [index, part] of parts.entries()) {
    const values = parseField(part, FIELDS[index])
    if (typeof values === 'string') return values
    sets.push(values)
  }
  const sorted = (values: Set<number>) => [...values].sort((a, b) => a - b)
  return {
    minutes: sorted(sets[0]),
    hours: sorted(sets[1]),
    days: sets[2],
    months: sets[3],
    weekdays: sets[4],
    anyDay: parts[2].startsWith('*'),
    anyWeekday: parts[4].startsWith('*'),
  }
}

const runsOn = (schedule: Schedule, date: Date): boolean => {
  if (!schedule.months.has(date.getUTCMonth() + 1)) return false
  const day = schedule.days.has(date.getUTCDate())
  const weekday = schedule.weekdays.has(date.getUTCDay())
  // The old cron rule: with both given, either is enough.
  return schedule.anyDay || schedule.anyWeekday ? day && weekday : day || weekday
}

const formats = new Map<string, Intl.DateTimeFormat>()
const formatOf = (timezone: string) => {
  let format = formats.get(timezone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    formats.set(timezone, format)
  }
  return format
}

export function isTimeZone(timezone: unknown): timezone is string {
  if (typeof timezone !== 'string' || !timezone) return false
  try {
    formatOf(timezone)
    return true
  } catch {
    return false
  }
}

/** What the clock on the wall shows, as if it were UTC. */
function wallOf(time: number, timezone: string): number {
  const part: Record<string, number> = {}
  for (const { type, value } of formatOf(timezone).formatToParts(time)) part[type] = Number(value)
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second)
}
const offsetAt = (time: number, timezone: string) => wallOf(time, timezone) - Math.floor(time / 1000) * 1000

/** The moments the clock shows this: usually one, two when it is turned back, none when it is turned forward. */
function momentsOf(wall: number, timezone: string): number[] {
  const offsets = new Set([offsetAt(wall - DAY, timezone), offsetAt(wall + DAY, timezone)])
  return [...offsets]
    .map((offset) => wall - offset)
    .filter((time) => wallOf(time, timezone) === wall)
    .sort((a, b) => a - b)
}

/** The first moment the clock shows this or later. */
function firstMoment(wall: number, timezone: string): number {
  const [exact] = momentsOf(wall, timezone)
  if (exact !== undefined) return exact
  // Skipped: the jump lies between the two readings of this time.
  let before = wall - Math.max(offsetAt(wall - DAY, timezone), offsetAt(wall + DAY, timezone))
  let after = wall - Math.min(offsetAt(wall - DAY, timezone), offsetAt(wall + DAY, timezone))
  while (after - before > MINUTE) {
    const middle = before + Math.floor((after - before) / 2 / MINUTE) * MINUTE
    if (wallOf(middle, timezone) < wall) before = middle
    else after = middle
  }
  return after
}

/** The runs of a date near a clock change, and whether each stands for a time that was skipped. */
function runsNear(schedule: Schedule, timezone: string, day: number): { time: number; moved: boolean }[] {
  if (!runsOn(schedule, new Date(day))) return []
  const everyHour = schedule.hours.length === 24
  return schedule.hours.flatMap((hour) =>
    schedule.minutes.flatMap((minute): { time: number; moved: boolean }[] => {
      const wall = day + (hour * 60 + minute) * MINUTE
      const moments = momentsOf(wall, timezone)
      if (everyHour) return moments.map((time) => ({ time, moved: false }))
      return moments.length ? [{ time: moments[0], moved: false }] : [{ time: firstMoment(wall, timezone), moved: true }]
    }),
  )
}

/**
 * The runs of a date near a clock change that stay, in order. The change can
 * bring two times of day together: then the first one stays, and a skipped time
 * gives way to both sides.
 */
function runsKept(schedule: Schedule, timezone: string, day: number): number[] {
  const own = runsNear(schedule, timezone, day)
  if (!own.length) return []
  // The change may be at midnight, so the dates on both sides count too.
  const all = [...runsNear(schedule, timezone, day - DAY), ...own, ...runsNear(schedule, timezone, day + DAY)]
  const near = (a: number, b: number) => Math.abs(a - b) < SHORTEST_INTERVAL * MINUTE
  const kept: number[] = []
  for (const time of all.filter((run) => !run.moved).map((run) => run.time).sort((a, b) => a - b)) {
    const last = kept.at(-1)
    if (last === undefined || !near(last, time) || offsetAt(last, timezone) === offsetAt(time, timezone)) kept.push(time)
  }
  for (const { time, moved } of all) if (moved && !kept.some((other) => near(other, time))) kept.push(time)
  return [...new Set(own.map((run) => run.time))].filter((time) => kept.includes(time)).sort((a, b) => a - b)
}

function nextOf(schedule: Schedule, timezone: string, after: number): number | null {
  const today = Math.floor(wallOf(after, timezone) / DAY) * DAY
  for (let day = today, end = today + MAX_DAYS * DAY; day < end; day += DAY) {
    if (!runsOn(schedule, new Date(day))) continue
    const offset = offsetAt(day - DAY, timezone)
    if (offset !== offsetAt(day + 2 * DAY, timezone)) {
      const next = runsKept(schedule, timezone, day).find((time) => time > after)
      if (next !== undefined) return next
      continue
    }
    for (const hour of schedule.hours) {
      for (const minute of schedule.minutes) {
        const time = day + (hour * 60 + minute) * MINUTE - offset
        if (time > after) return time
      }
    }
  }
  return null
}

/** The first run after a moment; null for a wrong schedule or time zone, or one that never comes. */
export function nextRun(cron: string, timezone: string, after: number): number | null {
  const schedule = parse(cron)
  return typeof schedule === 'string' || !isTimeZone(timezone) ? null : nextOf(schedule, timezone, after)
}

export function nextRuns(cron: string, timezone: string, after: number, count: number): number[] {
  const runs: number[] = []
  for (let from: number | null = after; runs.length < count; ) {
    from = nextRun(cron, timezone, from)
    if (from === null) break
    runs.push(from)
  }
  return runs
}

/** What is wrong with a schedule, or null. */
export function cronError(cron: string): string | null {
  const schedule = parse(cron)
  if (typeof schedule === 'string') return schedule
  return nextOf(schedule, 'UTC', 0) === null ? 'This date never comes.' : null
}

/** Whether it runs on two dates in a row, ever. */
function runsInARow(schedule: Schedule): boolean {
  let before = false
  for (let day = 0; day < MAX_DAYS * DAY; day += DAY) {
    const runs = runsOn(schedule, new Date(day))
    if (runs && before) return true
    before = runs
  }
  return false
}

/** The shortest time between two runs by the clock, in minutes; Infinity for a wrong schedule. */
export function shortestGap(cron: string): number {
  const schedule = parse(cron)
  if (typeof schedule === 'string') return Infinity
  const times = schedule.hours.flatMap((hour) => schedule.minutes.map((minute) => hour * 60 + minute)).sort((a, b) => a - b)
  const within = Math.min(24 * 60, ...times.slice(1).map((time, index) => time - times[index]))
  // The last run of a day is followed by the first of the next, if it runs on that one.
  const overnight = times[0] + 24 * 60 - times.at(-1)!
  return overnight < within && runsInARow(schedule) ? overnight : within
}

/** A local date and time such as 2026-12-23T09:00 in a time zone; null when there is no such date. */
export function zonedTime(text: string, timezone: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(text.trim())
  if (!match || !isTimeZone(timezone)) return null
  const [year, month, day, hour, minute] = match.slice(1).map(Number)
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  return localText(wall) === `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}` ? firstMoment(wall, timezone) : null
}

const localText = (wall: number) => new Date(wall).toISOString().slice(0, 16)
/** The other way: a moment as the clock in a time zone shows it. */
export const localTime = (time: number, timezone: string): string => localText(wallOf(time, timezone))

const two = (value: number) => String(value).padStart(2, '0')
const listed = (words: string[], last = 'and') => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}`)

/** The schedule in words, or as written when words would only confuse. */
export function describeCron(cron: string): string {
  const custom = `Custom: ${cron.trim().replace(/\s+/g, ' ')}`
  const schedule = parse(cron)
  if (typeof schedule === 'string') return custom
  const { minutes, hours, days, months, weekdays } = schedule
  const [minute, hour] = cron.trim().split(/\s+/)
  const allMonths = months.size === 12
  // As in runsOn: with both kinds of day given, either is enough, so all of one kind is every day.
  const either = !schedule.anyDay && !schedule.anyWeekday
  const everyDay = either ? days.size === 31 || weekdays.size === 7 : days.size === 31 && weekdays.size === 7
  const plainDays = everyDay && allMonths

  if (plainDays && hours.length === 24) {
    if (minutes.length === 60) return 'Every minute'
    const step = /^\*\/(\d+)$/.exec(minute)
    if (step && 60 % Number(step[1]) === 0) return `Every ${step[1]} minutes`
    if (minutes.length === 1) return minutes[0] === 0 ? 'Every hour' : `Every hour at :${two(minutes[0])}`
  }
  const hourStep = /^\*\/(\d+)$/.exec(hour)
  if (plainDays && hourStep && 24 % Number(hourStep[1]) === 0 && minutes.length === 1 && minutes[0] === 0 && Number(hourStep[1]) > 1) return `Every ${hourStep[1]} hours`

  if (hours.length * minutes.length > 4) return custom
  const time = listed(hours.flatMap((h) => minutes.map((m) => `${two(h)}:${two(m)}`)))
  const weekdayNames = listed([...weekdays].sort((a, b) => (a || 7) - (b || 7)).map((day) => DAYS[day]))
  const monthNames = allMonths ? 'the month' : listed([...months].sort((a, b) => a - b).map((month) => MONTHS[month - 1]))
  const dayNumbers = [...days].sort((a, b) => a - b)
  const onDays = `day${dayNumbers.length > 1 ? 's' : ''} ${listed(dayNumbers.map(String))} of ${monthNames}`
  const inMonths = allMonths ? '' : ` in ${monthNames}`
  if (everyDay) return `Every day${inMonths} at ${time}`
  if (days.size === 31) {
    const working = weekdays.size === 5 && !weekdays.has(0) && !weekdays.has(6)
    return `Every ${working ? 'weekday' : weekdayNames}${inMonths} at ${time}`
  }
  if (dayNumbers.length > 5) return custom
  if (weekdays.size === 7) return `On ${onDays} at ${time}`
  return !either ? custom : `On ${onDays} or on ${weekdayNames} at ${time}`
}
