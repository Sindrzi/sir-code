// The prompt queue and scheduled tasks: order, edits that meet, and when a rule really runs.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { changedOnly, FOLDER, placeOf, preview, revived, timingOf, whenOf, whereOf, WHOLE } from '../src/app/lib/schedules'
import { describeCron, nextRun, nextRuns, shortestGap } from '../src/shared/cron'
import { repeatError, type Schedule } from '../src/shared/schedules'
import { ensureSchema } from '../src/worker/db'
import { queue } from '../src/worker/routes/queue'
import { schedules } from '../src/worker/routes/schedules'
import type { AppContext, Env } from '../src/worker/env'
import { finishRun, tick } from '../src/worker/schedules'
import { runScheduleTool, type ScheduleToolContext } from '../src/worker/scheduleTools'
import { memoryD1 } from './d1'

const W = 'Europe/Warsaw'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const db = memoryD1()
const env = {} as Env
const app = new Hono<AppContext>()
app.use('*', async (c, next) => {
  c.set('db', db)
  c.set('user', { sub: 'me' } as never)
  await next()
})
app.route('/queue', queue)
app.route('/schedules', schedules)
const work: Promise<unknown>[] = []
afterAll(() => Promise.allSettled(work))
const context = { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext
const call = async <T>(method: string, path: string, json?: unknown) => {
  const response = await app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(json === undefined ? {} : { body: JSON.stringify(json) }) }, env, context)
  return { status: response.status, body: (await response.json()) as T & { message?: string } }
}

beforeAll(() => ensureSchema(db))
beforeEach(async () => {
  for (const table of ['prompt_queue', 'schedules', 'projects', 'messages', 'conversations']) await db.prepare(`DELETE FROM ${table}`).run()
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c', 'me', 't', '', 1, 1)`).run()
})

// ---------------------------------------------------------------------------
// The queue

type Page = { items: { id: string; content: string }[] }
const add = (content: string, more: object = {}) => call<Page>('POST', '/queue', { conversationId: 'c', content, ...more })
const words = (page: Page) => page.items.map((item) => item.content).join('')
const fill = async (text: string) => {
  let page: Page = { items: [] }
  for (const letter of text) page = (await add(letter)).body
  return page.items.map((item) => item.id)
}
const send = (id: string) => db.prepare(`DELETE FROM prompt_queue WHERE id = ?`).bind(id).run()

test('what is added after the first one was sent goes to the end, or to the place that was asked for', async () => {
  const [first] = await fill('ABC')
  await send(first)
  expect(words((await add('D')).body)).toBe('BCD')
  const [second] = (await call<Page>('GET', '/queue?conversationId=c')).body.items
  await send(second.id)
  expect(words((await add('x', { position: 2 })).body)).toBe('CxD')
  expect(words((await add('y', { position: 1 })).body)).toBe('yCxD')
  expect(words((await add('z', { position: 99 })).body)).toBe('yCxDz')
})

test('prompts added at the same moment are all there, each in one place', async () => {
  const pages = await Promise.all([...'ABCDE'].map((letter) => add(letter)))
  expect(pages.map((page) => page.status)).toEqual([200, 200, 200, 200, 200])
  const items = (await call<Page>('GET', '/queue?conversationId=c')).body
  expect([...words(items)].sort().join('')).toBe('ABCDE')
  expect(words((await add('F')).body)).toBe(`${words(items)}F`)
})

test('the same prompt sent twice at once is queued once, and both are told the queue', async () => {
  await fill('A')
  const id = crypto.randomUUID()
  for (const position of [undefined, 1]) {
    const both = await Promise.all([add('B', { id, position }), add('B', { id, position })])
    expect(both.map(({ status, body }) => ({ status, words: words(body) }))).toEqual([{ status: 200, words: 'AB' }, { status: 200, words: 'AB' }])
  }
})

test('an order that names a prompt twice is refused and changes nothing', async () => {
  const [a, b, c] = await fill('ABC')
  expect((await call('POST', '/queue/reorder', { conversationId: 'c', ids: [b, a, b, c] })).status).toBe(400)
  expect(words((await add('D')).body)).toBe('ABCD')
  expect(words((await call<Page>('POST', '/queue/reorder', { conversationId: 'c', ids: [b, a] })).body)).toBe('BACD')
})

