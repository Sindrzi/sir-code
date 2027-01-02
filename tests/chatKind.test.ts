// Chat mode: a chat with files of its own and nothing else of the computer.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService, TOOL_NAMES } from '../electron/agent-service.mjs'
import { createPathFinder } from '../electron/filePaths.mjs'
import { FILE_TOOLS, PICTURE_TOOLS } from '../src/shared/chatToolNames'
import { claudeAgentModelId } from '../src/shared/config'
import { readChatFile } from '../src/shared/chatFile'
import { exportChat, importChat } from '../src/worker/chatFiles'
import { checkReach } from '../src/worker/chatReach'
import { CHAT_TOOLS, envFor } from '../src/worker/chatTools'
import { runChatTool } from '../src/worker/chats'
import { duplicateConversation } from '../src/worker/conversationOps'
import { ensureSchema } from '../src/worker/db'
import { chatFixture, eventsOf } from './chatFixture'
import { TEST_KEY } from './localKeyFixture'

const ONE = '11111111-1111-4111-8111-111111111111'
const TWO = '22222222-2222-4222-8222-222222222222'
const OLD = '33333333-3333-4333-8333-333333333333'
const dir = mkdtempSync(path.join(tmpdir(), 'chat-kind-'))
const root = path.join(dir, 'workspace')
const project = path.join(dir, 'project')
let service: any
let app: ReturnType<typeof chatFixture>

