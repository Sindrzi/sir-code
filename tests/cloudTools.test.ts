import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import mammoth from 'mammoth'

// @ts-expect-error plain ESM module of the desktop app
import { startAgentService } from '../electron/agent-service.mjs'
import { adviceHere, availableTools } from '../src/worker/available'
import { catalogPrompt, openToolsResult, searchToolsResult } from '../src/worker/catalogPrompt'
import { cloudService, type Search } from '../src/worker/cloud/tools'
import { FileLimit, type FileEntry, type Files } from '../src/worker/cloud/files'
import { CLOUD_TOOLS } from '../src/worker/chatTools'
import type { Env } from '../src/worker/env'
import { buildChatPrompt, buildSubagentPrompt } from '../src/worker/prompt'
import { callService } from '../src/worker/service'
import { loadSkills } from '../src/worker/skills'
import { categoryOf, CATEGORIES } from '../src/worker/toolCatalog'
import { activeTools } from '../src/worker/toolState'
import { ALL_TOOLS, runTool } from '../src/worker/tools'
import { TEST_KEY } from './localKeyFixture'

const CHAT = '11111111-1111-4111-8111-111111111111'
const IN_PROJECT = '22222222-2222-4222-8222-222222222222'
const ABSENT = 'This tool needs a computer. It is not available in the cloud yet.'

/** The same rules as filesIn (tests/cloudFiles.test.ts), in memory. */
function memoryFiles(): Files {
  const all = new Map<string, FileEntry & { data: Uint8Array }>()
  const key = (root: string, at: string) => `${root}\0${at}`
  const below = (root: string, at: string) => [...all].filter(([name]) => name.startsWith(at ? `${key(root, at)}/` : `${root}\0`)).sort(([a], [b]) => (a < b ? -1 : 1))
  return {
    read: (root, at) => (all.get(key(root, at))?.folder ? null : (all.get(key(root, at))?.data ?? null)),
    write(root, at, data) {
      if (data.length > 1_000_000) throw new FileLimit('That file is too large.')
      all.set(key(root, at), { path: at, bytes: data.length, changedAt: 1, data })
    },
    remove(root, at) {
      for (const [name] of below(root, at)) all.delete(name)
      return all.delete(key(root, at))
    },
    move(root, from, to) {
      for (const [name, entry] of [...below(root, from), ...(all.has(key(root, from)) ? [[key(root, from), all.get(key(root, from))!] as const] : [])]) {
        all.delete(name)
        const next = to + entry.path.slice(from.length)
        all.set(key(root, next), { ...entry, path: next })
      }
    },
    makeFolder: (root, at) => void (at && !all.has(key(root, at)) && all.set(key(root, at), { path: at, bytes: 0, changedAt: 1, folder: true, data: new Uint8Array() })),
    find: (root, at) => (!at ? { path: '', bytes: 0, changedAt: 0, folder: true } : (all.get(key(root, at)) ?? (below(root, at).length ? { path: at, bytes: 0, changedAt: 1, folder: true } : null))),
    list: (root, folder = '') => below(root, folder).map(([, entry]) => entry),
    used: () => 0,
    copyRoot(from, to) {
      for (const [, entry] of below(from, '')) all.set(key(to, entry.path), entry)
    },
    removeRoot(root) {
      for (const [name] of below(root, '')) all.delete(name)
    },
  }
}

const SEED: Record<string, string> = {
  'README.md': '# Title\n\nSome words here.\n## Part\nmore\n',
  'src/app.ts': 'export function start() {\n  return 1\n}\n\nexport const stop = () => 2\n',
  'src/deep/b.ts': 'const b = 1\n',
  'data.json': '{"a":{"b":[1,2,{"id":7}]},"name":"x"}',
  'node_modules/x/index.js': 'hidden',
  'zażółć plik.txt': 'start\nśrodek\nkoniec\n',
}

