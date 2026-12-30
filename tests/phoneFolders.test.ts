// A phone names a folder: only one the computer knows already is taken, and
// never one where Sir Code keeps its own things.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { forPhone } from '../electron/remote/routes.mjs'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { chat } from '../src/worker/routes/chat'
import { projects } from '../src/worker/routes/projects'
import { schedules } from '../src/worker/routes/schedules'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'
import { asOpenAI, modelServer, OPENAI } from './modelFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-phone-folders-')))
const home = path.join(dir, 'home')
const keys = path.join(home, '.sircode')
const shop = path.join(home, 'work/shop')
const at = (...parts: string[]) => path.join(...parts)
let service: { close(): Promise<void>; allowWorkspace(folder: string): void }
let model: ReturnType<typeof modelServer>
let stopLeading: () => void
let env: Env
let db: ReturnType<typeof memoryD1>

beforeAll(async () => {
  for (const folder of [at(shop, 'web'), at(shop, '.sircode/tools'), at(home, 'private'), at(home, 'opened/sub'), at(dir, 'workspace/a'), at(dir, 'data/x'), keys]) mkdirSync(folder, { recursive: true })
  writeFileSync(at(keys, 'SIR.md'), 'Rules of every chat.')
  writeFileSync(at(shop, 'file.txt'), 'x')
  symlinkSync(keys, at(shop, 'link'))
  symlinkSync(at(home, 'private'), at(shop, 'away'))
  symlinkSync(at(shop, 'web'), at(home, 'shortcut'))
  model = modelServer()
  // Not on this computer, where a chat's name waits a second after each reply.
  stopLeading = asOpenAI(model)
})
afterAll(() => {
  stopLeading()
  model.close()
  rmSync(dir, { recursive: true, force: true })
})
afterEach(() => service.close())
beforeEach(async () => {
  // A new one each time: what one test opened is unknown to the next.
  service = await startAgentService({ key: TEST_KEY, root: at(dir, 'workspace'), port: 0, home, dataFolder: at(dir, 'data') })
  service.allowWorkspace(at(home, 'opened'))
  env = { ...model.env, OPENAI_BASE_URL: OPENAI, SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}`, SIRCODE_LOCAL_KEY: TEST_KEY } as Env
  db = memoryD1()
  await ensureSchema(db)
  const add = (id: string, folder: string) => db.prepare(`INSERT INTO projects (id, owner_sub, name, path, instructions, created_at, updated_at) VALUES (?, 'me', 'P', ?, '', 1, 1)`).bind(id, folder).run()
  await add('shop', shop)
  await add('own', keys)
  await add('gone', at(home, 'gone'))
})

async function send(url: string, body: object, { phone = true, method = 'POST', bindings = env } = {}) {
  const work: Promise<unknown>[] = []
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat).route('/projects', projects).route('/schedules', schedules)
  const text = JSON.stringify(body)
  const response = await app.request(
    url,
    { method, body: phone ? forPhone(url, text, { neverAuto: true, startedBy: 'phone:1' }) : text, headers: { 'content-type': 'application/json' } },
    { ...bindings, DB: db } as Env,
    { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext,
  )
  const answer = await response.text()
  while (work.length) await Promise.all(work.splice(0))
  return { status: response.status, answer }
}
const task = { prompt: 'Report', cron: '0 8 * * *', timezone: 'UTC' }
type Options = Parameters<typeof send>[2]
const ways: [string, (folder: string, options?: Options) => ReturnType<typeof send>, string][] = [
  ['a new chat', (workdir, options) => send('/chat', { content: 'Hi', model: 'glm-5.4', workdir }, options), 'SELECT COUNT(*) AS n FROM conversations'],
  ['a project', (folder, options) => send('/projects', { name: 'New', path: folder }, options), `SELECT COUNT(*) - 3 AS n FROM projects`],
  ['a schedule', (workdir, options) => send('/schedules', { ...task, workdir }, options), 'SELECT COUNT(*) AS n FROM schedules'],
]
const saved = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())!.n
const isOpen = async (folder: string) => {
  const response = await fetch(`${env.SIRCODE_FILES_URL}/project-memory`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sircode-key': TEST_KEY }, body: JSON.stringify({ root: folder }) })
  return !((await response.json()) as { notOpen?: unknown }).notOpen
}

for (const [name, name_it, count] of ways) {
  test(`${name} from a phone: an unknown folder is refused, and neither saved nor opened`, async () => {
    for (const folder of [home, '~', at(home, 'private'), at(dir, 'nowhere'), '/', 'work/shop', at(shop, '../../private'), at(shop, 'away'), at(shop, 'missing'), at(shop, 'file.txt')]) {
      const { status, answer } = await name_it(folder)
      expect([folder, status]).toEqual([folder, 403])
      expect(answer).toContain('Choose it on the computer first')
      expect(await isOpen(folder)).toBe(false)
    }
    expect(await saved(count)).toBe(0)
  })

  test(`${name} from a phone: Sir Code's own places are refused, however they are named`, async () => {
    // Known as they may be: the folder around them is saved as a project too.
    await db.prepare(`UPDATE projects SET path = ? WHERE id = 'gone'`).bind(home).run()
    expect((await name_it('~/.sircode')).status).toBe(403)
    for (const folder of [keys, at(keys, 'sub'), at(shop, 'link'), at(shop, '.sircode/tools'), at(dir, 'data'), at(dir, 'data/x')]) {
      const { status, answer } = await name_it(folder)
      expect([folder, status]).toEqual([folder, 403])
      expect(answer).toContain('Sir Code keeps its own files there')
      expect(await isOpen(folder)).toBe(false)
    }
    // Below a known folder, but around the keys.
    await db.prepare(`UPDATE projects SET path = ? WHERE id = 'gone'`).bind(dir).run()
    expect((await name_it(home)).status).toBe(403)
    expect(await saved(count)).toBe(0)
  })

  test(`${name} from a phone: a folder that is saved or open, and one below it, is taken`, async () => {
    await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, workdir) VALUES ('c', 'me', 'C', 'm', 1, 1, ?)`).bind(at(home, 'private')).run()
    const before = await saved(count)
    const folders = [shop, at(shop, 'web'), `${shop}/`, at(home, 'shortcut'), at(home, 'opened'), at(home, 'opened/sub'), at(dir, 'workspace/a'), at(home, 'private')]
    for (const folder of folders) expect([folder, (await name_it(folder)).status]).toEqual([folder, 200])
    expect(await saved(count)).toBe(before + folders.length)
  })

  test(`${name}: at the computer any folder is taken, as before`, async () => {
    for (const folder of [home, keys, at(home, 'gone'), at(shop, 'link')]) expect([folder, (await name_it(folder, { phone: false })).status]).toEqual([folder, 200])
    expect(await saved(count)).toBe(4)
  })

  test(`${name} from a phone: without the desktop app no folder can be checked`, async () => {
    const { status, answer } = await name_it(shop, { bindings: { ...env, SIRCODE_FILES_URL: 'http://127.0.0.1:9' } as Env })
    expect(status).toBe(503)
    expect(answer).toContain('desktop app')
    expect(await saved(count)).toBe(0)
  })
}

test('a phone uses the projects that are there, but not one in a place of Sir Code', async () => {
  const start = (projectId: string) => send('/chat', { content: 'Hi', model: 'glm-5.4', projectId })
  expect((await start('shop')).status).toBe(200)
  // Its folder is gone: the chat says so, as on the computer.
  expect((await start('gone')).status).toBe(200)
  expect((await start('own')).status).toBe(403)
  expect((await send('/schedules', { ...task, projectId: 'shop' })).status).toBe(200)
  expect((await send('/schedules', { ...task, projectId: 'own' })).status).toBe(403)
  // No folder, no question: also without the desktop app.
  const bindings = { ...env, SIRCODE_FILES_URL: 'http://127.0.0.1:9' } as Env
  expect((await send('/projects', { name: 'Notes' }, { bindings })).status).toBe(200)
  expect((await send('/schedules', task, { bindings })).status).toBe(200)
})

test('a phone changes a task without a word about its folder, but cannot move it to an unknown one', async () => {
  const { answer } = await send('/schedules', { ...task, workdir: at(home, 'private') }, { phone: false })
  const id = JSON.parse(answer).schedule.id as string
  const change = (body: object) => send(`/schedules/${id}`, body, { method: 'PATCH' })
  expect((await change({ name: 'Other' })).status).toBe(200)
  // Its form sends every field again.
  expect((await change({ ...task, prompt: 'New', workdir: at(home, 'private'), projectId: null })).status).toBe(200)
  expect((await change({ workdir: keys })).status).toBe(403)
  expect((await change({ projectId: 'own', workdir: null })).status).toBe(403)
  expect((await change({ workdir: at(shop, 'web') })).status).toBe(200)
  const row = await db.prepare(`SELECT workdir, prompt FROM schedules`).first()
  expect(row).toMatchObject({ workdir: at(shop, 'web'), prompt: 'New' })
})
