import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import type { ContextBreakdown } from '../src/shared/contextTypes'
import { JOINED_NOTE, type ProjectMemoryInfo } from '../src/shared/projectMemory'
import type { Message } from '../src/shared/types'
import { workTrace } from '../src/worker/context'
import { ensureSchema } from '../src/worker/db'
import { loadProjectMemory, openChatFolders, projectMemoryPrompt } from '../src/worker/projectMemory'
import { chat } from '../src/worker/routes/chat'
import { context } from '../src/worker/routes/context'
import { projectMemory as memoryRoutes } from '../src/worker/routes/projectMemory'
import { runSubagentTool } from '../src/worker/subagents'
import { buildChatPrompt, buildSubagentPrompt } from '../src/worker/prompt'
import { runTool } from '../src/worker/tools'
import type { AppContext, Env } from '../src/worker/env'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'
import { modelServer, sse } from './modelFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-memory-service-')))
const home = path.join(dir, 'home')
const root = path.join(dir, 'repo')
const env = { SIRCODE_LOCAL_KEY: TEST_KEY } as Env
let service: { port: number; close(): Promise<void> }
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

beforeAll(async () => {
  put(path.join(home, '.sircode/SIR.md'), 'Answer in Polish.')
  put(path.join(root, 'SIR.md'), 'Use bun. @../secret.md')
  put(path.join(dir, 'secret.md'), 'outside')
  put(path.join(root, 'src/AGENTS.md'), 'No default exports.')
  put(path.join(root, 'src/a.ts'), 'const a = 1\n')
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home })
  env.SIRCODE_FILES_URL = `http://127.0.0.1:${service.port}`
})
afterAll(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

test('the service answers with the files of an open folder', async () => {
  const memory = await loadProjectMemory(env, root)
  expect(memory.files.map((file) => [file.scope, file.content])).toEqual([
    ['user', 'Answer in Polish.'],
    ['project', 'Use bun. @../secret.md'],
  ])
  expect(memory.blocked).toEqual([{ path: path.join(dir, 'secret.md'), importedBy: path.join(root, 'SIR.md'), reason: 'outside' }])
  expect((await loadProjectMemory(env, null)).files).toHaveLength(1)
  const closed = await loadProjectMemory(env, dir)
  expect(closed.files).toHaveLength(1)
  expect(closed.notOpen).toEqual([dir])
  expect((await loadProjectMemory(env, root, { project: dir })).notOpen).toEqual([dir])
})

test('an unreachable service gives an empty list', async () => {
  expect(await loadProjectMemory({ SIRCODE_FILES_URL: 'http://127.0.0.1:9' }, root)).toEqual({ files: [], blocked: [], truncated: false, offline: true })
  expect(projectMemoryPrompt({ files: [], blocked: [], truncated: false })).toBe('')
})

test('the prompt names each file, and sits between the project and the folder', async () => {
  const text = projectMemoryPrompt(await loadProjectMemory(env, root))
  expect(text).toContain(`## ${path.join(home, '.sircode/SIR.md')} (the person's own, for every chat)\n\nAnswer in Polish.`)
  expect(text.indexOf('Answer in Polish.')).toBeLessThan(text.indexOf('Use bun.'))
  expect(text).toContain('wins over all of them')
  const input = { instructions: '', project: { name: 'Demo', path: root, instructions: 'Project rule' }, projectMemory: text, workdir: { path: root, source: 'project' as const } }
  const chat = buildChatPrompt({ ...input, context: null, network: null, acceptLanguage: '', facts: [], notes: [], maxSubagentDepth: 1, maxActiveSubagents: 1 })
  const helper = buildSubagentPrompt({ ...input, task: 'x', depth: 1, maxDepth: 1 })
  for (const prompt of [chat, helper]) {
    expect(prompt.indexOf('Project rule')).toBeLessThan(prompt.indexOf('Use bun.'))
    expect(prompt.indexOf('Use bun.')).toBeLessThan(prompt.indexOf('# Working folder'))
  }
})

test("a subfolder's file comes with the first file touched there, once per reply", async () => {
  const read = (memoryKey?: string) => runTool(env, 'read_file', { path: 'src/a.ts' }, root, undefined, { memoryKey })
  const both = await Promise.all([read('r1'), read('r1')])
  expect(both.filter((result) => result.output?.includes('No default exports.'))).toHaveLength(1)
  expect((await read('r1')).output).not.toContain('No default exports.')
  expect((await read()).output).not.toContain('No default exports.')
  const edited = await runTool(env, 'edit_many', { edits: [{ path: 'src/a.ts', old_string: '1', new_string: '2' }] }, root, undefined, { memoryKey: 'r2' })
  expect(edited.output).toMatch(/^Edited 1 file[\s\S]*# Instructions for this folder[\s\S]*No default exports\./)
})

// The rest starts like a service that was just started again: nothing is open
// but its own workspace, and no window tells it which projects there are.
const project = path.join(dir, 'work/shop')
const inside = path.join(project, 'web')
const elsewhere = path.join(dir, 'elsewhere')
const secret = path.join(dir, 'never-chosen')
const est = (text: string) => Math.ceil(text.length / 4)

async function world() {
  put(path.join(project, 'SIR.MD'), `Shop rules. @lib/style.md Work in ${secret}. @${secret}/SIR.md`)
  put(path.join(project, 'AGENTS.MD'), 'Agent rules.')
  put(path.join(project, 'lib/style.md'), 'Short lines.')
  put(path.join(project, 'web/SIR.md'), 'Web rules.')
  put(path.join(project, 'api/AGENTS.md'), 'Api rules.')
  put(path.join(project, 'api/a.ts'), 'const a = 1')
  put(path.join(elsewhere, 'SIR.md'), 'Elsewhere rules.')
  put(path.join(secret, 'SIR.md'), 'Never chosen.')
  // A new one each time, so its list of open folders is empty.
  const fresh = await startAgentService({ key: TEST_KEY, root, port: 0, home })
  let opens = ''
  const model = modelServer({
    answer: (sent) => {
      const first = opens && sent.body.stream && !sent.body.messages.some((message: { role: string }) => message.role === 'tool')
      return first ? sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: JSON.stringify({ path: opens }) } }] } }] }) : undefined
    },
  })
  const db = memoryD1()
  await ensureSchema(db)
  await db.prepare(`INSERT INTO projects (id, owner_sub, name, path, instructions, created_at, updated_at) VALUES ('p', 'me', 'Shop', ?, '', 1, 1)`).bind(project).run()
  const bindings = { ...env, ...model.env, SIRCODE_FILES_URL: `http://127.0.0.1:${fresh.port}`, DB: db } as Env
  const work: Promise<unknown>[] = []
  const waitUntil = (promise: Promise<unknown>) => void work.push(promise)
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat)
  app.route('/conversations', context)
  app.route('/project-memory', memoryRoutes)
  const request = (url: string, init?: RequestInit) => app.request(url, init, bindings, { waitUntil, passThroughOnException: () => {} } as unknown as ExecutionContext)
  const settle = async () => {
    while (work.length) await Promise.all(work.splice(0))
  }
  return {
    env: bindings,
    db,
    model,
    settle,
    waitUntil,
    async say(body: object, file = '') {
      opens = file
      const response = await request('/chat', { method: 'POST', body: JSON.stringify({ content: 'Hi', model: 'glm-5.4', approvals: 'auto', ...body }), headers: { 'content-type': 'application/json' } })
      expect(response.status).toBe(200)
      await response.text()
      await settle()
      opens = ''
      return (await db.prepare(`SELECT id FROM conversations ORDER BY rowid DESC LIMIT 1`).first<{ id: string }>())!.id
    },
    system: () => String(model.sent.findLast((sent) => sent.body.tools)!.body.messages[0].content),
    parts: async (url: string) => ((await (await request(`/conversations/${url}`)).json()) as ContextBreakdown).parts,
    async files(url: string) {
      const answer = (await (await request(`/conversations/${url}`)).json()) as ContextBreakdown
      expect(answer.parts.filter((part) => part.id !== 'free' && part.id !== 'buffer').reduce((sum, part) => sum + part.tokens, 0)).toBe(answer.used)
      return answer.parts.find((part) => part.id === 'files')
    },
    memory: async (query: string) => (await (await request(`/project-memory?${query}`)).json()) as ProjectMemoryInfo,
    file: async (query: string) => await request(`/project-memory/file?${query}`),
    isOpen: async (folder: string) => !(await loadProjectMemory(bindings, folder)).notOpen,
    async close() {
      model.close()
      await fresh.close()
    },
  }
}
type World = Awaited<ReturnType<typeof world>>
const inWorld = (run: (at: World) => Promise<void>) => async () => {
  const at = await world()
  try {
    await run(at)
  } finally {
    await at.close()
  }
}
const labels = (part: Awaited<ReturnType<World['files']>>) => part?.items?.filter((item) => item.path).map((item) => item.label).sort()