let web: ReturnType<typeof Bun.serve>
let desktop: { port: number; close(): Promise<void> }
let home: string
let folder: string
let files: Files
let cloud: Env
const computer = () => ({ SIRCODE_FILES_URL: `http://127.0.0.1:${desktop.port}`, SIRCODE_LOCAL_KEY: TEST_KEY }) as unknown as Env

beforeAll(async () => {
  web = Bun.serve({
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === '/page'
        ? new Response('<title>A page</title><p>Hello there</p>', { headers: { 'content-type': 'text/html' } })
        : Response.json({ method: request.method, got: request.headers.get('x-one') }, { headers: { date: 'Mon, 01 Jan 2024 00:00:00 GMT' } }),
  })
  folder = mkdtempSync(path.join(tmpdir(), 'cloud-tools-'))
  home = mkdtempSync(path.join(tmpdir(), 'cloud-tools-home-'))
  desktop = await startAgentService({ key: TEST_KEY, root: folder, port: 0, home })
  files = memoryFiles()
  for (const [name, text] of Object.entries(SEED)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    writeFileSync(path.join(folder, name), text)
    files.write(`chat/${CHAT}`, name, new TextEncoder().encode(text))
  }
  cloud = {
    SERVICE: cloudService({
      files,
      outbound: (url, init) => fetch(url, init),
      search: null,
      projectOf: async (chat) => (chat === IN_PROJECT ? 'p1' : null),
      fileUrl: (root, at) => `/files/${root}/${at}`,
    }),
    TOOLS: CLOUD_TOOLS,
    CLOUD: { refuse: () => null },
  } as unknown as Env
})
afterAll(async () => {
  web.stop(true)
  await desktop.close()
  for (const made of [folder, home]) rmSync(made, { recursive: true, force: true })
})

const inCloud = (name: string, input: unknown, chat = CHAT) => runTool(cloud, name, input, undefined, 'dev-user', { chat, fullAccess: true })

test('the tools of the cloud are these', () => {
  expect([...CLOUD_TOOLS].sort()).toEqual([
    'add_prompt_to_queue', 'append_note', 'artifact_create', 'artifact_delete', 'artifact_list', 'artifact_read', 'artifact_update', 'ask_questions', 'chat_usage', 'code_outline', 'create_chats', 'create_dir', 'decide', 'delete_chat', 'delete_fact', 'delete_file', 'delete_note', 'delete_subagent', 'diff_files', 'download_file',
    'duplicate_chat', 'edit_file', 'edit_lines', 'edit_many', 'fetch_url', 'file_info', 'find_files', 'generate_image', 'grep', 'http_request', 'image_ocr', 'json_query', 'list_agents', 'list_chats', 'list_files', 'list_models', 'list_notes', 'list_projects',
    'list_prompt_queue', 'list_skills', 'list_subagents', 'list_tasks', 'move_file', 'open_chat', 'present_plan', 'read_chat', 'read_file', 'read_history', 'read_many', 'read_note', 'read_skill', 'remove_queued_prompt', 'resume_subagent', 'run_python',
    'save_fact', 'save_note', 'search_chats', 'send_message', 'send_subagent_message', 'spawn_history_researcher', 'spawn_subagent', 'speak', 'start_chat', 'stop_subagent', 'task_output', 'task_stop', 'todo_write', 'transcribe_audio',
    'update_chat', 'update_queued_prompt', 'wait_subagent', 'web_search', 'write_file',
  ])
})

const artifacts = ['artifact_create', 'artifact_update', 'artifact_read', 'artifact_list', 'artifact_delete']