beforeAll(async () => {
  mkdirSync(path.join(root, 'chats', TWO), { recursive: true })
  mkdirSync(project)
  writeFileSync(path.join(project, 'AGENTS.md'), 'PROJECT RULES')
  writeFileSync(path.join(project, 'secret.txt'), 'of the project')
  writeFileSync(path.join(root, 'shared.txt'), 'of the workspace')
  writeFileSync(path.join(root, 'chats', TWO, 'two.txt'), 'of the other chat')
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home'), host: { preview: async () => false } })
  app = chatFixture({ files: `http://127.0.0.1:${service.port}` })
  app.env.SIRCODE_LOCAL_KEY = TEST_KEY
  await ask('/workspace', { folder: project })
  await ensureSchema(app.db)
  await app.db.prepare(`INSERT INTO projects (id, owner_sub, name, path, instructions, created_at, updated_at) VALUES ('p', 'me', 'Shop', ?, 'Be kind.', 1, 1)`).bind(project).run()
})
afterAll(async () => {
  app.close()
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

const ask = async (at: string, body: unknown): Promise<any> =>
  (await fetch(`http://127.0.0.1:${service.port}${at}`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const own = (name: string, input: unknown, more = {}) => ask('/tool', { name, input, chat: ONE, own: ONE, ...more })
const call = (name: string, input: object) => ({ tool_calls: [{ index: 0, id: crypto.randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(input) } }] })
const send = async (body: object) => {
  const response = await app.request('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const text = await response.text()
  await app.settled()
  return { status: response.status, text, events: response.ok ? eventsOf(text) : [] }
}
const told = () => JSON.stringify(app.prompts.at(-1))

test('the service keeps such a call in the folder of the chat, whatever it is allowed', async () => {
  const wide = { allowOutside: true, root: project, auto: true }
  expect((await own('write_file', { path: 'notes/a.txt', content: 'hello' }, wide)).error).toBeUndefined()
  expect(readFileSync(path.join(root, 'chats', ONE, 'notes/a.txt'), 'utf8')).toBe('hello')
  expect((await own('read_file', { path: 'notes/a.txt' }, wide)).output).toContain('hello')
  for (const wanted of [path.join(project, 'secret.txt'), '../../shared.txt', `chats/${TWO}/two.txt`, `../${TWO}/two.txt`, '~/x', path.join(root, 'shared.txt')]) {
    const answer = await own('read_file', { path: wanted }, wide)
    expect([wanted, answer.error, answer.outside]).toEqual([wanted, expect.stringContaining('In Chat mode'), undefined])
  }
  symlinkSync(project, path.join(root, 'chats', ONE, 'way-out'))
  expect((await own('read_file', { path: 'way-out/secret.txt' }, wide)).error).toContain('In Chat mode')
  expect((await own('write_file', { path: 'way-out/new.txt', content: 'x' }, wide)).error).toContain('In Chat mode')
  expect((await own('move_file', { from: 'notes/a.txt', to: path.join(project, 'a.txt') }, wide)).error).toBeString()
  rmSync(path.join(root, 'chats', ONE, 'way-out'))
  for (const name of TOOL_NAMES.filter((each: string) => ![...FILE_TOOLS, ...PICTURE_TOOLS].includes(each))) expect([name, (await own(name, {}, wide)).error]).toEqual([name, 'This tool is not in Chat mode.'])
  expect((await ask('/tasks/start', { input: { command: 'echo hi' }, chat: ONE, own: ONE, ...wide })).error).toContain('no commands')
  for (const wrong of ['', '..', 'new', TWO]) expect((await ask('/tool', { name: 'list_files', input: {}, chat: ONE, own: wrong })).error).toBeString()
  expect((await ask('/binary', { action: 'read', path: path.join(project, 'secret.txt'), chat: ONE, own: ONE, allowOutside: true })).error).toContain('In Chat mode')
  expect((await ask('/attach', { path: path.join(project, 'secret.txt'), chat: ONE, own: ONE, root: project })).error).toContain('In Chat mode')
})

test('every tool the service runs for Chat mode is offered there, and none that it refuses', () => {
  expect(TOOL_NAMES.filter((name: string) => CHAT_TOOLS.has(name)).sort()).toEqual(TOOL_NAMES.filter((name: string) => [...FILE_TOOLS, ...PICTURE_TOOLS].includes(name)).sort())
})

test('a new chat in Chat mode works in its own folder, and stays one', async () => {
  app.script.push(call('write_file', { path: 'page.html', content: '<h1>Hi</h1>' }), call('read_file', { path: path.join(project, 'secret.txt') }), call('run_command', { command: 'echo hi' }))
  const { status, text } = await send({ content: 'Make a page', draftId: ONE, kind: 'chat', projectId: 'p', workdir: project, approvals: 'ask' })
  expect(status).toBe(200)
  // Its own files need no question; the others none either, for they are refused.
  expect(text).not.toContain('"type":"approval"')
  expect(readFileSync(path.join(root, 'chats', ONE, 'page.html'), 'utf8')).toBe('<h1>Hi</h1>')
  const row = await app.db.prepare(`SELECT kind, workdir, project_id FROM conversations WHERE id = ?`).bind(ONE).first()
  expect(row).toEqual({ kind: 'chat', workdir: null, project_id: 'p' })
  expect(told()).toContain('This chat is in Chat mode')
  expect(told()).toContain('Be kind.')
  expect(told()).not.toContain('PROJECT RULES')
  expect(told()).toContain('In Chat mode only those are open')
  expect(told()).toContain('no commands, programs or control of the computer')
  // Neither a word nor a folder turns it into the other kind later.
  await app.request(`/conversations/${ONE}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workdir: project }) })
  app.script.push(call('read_file', { path: 'secret.txt' }))
  await send({ conversationId: ONE, content: 'Again', kind: 'code' })
  expect(told()).toContain('This chat is in Chat mode')
  expect(told()).not.toContain('of the project')
  const { conversation } = (await (await app.request(`/conversations/${ONE}`)).json()) as { conversation: { kind?: string } }
  expect(conversation.kind).toBe('chat')
})

test('a chat in Code mode is as before, and so is one that names no kind', async () => {
  for (const [id, more] of [[OLD, {}], [crypto.randomUUID(), { kind: 'code' }]] as const) {
    await send({ content: 'Hello', draftId: id, projectId: 'p', ...more })
    expect(told()).toContain('PROJECT RULES')
    expect(told()).not.toContain('Chat mode')
    expect(((await (await app.request(`/conversations/${id}`)).json()) as { conversation: object }).conversation).not.toHaveProperty('kind')
  }
})

test('Claude Agent does not start in Chat mode', async () => {
  const { status, text } = await send({ content: 'Hello', draftId: crypto.randomUUID(), kind: 'chat', model: claudeAgentModelId('sonnet') })
  expect([status, text]).toEqual([400, expect.stringContaining('Code mode')])
})

test('the chats it makes and its copy are of the same kind, and a Code chat is work that asks', async () => {
  const made = await runChatTool({ db: app.db, env: app.env, owner: 'me', model: 'gpt-5', approvals: 'auto', projectId: null, workdir: null, kind: 'chat', conversationId: ONE, scheduleId: '' } as never, 'create_chats', { chats: [{ title: 'More' }] })
  const kinds = (await app.db.prepare(`SELECT kind FROM conversations WHERE title = 'More'`).all<{ kind: string }>()).results
  expect([made?.error, kinds]).toEqual([undefined, [{ kind: 'chat' }]])
  const copy = await duplicateConversation(app.env, app.db, 'me', ONE)
  expect(copy).toMatchObject({ kind: 'chat' })
  const from = { conversationId: ONE, folder: null, approvals: 'auto' as const, chatOnly: true, unattended: false }
  expect(await checkReach(app.db, 'me', from, 'start_chat', { id: OLD, content: 'x' })).toHaveProperty('detail')
  expect(await checkReach(app.db, 'me', { ...from, chatOnly: false, folder: '/work', conversationId: OLD }, 'start_chat', { id: ONE, content: 'x' })).toBeNull()
})

test('a file of such a chat makes one of the same kind, and a file cannot widen one', async () => {
  const exported = await exportChat(app.env, app.db, 'me', ONE)
  const text = await new Response(exported!.file).text()
  expect(await importChat(app.env, app.db, 'me', readChatFile(text))).toMatchObject({ kind: 'chat' })
  const odd = JSON.parse(text)
  odd.chat.kind = 'everything'
  expect(readChatFile(JSON.stringify(odd)).chat).not.toHaveProperty('kind')
})

test('the app is narrowed and widened by the chat alone', () => {
  const narrow = envFor(app.env, 'chat', ONE)
  expect([narrow.TOOLS, narrow.OWN_FILES]).toEqual([CHAT_TOOLS, ONE])
  const wide = envFor(narrow, '', OLD)
  expect('TOOLS' in wide || 'OWN_FILES' in wide).toBe(false)
})

test('its artifacts are in the list of all, and can be removed there', async () => {
  for (const [chat, title] of [[ONE, 'Plan'], [TWO, 'Plan']]) expect((await ask('/tool', { name: 'artifact_create', input: { title, kind: 'page', html: '<h1>Plan</h1>' }, chat, own: chat })).error).toBeUndefined()
  expect((await ask('/tool', { name: 'artifact_list', input: {}, chat: ONE, own: ONE })).output).toContain('Artifacts (1)')
  const ids = async () => (await service.artifacts()).map(({ id }: { id: string }) => id).sort()
  const [first, second] = await ids()
  expect([first, second].map((id) => id.split('/')[1])).toEqual([ONE, TWO])
  await service.removeArtifact(first)
  expect(await ids()).toEqual([second])
})

test('a path in such a chat opens from its own folder', async () => {
  const { matches } = await createPathFinder({ root }).resolve('page.html', `chats/${ONE}`, ONE, true)
  expect(matches).toEqual([{ path: path.join(root, 'chats', ONE, 'page.html'), dir: false }])
  expect(existsSync(path.join(root, 'page.html'))).toBe(false)
})