test(
  'a service that just restarted: the first reply of a project has its files, and the context counts them',
  inWorld(async (at) => {
    expect(await at.isOpen(project)).toBe(false)
    const id = await at.say({ projectId: 'p' })
    expect(at.system()).toContain('Shop rules.')
    expect(at.system()).toContain('Agent rules.')
    const files = await at.files(`${id}/context`)
    expect(labels(files)).toEqual(['AGENTS.MD', 'SIR.MD', 'lib/style.md', '~/.sircode/SIR.md'])
    const sent = projectMemoryPrompt(await loadProjectMemory(at.env, project))
    expect(at.system()).toContain(sent)
    expect(files!.tokens).toBe(est(sent))
    // What the file names is not opened by naming it.
    expect(at.system()).not.toContain('Never chosen.')
    expect(await at.isOpen(secret)).toBe(false)
    // A changed file and a new one count from the next message.
    put(path.join(project, 'SIR.MD'), 'Changed rules.')
    put(path.join(project, 'SIR.local.md'), 'Mine.')
    await at.say({ conversationId: id })
    expect(at.system()).toContain('Changed rules.')
    expect(at.system()).toContain('Mine.')
    rmSync(path.join(project, 'SIR.local.md'))
  }),
)

test(
  'a new chat in a project shows its files before the first message; a folder nobody saved stays closed',
  inWorld(async (at) => {
    expect(labels(await at.files('new/context?project=p'))).toEqual(['AGENTS.MD', 'SIR.MD', 'lib/style.md', '~/.sircode/SIR.md'])
    const named = await at.files(`new/context?project=p&folder=${encodeURIComponent(secret)}`)
    expect(named!.problems).toEqual([`${secret} is not open yet. Its files are read when you send the first message.`])
    expect(labels(named)).not.toContain('SIR.md')
    const memory = await at.memory(`projectId=p&folder=${encodeURIComponent(secret)}`)
    expect(memory).toMatchObject({ root: secret, project, draft: secret, notOpen: [secret] })
    expect(JSON.stringify(memory.files)).not.toContain('never-chosen')
    expect(await at.isOpen(secret)).toBe(false)
  }),
)