test('each tool answers as on the computer', async () => {
  const at = `http://127.0.0.1:${web.port}`
  const calls: [string, unknown][] = [
    ['list_files', {}],
    ['list_files', { depth: 3 }],
    ['list_files', { path: 'src', pattern: '*.ts', depth: 2 }],
    ['list_files', { path: 'nowhere' }],
    ['find_files', { pattern: '**/*.ts' }],
    ['read_file', { path: 'src/app.ts' }],
    ['read_file', { path: './zażółć plik.txt', start_line: 2, lines: 1, numbered: true }],
    ['read_file', { path: 'src' }],
    ['read_file', { path: 'none.txt' }],
    ['read_many', { paths: ['README.md', 'src/app.ts:1-2', 'none.txt'] }],
    ['grep', { query: 'const', context: 1 }],
    ['grep', { query: 'nothing at all' }],
    ['code_outline', { path: 'src/app.ts' }],
    ['json_query', { path: 'data.json' }],
    ['json_query', { path: 'data.json', query: 'a.b.2.id' }],
    ['write_file', { path: 'new/one.txt', content: 'a\nb\n' }],
    ['write_file', { path: 'new/one.txt', content: 'a\nc\n' }],
    ['edit_file', { path: 'new/one.txt', old_string: 'c', new_string: 'd$&' }],
    ['edit_file', { path: 'new/one.txt', old_string: 'zzz', new_string: 'd' }],
    ['edit_lines', { path: 'new/one.txt', op: 'replace', start_line: 1, end_line: 1, content: 'first' }],
    ['edit_many', { edits: [{ path: 'new/one.txt', old_string: 'first', new_string: '1st' }, { path: 'src/deep/b.ts', old_string: '= 1', new_string: '= 2' }] }],
    ['edit_many', { edits: [{ path: 'new/one.txt', old_string: '1st', new_string: 'x' }, { path: 'src/deep/b.ts', old_string: 'absent', new_string: 'y' }] }],
    ['diff_files', { a: 'README.md', b: 'new/one.txt' }],
    ['create_dir', { path: 'empty/er' }],
    ['create_dir', { path: 'empty/er' }],
    ['create_dir', { path: 'README.md' }],
    ['move_file', { from: 'new/one.txt', to: 'README.md' }],
    ['move_file', { from: 'new', to: 'new/in' }],
    ['move_file', { from: 'new', to: 'moved' }],
    ['move_file', { from: 'gone', to: 'x' }],
    ['delete_file', { path: 'moved' }],
    ['delete_file', { path: 'moved', recursive: true }],
    ['delete_file', { path: 'empty/er' }],
    ['delete_file', { path: 'data.json' }],
    ['delete_file', { path: 'data.json' }],
    ['list_files', { depth: 5 }],
    ['fetch_url', { url: `${at}/page` }],
    ['fetch_url', { url: 'ftp://example.com/' }],
    ['http_request', { url: `${at}/echo`, method: 'POST', headers: { 'x-one': '1' }, json: { a: 1 } }],
    ['download_file', { url: `${at}/page`, path: 'page.html' }],
    ['download_file', { url: `${at}/page`, path: 'page.html' }],
    ['read_file', { path: 'page.html' }],
  ]
  // The folder has a name there and none here.
  const plain = ({ output, error }: { output?: string; error?: string }) => ({ output: output?.replace(/^Workspace folder: .*$/m, 'Workspace folder'), error })
  for (const [name, input] of calls) {
    const [here, there] = [await inCloud(name, input), await runTool(computer(), name, input, undefined, 'dev-user', { chat: CHAT, fullAccess: true })]
    expect([name, input, plain(here)]).toEqual([name, input, plain(there)])
  }
  const info = (await inCloud('file_info', { path: 'src/app.ts' })).output!
  const same = (await runTool(computer(), 'file_info', { path: 'src/app.ts' }, undefined, 'dev-user', { chat: CHAT, fullAccess: true })).output!
  const lasting = (text: string) => text.split('\n').filter((line) => !/^(Modified|Created|Permissions)/.test(line))
  expect(lasting(info)).toEqual(lasting(same))
  const covered = new Set([...calls.map(([name]) => name), 'file_info', 'web_search', ...artifacts])
  const service = ['list_files', 'find_files', 'read_file', 'read_many', 'write_file', 'edit_file', 'edit_many', 'edit_lines', 'grep', 'file_info', 'create_dir', 'move_file', 'delete_file', 'diff_files', 'json_query', 'code_outline', 'fetch_url', 'http_request', 'download_file', 'web_search', ...artifacts]
  expect(service.filter((name) => !covered.has(name))).toEqual([])
})

