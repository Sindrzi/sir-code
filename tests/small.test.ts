import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { frontSource } from '../electron/frontWindow.mjs'
import { DEFAULT_MODEL } from '../src/shared/config'
import { runMessageTool } from '../src/worker/agentMessages'
import { openToolsResult } from '../src/worker/catalogPrompt'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { skills as skillRoutes } from '../src/worker/routes/skills'
import { askSkillService, askedSkills, resolveSkills, runSkillTool, skillsNote } from '../src/worker/skills'
import { parseToolState } from '../src/worker/toolState'
import { parseToolQuery } from '../src/worker/toolSearch'
import { chatFixture } from './chatFixture'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-small-')))
const root = path.join(dir, 'repo')
let service: { port: number; close(): Promise<void>; artifacts(): Promise<{ id: string; entry: string }[]> }

const put = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}
const tool = async (name: string, input: object, more: object = {}) => {
  const response = await fetch(`http://127.0.0.1:${service.port}/tool`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body: JSON.stringify({ root, name, input, ...more }) })
  return (await response.json()) as { output?: string; error?: string; outside?: string }
}

beforeAll(async () => {
  mkdirSync(root, { recursive: true })
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home'), host: { preview: async () => true } })
})
afterAll(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

test.skipIf(process.platform === 'win32')('terminal_read keeps waiting while a full buffer still takes output', async () => {
  const session = /term-\d+/.exec((await tool('terminal_start', {})).output!)![0]
  await tool('terminal_write', { session, input: 'yes 0123456789 | head -c 300000; while :; do echo more; sleep 0.1; done' })
  // The 200,000 characters that are kept are full by then, and more goes on coming.
  await tool('terminal_read', { session, wait_seconds: 1 })
  const from = Date.now()
  await tool('terminal_read', { session, wait_seconds: 2 })
  const waited = Date.now() - from
  await tool('terminal_close', { session })
  expect(waited).toBeGreaterThanOrEqual(1_900)
})

test.skipIf(process.platform === 'win32')('closing a terminal ends the command that runs in it', async () => {
  const session = /term-\d+/.exec((await tool('terminal_start', {})).output!)![0]
  await tool('terminal_write', { session, input: 'sleep 300 & echo "it is $!"; wait' })
  const pid = Number(/it is (\d+)/.exec((await tool('terminal_read', { session, wait_seconds: 5 })).output!)![1])
  const runs = () => {
    try {
      process.kill(pid, 0)
      // One that has ended stays listed until its parent has looked.
      return process.platform !== 'linux' || !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'))
    } catch {
      return false
    }
  }
  expect(runs()).toBe(true)
  await tool('terminal_close', { session })
  for (let left = 50; runs() && left > 0; left--) await Bun.sleep(50)
  expect(runs()).toBe(false)
})

test('delete_file asks for recursive for a folder that holds only skipped names', async () => {
  mkdirSync(path.join(root, 'build/node_modules'), { recursive: true })
  const refused = await tool('delete_file', { path: 'build' })
  expect(refused.error).toContain('pass recursive: true')
  expect(existsSync(path.join(root, 'build/node_modules'))).toBe(true)
})

test("artifact_create keeps every file in the artifact's folder, also with leave to write outside", async () => {
  put('package.json', 'mine')
  for (const input of [
    { files: [{ path: 'index.html', content: 'hi' }, { path: '../../../package.json', content: 'x' }] },
    { files: [{ path: 'index.html', content: 'hi' }, { path: path.join(root, 'package.json'), content: 'x' }] },
    { files: [{ path: 'index.html', content: 'hi' }], entry: '../../../package.json' },
  ]) {
    const answer = await tool('artifact_create', { title: 'out', ...input }, { allowOutside: 'auto' })
    expect(answer.error).toContain("outside the artifact's folder")
  }
  expect(readFileSync(path.join(root, 'package.json'), 'utf8')).toBe('mine')
  expect(existsSync(path.join(root, '.sircode/artifacts/out'))).toBe(false)
  const made = await tool('artifact_create', { title: 'in', files: [{ path: './index.html', content: 'hi' }, { path: 'assets/a.css', content: 'b{}' }] })
  expect(made.output).toContain('with 2 files')
})

test('an artifact that names a page outside its folder does not hide the list', async () => {
  put('.sircode/artifacts/odd/artifact.json', JSON.stringify({ entry: '../../../../index.html' }))
  put('.sircode/artifacts/odd/index.html', 'odd')
  put('.sircode/artifacts/good/index.html', 'good')
  const items = await service.artifacts()
  expect(items.map((item) => item.id)).toEqual(expect.arrayContaining(['odd', 'good']))
  expect(items.find((item) => item.id === 'odd')!.entry).toBe(path.join(root, '.sircode/artifacts/odd/index.html'))
  expect((await tool('artifact_list', {})).output).toContain('odd')
})

test('code_outline does not read comments in fenced code as headings', async () => {
  put('README.md', '# Title\n\n```bash\n# install dependencies\n```\n\n## Use\n\n~~~~py\n~~~\n# still code\n~~~~\n\n``` not `a` fence\n\n### After\n')
  const { output } = await tool('code_outline', { path: 'README.md' })
  expect(output).toContain('3 declarations')
  expect(output).not.toContain('install dependencies')
  expect(output).not.toContain('still code')
})

test('taskkill never opens a console window', () => {
  for (const file of ['agent-service.mjs', 'main.mjs', 'tasks.mjs']) {
    const calls = readFileSync(path.join(import.meta.dir, '../electron', file), 'utf8').split('\n').filter((line) => /spawn(Sync)?\('taskkill'/.test(line))
    for (const call of calls) expect(call).toContain('windowsHide: true')
  }
})

// main.mjs needs Electron to load, so one of its functions is run by itself.
const main = readFileSync(path.join(import.meta.dir, '../electron/main.mjs'), 'utf8')
const functionOfMain = (name: string, scope: Record<string, unknown>) => {
  const source = new RegExp(`^async function ${name}\\(.*?\\n}\\n`, 'ms').exec(main)![0]
  return new Function(...Object.keys(scope), `return ${source}`)(...Object.values(scope)) as (...args: unknown[]) => Promise<string>
}

test('web_scroll without an amount moves most of a page', async () => {
  const moved: number[][] = []
  const contents = {
    executeJavaScript: async (script: string) => new Function('document', 'innerHeight', 'innerWidth', 'scrollBy', 'scrollTo', 'scrollX', 'scrollY', `return ${script}`)({ documentElement: { scrollHeight: 4_000 } }, 1_000, 500, (x: number, y: number) => moved.push([x, y]), () => {}, 0, 0),
  }
  const scroll = functionOfMain('webScrollTool', {})
  await scroll(contents, { direction: 'down' })
  await scroll(contents, { direction: 'left', amount: 'much' })
  await scroll(contents, { direction: 'down', amount: 30 })
  expect(moved).toEqual([[0, 800], [-400, 0], [0, 30]])
})

test('web_type selects in the page, so no key of one system is needed', async () => {
  const scripts: string[] = []
  const keys: unknown[] = []
  const type = functionOfMain('webTypeTool', {
    locatePoint: async () => ({ x: 1, y: 1 }),
    pageCursor: async () => 0,
    webInput: { text: async () => {}, key: async (_: unknown, event: unknown) => keys.push(event) },
    keyEvent: (key: string) => key,
  })
  await type({ executeJavaScript: async (script: string) => scripts.push(script) }, { selector: '#q', text: 'hello' })
  expect(scripts[0]).toContain('el.select()')
  expect(keys).toEqual(['Enter'])
})

test('a screenshot is of the named window or of none', async () => {
  const sources = [{ name: '' }, { name: 'Mail' }, { name: 'notes.txt - Editor' }]
  expect(frontSource(sources, null)).toBeNull()
  expect(frontSource(sources, { title: 'Bank', process: 'firefox' })).toBeNull()
  expect(frontSource(sources, { title: 'notes.txt - Editor', process: '' })).toBe(sources[2])
  const twins = [{ id: 'window:12:0', name: 'Notes' }, { id: 'window:123:0', name: 'Notes' }]
  expect(frontSource(twins, { id: 123, title: 'Notes', process: '' })).toBe(twins[1])

  const said: string[] = []
  let looked = 0
  const shoot = functionOfMain('screenshotActiveApp', {
    appShotBusy: false,
    isWayland: () => false,
    process: { platform: 'win32', pid: 1 },
    activeWindowInfo: async () => null,
    mainWindow: { isDestroyed: () => false, isFocused: () => false },
    screen: { getAllDisplays: () => [] },
    desktopCapturer: { getSources: async () => (looked++, sources) },
    screenshotError: (message: string) => said.push(message),
  })
  await shoot()
  expect(looked).toBe(0)
  expect(said).toEqual(['Which window was in front is not known, so no screenshot was taken.'])
})

const releaseFound = { id: 'user:release', name: 'release', description: 'Ships it.', category: '', keywords: '', origin: 'user' as const, userOnly: true, path: '/x', files: [], chars: 7 }

test('a skill for the person alone opens only when they start it', async () => {
  const entries = resolveSkills([releaseFound])
  const ctx = { skills: entries, read: async () => ({ content: 'Tag it.', files: [], path: '/x' }) }
  const read = (more: object) => runSkillTool({ ...ctx, ...more }, 'read_skill', { name: 'release' })
  expect((await read({}))?.error).toContain('/release')
  expect((await read({ asked: askedSkills(entries, 'please release it') }))?.error).toContain('/release')
  expect((await read({ asked: askedSkills(entries, '/release 2.0') }))?.output).toContain('Tag it.')
  expect((await read({ asked: askedSkills(entries, 'go on', ['release']) }))?.output).toContain('Tag it.')
  expect(skillsNote(parseToolState(''), entries, '/release', [])).toBe('')
  expect(skillsNote(parseToolState(''), entries, '/release', askedSkills(entries, '/release'))).toContain('read_skill with name "release"')
})

test("in a chat the person's /name opens it, and a message without it does not", async () => {
  const f = chatFixture()
  await ensureSchema(f.db)
  const answers: string[] = []
  const model = Bun.serve({
    port: 0,
    fetch: async (request) => {
      if (request.method === 'GET') return Response.json({ data: [{ id: DEFAULT_MODEL }] })
      const body = (await request.json()) as { stream?: boolean; messages: { role: string; content: unknown }[] }
      if (!body.stream) return Response.json({ choices: [{ message: { content: 'A title' } }] })
      const last = body.messages.at(-1)!
      if (last.role === 'tool') answers.push(String(last.content))
      const delta = last.role === 'tool' ? { content: 'done' } : { tool_calls: [{ index: 0, id: `call-${answers.length}`, type: 'function', function: { name: 'read_skill', arguments: '{"name":"release"}' } }] }
      return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  f.env.OPENAI_BASE_URL = `http://127.0.0.1:${model.port}/v1`
  f.env.SERVICE = async (route) => Response.json(route === '/skills' ? { skills: [releaseFound] } : route === '/skills/read' ? { content: 'Tag it.', files: [], path: '/x' } : {})
  try {
    for (const content of ['publish this please', '/release now']) {
      await (await f.request('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) })).text()
      await f.settled()
    }
  } finally {
    model.stop(true)
    f.close()
  }
  expect(answers[0]).toContain('only for the person to start')
  expect(answers[1]).toContain('Tag it.')
})

test('a skill service that is slow or fails is not called closed', async () => {
  const env = (service: Env['SERVICE']) => ({ SERVICE: service }) as Env
  const slow = env(async (_, { signal }) => new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))))
  expect((await askSkillService(slow, '/install', {}, 20))?.error).toContain('in time')
  expect((await askSkillService(env(async () => Response.json({ error: 'Disk full.' }, { status: 500 })), '/install', {}))?.error).toBe('Disk full.')
  expect(await askSkillService(env(async () => Promise.reject(new TypeError('fetch failed'))), '/install', {})).toBeNull()
})

test('two skill switches at the same moment both count', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/skills', skillRoutes)
  const set = (id: string, on: boolean) => app.request('/skills/state', { method: 'PUT', body: JSON.stringify({ id, on }) }, {} as Env)
  const off = async () => JSON.parse((await db.prepare(`SELECT skills_off FROM user_settings WHERE owner_sub = 'me'`).first<{ skills_off: string }>())!.skills_off) as string[]
  await Promise.all([set('user:a', false), set('user:b', false)])
  expect((await off()).sort()).toEqual(['user:a', 'user:b'])
  await Promise.all([set('user:a', true), set('user:c', false), set('user:c', false)])
  expect((await off()).sort()).toEqual(['user:b', 'user:c'])
})

test('a huge search or category id is cut short', () => {
  const huge = 'word '.repeat(40_000)
  const query = parseToolQuery({ query: huge, keywords: Array(5_000).fill(huge) }) as { query: string; keywords: string[] }
  expect(query.query.length).toBeLessThanOrEqual(500)
  expect(query.keywords.length).toBe(20)
  expect(query.keywords[0].length).toBeLessThanOrEqual(80)
  const answer = openToolsResult(Array(1_000).fill('z'.repeat(100_000)), { unavailable: () => null })
  expect(answer.error!.length).toBeLessThan(12_000)
})

test('a chat archived while it works can still list and write', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  for (const [id, title, archived] of [['c1', 'Build', 1], ['c2', 'Docs', 0]] as const) {
    await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, archived) VALUES (?, 'me', ?, 'm', 1, 1, ?)`).bind(id, title, archived).run()
  }
  const listed = await runMessageTool({ db, owner: 'me' } as never, { kind: 'chat', id: 'c1', conversationId: 'c1', approvals: 'all' }, { sent: 0 }, 'list_agents', {})
  expect(listed).toEqual({ output: expect.stringContaining('Docs') })
})
