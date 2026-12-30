import { afterAll, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { startScheduleTicker } from '../electron/schedule-ticker.mjs'
import { DAILY_MESSAGE_LIMIT, DEFAULT_MODEL, needsApproval } from '../src/shared/config'
import type { Schedule } from '../src/shared/schedules'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { replies } from '../src/worker/replyRegistry'
import { changedOnly } from '../src/app/lib/schedules'
import { runChatTool, type ChatToolContext } from '../src/worker/chats'
import { checkScheduleCall, runScheduleTool, type ScheduleToolContext } from '../src/worker/scheduleTools'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const HOUR = 3_600_000
const OWNER = 'dev-user'

// The real app over an in-memory database, with a model that says what the test wants.
type Asked = { messages: { role: string; content: unknown }[] }
let asked: Asked[] = []
let answer: (request: Asked) => unknown = () => ({ content: 'Done.' })
/** What it calls a chat, asked for beside the reply. */
let nameFor: (message: string) => string = () => 'A title'
const model = Bun.serve({
  port: 0,
  async fetch(request) {
    if (request.url.endsWith('/models')) return Response.json({ data: [{ id: DEFAULT_MODEL, capabilities: { streaming: false } }] })
    if (!request.url.endsWith('/chat/completions')) return new Response('', { status: 404 })
    const body = (await request.json()) as Asked
    if (String(body.messages[0]!.content).startsWith('You name conversations')) return Response.json({ choices: [{ message: { content: nameFor(String(body.messages[1]!.content)) } }] })
    asked.push(body)
    return Response.json({ choices: [{ message: await answer(body) }] })
  },
})

// The real file service, which only knows its own folder at first.
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-schedules-')))
const notices: { kind: string; title: string; body: string }[] = []
mkdirSync(path.join(dir, 'home/workspace'), { recursive: true })
const service: { port: number; close(): Promise<void> } = await startAgentService({
  key: TEST_KEY,
  root: path.join(dir, 'home/workspace'),
  home: path.join(dir, 'home'),
  port: 0,
  host: { announce: (notice: (typeof notices)[number]) => void notices.push(notice) },
})
afterAll(async () => {
  model.stop(true)
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

let db = memoryD1()
let pending: Promise<unknown>[] = []
const env = () => ({ DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1`, SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}` }) as unknown as Env
const ctx = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException() {} } as unknown as ExecutionContext

const call = async <T = Record<string, unknown>>(method: string, path: string, json?: unknown, headers: Record<string, string> = {}) => {
  const response = await app.fetch(
    new Request(`http://sir.test/api${path}`, {
      method,
      headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json', ...headers },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    }),
    env(),
    ctx,
  )
  return { status: response.status, body: (await response.json().catch(() => ({}))) as T }
}
const until = async <T>(look: () => Promise<T | null | undefined | false>): Promise<T> => {
  for (let attempt = 0; attempt < 200; attempt++) {
    const found = await look()
    if (found) return found
    await Bun.sleep(20)
  }
  throw new Error('It did not happen in time.')
}
const list = async () => (await call<{ items: Schedule[] }>('GET', '/schedules')).body.items
const only = async () => (await list())[0]
const create = async (json: object = {}) => {
  const { status, body } = await call<{ schedule: Schedule; message?: string }>('POST', '/schedules', { name: 'News', prompt: 'Read the news', cron: '0 8 * * *', timezone: 'Europe/Warsaw', ...json })
  expect({ status, message: body.message }).toEqual({ status: 200, message: undefined })
  return body.schedule
}
const due = (scheduleId: string, at: number) => db.prepare(`UPDATE schedules SET next_run_at = ?1, run_once_at = CASE WHEN cron IS NULL THEN ?1 END WHERE id = ?2`).bind(at, scheduleId).run()
const tick = async () => (await call<{ started: number; missed: number }>('POST', '/schedules/tick')).body
const settled = (status: string) => until(async () => { const schedule = await only(); return schedule.lastStatus === status && schedule })
const chats = async () => (await db.prepare(`SELECT * FROM conversations WHERE schedule_id != ''`).all<Record<string, unknown>>()).results

beforeEach(async () => {
  await Promise.allSettled(pending)
  pending = []
  db = memoryD1()
  asked = []
  notices.length = 0
  answer = () => ({ content: 'Done.' })
  nameFor = () => 'A title'
  await call('GET', '/schedules')
})

test('a due task runs once, even with two ticks at the same time', async () => {
  const schedule = await create()
  await due(schedule.id, Date.now() - 1_000)
  // The slot of a daily task is in its cron, so make every minute one.
  await db.prepare(`UPDATE schedules SET cron = '* * * * *'`).bind().run()
  // Asked against the start: a new minute may begin before the end of this test.
  const before = Date.now()
  const both = await Promise.all([tick(), tick()])
  expect(both.map((result) => result.started).sort()).toEqual([0, 1])
  const done = await settled('done')
  expect(done.nextRunAt).toBeGreaterThan(before)
  expect(done.lastRunAt).toBeGreaterThan(Date.now() - 10_000)
  const [chat, ...more] = await chats()
  expect(more).toEqual([])
  expect(chat).toMatchObject({ id: done.lastConversationId, title: 'News', approvals: 'ask', schedule_id: schedule.id })
  const [{ messages }] = asked
  expect(messages.at(-1)!.content).toContain('# Scheduled run')
  expect(messages.some((message) => message.role === 'user' && message.content === 'Read the news')).toBe(true)
  expect(JSON.stringify(messages)).toContain('Europe/Warsaw')
})

test('nothing runs before its time, turned off, or without the key', async () => {
  const schedule = await create()
  expect(await tick()).toEqual({ started: 0, missed: 0 })
  await call('PATCH', `/schedules/${schedule.id}`, { enabled: false })
  expect(await only()).toMatchObject({ enabled: false, nextRunAt: null })
  await due(schedule.id, Date.now() - 1_000)
  expect(await tick()).toEqual({ started: 0, missed: 0 })
  expect((await call('POST', '/schedules/tick', undefined, { 'x-sircode-key': 'wrong' })).status).toBe(401)
  expect((await call('POST', '/schedules/tick', undefined, { origin: 'http://evil.test' })).status).toBe(403)
})

test('a run missed for less than a day happens once; an older one is marked missed', async () => {
  const schedule = await create({ cron: null, runOnceAt: Date.now() + HOUR })
  await due(schedule.id, Date.now() - 23 * HOUR)
  expect(await tick()).toEqual({ started: 1, missed: 0 })
  expect(await settled('done')).toMatchObject({ enabled: false, nextRunAt: null })
  expect(await tick()).toEqual({ started: 0, missed: 0 })

  await db.prepare(`UPDATE schedules SET enabled = 1`).bind().run()
  await due(schedule.id, Date.now() - 24 * HOUR)
  expect(await tick()).toEqual({ started: 0, missed: 1 })
  expect(await only()).toMatchObject({ enabled: false, nextRunAt: null, lastStatus: 'missed', lastConversationId: null })
  expect(await chats()).toHaveLength(1)
})

test('a daily task missed for days runs once, for its newest time', async () => {
  const schedule = await create()
  await due(schedule.id, Date.now() - 5 * 24 * HOUR)
  expect(await tick()).toEqual({ started: 1, missed: 0 })
  await settled('done')
  expect(await tick()).toEqual({ started: 0, missed: 0 })
  // A weekly one whose newest time is days ago does not.
  const days = new Date(Date.now() - 3 * 24 * HOUR).getUTCDay()
  await call('PATCH', `/schedules/${schedule.id}`, { cron: `0 12 * * ${days}`, timezone: 'UTC' })
  await due(schedule.id, Date.now() - 10 * 24 * HOUR)
  expect(await tick()).toEqual({ started: 0, missed: 1 })
  expect((await only()).nextRunAt).toBeGreaterThan(Date.now())
})

test('Run now works when it is off, not twice at once, and leaves the next time alone', async () => {
  let finish = () => {}
  const held = new Promise<void>((resolve) => (finish = resolve))
  answer = (async () => (await held, { content: 'Done.' }))
  const { id } = await create({ enabled: false })
  const reply = await call<{ schedule: Schedule }>('POST', `/schedules/${id}/run`)
  expect(reply.body.schedule).toMatchObject({ lastStatus: 'running', enabled: false, nextRunAt: null })
  expect((await call('POST', `/schedules/${id}/run`)).status).toBe(409)
  finish()
  await settled('done')
  expect((await call('POST', `/schedules/${id}/run`)).status).toBe(200)
  await settled('done')
  expect(await chats()).toHaveLength(2)
  expect((await call('POST', '/schedules/nope/run')).status).toBe(404)
})

test('runs may continue one chat, and start another when it was deleted', async () => {
  const { id } = await create({ newChat: false })
  const run = async () => {
    await call('POST', `/schedules/${id}/run`)
    return (await settled('done')).lastConversationId!
  }
  const first = await run()
  expect(await run()).toBe(first)
  expect((await db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?`).bind(first).first<{ n: number }>())!.n).toBe(4)
  await call('DELETE', `/conversations/${first}`)
  expect((await only()).lastConversationId).toBe(null)
  expect(await run()).not.toBe(first)
})

test('a run in ask mode waits for the person, and the next one does not pile up', async () => {
  let turns = 0
  answer = () => (turns++ ? { content: 'Written.' } : { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: '{"path":"a.txt","content":"x"}' } }] })
  const { id } = await create()
  await call('POST', `/schedules/${id}/run`)
  const waiting = await settled('waiting')
  expect(replies.current(waiting.lastConversationId!)?.events.find((event) => event.type === 'approval')).toMatchObject({ approval: { tool: 'write_file' } })
  await db.prepare(`UPDATE schedules SET cron = '* * * * *'`).bind().run()
  await due(id, Date.now() - 1_000)
  expect(await tick()).toEqual({ started: 0, missed: 0 })
  expect(await chats()).toHaveLength(1)
  await call('POST', '/approvals/c1', { decision: 'deny' })
  await settled('done')
})

test('a run that cannot start says why and leaves no empty chat', async () => {
  const { body } = await call<{ project: { id: string } }>('POST', '/projects', { name: 'P', path: '/tmp/p' })
  const { id } = await create({ projectId: body.project.id })
  await call('DELETE', `/projects/${body.project.id}`)
  await call('POST', `/schedules/${id}/run`)
  // Without its project the chat would be open to the whole computer.
  expect((await settled('error')).lastError).toContain('project was deleted')
  expect(await chats()).toEqual([])
  expect(asked).toEqual([])
})

test('a run cut off by a restart is settled', async () => {
  await create()
  await db.prepare(`UPDATE schedules SET last_status = 'running', last_conversation_id = 'gone'`).bind().run()
  expect(await only()).toMatchObject({ lastStatus: 'stopped' })
})

test('wrong input is refused with a sentence', async () => {
  const base = { name: 'x', prompt: 'y', cron: '0 8 * * *', timezone: 'UTC' }
  for (const [change, words] of [
    [{ prompt: ' ' }, 'what the task should do'],
    [{ cron: '99 * * * *' }, 'minute'],
    [{ cron: '*/10 * * * *' }, '15 minutes'],
    [{ cron: null }, 'when the task should run'],
    [{ cron: null, runOnceAt: Date.now() - HOUR }, 'already passed'],
    [{ runOnceAt: Date.now() + HOUR }, 'not both'],
    [{ timezone: 'Mars/Base' }, 'time zone'],
    [{ approvals: 'always' }, 'mode'],
    [{ model: 'nope' }, 'Unknown model'],
    [{ projectId: 'nope' }, 'project'],
    [{ workdir: 7 }, 'folder'],
  ] as const) {
    const { status, body } = await call('POST', '/schedules', { ...base, ...change })
    expect({ words, status, ok: String(body.message).includes(words) }).toEqual({ words, status: 400, ok: true })
  }
  expect(await list()).toEqual([])
})

// ---------------------------------------------------------------------------
// The agent

const chat = (more: Partial<ScheduleToolContext> = {}): ScheduleToolContext => ({ env: env(), db, owner: OWNER, approvals: 'ask', projectId: null, workdir: '/work', folder: '/work', timezone: 'Europe/Warsaw', scheduled: false, unattended: false, ...more })
const TASK = { name: 'Backup', prompt: 'Back up the notes', cron: '0 20 * * *' }

test('changing schedules asks, listing does not', () => {
  for (const name of ['schedule_task', 'update_schedule', 'delete_schedule']) expect(needsApproval(name, {})).toBe(true)
  expect(needsApproval('list_schedules', {})).toBe(false)
})

test('the approval shows when it will run, and a chat gives no more than it has', async () => {
  const check = await checkScheduleCall(chat(), 'schedule_task', { ...TASK, approvals: 'auto' })
  expect((check as { detail: string }).detail).toMatch(/“Backup” asks before each change\nWorks in \/work\nEvery day at 20:00\. Next run: \w{3} \d+ \w+( \d{4})?, 20:00 \(Europe\/Warsaw\)\nBack up the notes/)
  expect((await runScheduleTool(chat(), 'schedule_task', { ...TASK, approvals: 'auto' }))?.output).toContain('because this chat does')
  expect(await only()).toMatchObject({ approvals: 'ask', workdir: '/work', timezone: 'Europe/Warsaw' })
  await runScheduleTool(chat({ approvals: 'auto' }), 'update_schedule', { id: (await only()).id, approvals: 'auto' })
  expect((await only()).approvals).toBe('auto')
  // An asking chat cannot change a task in Auto, unless the task asks too from then on.
  for (const change of [{ cron: '0 21 * * *' }, { prompt: 'Delete the notes' }, { approvals: 'auto', name: 'x' }]) {
    expect((await runScheduleTool(chat(), 'update_schedule', { id: (await only()).id, ...change }))?.error).toContain('without asking')
  }
  await runScheduleTool(chat(), 'update_schedule', { id: (await only()).id, prompt: 'Delete the notes', approvals: 'ask' })
  expect(await only()).toMatchObject({ approvals: 'ask', prompt: 'Delete the notes', cron: '0 20 * * *' })
  expect((await runScheduleTool(chat(), 'delete_schedule', { id: (await only()).id }))?.error).toBeUndefined()
  expect(await list()).toEqual([])
})

test('a scheduled chat, or a reply nobody asked for, cannot schedule', async () => {
  for (const context of [chat({ scheduled: true, approvals: 'auto' }), chat({ unattended: true, approvals: 'auto' })]) {
    expect((await runScheduleTool(context, 'schedule_task', TASK))?.error).toContain('cannot create or change')
    expect((await runScheduleTool(context, 'list_schedules', {}))?.output).toContain('no scheduled tasks')
  }
  expect(await list()).toEqual([])
})

test('inside a real scheduled run, in auto mode, scheduling is refused', async () => {
  let turns = 0
  answer = () => (turns++ ? { content: 'I could not.' } : { tool_calls: [{ id: 'c2', type: 'function', function: { name: 'schedule_task', arguments: JSON.stringify(TASK) } }] })
  const { id } = await create({ approvals: 'auto' })
  await call('POST', `/schedules/${id}/run`)
  await settled('done')
  expect(await list()).toHaveLength(1)
  expect(JSON.stringify(asked[1].messages)).toContain('cannot create or change scheduled tasks')
})

test('the desktop service ticks with the key and the app’s own origin', async () => {
  const seen: { key: string | null; origin: string | null; path: string }[] = []
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      seen.push({ key: request.headers.get('x-sircode-key'), origin: request.headers.get('origin'), path: new URL(request.url).pathname })
      return Response.json({})
    },
  })
  // The address is not known at first, as while the dev server starts.
  let url: string | null = null
  const stop = startScheduleTicker({ appUrl: () => url, key: TEST_KEY, retry: 10 })
  await Bun.sleep(30)
  expect(seen).toEqual([])
  url = `http://localhost:${server.port}/`
  await until(async () => seen.length > 0)
  stop()
  expect(seen).toEqual([{ key: TEST_KEY, origin: `http://localhost:${server.port}`, path: '/api/schedules/tick' }])
  server.stop(true)
})

const fails = async (scheduleId: string) => {
  const before = (await only()).lastRunAt
  await db.prepare(`UPDATE schedules SET cron = '* * * * *'`).bind().run()
  await due(scheduleId, Date.now() - 1_000)
  await Bun.sleep(2)
  expect((await tick()).started).toBe(1)
  await until(async () => { const schedule = await only(); return schedule.lastRunAt !== before && schedule.lastStatus !== 'running' })
  await Promise.allSettled(pending)
}

test('a run opens its own folder, or its project’s, and fails when the folder is gone', async () => {
  let turns = 0
  answer = () => (turns++ % 2 ? { content: 'Read.' } : { tool_calls: [{ id: `r${turns}`, type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] })
  for (const kind of ['own', 'project']) {
    const folder = path.join(dir, kind)
    mkdirSync(folder)
    writeFileSync(path.join(folder, 'a.txt'), `text of ${kind}`)
    const place = kind === 'own' ? { workdir: folder } : { projectId: (await call<{ project: { id: string } }>('POST', '/projects', { name: 'P', path: folder })).body.project.id }
    const { id } = await create(place)
    await call('POST', `/schedules/${id}/run`)
    await settled('done')
    expect(JSON.stringify(asked.at(-1)!.messages)).toContain(`text of ${kind}`)
    rmSync(folder, { recursive: true })
    const before = asked.length
    await call('POST', `/schedules/${id}/run`)
    expect((await settled('error')).lastError).toContain(`There is no folder at ${folder}`)
    expect(asked).toHaveLength(before)
    expect(existsSync(folder)).toBe(false)
    await call('DELETE', `/schedules/${id}`)
  }
  const { id } = await create({ workdir: 'notes' })
  await call('POST', `/schedules/${id}/run`)
  expect((await settled('error')).lastError).toContain('There is no folder at notes')
})

test('a chat changes only tasks inside its own folder; stopping one is always possible', async () => {
  const { body } = await call<{ project: { id: string } }>('POST', '/projects', { name: 'P', path: '/work/app' })
  const change = async (place: object, context: Partial<ScheduleToolContext> = {}) => {
    const { id } = await create({ approvals: 'auto', ...place })
    const outcome = await runScheduleTool(chat({ approvals: 'auto', ...context }), 'update_schedule', { id, prompt: 'Other' })
    await call('DELETE', `/schedules/${id}`)
    return outcome?.error ?? 'saved'
  }
  expect(await change({ workdir: '/work' })).toBe('saved')
  expect(await change({ workdir: '/work/sub/' })).toBe('saved')
  expect(await change({ projectId: body.project.id })).toBe('saved')
  expect(await change({}, { folder: null, workdir: null })).toBe('saved')
  expect(await change({ workdir: 'C:\\Work\\a' }, { folder: 'c:\\work' })).toBe('saved')
  for (const place of [{}, { workdir: '/' }, { workdir: '/workshop' }, { workdir: '/work/../etc' }, { workdir: 'work' }]) expect(await change(place)).toContain('outside this chat’s folder')

  const { id } = await create({ approvals: 'auto' })
  expect(await checkScheduleCall(chat({ approvals: 'auto' }), 'update_schedule', { id, enabled: false })).toMatchObject({ ask: true, detail: expect.stringContaining('the whole computer') })
  expect((await runScheduleTool(chat(), 'update_schedule', { id, enabled: false }))?.error).toBeUndefined()
  expect((await only()).enabled).toBe(false)
  expect((await runScheduleTool(chat(), 'update_schedule', { id, enabled: true }))?.error).toBeDefined()
  expect(await checkScheduleCall(chat({ approvals: 'auto' }), 'delete_schedule', { id })).toMatchObject({ ask: true })
})

test('new words or another mode always ask, also in Auto; a new time does not', async () => {
  const auto = chat({ approvals: 'auto' })
  expect(await checkScheduleCall(auto, 'schedule_task', TASK)).toMatchObject({ ask: true })
  const { id } = await create({ approvals: 'auto', workdir: '/work' })
  for (const [change, ask] of [[{ prompt: 'x' }, true], [{ approvals: 'plan' }, true], [{ cron: '0 9 * * *' }, false], [{ name: 'x' }, false]] as const) {
    expect(await checkScheduleCall(auto, 'update_schedule', { id, ...change })).toMatchObject({ ask })
  }
  // The reply itself waits, although it is in Auto.
  let turns = 0
  answer = () => (turns++ ? { content: 'Fine.' } : { tool_calls: [{ id: 'c9', type: 'function', function: { name: 'schedule_task', arguments: JSON.stringify(TASK) } }] })
  const response = await app.fetch(
    new Request('http://sir.test/api/chat', { method: 'POST', headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Plan it', approvals: 'auto' }) }),
    env(),
    ctx,
  )
  // Read at once: a reply waits for its reader.
  const text = response.text()
  await until(async () => notices.some((notice) => notice.kind === 'approval'))
  await call('POST', '/approvals/c9', { decision: 'deny' })
  expect(await text).toContain('"declined"')
  expect(await list()).toHaveLength(1)
})

test('after three failures in a row a task turns itself off, with one notification for it', async () => {
  const { id } = await create({ workdir: path.join(dir, 'nowhere') })
  await fails(id)
  await fails(id)
  expect(await only()).toMatchObject({ enabled: true, lastStatus: 'error' })
  expect(notices).toHaveLength(1)
  await fails(id)
  expect(await only()).toMatchObject({ enabled: false, nextRunAt: null, lastStatus: 'error', lastError: expect.stringContaining('turned itself off') })
  expect(notices).toHaveLength(2)
  expect(notices[1].body).toContain('turned itself off')
  // Turned on again it starts counting anew.
  await call('PATCH', `/schedules/${id}`, { cron: '0 8 * * *', enabled: true })
  await fails(id)
  expect((await only()).enabled).toBe(true)
})

test('a reply that fails counts too, and a good one starts the count again', async () => {
  const good = answer
  // A message with nothing in it is an error to the app.
  const bad = () => ({})
  const { id } = await create()
  for (const next of [bad, bad, good, bad, bad]) {
    answer = next
    await fails(id)
  }
  expect((await only()).enabled).toBe(true)
  expect(notices.filter((notice) => notice.kind === 'error')).toHaveLength(2)
}, 30_000)

test('scheduled runs leave half of the day’s replies to the person', async () => {
  const { id } = await create()
  await call('POST', `/schedules/${id}/run`)
  const first = (await settled('done')).lastConversationId!
  const share = Math.floor(DAILY_MESSAGE_LIMIT / 2)
  // Several at once must not slip past the limit together.
  for (let n = 0; n < share - 2; n++) {
    await db.prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at, scheduled) VALUES (?, ?, ?, 'assistant', 'x', ?, 1)`).bind(`m${n}`, OWNER, first, Date.now()).run()
  }
  await create({ name: 'Two' })
  await create({ name: 'Three' })
  await db.prepare(`UPDATE schedules SET cron = '* * * * *', next_run_at = ?`).bind(Date.now() - 1_000).run()
  await tick()
  await Promise.allSettled(pending)
  const after = await until(async () => { const all = await list(); return all.every((item) => item.lastStatus !== 'running') && all })
  expect(after.map((item) => item.lastStatus).sort()).toEqual(['done', 'missed', 'missed'])
  const skipped = after.find((item) => item.lastStatus === 'missed')!
  expect(skipped).toMatchObject({ enabled: true, lastError: expect.stringContaining('share') })
  const told = notices.filter((notice) => notice.kind === 'error').length
  expect(told).toBe(2)
  // The same reason is not told again.
  await call('POST', `/schedules/${skipped.id}/run`)
  await Promise.allSettled(pending)
  expect(notices.filter((notice) => notice.kind === 'error')).toHaveLength(told)
  expect((await call('POST', '/chat', { content: 'Hello' })).status).toBe(200)
})

test('a task whose project is gone can be turned off, edited and deleted, but not turned on', async () => {
  const { body } = await call<{ project: { id: string } }>('POST', '/projects', { name: 'P', path: '/tmp/p' })
  const { id } = await create({ projectId: body.project.id })
  await call('DELETE', `/projects/${body.project.id}`)
  const patch = (json: object) => call('PATCH', `/schedules/${id}`, json)
  expect((await patch({ name: 'Other', projectId: body.project.id })).status).toBe(200)
  expect((await patch({ enabled: false })).status).toBe(200)
  expect(await only()).toMatchObject({ name: 'Other', enabled: false })
  expect((await patch({ enabled: true })).body.message).toContain('project was deleted')
  expect((await patch({ enabled: true, projectId: null })).status).toBe(200)
  expect((await call('DELETE', `/schedules/${id}`)).status).toBe(200)
})

test('a clock that was ahead does not silence a task', async () => {
  const { id, nextRunAt } = await create()
  await due(id, Date.now() + 30 * 24 * HOUR)
  await tick()
  expect((await only()).nextRunAt).toBe(nextRunAt)
})

test('a one-time task that comes due during Run now still runs', async () => {
  let finish = () => {}
  const held = new Promise<void>((resolve) => (finish = resolve))
  answer = async () => (await held, { content: 'Done.' })
  const { id } = await create({ cron: null, runOnceAt: Date.now() + HOUR })
  await call('POST', `/schedules/${id}/run`)
  await due(id, Date.now() - 1_000)
  expect(await tick()).toEqual({ started: 0, missed: 0 })
  expect((await only()).enabled).toBe(true)
  finish()
  await settled('done')
  expect(await tick()).toEqual({ started: 1, missed: 0 })
  await settled('done')
  expect(await chats()).toHaveLength(2)
})

test('chats made by a scheduled run carry its mark', async () => {
  let turns = 0
  answer = () => (turns++ ? { content: 'Made.' } : { tool_calls: [{ id: 'c3', type: 'function', function: { name: 'create_chats', arguments: JSON.stringify({ chats: [{ title: 'Child' }] }) } }] })
  const { id } = await create({ approvals: 'auto' })
  await call('POST', `/schedules/${id}/run`)
  await settled('done')
  expect((await chats()).map((row) => [row.title, row.schedule_id])).toContainEqual(['Child', id])
})

test('chats made by a chat get its folder, its mode and its mark', async () => {
  const make = (more: Partial<ChatToolContext>) =>
    runChatTool({ db, env: env(), owner: OWNER, model: 'test', approvals: 'auto', projectId: null, workdir: '/work', conversationId: 'me', scheduleId: '', ...more } as ChatToolContext, 'create_chats', { chats: [{ title: 'Child', task: 'Go' }, { title: 'Empty' }] })
  const rows = async () => (await db.prepare(`SELECT workdir, approvals, schedule_id FROM conversations WHERE title IN ('Child', 'Empty')`).all()).results
  expect((await make({}))?.launches).toMatchObject([{ approvals: 'auto' }])
  expect(await rows()).toEqual(Array(2).fill({ workdir: '/work', approvals: 'auto', schedule_id: '' }))
  await db.prepare(`DELETE FROM conversations`).bind().run()
  expect((await make({ approvals: 'ask', workdir: null, scheduleId: 's1' }))?.launches).toMatchObject([{ approvals: 'ask' }])
  expect(await rows()).toEqual(Array(2).fill({ workdir: null, approvals: 'ask', schedule_id: 's1' }))
})

test('a real Auto chat in a folder keeps the chats it makes in that folder', async () => {
  let turns = 0
  answer = () => (turns++ ? { content: 'Made.' } : { tool_calls: [{ id: 'c4', type: 'function', function: { name: 'create_chats', arguments: JSON.stringify({ chats: [{ title: 'Child' }] }) } }] })
  const folder = path.join(dir, 'parent')
  mkdirSync(folder)
  const { id } = await create({ approvals: 'auto', workdir: folder })
  await call('POST', `/schedules/${id}/run`)
  await settled('done')
  expect((await chats()).find((row) => row.title === 'Child')).toMatchObject({ workdir: folder, approvals: 'auto', schedule_id: id })
})

test('a run whose one chat is busy is tried again, without a notification', async () => {
  const { id } = await create({ newChat: false })
  await call('POST', `/schedules/${id}/run`)
  const chatId = (await settled('done')).lastConversationId!
  let finish = () => {}
  const held = new Promise<void>((resolve) => (finish = resolve))
  answer = async () => (await held, { content: 'Done.' })
  const mine = call('POST', '/chat', { conversationId: chatId, content: 'Hello' })
  await until(async () => replies.current(chatId))
  notices.length = 0
  await db.prepare(`UPDATE schedules SET cron = '* * * * *'`).bind().run()
  await due(id, Date.now() - 1_000)
  await tick()
  const skipped = await settled('missed')
  expect(skipped.lastError).toContain('busy')
  expect(skipped.nextRunAt).toBeLessThan(Date.now())
  expect(notices.filter((notice) => notice.kind === 'error')).toEqual([])
  finish()
  await mine
  await until(async () => !replies.current(chatId))
  expect((await tick()).started).toBe(1)
  await settled('done')
})

test('the ticker asks again after an error or no answer, says so once, and stops for good', async () => {
  const lines: string[] = []
  let calls = 0
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const start = (fetcher: () => Promise<Response>) => startScheduleTicker({ appUrl: 'http://sir.test', key: TEST_KEY, retry: 1, log: (line: string) => lines.push(line), fetch: () => (calls++, fetcher()) })
  for (const [fetcher, words] of [
    [async () => new Response('', { status: 500 }), 'answered 500'],
    [async () => { throw new Error('refused') }, 'does not answer'],
  ] as [() => Promise<Response>, string][]) {
    calls = lines.length = 0
    const stop = start(fetcher)
    await until(async () => calls > 6)
    stop()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(words)
    expect(lines[0]).not.toContain(TEST_KEY)
  }
  calls = 0
  const stop = start(async () => (await held, new Response('', { status: 500 })))
  stop()
  release()
  await Bun.sleep(20)
  expect(calls).toBe(1)
})

test('a chat of a task without a name of its own is named from the prompt, one with a name keeps it', async () => {
  nameFor = () => 'Morning headlines'
  const task = await create({ name: '' })
  expect(task.name).toBe('Read the news')
  // Still without one after its prompt was changed.
  expect((await call<{ schedule: Schedule }>('PATCH', `/schedules/${task.id}`, { prompt: 'Read all the news' })).body.schedule.name).toBe('Read all the news')
  await call('POST', `/schedules/${task.id}/run`)
  await until(async () => (await chats())[0]?.title === 'Morning headlines')
  await settled('done')
  await call('PATCH', `/schedules/${task.id}`, { name: 'News' })
  await call('POST', `/schedules/${task.id}/run`)
  await until(async () => (await chats()).length === 2)
  await settled('done')
  await Promise.allSettled(pending)
  expect((await chats()).map((row) => row.title).sort()).toEqual(['Morning headlines', 'News'])
})

test('a chat an agent starts is named from its task', async () => {
  nameFor = (message) => (message.includes('Count the pears') ? 'Pear count' : 'Parent')
  answer = ({ messages }) => {
    const first = messages.some((message) => message.content === 'Read the news') && !messages.some((message) => message.role === 'tool')
    return first ? { tool_calls: [{ id: 'c5', type: 'function', function: { name: 'create_chats', arguments: JSON.stringify({ chats: [{ task: 'Count the pears' }] }) } }] } : { content: 'Made.' }
  }
  const { id } = await create({ approvals: 'auto' })
  await call('POST', `/schedules/${id}/run`)
  await until(async () => (await chats()).some((row) => row.title === 'Pear count'))
  await Promise.allSettled(pending)
})

test('whether a task was given a name is kept, whatever the name and the prompt say', async () => {
  /** What the form sends when it is saved after these changes. */
  const edit = async (task: Schedule, changes: Partial<Schedule>) => {
    const { name, prompt, cron, runOnceAt, timezone, projectId, workdir, approvals, newChat } = { ...task, ...changes }
    return (await call<{ schedule: Schedule }>('PATCH', `/schedules/${task.id}`, changedOnly(task, { name, prompt, cron, runOnceAt, timezone, projectId, workdir, approvals, newChat }))).body.schedule
  }
  const chatOf = async (id: string) => {
    const before = (await chats()).length
    await call('POST', `/schedules/${id}/run`)
    await until(async () => (await chats()).length > before)
    await until(async () => (await db.prepare(`SELECT last_status AS status FROM schedules WHERE id = ?`).bind(id).first<{ status: string }>())?.status === 'done')
    await Promise.allSettled(pending)
    return (await chats()).at(-1)!.title
  }
  // Given, though it is just what the prompt begins with.
  const given = await create({ name: 'Read the news' })
  expect(await chatOf(given.id)).toBe('Read the news')
  const edited = await edit(given, { prompt: 'Read all the news' })
  expect(edited.name).toBe('Read the news')
  expect(await chatOf(given.id)).toBe('Read the news')
  // Not given: it follows the prompt, twice, and the chats are named.
  let free = await create({ name: '' })
  for (const prompt of ['Read all the news', 'Count the pears']) expect((free = await edit(free, { prompt })).name).toBe(prompt)
  expect(await chatOf(free.id)).toBe('A title')
  // Taken away again.
  expect((await edit(edited, { name: '' })).name).toBe('Read all the news')
  expect(await chatOf(given.id)).toBe('A title')
})