test('artifacts are made of the same as on the computer', async () => {
  const beside = mkdtempSync(path.join(tmpdir(), 'cloud-artifacts-'))
  const other = await startAgentService({ key: TEST_KEY, root: beside, port: 0, home, host: { preview: async () => false } })
  const there = (name: string, input: unknown) => runTool({ SIRCODE_FILES_URL: `http://127.0.0.1:${other.port}`, SIRCODE_LOCAL_KEY: TEST_KEY } as unknown as Env, name, input, undefined, 'dev-user', { chat: CHAT, fullAccess: true })
  const calls: [string, unknown][] = [
    ['artifact_list', {}],
    ['artifact_create', { title: 'Żółty raport', html: '<p>Hi</p>', description: 'A <b>' }],
    ['artifact_create', { title: 'Żółty raport', html: '<p>Hi</p>' }],
    ['artifact_create', { title: 'Empty' }],
    ['artifact_create', { title: 'Deck', kind: 'slides', slides: [{ title: 'One', body: 'a' }] }],
    ['artifact_read', { path: '.sircode/artifacts/deck/index.html' }],
    ['artifact_create', { title: 'Paper', kind: 'document', text: '# A\n- b\nc' }],
    ['artifact_create', { title: 'Site', entry: 'main.html', files: [{ path: 'main.html', content: '<p>1' }, { path: 'css/a.css', content: 'p{}' }] }],
    ['artifact_create', { title: 'Site', files: [{ path: 'main.html', content: '<p>1' }, { path: '../../x', content: 'p{}' }] }],
    ['artifact_create', { title: 'Site', files: [{ path: 'main.html', content: '<p>1' }] }],
    ['artifact_read', { path: 'otty-raport.html' }],
    ['artifact_read', { path: 'zo-ty-raport.html' }],
    ['artifact_update', { path: 'zo-ty-raport.html', html: '<p>New</p>', title: 'T' }],
    ['artifact_read', { path: 'zo-ty-raport.html' }],
    ['artifact_read', { path: 'site/main.html' }],
    ['artifact_read', { path: '.sircode/artifacts/site/main.html' }],
    ['artifact_delete', { path: 'site' }],
    ['artifact_delete', { path: 'site' }],
  ]
  for (const [name, input] of calls) expect([name, input, await inCloud(name, input)]).toEqual([name, input, await there(name, input)])
  // Each has its own words for a path that leads out.
  for (const wanted of ['../README.md', 'src/app.ts']) for (const run of [inCloud, there]) expect((await run('artifact_read', { path: wanted })).error).toBeTruthy()
  const rows = (text?: string) => text!.split('\n').map((line) => line.replace(/ — [\d-]+ [\d:]+$/, '')).sort()
  expect(rows((await inCloud('artifact_list', {})).output)).toEqual(rows((await there('artifact_list', {})).output))
  const word = files.read(`chat/${CHAT}`, '.sircode/artifacts/paper/document.docx')!
  expect((await mammoth.extractRawText({ buffer: Buffer.from(word) })).value).toBe('Paper\n\nA\n\nb\n\nc\n\n')
  await other.close()
  rmSync(beside, { recursive: true, force: true })
})

test('a path leads only to the files of the account', async () => {
  for (const wanted of ['../x', '/etc/passwd', 'C:/x', './C:/x', 'a/../../x', '~/x', '']) expect([wanted, (await inCloud('read_file', { path: wanted })).error]).toEqual([wanted, expect.any(String)])
  expect((await inCloud('write_file', { path: 'README.md/x', content: 'a' })).error).toContain('is a file')
})

