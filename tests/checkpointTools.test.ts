// Every tool that changes files keeps them as they were. A new tool has to be
// put in one of the two lists below, so none is added without a thought.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService, TOOL_NAMES } from '../electron/agent-service.mjs'
import { helperCheckpoint, undoNotes } from '../src/worker/checkpoints'
import { id } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { getGoal, setGoal } from '../src/worker/goals'
import { replies } from '../src/worker/replyRegistry'
import { ALL_TOOLS, runTool } from '../src/worker/tools'
import type { CheckpointList, CheckpointPlan, CheckpointResult } from '../src/shared/checkpoints'
import type { ConversationMark, Message } from '../src/shared/types'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-undo-tools-')))
const root = path.join(dir, 'repo')
const db = memoryD1()
let env: Env
let service: { port: number; close(): Promise<void> }
let web: ReturnType<typeof createServer>
let pageUrl = ''
const waiting: Promise<unknown>[] = []
const ctx = { waitUntil: (promise: Promise<unknown>) => void waiting.push(promise), passThroughOnException() {} } as unknown as ExecutionContext

const put = (name: string, content: string | Buffer) => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
  writeFileSync(path.join(root, name), content)
}
const request = async <T>(route: string, init?: { method: string; json?: unknown }) => {
  const response = await app.fetch(
    new Request(`http://localhost${route}`, {
      method: init?.method ?? 'GET',
      headers: { 'x-sircode-key': TEST_KEY, 'content-type': 'application/json', origin: 'http://localhost' },
      ...(init?.json ? { body: JSON.stringify(init.json) } : {}),
    }),
    env,
    ctx,
  )
  return { status: response.status, body: (await response.json()) as T }
}
const newChat = async () => {
  const chat = id()
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?, ?, 'x', 'm', 1, 1)`).bind(chat, owner).run()
  return chat
}
let owner = ''

beforeAll(async () => {
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home'), host: { preview: async () => true } })
  env = { SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}`, SIRCODE_LOCAL_KEY: TEST_KEY, DB: db } as unknown as Env
  web = createServer((_req, res) => res.end('downloaded'))
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve))
  pageUrl = `http://127.0.0.1:${(web.address() as { port: number }).port}/a.txt`
  const me = await request<{ user?: { sub?: string }; sub?: string }>('/api/me')
  owner = me.body.user?.sub ?? me.body.sub ?? 'local'
})
afterAll(async () => {
  web.close()
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

/** What each tool is asked to do, and a file it changes. */
const WRITES: Record<string, { input: () => Record<string, unknown>; file: string | RegExp }> = {
  write_file: { input: () => ({ path: 'w.txt', content: 'x' }), file: 'w.txt' },
  edit_file: { input: () => ({ path: 'edit.txt', old_string: 'one', new_string: '1' }), file: 'edit.txt' },
  edit_lines: { input: () => ({ path: 'edit.txt', edits: [{ op: 'delete', start_line: 1 }] }), file: 'edit.txt' },
  edit_many: { input: () => ({ edits: [{ path: 'edit.txt', old_string: 'one', new_string: '1' }] }), file: 'edit.txt' },
  create_dir: { input: () => ({ path: 'folder' }), file: 'folder' },
  move_file: { input: () => ({ from: 'edit.txt', to: 'moved.txt' }), file: 'moved.txt' },
  delete_file: { input: () => ({ path: 'edit.txt' }), file: 'edit.txt' },
  download_file: { input: () => ({ url: pageUrl, path: 'down.txt' }), file: 'down.txt' },
  image_crop: { input: () => ({ path: 'pic.png', x: 0, y: 0, width: 10, height: 10, output: 'crop.png' }), file: 'crop.png' },
  artifact_create: { input: () => ({ title: 'Page', html: '<p>x</p>' }), file: '.sircode/artifacts/page.html' },
  artifact_update: { input: () => ({ path: 'there.html', html: '<p>y</p>' }), file: '.sircode/artifacts/there.html' },
  artifact_delete: { input: () => ({ path: 'there.html' }), file: '.sircode/artifacts/there.html' },
}
/** Tools that write through another door; each has its own test or note. */
const ELSEWHERE = {
  // Saved by the Worker through /binary, tested below.
  binary: ['generate_image', 'speak'],
  // Written by the desktop window (main.mjs) through the same functions.
  window: ['web_screenshot'],
  // Writes keys, whose earlier text is never kept: tests/secretsService.test.ts.
  secrets: ['write_env_file'],
  // Asks each time, and keeps tools outside the chat's work: tests/ownToolsService.test.ts.
  ownTools: ['create_own_tool', 'update_own_tool', 'delete_own_tool'],
  // The folder is compared before and after: tests/commandUndo.test.ts.
  watched: ['run_command'],
  // Other programs: not covered, and the app says so.
  uncovered: ['test_own_tool', 'terminal_start', 'terminal_write', 'terminal_shell', 'terminal_close', 'open_path'],
}
const NO_FILES = [
  'list_files', 'find_files', 'read_file', 'read_many', 'file_info', 'code_outline', 'diff_files', 'json_query', 'grep', 'web_search', 'fetch_url',
  'http_request', 'port_check', 'wait_for_http', 'git', 'system_info', 'clipboard_read', 'clipboard_write', 'image_info', 'image_ocr', 'image_bbox',
  'preview_close', 'preview_reload', 'artifact_read', 'artifact_list', 'web_open', 'web_click', 'web_type', 'web_back', 'web_navigate', 'web_info',
  'web_snapshot', 'web_find', 'web_text', 'web_html', 'web_get', 'web_wait', 'web_press', 'web_hover', 'web_scroll', 'web_select', 'web_eval',
  'web_console', 'web_forward', 'web_reload', 'terminal_read', 'terminal_list', 'process_list', 'notify',
  // Handled in the Worker, on the chat's own data.
  'list_own_tools', 'ask_questions', 'request_secret', 'list_secrets', 'present_plan', 'todo_write', 'read_skill', 'list_skills', 'attach_file', 'transcribe_audio', 'decide', 'voice_settings', 'read_history',
  'search_chats', 'read_chat', 'chat_usage', 'save_fact', 'delete_fact', 'list_notes', 'read_note', 'save_note', 'append_note', 'delete_note',
  'spawn_subagent', 'spawn_history_researcher', 'list_subagents', 'send_subagent_message', 'stop_subagent', 'resume_subagent', 'delete_subagent',
  'wait_subagent', 'create_chats', 'list_chats', 'list_projects', 'list_models', 'open_chat', 'start_chat', 'update_chat', 'duplicate_chat', 'delete_chat',
  'list_prompt_queue', 'add_prompt_to_queue', 'update_queued_prompt', 'remove_queued_prompt', 'send_message', 'list_agents', 'task_output', 'task_stop', 'list_tasks',
  'schedule_task', 'list_schedules', 'update_schedule', 'delete_schedule',
]

test('every tool is known to keep what it changes, or to change no files', () => {
  const known = new Set([...Object.keys(WRITES), ...Object.values(ELSEWHERE).flat(), ...NO_FILES])
  // The mouse and keyboard of other programs; what those programs save is theirs.
  const outside = (name: string) => name.startsWith('computer_use_') || name.startsWith('browser_')
  const names = [...new Set([...(TOOL_NAMES as string[]), ...ALL_TOOLS.map((tool) => tool.function.name)])]
  expect(names.filter((name) => !known.has(name) && !outside(name))).toEqual([])
})

test('the modules tools run in write only through checkpoints.mjs', () => {
  for (const file of ['agent-service.mjs', 'main.mjs']) {
    const source = readFileSync(path.join(import.meta.dir, '../electron', file), 'utf8')
    const imports = [...source.matchAll(/import \{([^}]*)\} from 'node:fs(?:\/promises)?'/g)].map((match) => match[1]).join()
    expect(imports).not.toMatch(/\b(writeFile|appendFile|rename|rm|rmdir|unlink|cp|copyFile|mkdir|truncate|createWriteStream|\w+Sync(?<!existsSync|readFileSync|realpathSync))\b/)
  }
})

for (const [name, { input, file }] of Object.entries(WRITES)) {
  test(`${name} can be undone`, async () => {
    rmSync(root, { recursive: true, force: true })
    put('edit.txt', 'one\ntwo\n')
    put('.sircode/artifacts/there.html', '<p>x</p>')
    put('pic.png', await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } }).png().toBuffer())
    const files = ['edit.txt', '.sircode/artifacts/there.html'].map((entry) => path.join(root, entry))
    const before = files.map((entry) => readFileSync(entry, 'utf8'))
    const chat = await newChat()
    const outcome = await runTool(env, name, input(), root, owner, { checkpoint: { chat, message: 'reply' } })
    expect(outcome.error).toBeUndefined()
    const list = await request<CheckpointList>(`/api/checkpoints/${chat}`)
    expect(list.body.messages).toMatchObject([{ messageId: 'reply', undone: false }])
    const shown = await request<CheckpointPlan>(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: { messageId: 'reply', dryRun: true } })
    expect(shown.body.items.map((item) => item.name)).toContain(file as string)
    const { body } = await request<CheckpointResult & { mark: ConversationMark }>(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: { messageId: 'reply' } })
    expect(body.left).toEqual([])
    expect(body.mark).toMatchObject({ kind: 'undo', text: expect.stringMatching(/^Undid the changes to /) })
    expect(files.map((entry) => readFileSync(entry, 'utf8'))).toEqual(before)
    if (typeof file === 'string' && !files.includes(path.join(root, file))) expect(existsSync(path.join(root, file))).toBe(false)
  })
}

