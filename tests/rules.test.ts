// Permission rules against the real desktop service and routes: which calls
// they answer, which they never do, and who wins.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import type { ApprovalMode } from '../src/shared/config'
import type { PermissionRule } from '../src/shared/rules'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { chatPlace, judgeCall } from '../src/worker/rules'
import { TOOL_PATHS } from '../src/worker/toolPaths'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-rules-')))
const root = path.join(dir, 'repo')
const other = path.join(dir, 'other')
const db = memoryD1()
let env: Env
let service: { port: number; close(): Promise<void> }
let owner = ''
const ctx = { waitUntil: () => {}, passThroughOnException() {} } as unknown as ExecutionContext

const request = async <T = { message?: string }>(route: string, method = 'GET', json?: unknown) => {
  const response = await app.fetch(
    new Request(`http://localhost/api${route}`, { method, headers: { 'x-sircode-key': TEST_KEY, 'content-type': 'application/json', origin: 'http://localhost' }, ...(json ? { body: JSON.stringify(json) } : {}) }),
    env,
    ctx,
  )
  return { status: response.status, body: (await response.json()) as T }
}
const add = (effect: string, tool: string, match = '', where: Record<string, unknown> = { scope: 'all' }) => request('/rules', 'POST', { effect, tool, matches: [match], ...where })
const judge = async (name: string, input: unknown, { mode = 'ask' as ApprovalMode, chat = 'c1', toAgent = false } = {}) =>
  judgeCall({ env, db, owner, conversationId: chat, ...(await chatPlace(db, owner, chat)), mode, name, input, toAgent })
const answer = async (...args: Parameters<typeof judge>) => (await judge(...args)).answer
const run = (command: string) => ['run_command', { command }] as const
const write = (file: string) => ['write_file', { path: file, content: 'x' }] as const