// ---------------------------------------------------------------------------
// Saved tasks

const create = async (json: object = {}) => {
  const { status, body } = await call<{ schedule: Schedule }>('POST', '/schedules', { name: 'News', prompt: 'Read the news', cron: '0 9 * * *', timezone: 'UTC', ...json })
  expect({ status, message: body.message }).toEqual({ status: 200, message: undefined })
  return body.schedule
}
const patch = (id: string, json: object) => call<{ schedule: Schedule }>('PATCH', `/schedules/${id}`, json)
const load = async (id: string) => (await db.prepare(`SELECT * FROM schedules WHERE id = ?`).bind(id).first<Record<string, unknown>>())!
const chat = (): ScheduleToolContext => ({ env, db, owner: 'me', approvals: 'auto', projectId: null, workdir: null, folder: null, timezone: 'UTC', scheduled: false, unattended: false })

/** What the form sends after these changes in it. */
function edited(schedule: Schedule, { name = schedule.name, place, folder, timing, gone = false }: { name?: string; place?: string; folder?: string; timing?: object; gone?: boolean }) {
  const when = whenOf(schedule, { ...timingOf(schedule), ...timing }, schedule.timezone)!
  return changedOnly(schedule, {
    name,
    ...when,
    timezone: schedule.timezone,
    ...whereOf(schedule, gone, place ?? placeOf(schedule, gone), folder ?? schedule.workdir ?? ''),
    ...(revived(schedule, when, Date.now()) ? { enabled: true } : {}),
  })
}

test('a new name in the form sends the name alone, and leaves a task that is off off', async () => {
  const soon = Math.floor(Date.now() / 60_000) * 60_000 + DAY
  const off = await create({ cron: null, runOnceAt: soon, enabled: false })
  expect(edited(off, { name: 'x' })).toEqual({ name: 'x' })
  // The second 02:30 of the night the clocks go back.
  const twice = await create({ cron: null, runOnceAt: Date.parse('2027-10-31T01:30:00Z'), timezone: W })
  expect(edited(twice, { name: 'x' })).toEqual({ name: 'x' })
  expect(preview(timingOf(twice), W, Date.parse('2027-01-01T00:00:00Z'), twice)).toEqual([twice.runOnceAt!])
  // A rule the simple choices write differently.
  const padded = { ...twice, cron: '00 08 * * *', runOnceAt: null }
  expect(edited(padded, { name: 'x' })).toEqual({ name: 'x' })
  expect(edited(padded, { timing: { time: '10:15' } })).toEqual({ cron: '15 10 * * *', runOnceAt: null, timezone: W })
})

test('a new time turns on only a task whose time was over', () => {
  const now = Date.parse('2027-01-10T12:00:00Z')
  const task = { cron: null, timezone: 'UTC', enabled: false }
  const later = { cron: null, runOnceAt: now + DAY }
  expect(revived({ ...task, runOnceAt: now - HOUR }, later, now)).toBe(true)
  expect(revived({ ...task, runOnceAt: now - HOUR }, { cron: null, runOnceAt: now - HOUR }, now)).toBe(false)
  expect(revived({ ...task, runOnceAt: now + HOUR }, later, now)).toBe(false)
  expect(revived({ ...task, cron: '0 9 * * *', runOnceAt: null }, later, now)).toBe(false)
})

test('a new name keeps the next run and the failures; other changes start the count again', async () => {
  const { id } = await create()
  const runs = Date.now() + 5 * HOUR
  const fail = () => db.prepare(`UPDATE schedules SET failures = 2, next_run_at = ? WHERE id = ?`).bind(runs, id).run()
  await fail()
  await patch(id, { name: 'Other' })
  await runScheduleTool(chat(), 'update_schedule', { id, name: 'Third', cron: '0 9 * * *', timezone: 'UTC' })
  expect(await load(id)).toMatchObject({ name: 'Third', failures: 2, next_run_at: runs, enabled: 1 })
  await db.prepare(`UPDATE schedules SET last_conversation_id = 'run' WHERE id = ?`).bind(id).run()
  await finishRun(env, db, 'me', id, 'run', 'error', 'No.')
  expect(await load(id)).toMatchObject({ enabled: 0, next_run_at: null })
  await fail()
  await patch(id, { prompt: 'Read less' })
  expect(await load(id)).toMatchObject({ failures: 0 })
})