test('a picture or sound the Worker saves can be undone', async () => {
  const chat = await newChat()
  const save = (checkpoint?: object) =>
    fetch(`${env.SIRCODE_FILES_URL}/binary`, {
      method: 'POST',
      headers: { 'x-sircode-key': TEST_KEY },
      body: JSON.stringify({ action: 'write', root, path: 'made/a.png', dataUrl: 'data:image/png;base64,AAAA', ...(checkpoint ? { checkpoint } : {}) }),
    })
  await save({ chat, message: 'reply' })
  expect(existsSync(path.join(root, 'made/a.png'))).toBe(true)
  await request(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: { messageId: 'reply' } })
  expect(existsSync(path.join(root, 'made'))).toBe(false)
})

test('a call that names no reply is not kept', async () => {
  const chat = await newChat()
  await runTool(env, 'run_command', { command: 'echo x > by-command.txt' }, root, owner)
  expect(existsSync(path.join(root, 'by-command.txt'))).toBe(true)
  await runTool(env, 'write_file', { path: 'plain.txt', content: 'x' }, root, owner)
  expect((await request<CheckpointList>(`/api/checkpoints/${chat}`)).body.messages).toEqual([])
})

test('the routes answer only for the person’s own chats, and wait for a running reply', async () => {
  expect((await request('/api/checkpoints/nobody')).status).toBe(404)
  expect((await request('/api/checkpoints/nobody/restore', { method: 'POST', json: { messageId: 'reply' } })).status).toBe(404)
  const chat = await newChat()
  expect((await request(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: {} })).status).toBe(400)
  expect((await request(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: { messageId: 'gone' } })).status).toBe(400)
  replies.begin(chat, 'r')
  expect((await request(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: { messageId: 'gone' } })).status).toBe(409)
  replies.end('r')
})