beforeAll(async () => {
  for (const folder of ['repo/src', 'other', 'home']) mkdirSync(path.join(dir, folder), { recursive: true })
  symlinkSync(other, path.join(root, 'src/link'))
  symlinkSync(path.join(other, 'nothing-yet'), path.join(root, 'src/dangling'))
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home') })
  env = { SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}`, SIRCODE_LOCAL_KEY: TEST_KEY, DB: db } as unknown as Env
  const me = await request<{ user?: { sub?: string }; sub?: string }>('/me')
  owner = me.body.user?.sub ?? me.body.sub ?? 'local'
  await db.prepare(`INSERT INTO projects (id, owner_sub, name, path, instructions, created_at, updated_at) VALUES ('p1', ?, 'Repo', ?, '', 1, 1), ('p2', ?, 'Other', ?, '', 1, 1)`).bind(owner, root, owner, other).run()
  for (const [chat, project] of [['c1', 'p1'], ['c2', 'p1'], ['c3', 'p2'], ['c4', null]])
    await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, project_id, created_at, updated_at) VALUES (?, ?, 'Chat', 'm', ?, 1, 1)`).bind(chat, owner, project).run()
})
beforeEach(() => db.prepare(`DELETE FROM permission_rules`).run())
afterAll(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

test('without rules, modes work as they did', async () => {
  expect(await answer(...run('bun test'))).toBe('ask')
  expect(await answer(...run('bun test'), { mode: 'auto' })).toBe('run')
  expect(await answer('read_file', { path: 'a' })).toBe('run')
  expect(await answer('mcp__github__create_issue', {})).toBe((await import('../src/shared/config')).needsApproval('mcp__github__create_issue', {}) ? 'ask' : 'run')
})

test('deny wins over ask, ask over allow', async () => {
  await add('allow', 'run_command', 'git push *')
  expect(await answer(...run('git push origin'))).toBe('run')
  await add('ask', 'run_command', 'git push origin')
  const asked = await judge(...run('git push origin'))
  expect(asked).toEqual({ answer: 'ask' })
  expect(await answer(...run('git push origin'), { mode: 'auto' })).toBe('ask')
  await add('deny', 'run_command', 'git push')
  for (const mode of ['ask', 'auto', 'plan'] as const) expect(await answer(...run('sudo git push origin'), { mode })).toBe('block')
  expect(await answer('terminal_write', { session: 't', input: 'git push' }, { mode: 'auto' })).toBe('block')
  expect(await answer(...run('git pull'), { mode: 'auto' })).toBe('run')
  expect(await answer(...run('$TOOL push'), { mode: 'auto' })).toBe('ask')
})

test('a rule holds in its chat, its project or everywhere, and ends when removed', async () => {
  await add('allow', 'run_command', 'bun test *', { scope: 'chat', conversationId: 'c1' })
  expect(await Promise.all(['c1', 'c2', 'c3'].map((chat) => answer(...run('bun test'), { chat })))).toEqual(['run', 'ask', 'ask'])
  await add('allow', 'run_command', 'bun run lint *', { scope: 'project', conversationId: 'c1' })
  expect(await Promise.all(['c1', 'c2', 'c3', 'c4'].map((chat) => answer(...run('bun run lint'), { chat })))).toEqual(['run', 'run', 'ask', 'ask'])
  await add('allow', 'run_command', 'git status *')
  expect(await answer(...run('git status'), { chat: 'c4' })).toBe('run')
  const { items } = (await request<{ items: PermissionRule[] }>('/rules')).body
  expect(items.map((rule) => [rule.match, rule.placeName])).toEqual(expect.arrayContaining([['bun test *', 'Chat'], ['bun run lint *', 'Repo'], ['git status *', '']]))
  const rule = items.find((item) => item.match === 'git status *')!
  await request(`/rules/${rule.id}`, 'PUT', { effect: 'deny', tool: 'run_command', matches: ['git status'], scope: 'all' })
  expect(await answer(...run('git status'))).toBe('block')
  await request(`/rules/${rule.id}`, 'DELETE')
  expect(await answer(...run('git status'))).toBe('ask')
})

test('a folder rule covers files in it, not hidden ones, links out or whole folders', async () => {
  expect((await add('allow', 'files', path.join(root, 'src'), { scope: 'project', projectId: 'p1' })).status).toBe(200)
  for (const file of ['src/a.ts', 'src/deep/new/a.ts', path.join(root, 'src/a.ts'), './src/../src/a.ts']) expect({ file, answer: await answer(...write(file)) }).toEqual({ file, answer: 'run' })
  for (const file of ['a.ts', 'src', 'src/../a.ts', 'srcx/a.ts', 'src/link/a.ts', 'src/dangling', 'src/.env', 'src/.git/hooks/pre-commit', 'src/x/.sircode/commands/a.md', 'src/a.ts::$DATA', 'src/a.', 'src/GIT~1/x', '', other])
    expect({ file, answer: await answer(...write(file)) }).toEqual({ file, answer: 'ask' })
  expect(await answer('edit_many', { edits: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] })).toBe('run')
  expect(await answer('edit_many', { edits: [{ path: 'src/a.ts' }, { path: 'b.ts' }] })).toBe('ask')
  expect(await answer('move_file', { from: 'src/a.ts', to: 'src/b.ts' })).toBe('run')
  expect(await answer('move_file', { from: 'src/a.ts', to: 'src/b.ts', overwrite: true })).toBe('ask')
  expect(await answer('grep', { pattern: 'x', output_file: 'src/out.txt' })).toBe('run')
  expect(await answer('grep', { pattern: 'x', output_file: 'out.txt' })).toBe('ask')
  expect(await answer('delete_file', { path: 'src/a.ts' })).toBe('ask')
  await add('allow', 'delete_file', path.join(root, 'src'))
  expect(await answer('delete_file', { path: 'src/a.ts' })).toBe('run')
  expect(await answer('delete_file', { path: 'src/deep', recursive: true })).toBe('ask')
  expect(await answer('delete_file', { path: path.join(root, 'src/a.ts') }, { chat: 'c3' })).toBe('ask')
})

test('a command that starts behind a link out of the folder is asked about', async () => {
  await add('allow', 'run_command', 'cat *')
  for (const input of [{ command: 'cd src && cat a' }, { command: `cd ${root}/src && cat a` }, { command: 'cat a', cwd: 'src' }, { command: `cd ${root} && cat a` }, { command: 'cat a' }])
    expect({ input, answer: await answer('run_command', input) }).toEqual({ input, answer: 'run' })
  for (const input of [{ command: 'cd src/link && cat a' }, { command: 'cd link && cat a', cwd: 'src' }, { command: 'cat a', cwd: 'src/link' }, { command: 'cd src/dangling; cat a' }, { command: `cd ${other} && cat a` }, { command: 'cd .. && cat a' }])
    expect({ input, judged: await judge('run_command', input) }).toEqual({ input, judged: { answer: 'ask' } })
  // Without a folder there is nothing to stay in.
  expect(await answer('run_command', { command: 'cd src && cat a' }, { chat: 'c4' })).toBe('ask')
})

test('a blocked folder is blocked however it is reached', async () => {
  await add('deny', 'files', other)
  for (const mode of ['ask', 'auto'] as const) {
    expect(await answer(...write(path.join(other, 'a')), { mode })).toBe('block')
    expect(await answer(...write('src/link/a'), { mode })).toBe('block')
    expect(await answer('delete_file', { path: dir, recursive: true }, { mode })).toBe('block')
  }
  expect(await answer(...write('src/a'), { mode: 'auto' })).toBe('run')
  expect(await answer(...write('src/dangling'), { mode: 'auto' })).toBe('ask')
})