test('a tool that repeats the task’s own time does not move it to the first of two', async () => {
  const at = Date.parse('2027-10-31T01:30:00Z')
  const { id } = await create({ cron: null, runOnceAt: at, timezone: W })
  const { error } = (await runScheduleTool({ ...chat(), timezone: W }, 'update_schedule', { id, name: 'x', run_at: '2027-10-31T02:30' }))!
  expect({ error, ...(await load(id)) }).toMatchObject({ error: undefined, name: 'x', run_once_at: at, next_run_at: at })
})

test('edits that meet are both saved, and the next run is the one the rule gives', async () => {
  const consistent = async (id: string) => {
    const row = await load(id)
    expect(row.next_run_at).toBe(nextRun(String(row.cron), String(row.timezone), Date.now()))
    return row
  }
  for (let round = 0; round < 5; round++) {
    const { id } = await create()
    const answers = await Promise.all([patch(id, { cron: '0 17 * * *' }), patch(id, { name: 'Other' }), patch(id, { timezone: 'Asia/Tokyo' }), patch(id, { newChat: false })])
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200])
    expect(await consistent(id)).toMatchObject({ cron: '0 17 * * *', name: 'Other', timezone: 'Asia/Tokyo', new_chat: 0 })
    // The agent's edit and the person's.
    const [tool] = await Promise.all([runScheduleTool(chat(), 'update_schedule', { id, cron: '0 6 * * *' }), patch(id, { prompt: 'Read less', timezone: 'UTC' })])
    expect(tool?.error).toBeUndefined()
    expect(await consistent(id)).toMatchObject({ cron: '0 6 * * *', prompt: 'Read less', timezone: 'UTC' })
    // Turned off while its time changes: off, and nothing planned.
    await Promise.all([patch(id, { cron: '0 7 * * *' }), patch(id, { enabled: false })])
    expect(await load(id)).toMatchObject({ cron: '0 7 * * *', enabled: 0, next_run_at: null })
  }
})

test('the look for times too far ahead does not undo a rule changed meanwhile', async () => {
  const { id } = await create()
  // Both rules may have this next run, but only one of them after the edit.
  await db.prepare(`UPDATE schedules SET next_run_at = ? WHERE id = ?`).bind(Date.now() + 40 * DAY, id).run()
  const slow = new Proxy(db, {
    get: (target, key) =>
      key !== 'prepare'
        ? target[key as keyof typeof target]
        : (sql: string) => {
            // Between the reading and the writing of the tick.
            if (sql.startsWith('UPDATE schedules SET next_run_at')) void target.prepare(`UPDATE schedules SET cron = '0 9 1 1 *' WHERE id = ?`).bind(id).run()
            return target.prepare(sql)
          },
  })
  const before = (await load(id)).next_run_at
  await tick({ env, db: slow, owner: 'me', waitUntil: () => {} })
  expect(await load(id)).toMatchObject({ cron: '0 9 1 1 *', next_run_at: before })
})

test('another folder lets go of a project that was deleted, and only then', async () => {
  const project = (id: string) => db.prepare(`INSERT INTO projects (id, owner_sub, name, path, created_at, updated_at) VALUES (?, 'me', 'P', '/p', 1, 1)`).bind(id).run()
  await project('p')
  const task = await create({ projectId: 'p' })
  // The project is there: its instructions still apply in the other folder.
  expect((await patch(task.id, edited(task, { place: FOLDER, folder: '/other' }))).body.schedule).toMatchObject({ projectId: 'p', workdir: '/other' })
  const inFolder = (await patch(task.id, {})).body.schedule
  await db.prepare(`DELETE FROM projects`).run()
  // Shown as a deleted project, so that the person can choose; a new name chooses nothing.
  expect(placeOf(inFolder, true)).toBe('p')
  expect(edited(inFolder, { name: 'x', gone: true })).toEqual({ name: 'x' })
  expect(edited(inFolder, { place: FOLDER, gone: true })).toEqual({ projectId: null })
  expect(edited(inFolder, { place: WHOLE, gone: true })).toEqual({ projectId: null, workdir: null })
  // An older form sends the folder without the project.
  expect((await patch(task.id, { workdir: '/new' })).body.schedule).toMatchObject({ projectId: null, workdir: '/new' })
})