test(
  'a chat with a folder of its own, outside the project and inside it, has both',
  inWorld(async (at) => {
    const outside = await at.say({ projectId: 'p', workdir: elsewhere })
    const system = at.system()
    expect(system.indexOf('Shop rules.')).toBeGreaterThan(-1)
    expect(system.indexOf('Shop rules.')).toBeLessThan(system.indexOf('Elsewhere rules.'))
    expect(labels(await at.files(`${outside}/context`))).toEqual(['SIR.md', 'shop/AGENTS.MD', 'shop/SIR.MD', 'shop/lib/style.md', '~/.sircode/SIR.md'])
    // The editor takes the project's file from here too.
    const opened = await at.file(`conversationId=${outside}&path=${encodeURIComponent(path.join(project, 'AGENTS.MD'))}`)
    expect(await opened.json()).toMatchObject({ content: 'Agent rules.' })
    await at.say({ projectId: 'p', workdir: inside })
    expect(at.system().split('Agent rules.')).toHaveLength(2)
    expect(at.system().indexOf('Shop rules.')).toBeLessThan(at.system().indexOf('Web rules.'))
  }),
)

test(
  "a subfolder's file that joined the last reply is listed beside the sum, and can be edited",
  inWorld(async (at) => {
    const id = await at.say({ projectId: 'p' }, 'api/a.ts')
    const files = await at.files(`${id}/context`)
    expect(files!.joined).toEqual([{ label: 'api/AGENTS.md', path: path.join(project, 'api/AGENTS.md'), tokens: expect.any(Number), editable: true }])
    expect(files!.tokens).toBe(est(projectMemoryPrompt(await loadProjectMemory(at.env, project))))
    const opened = await at.file(`conversationId=${id}&path=${encodeURIComponent(path.join(project, 'api/AGENTS.md'))}`)
    expect(await opened.json()).toMatchObject({ content: 'Api rules.' })
    // The next request has the start of that tool result, as a message and not as instructions.
    const counted = (await at.parts(`${id}/context`)).find((part) => part.id === 'messages')!.items!.find((item) => item.label === 'Thinking and tool work')!.tokens
    await at.say({ conversationId: id })
    const sent = at.model.sent.findLast((entry) => entry.body.tools)!.body.messages as { role: string; content: string }[]
    expect(sent[0].content).not.toContain('Api rules.')
    const work = sent.find((message) => message.role === 'assistant')!.content
    expect(work).toContain('Api rules.')
    expect(Math.abs(counted - (est(work) - est('Hello')))).toBeLessThanOrEqual(1)
    expect(JOINED_NOTE).toContain('counted under Messages')
    // Each result is cut at the length the note gives.
    const long = workTrace({ tools: [{ id: 't', name: 'read_file', status: 'completed', output: 'x'.repeat(5_000) }] } as unknown as Message)
    expect(long.match(/x+/g)!.at(-1)).toHaveLength(Number(/(\d+) characters/.exec(JOINED_NOTE)![1]))
    expect((await at.files(`${id}/context`))!.joined).toBeUndefined()
  }),
)