test('a block or ask rule for a folder holds for every tool that writes', async () => {
  const names = Object.keys(TOOL_PATHS).filter((name) => TOOL_PATHS[name].writes?.length)
  expect(names).toEqual(expect.arrayContaining(['generate_image', 'speak', 'image_crop', 'write_env_file', 'web_screenshot']))
  for (const [effect, want] of [['deny', 'block'], ['ask', 'ask']]) {
    await add(effect, 'files', other)
    for (const name of names)
      for (const field of TOOL_PATHS[name].writes!) for (const file of [path.join(other, 'a.png'), 'src/link/a.png', '../other/a.png']) {
        // The other fields name files that no rule is about.
        const input: Record<string, unknown> = { path: 'a.png', from: 'a', to: 'b', url: 'https://example.com/a', prompt: 'x', text: 'x' }
        if (field === 'edits[].path') input.edits = [{ path: 'src/a.ts' }, { path: file }]
        else input[field] = file
        // The screenshot counts from the app's workspace, which is the repo here.
        expect([effect, name, field, file, await answer(name, input, { mode: 'auto' })]).toEqual([effect, name, field, file, want as 'ask'])
        expect([name, await answer(name, { ...input, ...(field === 'edits[].path' ? { edits: [{ path: 'src/a.ts' }] } : { [field]: 'src/a.png' }) }, { mode: 'auto' })]).toEqual([name, 'run'])
      }
    await db.prepare(`DELETE FROM permission_rules`).run()
  }
})

test('a rule names one tool or one site exactly', async () => {
  await add('deny', 'mcp__github__create_issue')
  expect(await answer('mcp__github__create_issue', {}, { mode: 'auto' })).toBe('block')
  expect(await answer('mcp__github__create_issues', {}, { mode: 'auto' })).toBe('run')
  expect((await add('allow', 'mcp__github__create_issue')).status).toBe(400)
  expect((await add('allow', 'mcp__github__create_issue', '', { scope: 'project', projectId: 'p1' })).status).toBe(200)
  await add('allow', 'http_request', 'https://api.example.com/x')
  const post = (url: string, more = {}) => answer('http_request', { url, method: 'POST', ...more })
  expect(await post('https://api.example.com/y')).toBe('run')
  for (const url of ['https://api.example.com.evil.test/', 'https://api.example.com@evil.test/', 'https://api.example.com:81/', 'file:///x', '']) expect({ url, answer: await post(url) }).toEqual({ url, answer: 'ask' })
  expect(await post('https://api.example.com/y', { output_file: 'src/x' })).toBe('ask')
})

test('no rule opens plan mode, agents in auto mode, or what is asked every time', async () => {
  expect((await add('allow', 'send_message')).status).toBe(400)
  await db.prepare(`INSERT INTO permission_rules (id, owner_sub, effect, tool, match, scope, place, created_at) VALUES ('x', ?, 'allow', 'send_message', '', 'all', '', 1), ('y', ?, 'allow', 'terminal_write', '', 'all', '', 1), ('z', ?, 'allow', 'run_command', 'rm *', 'all', '', 1)`).bind(owner, owner, owner).run()
  expect(await judge('send_message', { to: 'a', message: 'b' }, { toAgent: true })).toEqual({ answer: 'ask' })
  expect(await judge('terminal_write', { session: 't', input: 'ls' })).toEqual({ answer: 'ask' })
  expect(await judge(...run('rm -rf x'))).toEqual({ answer: 'ask' })
  for (const [tool, match] of [['run_command', 'rm *'], ['run_command', ''], ['run_command', 'bash *'], ['files', '/'], ['files', path.join(root, '.git')], ['files', 'src'], ['http_request', ''], ['nothing', ''], ['terminal_write', ''], ['write_file', 'x']])
    expect({ tool, match, status: (await add('allow', tool, match)).status }).toEqual({ tool, match, status: 400 })
})