test('an undo pauses the goal before it looks, and only one that did something leaves it paused', async () => {
  const chat = await newChat()
  await setGoal(db, owner, chat, 'All tests pass')
  await db.prepare(`UPDATE goals SET reason = 'Two tests fail.' WHERE conversation_id = ?`).bind(chat).run()
  const undo = (json: object, on = env) => {
    const before = env
    env = on
    return request(`/api/checkpoints/${chat}/restore`, { method: 'POST', json }).finally(() => void (env = before))
  }
  const active = { status: 'active', reason: 'Two tests fail.' }
  expect((await undo({ messageId: 'gone' })).status).toBe(400)
  expect(await getGoal(db, owner, chat)).toMatchObject(active)
  expect((await undo({ messageId: 'gone' }, { ...env, SIRCODE_FILES_URL: 'http://127.0.0.1:9' })).status).toBe(503)
  expect(await getGoal(db, owner, chat)).toMatchObject(active)
  replies.begin(chat, `${chat}-r`)
  expect((await undo({ messageId: 'gone' })).status).toBe(409)
  replies.end(`${chat}-r`)
  expect(await getGoal(db, owner, chat)).toMatchObject(active)

  put('edit.txt', 'one\n')
  await runTool(env, 'delete_file', { path: 'edit.txt' }, root, owner, { checkpoint: { chat, message: 'reply' } })
  // A goal's reply that is just being prepared gives way.
  const entry = Object.assign(replies.begin(chat, `${chat}-g`), { opening: true, yields: true })
  const undoing = undo({ messageId: 'reply' })
  while (!entry.overtaken) await Bun.sleep(1)
  expect((await getGoal(db, owner, chat))!.status).toBe('paused')
  replies.end(`${chat}-g`)
  expect((await undoing).status).toBe(200)
  expect(existsSync(path.join(root, 'edit.txt'))).toBe(true)
  expect(await getGoal(db, owner, chat)).toMatchObject({ status: 'paused', reason: 'You undid file changes.' })
})

test('an undo waits for the chat’s helpers', async () => {
  const chat = await newChat()
  put('edit.txt', 'one\n')
  await runTool(env, 'delete_file', { path: 'edit.txt' }, root, owner, { checkpoint: { chat, message: 'reply' } })
  await db
    .prepare(`INSERT INTO subagents (id, owner_sub, conversation_id, title, task, model, status, created_at, updated_at) VALUES (?, ?, ?, 'h', 't', 'm', 'running', ?, ?)`)
    .bind(`${chat}-h`, owner, chat, Date.now(), Date.now())
    .run()
  const undo = (dryRun: boolean) => request<{ message?: string }>(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: { messageId: 'reply', dryRun } })
  expect((await undo(true)).status).toBe(200)
  const refused = await undo(false)
  expect(refused.status).toBe(409)
  expect(refused.body.message).toContain('helper')
  expect(existsSync(path.join(root, 'edit.txt'))).toBe(false)
  await db.prepare(`UPDATE subagents SET status = 'idle' WHERE id = ?`).bind(`${chat}-h`).run()
  expect((await undo(false)).status).toBe(200)
  expect(existsSync(path.join(root, 'edit.txt'))).toBe(true)
})