test('the chats of a project share its files, and each keeps its own folder', async () => {
  await inCloud('write_file', { path: 'plan.md', content: 'ours' }, IN_PROJECT)
  expect((await inCloud('read_file', { path: 'plan.md' })).error).toBeTruthy()
  expect(files.read('project/p1', 'plan.md')).toBeTruthy()
  const upload = await callService(cloud, `/mentions/upload?name=${encodeURIComponent('a/b: photo.png')}&chat=${IN_PROJECT}`, { body: 'xyz' })
  const kept = (await upload.json()) as { path: string; bytes: number; mediaType: string }
  expect(kept).toMatchObject({ path: `chats/${IN_PROJECT}/attachments/b_ photo.png`, bytes: 3, mediaType: 'image/png' })
  expect((await inCloud('file_info', { path: kept.path }, IN_PROJECT)).output).toContain(`Path: ${kept.path}`)
  expect((await inCloud('move_file', { from: kept.path, to: 'img/photo.png' }, IN_PROJECT)).output).toBe(`Moved ${kept.path} → img/photo.png.`)
  expect(files.read('project/p1', 'img/photo.png')?.length).toBe(3)
  const again = (await (await callService(cloud, `/mentions/upload?name=x.txt&chat=${IN_PROJECT}`, { body: '1' })).json()) as { path: string }
  const second = (await (await callService(cloud, `/mentions/upload?name=x.txt&chat=${IN_PROJECT}`, { body: '2' })).json()) as { path: string }
  expect(second.path).toBe(again.path.replace('x.txt', 'x-2.txt'))
  await callService(cloud, '/chats/forget', { json: { chats: [IN_PROJECT] } })
  expect(files.list(`chat/${IN_PROJECT}`)).toEqual([])
  expect(files.read('project/p1', 'plan.md')).toBeTruthy()
})

test('mentions find and read files, never keys', async () => {
  await inCloud('write_file', { path: '.env', content: 'KEY=1' })
  await inCloud('write_file', { path: 'odd.txt', content: '-----BEGIN PRIVATE KEY-----\nabc' })
  const ask = async (input: object) => (await callService(cloud, '/mentions', { json: { chat: CHAT, ...input } })).json() as Promise<any>
  expect((await ask({ action: 'search', q: 'app' })).files[0]).toEqual({ path: 'src/app.ts', dir: false })
  expect((await ask({ action: 'search', q: 'env' })).files).toEqual([])
  expect(await ask({ action: 'read', kind: 'file', path: 'src/app.ts', content: true })).toMatchObject({ type: 'text', path: 'src/app.ts', content: expect.stringContaining('start'), truncated: false })
  expect(await ask({ action: 'read', kind: 'file', path: 'src' })).toMatchObject({ type: 'folder', listing: ['deep/', 'app.ts'] })
  expect((await ask({ action: 'read', kind: 'file', path: '.env', content: true })).error).toContain('keys')
  expect((await ask({ action: 'read', kind: 'file', path: 'odd.txt', content: true })).error).toContain('keys')
})

test('web search is there only with the owner\'s key, and has a daily end', async () => {
  expect((await inCloud('web_search', { query: 'x' })).error).toContain('not set up')
  const asked: string[] = []
  const withKey = (take: Search['take'], answer: () => Response) =>
    runTool({ ...cloud, SERVICE: cloudService({ files, projectOf: async () => null, fileUrl: () => '', search: { provider: 'brave', key: 'secret-key', take }, outbound: async (url) => (asked.push(String(url)), answer()) }) } as Env, 'web_search', { query: 'x', site: 'example.com' }, undefined, 'dev-user', { chat: CHAT })
  expect((await withKey(() => false, () => new Response())).error).toContain('used up')
  expect(asked).toEqual([])
  const found = await withKey(() => true, () => Response.json({ web: { results: [{ title: 'Found', url: 'https://example.com/a', description: 'Words' }] } }))
  expect(found.output).toContain('https://example.com/a')
  expect(asked[0]).toContain('site%3Aexample.com')
  expect((await withKey(() => true, () => new Response('bad secret-key', { status: 401 }))).error).not.toContain('secret-key')
})