test(
  'a folder that is gone is named in the context and in /memory, and the rest still counts',
  inWorld(async (at) => {
    const gone = path.join(dir, 'gone')
    const id = await at.say({ projectId: 'p', workdir: gone })
    expect(at.system()).toContain('Shop rules.')
    expect((await at.files(`${id}/context`))!.problems).toEqual([expect.stringContaining(gone)])
    expect(await at.memory(`conversationId=${id}`)).toMatchObject({ missing: [gone], root: gone })
    await at.db.prepare(`UPDATE projects SET path = ?`).bind(gone).run()
    expect((await at.files('new/context?project=p'))!.problems).toEqual([expect.stringContaining(gone)])
  }),
)

test(
  'a desktop app that does not answer is said in the context and in /memory',
  inWorld(async (at) => {
    at.env.SIRCODE_FILES_URL = 'http://127.0.0.1:9'
    expect(await at.files('new/context?project=p')).toMatchObject({ tokens: 0, problems: [expect.stringContaining('desktop app')] })
    expect(await at.memory('projectId=p')).toMatchObject({ offline: true })
  }),
)

test(
  'a service that is silent is waited for once, and the context says that the last reply went without',
  inWorld(async (at) => {
    const real = at.env.SIRCODE_FILES_URL
    // Takes every request about folders and files, and never answers in time.
    const silent = Bun.serve({ port: 0, idleTimeout: 30, fetch: async () => (await Bun.sleep(8_000), Response.json({ open: true })) })
    try {
      at.env.SIRCODE_FILES_URL = `http://127.0.0.1:${silent.port}`
      const started = performance.now()
      const folders = await openChatFolders(at.env, { project, own: elsewhere })
      expect(await loadProjectMemory(at.env, folders.root, folders)).toMatchObject({ files: [], offline: true })
      expect(performance.now() - started).toBeLessThan(4_500)
      const id = await at.say({ projectId: 'p' })
      expect(at.system()).not.toContain('Shop rules.')
      at.env.SIRCODE_FILES_URL = real
      const files = await at.files(`${id}/context`)
      expect(labels(files)).toContain('SIR.MD')
      expect(files!.problems).toEqual([expect.stringContaining('The last reply went out without all of these files')])
      await at.say({ conversationId: id })
      expect(at.system()).toContain('Shop rules.')
      expect((await at.files(`${id}/context`))!.problems).toBeUndefined()
    } finally {
      await silent.stop(true)
    }
  }),
  40_000,
)

test(
  "a helper has the project's files, also after a restart and in a chat with another folder",
  inWorld(async (at) => {
    const id = await at.say({ projectId: 'p', workdir: elsewhere })
    const again = await world()
    try {
      const bindings = { ...at.env, SIRCODE_FILES_URL: again.env.SIRCODE_FILES_URL } as Env
      await runSubagentTool({ db: at.db, env: bindings, owner: 'me', conversationId: id, depth: 0, maxDepth: 1, model: 'glm-5.4', approvals: 'auto', projectId: 'p', waitUntil: at.waitUntil }, 'spawn_subagent', { task: 'Look', title: 'T' })
      await at.settle()
      expect(at.system()).toContain('You are a subagent')
      expect(at.system().indexOf('Shop rules.')).toBeGreaterThan(-1)
      expect(at.system().indexOf('Shop rules.')).toBeLessThan(at.system().indexOf('Elsewhere rules.'))
    } finally {
      await again.close()
    }
  }),
)