test('the card offers a scope that fits, and saving the offer answers the same call', async () => {
  const offer = async (...args: Parameters<typeof judge>) => {
    const judged = await judge(...args)
    return judged.answer === 'ask' ? judged.always : undefined
  }
  expect((await offer(...run('bun test a.ts')))?.options.map((option) => option.matches)).toEqual([['bun test a.ts'], ['bun test *']])
  expect((await offer(...write('src/a.ts')))?.options.map((option) => option.matches)).toEqual([[path.join(root, 'src')], [root]])
  expect((await offer('delete_file', { path: 'src/a.ts' }))?.options[0].tool).toBe('delete_file')
  for (const [name, input] of [['delete_file', { path: path.join(other, 'a') }], ['delete_file', { path: 'src', recursive: true }], ['write_file', { path: '.git/config' }], ['write_file', { path: 'src/link/a' }], ['run_command', { command: 'cat .sircode/local-key' }], ['run_command', { command: 'bun test', cwd: '../other' }], ['computer_use_keyboard', {}]] as const)
    expect({ name, input, offer: await offer(name, input) }).toEqual({ name, input, offer: undefined })
  expect((await offer('clipboard_write', { text: 'x' }))?.scopes.map((scope) => scope.id)).toEqual(['chat', 'project', 'all'])
  expect((await offer(...run('bun test'), { chat: 'c4' }))?.scopes.map((scope) => scope.id)).toEqual(['chat', 'all'])

  for (const call of [run('bun test a.ts && git status'), write('src/a.ts'), ['delete_file', { path: 'src/a.ts' }], ['clipboard_write', { text: 'x' }], ['http_request', { url: 'https://x.test', method: 'POST' }]] as const)
    for (const index of [0, 1]) {
      await db.prepare(`DELETE FROM permission_rules`).run()
      const always = (await offer(call[0], call[1]))!
      const option = always.options[index]
      if (!option) continue
      expect((await request('/rules', 'POST', { effect: 'allow', tool: option.tool, matches: option.matches, scope: 'project', conversationId: 'c1' })).status).toBe(200)
      expect({ call, index, answer: await answer(call[0], call[1]) }).toEqual({ call, index, answer: 'run' })
    }
})

test('without the desktop service a folder rule asks', async () => {
  await add('allow', 'files', root)
  await add('deny', 'files', other)
  const offline = { ...env, SIRCODE_FILES_URL: 'http://127.0.0.1:9' }
  const call = { env: offline, db, owner, conversationId: 'c1', folder: root, projectId: 'p1', name: 'write_file', input: { path: 'a.ts', content: '' }, toAgent: false }
  expect(await judgeCall({ ...call, mode: 'ask' })).toEqual({ answer: 'ask' })
  expect(await judgeCall({ ...call, mode: 'auto' })).toEqual({ answer: 'ask' })
})

const many = (commands: unknown, more: object = {}) => ['run_command', { commands, ...more }] as const

test('every command of a list is judged, wherever it stands', async () => {
  await add('allow', 'run_command', 'bun test *')
  await add('allow', 'run_command', 'git status *')
  expect(await answer(...many(['bun test a.ts', 'git status']))).toBe('run')
  for (const commands of [['bun test a.ts', 'npm publish'], ['npm publish', 'bun test a.ts'], ['git status', 'cd /etc && git status'], ['git status', 'git status > a']])
    expect({ commands, answer: await answer(...many(commands)) }).toEqual({ commands, answer: 'ask' })
  expect(await answer(...many(['git status', 'cd src/link && git status']))).toBe('ask')
  expect(await answer(...many(['git status', 'cd src && git status']))).toBe('run')
  expect(await answer(...many(['git status', 'bun test'], { cwd: '/etc' }))).toBe('ask')

  await add('ask', 'run_command', 'git push')
  expect(await answer(...many(['ls', 'git push origin main']), { mode: 'auto' })).toBe('ask')
  // One that decides itself what it runs may be the one the rule is about.
  expect(await answer(...many(['ls', '$X push']), { mode: 'auto' })).toBe('ask')
  await add('deny', 'run_command', 'rm')
  for (const mode of ['ask', 'auto', 'plan'] as const)
    for (const commands of [['rm x', 'ls', 'pwd'], ['ls', 'rm x', 'pwd'], ['ls', 'pwd', 'sudo rm x'], ['git push', 'rm x'], ['$X', 'rm x']])
      expect({ mode, commands, answer: await answer(...many(commands, { mode: 'parallel' }), { mode }) }).toEqual({ mode, commands, answer: 'block' })
})

test('what is not a command or a list of them is refused in every mode', async () => {
  for (const input of [{}, { command: ['ls'] }, { command: 'ls', commands: ['rm x'] }, { commands: [] }, { commands: 'ls' }, { commands: ['ls', 5] }, { commands: ['ls', ['rm x']] }, 'not json', '{"commands":["ls",null]}'])
    for (const mode of ['ask', 'auto', 'plan'] as const) expect({ input, mode, answer: await answer('run_command', input, { mode }) }).toEqual({ input, mode, answer: 'block' })
})

test('"always allow" for a list covers each of its commands', async () => {
  const call = many(['bun test a.ts', 'cd src && git status'])
  const judged = await judge(...call)
  const offer = judged.answer === 'ask' ? judged.always : undefined
  expect(offer?.options.map((option) => option.matches)).toEqual([['bun test a.ts', 'git status'], ['bun test *', 'git status *']])
  for (const match of offer!.options[0].matches) await add('allow', 'run_command', match)
  expect(await answer(...call)).toBe('run')
  expect(await judge(...many(['bun test a.ts', 'rm x']))).toEqual({ answer: 'ask' })
})