test('the last place of a hundred is given once', async () => {
  const rows = [...Array(99).keys()]
  for (const n of rows) await db.prepare(`INSERT INTO schedules (id, owner_sub, name, prompt, cron, timezone, created_at) VALUES (?, 'me', 'x', 'x', '0 9 * * *', 'UTC', 1)`).bind(`s${n}`).run()
  const task = { name: 'x', prompt: 'x', cron: '0 9 * * *', timezone: 'UTC' }
  const both = await Promise.all([call('POST', '/schedules', task), call('POST', '/schedules', task)])
  expect(both.map((answer) => answer.status).sort()).toEqual([200, 400])
  expect(await db.prepare(`SELECT COUNT(*) AS n FROM schedules`).first<{ n: number }>()).toEqual({ n: 100 })
  expect((await runScheduleTool(chat(), 'schedule_task', task))?.error).toContain('already 100')
})

// ---------------------------------------------------------------------------
// When a rule runs

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** The runs of two months read from the words alone; null for words this test does not know. */
function runsSaid(words: string, from: number, days: number): number[] | null {
  const every = /^Every (?:(\d+) minutes|(\d+) hours|(minute)|(hour)(?: at :(\d\d))?)$/.exec(words)
  const times: number[] = []
  let onDay = (_: Date) => true
  if (every) {
    const [, minutes, hours, minute, , past] = every
    const step = minutes ? Number(minutes) : hours ? Number(hours) * 60 : minute ? 1 : 60
    for (let time = Number(past ?? 0); time < 24 * 60; time += step) times.push(time)
  } else {
    const match = /^(Every|On) (.+?)(?: in ([A-Z][A-Za-z, ]+))? at ([\d:, and]+)$/.exec(words)
    if (!match) return null
    const [, , what, months, at] = match
    for (const [, hour, minute] of at.matchAll(/(\d\d):(\d\d)/g)) times.push(Number(hour) * 60 + Number(minute))
    const inMonths = (text: string | undefined, date: Date) => !text || text === 'the month' || text.includes(MONTHS[date.getUTCMonth()])
    const named = (text: string, date: Date) => text === 'day' || (text === 'weekday' ? date.getUTCDay() % 6 !== 0 : text.includes(DAYS[date.getUTCDay()]))
    const dates = /^days? ([\d, and]+) of (.+?)(?: or on (.+))?$/.exec(what)
    // "On day 1 of June or on Monday": the month counts for both.
    if (dates) onDay = (date) => inMonths(dates[2], date) && (dates[1].match(/\d+/g)!.map(Number).includes(date.getUTCDate()) || Boolean(dates[3] && named(dates[3], date)))
    else onDay = (date) => inMonths(months, date) && named(what, date)
  }
  const runs: number[] = []
  for (let day = from; day < from + days * DAY; day += DAY) if (onDay(new Date(day))) runs.push(...times.map((time) => day + time * 60_000))
  return runs.filter((time) => time > from).sort((a, b) => a - b)
}

test('the words for a rule say when it really runs', () => {
  expect(describeCron('0 9 1-31 * MON')).toBe('Every day at 09:00')
  expect(describeCron('0 9 1 * 0-6')).toBe('Every day at 09:00')
  expect(describeCron('0 9 1-31 6 0-6')).toBe('Every day in June at 09:00')
  expect(describeCron('0 9 1-31 * *')).toBe('Every day at 09:00')
  expect(describeCron('0 9 * * 0-6')).toBe('Every day at 09:00')
  const from = Date.parse('2027-01-04T00:00:00Z')
  let said = 0
  for (const minute of ['0', '5', '*', '*/20', '0,30', '*/7'])
    for (const hour of ['9', '*', '*/6', '8,20', '0-23', '*/24', '1-23/2'])
      for (const day of ['*', '1-31', '1', '13,31', '*/2', '*/31', '*/1', '1-30'])
        for (const month of ['*', '1-12', '2', 'jan,feb'])
          for (const weekday of ['*', '0-6', '1-7', 'mon', '1-5', '*/2', '*/7', 'sat,sun', '*/1']) {
            const cron = [minute, hour, day, month, weekday].join(' ')
            const words = describeCron(cron)
            if (words.startsWith('Custom: ')) continue
            const wanted = runsSaid(words, from, 62)
            const count = Math.min(wanted?.length ?? 1, 45)
            expect({ cron, words, runs: count ? nextRuns(cron, 'UTC', from, count) : [] }).toEqual({ cron, words, runs: wanted?.slice(0, count) as number[] })
            said++
          }
  expect(said).toBeGreaterThan(1_000)
}, 30_000)