test('an undo knows the folder the chat works in now', async () => {
  const chat = await newChat()
  put('edit.txt', 'one\n')
  await runTool(env, 'delete_file', { path: 'edit.txt' }, root, owner, { checkpoint: { chat, message: 'reply' } })
  const plan = async () => (await request<CheckpointPlan>(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: { messageId: 'reply', dryRun: true } })).body
  // No folder: the whole computer.
  expect((await plan()).items).toMatchObject([{ name: 'edit.txt', status: 'ok' }])
  const other = path.join(dir, 'other')
  mkdirSync(other, { recursive: true })
  await db.prepare(`UPDATE conversations SET workdir = ? WHERE id = ?`).bind(other, chat).run()
  expect(await plan()).toMatchObject({ former: { path: root, gone: false }, items: [{ outside: true, status: 'conflict', reason: 'outside' }] })
  await request(`/api/checkpoints/${chat}/restore`, { method: 'POST', json: { messageId: 'reply' } })
  expect(existsSync(path.join(root, 'edit.txt'))).toBe(false)
  // Without its own folder a chat works in its project's.
  await db.prepare(`INSERT INTO projects (id, owner_sub, name, path, created_at, updated_at) VALUES (?, ?, 'p', ?, 1, 1)`).bind(`${chat}-p`, owner, root).run()
  await db.prepare(`UPDATE conversations SET workdir = NULL, project_id = ? WHERE id = ?`).bind(`${chat}-p`, chat).run()
  const back = await plan()
  expect(back.former).toBeUndefined()
  expect(back.items).toMatchObject([{ name: 'edit.txt', status: 'ok' }])
})

test('a deleted chat leaves no earlier files behind', async () => {
  const chat = await newChat()
  put('edit.txt', 'one\n')
  await runTool(env, 'delete_file', { path: 'edit.txt' }, root, owner, { checkpoint: { chat, message: 'reply' } })
  const folder = path.join(dir, 'home/.sircode/checkpoints', chat)
  expect(existsSync(folder)).toBe(true)
  expect((await request(`/api/conversations/${chat}`, { method: 'DELETE' })).status).toBe(200)
  expect(existsSync(folder)).toBe(false)
})

test('a helper works for the reply that started it, also after that reply ended', async () => {
  const chat = await newChat()
  const add = (message: string, created: number) =>
    db.prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES (?, ?, ?, 'assistant', 'x', ?)`).bind(message, owner, chat, created).run()
  await add(`${chat}-1`, 1)
  replies.begin(chat, `${chat}-2`)
  expect(await helperCheckpoint(db, owner, { id: 'h1', conversation_id: chat })).toEqual({ chat, message: `${chat}-2` })
  replies.end(`${chat}-2`)
  replies.begin(chat, `${chat}-3`)
  // A helper of a helper stays with it, whatever the chat does meanwhile.
  expect(await helperCheckpoint(db, owner, { id: 'h2', conversation_id: chat, parent_id: 'h1' })).toEqual({ chat, message: `${chat}-2` })
  replies.end(`${chat}-3`)
  expect(await helperCheckpoint(db, owner, { id: 'h3', conversation_id: chat })).toEqual({ chat, message: `${chat}-1` })
})

test('the model is told about an undo with the next message', async () => {
  const chat = await newChat()
  await db.prepare(`INSERT INTO conversation_marks (id, owner_sub, conversation_id, kind, text, created_at) VALUES ('k1', ?, ?, 'undo', 'Undid the changes to a.txt', 5)`).bind(owner, chat).run()
  const message = (name: string, role: 'user' | 'assistant', createdAt: number) => ({ id: name, role, content: name, createdAt }) as Message
  const asked = [message('u1', 'user', 1), message('a1', 'assistant', 2)]
  // Answered again after the undo: the question itself carries it.
  expect([...(await undoNotes(db, owner, chat, asked)).keys()]).toEqual(['u1'])
  const notes = await undoNotes(db, owner, chat, [...asked, message('u2', 'user', 8), message('u3', 'user', 9)])
  expect([...notes.keys()]).toEqual(['u2'])
  expect(notes.get('u2')).toContain('Undid the changes to a.txt')
})