test('the rest of the service says it is not there', async () => {
  for (const at of ['/checkpoints/list', '/terminals', '/mcp', '/notify', '/keys/put', '/own-tools/list']) {
    const response = await callService(cloud, at, { json: {} })
    expect([at, response.status, await response.json()]).toEqual([at, 404, { error: 'Not available in the cloud yet.' }])
  }
})

test('no tool that is not there is ever named to the model', async () => {
  const missing = ALL_TOOLS.map((tool) => tool.function.name).filter((name) => !CLOUD_TOOLS.has(name))
  const named = (text: string) => missing.filter((name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text))
  for (const name of missing) expect([name, (await inCloud(name, {})).error]).toEqual([name, ABSENT])
  const db = { prepare: () => ({ bind: () => ({ first: async () => null }) }) } as unknown as D1Database
  const { skills } = await loadSkills(cloud, db, 'dev-user', null)
  const order = CATEGORIES.filter((category) => !category.parent).map(({ id }) => id)
  const catalog = catalogPrompt(order, { env: cloud })
  expect(catalog).not.toMatch(/terminal|browser|chrome|computer|schedules/)
  const shared = { env: cloud, catalog, skills, instructions: '', project: null, chat: CHAT, workdir: null }
  const chat = buildChatPrompt({ ...shared, context: null, network: null, acceptLanguage: '', facts: [], notes: [], maxSubagentDepth: 2, maxActiveSubagents: 3 })
  const helper = buildSubagentPrompt({ ...shared, task: 'x', depth: 1, maxDepth: 2 })
  for (const text of [chat, helper]) {
    expect(text.split("\n").filter((line) => named(line).length)).toEqual([])
    expect(text).toContain("runs in Sir Code's cloud")
    expect(text).toContain('edit_file replaces exact strings')
  }
  const everything = { open: order, tools: [...missing], order, skills: [] }
  const sent = activeTools(everything, order, availableTools(cloud), [])
  expect(sent.map((tool) => tool.function.name).filter((name) => !CLOUD_TOOLS.has(name))).toEqual([])
  // The one way to run anything is offered from the start, and only here.
  expect(activeTools({ open: [], tools: [], order, skills: [] }, order, availableTools(cloud), []).map((tool) => tool.function.name)).toContain('run_python')
  expect(ALL_TOOLS.map((tool) => tool.function.name)).not.toContain('run_python')
  expect(sent.map((tool) => [tool.function.name, named(tool.function.description)]).filter(([, found]) => found!.length)).toEqual([])
  for (const query of ['run a command in the terminal', 'take a screenshot', 'click in the browser', 'schedule a task', 'secret key']) {
    const found = searchToolsResult({ query, limit: 20, for: 'tools' }, order, { env: cloud })
    expect([query, found.tools.filter((name) => !CLOUD_TOOLS.has(name)), named(found.output)]).toEqual([query, [], []])
  }
  const opened = openToolsResult(order, { unavailable: () => null, env: cloud })
  expect(opened.open).not.toContain('terminal')
  expect(opened.output).toContain(`## terminal\nNot available right now: ${ABSENT}`)
  expect(named(opened.output!)).toEqual([])
  // The computer is told everything, as before.
  expect(adviceHere('Use run_command.', {})).toBe('Use run_command.')
  expect(availableTools({})).toBe(ALL_TOOLS)
  expect(categoryOf('http_request')).toBe('system')
})