test('two runs over midnight count only when both days have one', () => {
  expect(shortestGap('0,55 0,23 * * MON')).toBe(55)
  for (const cron of ['0,55 0,23 * * MON', '0,55 0,23 1,15 * *', '55 23 28 2 *', '0,55 0,23 * * 1,3,5']) expect({ cron, error: repeatError(cron) }).toEqual({ cron, error: null })
  // Sunday follows Saturday, and the 1st follows the 31st; a Monday may be the 2nd.
  for (const cron of ['0,55 0,23 * * 6,0', '0,55 0,23 1,31 * *', '0,55 0,23 2 * MON', '0,55 0,23 28,29 2 *']) expect({ cron, error: repeatError(cron) }).toEqual({ cron, error: expect.stringContaining('15 minutes') })
})

const iso = (cron: string, zone: string, after: string, count: number) => nextRuns(cron, zone, Date.parse(after), count).map((time) => new Date(time).toISOString().slice(5, 16))

test('a skipped time that would run right beside another one is left out', () => {
  expect(repeatError('5,45 2,3 * * *')).toBeNull()
  // 28 March 2027, Warsaw: 02:05 and 02:45 do not exist, 03:05 and 03:45 do.
  expect(iso('5,45 2,3 * * *', W, '2027-03-27T12:00:00Z', 3)).toEqual(['03-28T01:05', '03-28T01:45', '03-29T00:05'])
  expect(iso('30,50 1,2 * * *', W, '2027-03-27T12:00:00Z', 3)).toEqual(['03-28T00:30', '03-28T00:50', '03-28T23:30'])
  // Both exist, five minutes apart once the hour between them is gone.
  expect(iso('0,55 1,3 * * *', W, '2027-03-27T12:00:00Z', 4)).toEqual(['03-28T00:00', '03-28T00:55', '03-28T01:55', '03-28T23:00'])
  // Alone, it still runs right after the jump.
  expect(iso('0,30 2 * * *', W, '2027-03-27T12:00:00Z', 2)).toEqual(['03-28T01:00', '03-29T00:00'])
})

test('no rule that is accepted ever runs twice within 15 minutes, in any zone', () => {
  // Jumps at 02:00, at midnight, and one of half an hour.
  const zones = { [W]: ['2027-03-26', '2027-10-29'], 'America/Havana': ['2027-03-12', '2027-11-05'], 'Africa/Cairo': ['2027-04-28', '2027-10-27'], 'Australia/Lord_Howe': ['2027-04-02', '2027-10-01'] }
  for (const minutes of ['5,45', '0,55', '*/15', '30,50', '10', '20,35'])
    for (const hours of ['*', '2,3', '1,2', '0,23', '1,3', '0-3', '0,1'])
      for (const days of ['* * *', '* * sun', '* * sat,sun', '28 3 *']) {
        const cron = `${minutes} ${hours} ${days}`
        if (repeatError(cron)) continue
        for (const [zone, days] of Object.entries(zones))
          for (const day of days) {
            const from = Date.parse(`${day}T12:00:00Z`)
            let last = 0
            for (let next = nextRun(cron, zone, from); next !== null && next < from + 3 * DAY; next = nextRun(cron, zone, next)) {
              if (next - last < 15 * 60_000) throw new Error(`${cron} in ${zone}: ${new Date(last).toISOString()} and ${new Date(next).toISOString()}`)
              last = next
            }
          }
      }
}, 60_000)
