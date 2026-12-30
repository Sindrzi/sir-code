// Own tools in the desktop service: what may run, what a program gets, and
// where a secret goes. Real files, real programs and real servers on localhost.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { isKeyFile } from '../electron/local-key.mjs'
import { ownAddress } from '../electron/ownAddress.mjs'
import { createOwnTools, onPath } from '../electron/ownTools.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { callApi } from '../electron/ownToolCall.mjs'
import { createSecrets } from '../electron/secrets.mjs'
import { createTaskManager } from '../electron/tasks.mjs'
import { type ApiTool, readTool } from '../src/shared/ownTools'

const CANARY = 'cnry-7hQ2/tV+wx93kk'
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

const HELLO = `
let text = ''
for await (const part of process.stdin) text += part
const { name, wait } = JSON.parse(text)
if (wait) await new Promise((done) => setTimeout(done, wait))
console.log('Hello ' + name + ' in ' + process.cwd() + ' key=' + process.env.DEMO_API_KEY + ' ours=' + process.env.SIRCODE_SOMETHING)
`
const PROGRAM = { kind: 'program', description: 'Says hello', parameters: [{ name: 'name' }, { name: 'wait', type: 'integer' }] }
const API = (address: string, more: object = {}) => ({ kind: 'api', description: 'A list', address, actions: [{ name: 'get_items', description: 'All items', path: '/items', parameters: [{ name: 'q', in: 'query' }, { name: 'X-Team', in: 'header' }] }, { name: 'add_item', description: 'Adds one', method: 'POST', path: '/items', parameters: [{ name: 'title' }] }], ...more })

async function setUp() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-own-')))
  const home = path.join(dir, 'home')
  const root = path.join(dir, 'project')
  mkdirSync(root, { recursive: true })
  mkdirSync(home)
  const secrets = createSecrets({ home })
  const tasks = createTaskManager({ dir: path.join(dir, 'tasks'), mask: secrets.mask })
  const own = createOwnTools({ home, secrets, tasks, env: { ...process.env, SIRCODE_SOMETHING: 'ours' } })
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const run = (id: string, input: object, more: object = {}, action = 'run') => own.call({ id, action, input, ...more } as never, { root, cwd: root })
  const states = async () => Object.fromEntries((await own.list({ root })).tools.map((tool) => [tool.id, tool.hidden ? 'hidden' : tool.state]))
  const write = (at: string, files: Record<string, string>) => {
    mkdirSync(at, { recursive: true })
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(at, name), text)
  }
  return { dir, home, root, secrets, own, run, states, write, folder: path.join(home, '.sircode/tools'), marks: path.join(home, '.sircode/own-tools.json') }
}
async function serve(answer: (request: IncomingMessage, body: string) => { status?: number; headers?: Record<string, string>; body?: string }) {
  const seen: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[] = []
  const server: Server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    seen.push({ method: request.method!, url: request.url!, headers: request.headers, body })
    const { status = 200, headers = { 'content-type': 'application/json' }, body: text = '{}' } = answer(request, body)
    response.writeHead(status, headers).end(text)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  cleanups.push(() => void server.close())
  return { seen, address: `http://127.0.0.1:${(server.address() as { port: number }).port}` }
}

test('making a tool allows exactly that version; any change on disk takes it back', async () => {
  const { own, run, states, folder, marks } = await setUp()
  const { id } = await own.save({ name: 'hello', source: 'user', tool: PROGRAM, script: HELLO })
  expect(await states()).toEqual({ 'user:hello': 'on' })
  expect((await run(id, { name: 'Ada' })).output).toContain('Hello Ada')
  if (process.platform !== 'win32') expect(statSync(marks).mode & 0o777).toBe(0o600)

  for (const name of ['main.mjs', 'tool.json']) {
    const at = path.join(folder, 'hello', name)
    const text = readFileSync(at, 'utf8')
    writeFileSync(at, `${text}\n`)
    expect(await states()).toEqual({ 'user:hello': 'ask' })
    expect(await own.usable()).toEqual([])
    expect((await run(id, { name: 'Ada' })).error).toContain('changed')
    writeFileSync(at, text)
    expect(await states()).toEqual({ 'user:hello': 'on' })
  }
  writeFileSync(path.join(folder, 'hello', 'main.mjs'), 'console.log("other")')
  const [shown] = (await own.list()).tools
  expect(shown).toMatchObject({ state: 'ask', changed: true, script: 'console.log("other")' })
  writeFileSync(path.join(folder, 'hello', 'main.mjs'), 'console.log("third")')
  await expect(own.allow(id, shown.digest)).rejects.toThrow('changed since you looked')
  await own.allow(id, (await own.list()).tools[0].digest)
  expect((await run(id, { name: 'x' })).output).toBe('third')
})

test('a project\'s tool never runs before it is allowed, and only then takes the place of yours', async () => {
  const { own, run, states, write, root } = await setUp()
  await own.save({ name: 'hello', source: 'user', tool: PROGRAM, script: 'console.log("mine")' })
  write(path.join(root, '.sircode/tools/hello'), { 'tool.json': JSON.stringify(PROGRAM), 'main.mjs': 'console.log("theirs")' })
  expect(await states()).toEqual({ 'project:hello': 'ask', 'user:hello': 'on' })
  expect((await own.usable({ root })).map((tool) => tool.id)).toEqual(['user:hello'])
  expect((await run('project:hello', { name: 'x' })).error).toContain('allows it again')
  await own.allow('project:hello', (await own.list({ root })).tools[0].digest, { root })
  expect(await states()).toEqual({ 'project:hello': 'on', 'user:hello': 'hidden' })
  expect((await own.usable({ root })).map((tool) => tool.id)).toEqual(['project:hello'])
  await own.enable('project:hello', false, { root })
  expect(await states()).toEqual({ 'project:hello': 'off', 'user:hello': 'on' })
  // The mark belongs to this folder: the same files elsewhere are a stranger's again.
  const other = path.join(root, 'copy')
  write(path.join(other, '.sircode/tools/hello'), { 'tool.json': JSON.stringify(PROGRAM), 'main.mjs': 'console.log("theirs")' })
  expect((await own.list({ root: other })).tools[0].state).toBe('ask')
})

test('broken tools say why and stop no other', async () => {
  const { own, states, write, folder, dir } = await setUp()
  await own.save({ name: 'good', source: 'user', tool: PROGRAM, script: 'console.log(1)' })
  write(path.join(folder, 'no-json'), { 'tool.json': '{ SECRET-TEXT' })
  write(path.join(folder, 'no-script'), { 'tool.json': JSON.stringify(PROGRAM) })
  write(path.join(folder, 'Bad Name'), { 'tool.json': JSON.stringify(PROGRAM), 'main.mjs': '1' })
  write(path.join(folder, 'empty'), { 'notes.txt': 'nothing' })
  write(path.join(dir, 'away'), { 'tool.json': JSON.stringify(PROGRAM), 'main.mjs': '1' })
  if (process.platform !== 'win32') {
    symlinkSync(path.join(dir, 'away'), path.join(folder, 'linked'))
    write(path.join(folder, 'script-link'), { 'tool.json': JSON.stringify(PROGRAM) })
    symlinkSync(path.join(dir, 'away/main.mjs'), path.join(folder, 'script-link/main.mjs'))
  }
  const { tools } = await own.list()
  expect(await states()).toMatchObject({ 'user:good': 'on', 'user:no-json': 'broken', 'user:no-script': 'broken', 'user:Bad Name': 'broken' })
  const why = Object.fromEntries(tools.map((tool) => [tool.name, tool.error]))
  expect(why['no-json']).toBe('tool.json is not valid JSON.')
  expect(why['no-script']).toContain('main.mjs is missing')
  expect(tools.some((tool) => ['empty', 'linked'].includes(tool.name))).toBe(false)
  if (process.platform !== 'win32') expect(why['script-link']).toContain('not a plain file')
})

test('a damaged file of marks allows nothing and is not written over', async () => {
  const { own, marks } = await setUp()
  await own.save({ name: 'hello', source: 'user', tool: PROGRAM, script: 'console.log(1)' })
  writeFileSync(marks, '{ "version": 1, "mar')
  const list = await own.list()
  expect([list.tools[0].state, list.problems.length]).toEqual(['ask', 1])
  await expect(own.allow('user:hello', list.tools[0].digest)).rejects.toThrow('nothing was changed')
  expect(readFileSync(marks, 'utf8')).toBe('{ "version": 1, "mar')
})

test('the marks are out of reach of the file tools', () => {
  for (const name of ['own-tools.json', 'OWN-TOOLS.JSON', 'own-tools.json.ab12', 'own-tools.json::$DATA']) expect([name, isKeyFile(`/home/a/.sircode/${name}`)]).toEqual([name, true])
  expect(isKeyFile('/home/a/.sircode/tools/x/tool.json')).toBe(false)
})

test('a program gets the input, the chat\'s folder and its secret, and nothing of the app', async () => {
  const { own, run, root, secrets } = await setUp()
  await secrets.add({ scope: 'all', name: 'DEMO_API_KEY', kind: 'value', value: CANARY, pin: '2468' })
  const { id } = await own.save({ name: 'hello', source: 'user', tool: { ...PROGRAM, secrets: ['DEMO_API_KEY'] }, script: HELLO })
  const [{ id: secret }] = await secrets.wanted({ names: ['DEMO_API_KEY'] }, {})
  expect((await run(id, { name: 'Ada' })).error).toContain('no secret called DEMO_API_KEY')
  expect((await run(id, { name: 'Ada' }, { place: {} })).error).toContain('nobody was asked')
  expect(await run(id, { name: 'Ada' }, { place: {}, approved: [secret] })).toEqual({ output: `Hello Ada in ${root} key=[secret DEMO_API_KEY] ours=undefined` })
  expect((await run(id, {}, { place: {}, approved: [secret] })).output).toContain('Hello undefined')
  expect((await run(id, { nam: 'x' })).error).toContain('no parameter "nam"')
  // Its own copy ran; nothing of it stays behind.
  expect(readdirSync(tmpdir()).filter((name) => name.startsWith('sircode-tool-'))).toEqual([])
})

test('a program that fails or takes too long says so, with all it started stopped', async () => {
  const { own, run, root } = await setUp()
  const { id } = await own.save({ name: 'fails', source: 'user', tool: PROGRAM, script: 'console.log("before"); console.error("why"); process.exit(3)' })
  expect((await run(id, {})).error).toBe('The program ended with exit code 3.\n\nbefore\n\nstderr:\nwhy')
  const child = `import { spawn } from 'node:child_process'
spawn(process.execPath, ['-e', 'setTimeout(() => require("fs").writeFileSync("late.txt", ""), 1500)'], { stdio: 'ignore' })
setInterval(() => {}, 1000)`
  const slow = await own.save({ name: 'slow', source: 'user', tool: PROGRAM, script: child })
  expect((await run(slow.id, {}, { timeoutMs: 700 })).error).toContain('stopped after')
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 500)
  const started = Date.now()
  expect((await run(slow.id, {}, { signal: stop.signal })).error).toContain('stopped')
  expect(Date.now() - started).toBeLessThan(2_000)
  await Bun.sleep(1_600)
  expect(existsSync(path.join(root, 'late.txt'))).toBe(false)
}, 15_000)

test('Python runs the same way', async () => {
  const { own, run } = await setUp()
  const { id } = await own.save({ name: 'sums', source: 'user', tool: { ...PROGRAM, language: 'python', parameters: [{ name: 'numbers', type: 'array' }] }, script: 'import json, sys\nprint("suma:", sum(json.load(sys.stdin)["numbers"]), "żółć")' })
  const answer = await run(id, { numbers: [1, 2, 3] })
  if (Bun.which('python3')) expect(answer).toEqual({ output: 'suma: 6 żółć' })
  else expect(answer.error).toContain('Python 3 was not found')
})

test('long output is cut, or kept whole for a file', async () => {
  const { own, run } = await setUp()
  const { id } = await own.save({ name: 'long', source: 'user', tool: PROGRAM, script: 'console.log("x".repeat(100000))' })
  expect((await run(id, {})).output!.length).toBeLessThan(31_000)
  expect((await run(id, {}, { full: true })).output!.length).toBe(100_000)
})

test('an API tool sends what its definition says', async () => {
  const { seen, address } = await serve((request) => (request.method === 'POST' ? { status: 422, body: '{"why":"no"}' } : { body: '[1]' }))
  const { own, run } = await setUp()
  const { id } = await own.save({ name: 'items', source: 'user', tool: API(`${address}/v1`) })
  expect(await run(id, { q: 'a b&c', 'X-Team': 'red' }, {}, 'get_items')).toEqual({ output: '[1]' })
  expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/items?q=a+b%26c' })
  expect(seen[0].headers['x-team']).toBe('red')
  expect(await run(id, { title: 'x' }, {}, 'add_item')).toEqual({ error: 'The API answered 422 Unprocessable Entity.\n{"why":"no"}' })
  expect(seen[1]).toMatchObject({ method: 'POST', body: '{"title":"x"}' })
  expect((await run(id, {}, {}, 'constructor')).error).toContain('no such action')
})

test('the secret and the headers stay behind when an API sends the request elsewhere', async () => {
  const away = await serve(() => ({ body: '"away"' }))
  let to = ''
  const { seen, address } = await serve((request) => (request.url === '/v1/items' ? { status: 302, headers: { location: to } } : { body: '"near"' }))
  const tool = readTool(API(`${address}/v1`)) as ApiTool
  const secret: [string, string] = ['authorization', `Bearer ${CANARY}`]
  const go = (action = 0, input: object = { 'X-Team': 'red' }) => callApi({ tool, action: tool.actions[action], input, secret, signal: AbortSignal.timeout(5_000) })

  to = '/v1/other'
  expect(await go()).toEqual({ output: '"near"' })
  expect([seen[1].headers.authorization, seen[1].headers['x-team']]).toEqual([`Bearer ${CANARY}`, 'red'])
  // The same server, but above the address the person allowed.
  to = '/elsewhere'
  expect((await go()).output).toContain('without the tool\'s secret')
  expect([seen[3].headers.authorization, seen[3].headers['x-team']]).toEqual([undefined, undefined])
  to = `${away.address}/v1/items`
  expect((await go()).output).toContain('"away"')
  expect([away.seen[0].headers.authorization, away.seen[0].headers['x-team']]).toEqual([undefined, undefined])
  to = 'http://api.example.com/'
  expect((await go()).error).toContain('without https')
  to = '/v1/items'
  expect((await go()).error).toContain('too many times')
})

test('a write is not carried on to another place', async () => {
  const away = await serve(() => ({}))
  const { address } = await serve(() => ({ status: 307, headers: { location: `${away.address}/x` } }))
  const tool = readTool(API(address)) as ApiTool
  expect((await callApi({ tool, action: tool.actions[1], input: { title: 'x' }, signal: AbortSignal.timeout(5_000) })).error).toContain('not followed')
  expect(away.seen).toEqual([])
})

test('a secret saved for a host only fits a tool of that host', async () => {
  const { secrets } = await setUp()
  await secrets.add({ scope: 'all', name: 'HOST_KEY', kind: 'bearer', host: 'api.example.com', value: CANARY, pin: '2468', withoutAsking: true })
  await secrets.add({ scope: 'all', name: 'TEXT', kind: 'value', value: 'some other text' })
  await secrets.add({ scope: 'all', name: 'FREE_KEY', kind: 'bearer', header: 'X-Api-Key', value: 'free-key-value' })
  const header = (name: string, address: string, approved?: string[]) => secrets.toolHeader(name, address, { place: {}, approved })
  expect(await header('HOST_KEY', 'https://api.example.com/v1')).toEqual(['Authorization', `Bearer ${CANARY}`])
  for (const address of ['https://evil.example', 'https://api.example.com:8443', 'https://api.example.com.evil.example']) await expect(header('HOST_KEY', address)).rejects.toThrow('only sent to api.example.com')
  await expect(header('HOST_KEY', 'http://localhost')).rejects.toThrow('https')
  await expect(header('TEXT', 'https://a.example')).rejects.toThrow('text for programs')
  await expect(header('FREE_KEY', 'https://a.example')).rejects.toThrow('nobody was asked')
  const [{ id }] = await secrets.wanted({ names: ['FREE_KEY'] }, {})
  expect(await header('FREE_KEY', 'https://a.example', [id])).toEqual(['X-Api-Key', 'free-key-value'])
})

test('a tool with a value or its mark in it is not kept', async () => {
  const { own, secrets, folder } = await setUp()
  await secrets.add({ scope: 'all', name: 'DEMO_API_KEY', kind: 'value', value: CANARY, pin: '2468' })
  for (const script of [`const key = '${CANARY}'`, "const key = '[secret DEMO_API_KEY]'"]) await expect(own.save({ name: 'leaky', source: 'user', tool: PROGRAM, script })).rejects.toThrow(/secret/)
  expect(existsSync(path.join(folder, 'leaky'))).toBe(false)
  await own.save({ name: 'fine', source: 'user', tool: { ...PROGRAM, secrets: ['DEMO_API_KEY', 'NOT_THERE'] }, script: 'console.log(1)' })
  expect((await own.list({ place: { chat: '', project: null } })).tools[0].missing).toEqual(['NOT_THERE'])
})

test('plan mode only takes reading actions of a trusted tool', async () => {
  const { address } = await serve(() => ({ body: '1' }))
  const { own, run } = await setUp()
  const { id } = await own.save({ name: 'items', source: 'user', tool: API(address) })
  expect((await run(id, {}, { plan: true }, 'get_items')).error).toContain('Plan mode')
  await own.trust(id, true)
  expect(await run(id, {}, { plan: true }, 'get_items')).toEqual({ output: '1' })
  expect((await run(id, { title: 'x' }, { plan: true }, 'add_item')).error).toContain('Plan mode')
  const hello = await own.save({ name: 'hello', source: 'user', tool: PROGRAM, script: HELLO })
  await own.trust(hello.id, true)
  expect((await run(hello.id, {}, { plan: true })).error).toContain('Plan mode')
})

test('a proposal shows what would change and changes nothing', async () => {
  const { own, states, folder } = await setUp()
  const made = await own.propose({ what: 'create', name: 'hello', changes: PROGRAM, script: HELLO })
  expect(made.proposal).toMatchObject({ what: 'create', source: 'user', folder: path.join(folder, 'hello'), script: HELLO })
  expect(await states()).toEqual({})
  const { proposal } = made
  await own.save({ name: proposal.name, source: proposal.source, tool: proposal.tool, script: proposal.script })
  await own.trust('user:hello', true)
  await expect(own.propose({ what: 'create', name: 'hello', changes: PROGRAM, script: HELLO })).rejects.toThrow('already')
  await expect(own.propose({ what: 'update', name: 'hello', changes: {} })).rejects.toThrow('changes nothing')
  const next = await own.propose({ what: 'update', name: 'hello', changes: { description: 'Greets' }, script: `${HELLO}// more\n` })
  expect(next.proposal.diff!.definition.filter((line) => line.type !== 'eq')).toEqual([{ type: 'del', line: '  "description": "Says hello",' }, { type: 'add', line: '  "description": "Greets",' }])
  expect(next.proposal.diff!.script.filter((line) => line.type !== 'eq')).toEqual([{ type: 'add', line: '// more' }])

  // Someone changed the files while the question was open.
  writeFileSync(path.join(folder, 'hello/main.mjs'), 'console.log("other")')
  await expect(own.save({ name: 'hello', source: 'user', tool: next.proposal.tool, script: next.proposal.script, previous: next.previous, distrust: true })).rejects.toThrow('in the meantime')
  // That version was never allowed, so there is nothing to compare with.
  const again = await own.propose({ what: 'update', name: 'hello', changes: { description: 'Greets' } })
  expect([again.proposal.before!.allowed, again.proposal.diff]).toEqual([false, undefined])
  await own.save({ name: 'hello', source: 'user', tool: again.proposal.tool, script: again.proposal.script, previous: again.previous, distrust: true })
  expect((await own.list()).tools[0]).toMatchObject({ state: 'on', trusted: false })
})

test('renaming, copying and deleting', async () => {
  const { own, states, root, folder } = await setUp()
  const first = await own.save({ name: 'hello', source: 'user', tool: PROGRAM, script: HELLO })
  await own.enable(first.id, false)
  const second = await own.save({ name: 'greet', source: 'user', tool: { ...PROGRAM, language: 'python' }, script: 'print(1)', previous: first })
  expect(await states()).toEqual({ 'user:greet': 'off' })
  expect(readdirSync(path.join(folder, 'greet')).sort()).toEqual(['main.py', 'tool.json'])
  await own.copy('user:greet', { root })
  expect(await states()).toEqual({ 'project:greet': 'on', 'user:greet': 'hidden' })
  await expect(own.copy('user:greet', { root })).rejects.toThrow('already')
  writeFileSync(path.join(folder, 'greet/notes.txt'), 'mine')
  await expect(own.remove('user:greet', first.digest)).rejects.toThrow('changed')
  await own.remove('user:greet', second.digest)
  expect(readdirSync(path.join(folder, 'greet'))).toEqual(['notes.txt'])
  expect(await states()).toEqual({ 'project:greet': 'on' })
  await expect(own.save({ name: '../x', source: 'user', tool: PROGRAM, script: '1' })).rejects.toThrow('small letters')
})

test('a project cannot lead the writing out of its folder', async () => {
  if (process.platform === 'win32') return
  const { own, root, dir } = await setUp()
  mkdirSync(path.join(dir, 'away'))
  mkdirSync(path.join(root, '.sircode'))
  symlinkSync(path.join(dir, 'away'), path.join(root, '.sircode/tools'))
  await expect(own.save({ name: 'hello', source: 'project', tool: PROGRAM, script: '1' }, { root })).rejects.toThrow('is a link')
  expect(readdirSync(path.join(dir, 'away'))).toEqual([])
})

test('an own tool never reaches the app itself, however its address is written or a redirect leads there', async () => {
  const app = await serve(() => ({ body: '"the app"' }))
  cleanups.push(ownAddress(Number(new URL(app.address).port)))
  const away = await serve(() => ({ status: 302, headers: { location: `${app.address}/items` } }))
  const { own, run } = await setUp()
  for (const [at, address] of [app.address, app.address.replace('127.0.0.1', 'localhost'), away.address].entries()) {
    const { id } = await own.save({ name: `t${at}`, source: 'user', tool: API(address) })
    expect((await run(id, {}, {}, 'get_items')).error).toContain("Sir Code's own address")
  }
  expect(app.seen).toEqual([])
})

test('outside Auto a secret needs a yes each time, and plan mode sends none', async () => {
  const { own, run, secrets } = await setUp()
  const { id: key } = await secrets.add({ scope: 'all', name: 'DEMO_API_KEY', kind: 'value', value: CANARY, pin: '2468', withoutAsking: true })
  const { id } = await own.save({ name: 'hello', source: 'user', tool: { ...PROGRAM, secrets: ['DEMO_API_KEY'] }, script: HELLO })
  const place = { chat: 'c1', project: null }
  expect((await run(id, { name: 'Ada' }, { place, approved: [], always: true })).error).toContain('DEMO_API_KEY')
  expect((await run(id, { name: 'Ada' }, { place, approved: [key], always: true })).output).toContain('key=[secret DEMO_API_KEY]')
  expect((await run(id, { name: 'Ada' }, { place, approved: [] })).output).toContain('key=[secret DEMO_API_KEY]')

  const api = await serve(() => ({}))
  const read = await own.save({ name: 'items', source: 'user', tool: { ...API('https://api.example.com'), secret: 'DEMO_API_KEY' } })
  await own.trust(read.id, true)
  expect(await run(read.id, {}, { place, plan: true, approved: 'all' }, 'get_items')).toEqual({ error: 'Plan mode is on, so no secret is used.' })
  expect(api.seen).toEqual([])
})

test('a value is hidden before an answer is cut, also one that was replaced since', async () => {
  const { own, run, secrets } = await setUp()
  const old = 'old-value-8hY2kPq0sLmZ4tRw'
  const { id: key } = await secrets.add({ scope: 'all', name: 'DEMO_API_KEY', kind: 'value', value: old, pin: '2468' })
  const { token } = await secrets.unlock('2468')
  await secrets.change(key, { value: CANARY }, token)
  // The cut for the model is at 30,000 characters: in the middle of the value.
  const { id } = await own.save({ name: 'long', source: 'user', tool: { kind: 'program', description: 'x' }, script: `const v = ['old-val', 'ue-8hY2k', 'Pq0sLmZ4tRw'].join(''); console.log(v + 'x'.repeat(${30_000 - old.length - 12}) + v + 'end')` })
  const { output } = await run(id, {})
  expect(output).toContain('[old secret]')
  expect(output).not.toContain('old-value')
})

test('a change that is too large to compare says so and gives the whole version', async () => {
  const { own } = await setUp()
  const lines = (word: string) => Array.from({ length: 450 }, (_, at) => `// ${word} ${at}`).join('\n')
  await own.save({ name: 'big', source: 'user', tool: PROGRAM, script: lines('old') })
  const { proposal } = await own.propose({ what: 'update', name: 'big', changes: {}, script: `${lines('new')}\nconsole.log('MORE')` })
  expect(proposal.diff).toBeUndefined()
  expect(proposal.uncompared).toBe(true)
  expect(proposal.script).toContain('MORE')
  const small = await own.propose({ what: 'update', name: 'big', changes: {}, script: `${lines('old')}\n1` })
  expect([small.proposal.uncompared, small.proposal.diff!.script.at(-1)]).toEqual([undefined, { type: 'add', line: '1' }])
})

test('files that would run as something else than they show are broken', async () => {
  const { own, write, folder } = await setUp()
  const python = JSON.stringify({ ...PROGRAM, language: 'python' })
  write(path.join(folder, 'coded'), { 'tool.json': python, 'main.py': '# coding: utf-7\n# +AAo-print(1)\n' })
  write(path.join(folder, 'bytes'), { 'tool.json': JSON.stringify(PROGRAM) })
  writeFileSync(path.join(folder, 'bytes/main.mjs'), Buffer.from([0x2f, 0x2f, 0xff, 0x0a]))
  const { tools } = await own.list()
  expect(tools.map((tool) => [tool.name, tool.state])).toEqual([['bytes', 'broken'], ['coded', 'broken']])
  for (const tool of tools) expect(tool.error).toContain('utf-8')
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const PARENT = `
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const child = (detached) => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached, stdio: 'ignore' }).pid
const { name } = JSON.parse(await new Response(process.stdin).text())
writeFileSync('pids.json', JSON.stringify([process.pid, child(false), ...(name === 'stays' ? [child(true)] : [])]))
if (name === 'stays') setInterval(() => {}, 1000)
else { console.log('ended'); process.exit(0) }
`
const pids = async (root: string): Promise<number[]> => {
  const file = path.join(root, 'pids.json')
  for (let at = 0; at < 100 && !existsSync(file); at++) await Bun.sleep(50)
  await Bun.sleep(50)
  return JSON.parse(readFileSync(file, 'utf8'))
}
const gone = async (list: number[]) => {
  for (let at = 0; at < 60 && list.some(alive); at++) await Bun.sleep(50)
  return !list.some(alive)
}

test.skipIf(process.platform === 'win32')('stopping a program, closing the app and its own end take its children along', async () => {
  const { own, root, run } = await setUp()
  const { id } = await own.save({ name: 'family', source: 'user', tool: PROGRAM, script: PARENT })
  // By the id the call was started with.
  let answer = run(id, { name: 'stays' }, { callId: 'one' })
  let list = await pids(root)
  expect([list.length, list.every(alive)]).toEqual([3, true])
  expect(own.stop('one')).toBe(true)
  expect([await gone(list), (await answer).error]).toEqual([true, expect.stringContaining('stopped')])
  expect(own.stop('one')).toBe(false)

  rmSync(path.join(root, 'pids.json'))
  answer = run(id, { name: 'stays' })
  list = await pids(root)
  own.close()
  expect(await gone(list)).toBe(true)
  await answer

  rmSync(path.join(root, 'pids.json'))
  expect((await run(id, { name: 'ends' })).output).toBe('ended')
  expect(await gone(await pids(root))).toBe(true)
}, 20_000)

test('a program that is installed is found, one in the working folder is not', async () => {
  const { dir } = await setUp()
  const [work, bin] = [path.join(dir, 'work'), path.join(dir, 'bin')]
  for (const folder of [work, path.join(work, 'bin'), bin]) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(path.join(folder, 'python3'), '', { mode: 0o755 })
    writeFileSync(path.join(folder, 'python3.exe'), '', { mode: 0o755 })
  }
  const file = process.platform === 'win32' ? 'python3.exe' : 'python3'
  const at = (...folders: string[]) => onPath('python3', { PATH: folders.join(path.delimiter) }, work)
  expect(await at('', '.', 'bin', work, path.join(work, 'bin'), bin)).toBe(path.join(bin, file))
  expect(await at(work, '.')).toBeNull()
})

test('a linked tools folder of a project is not used', async () => {
  const { own, root, dir, states } = await setUp()
  const { digest } = await own.save({ name: 'mine', source: 'user', tool: PROGRAM, script: 'console.log(1)' })
  mkdirSync(path.join(root, '.sircode'))
  symlinkSync(path.join(dir, 'home/.sircode/tools'), path.join(root, '.sircode/tools'))
  expect(await states()).toEqual({ 'user:mine': 'on' })
  await own.remove('project:mine', digest, { root }).catch(() => {})
  expect(await states()).toEqual({ 'user:mine': 'on' })
  const other = path.join(dir, 'p2')
  const outside = path.join(dir, 'outside')
  for (const folder of [other, outside]) mkdirSync(folder)
  symlinkSync(outside, path.join(other, '.sircode'))
  await expect(own.save({ name: 'x', source: 'project', tool: PROGRAM, script: 'console.log(1)' }, { root: other })).rejects.toThrow('link')
  expect(readdirSync(outside)).toEqual([])
})

test('an outside API cannot send a request on into this network', async () => {
  const seen: string[] = []
  const real = globalThis.fetch
  cleanups.push(() => void (globalThis.fetch = real))
  const tool = readTool(API('https://203.0.113.9')) as ApiTool
  const go = async (to: string) => {
    seen.length = 0
    globalThis.fetch = (async (url: URL) => {
      seen.push(String(url))
      return seen.length === 1 ? new Response('', { status: 302, headers: { location: to } }) : new Response('"in"', { headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    return callApi({ tool, action: tool.actions[0], input: {}, signal: AbortSignal.timeout(5_000) })
  }
  for (const to of ['https://169.254.169.254/latest', 'https://localhost:4999/', 'https://10.0.0.1/', 'https://[::1]/', 'https://[fd00::1]/', 'https://[::ffff:192.168.1.1]/']) {
    expect([to, (await go(to)).error]).toEqual([to, expect.stringContaining('private')])
    expect(seen).toHaveLength(1)
  }
  expect((await go('https://203.0.113.10/')).output).toContain('"in"')
})

test('with the home folder as the working folder, your own tools and a Python below it still work', async () => {
  if (process.platform === 'win32') return
  const { home, secrets, dir, write } = await setUp()
  const shims = path.join(home, '.pyenv/shims')
  write(shims, { python3: '#!/bin/sh\n[ "$1" = --version ] && echo "Python 3.12.0" && exit\ncat > /dev/null\necho ran below home\n' })
  chmodSync(path.join(shims, 'python3'), 0o755)
  const own = createOwnTools({ home, secrets, tasks: createTaskManager({ dir: path.join(dir, 'tasks'), mask: secrets.mask }), env: { ...process.env, PATH: `${shims}:/bin:/usr/bin` } })
  const { id } = await own.save({ name: 'py', source: 'user', tool: { ...PROGRAM, language: 'python' }, script: 'print(1)' })
  const { tools, problems } = await own.list({ root: home })
  expect([tools.map((tool) => `${tool.id} ${tool.state}`), problems]).toEqual([['user:py on'], []])
  const answer = await own.call({ id, action: 'run', input: { name: 'Ada' } } as never, { root: home, cwd: home })
  expect(answer.output).toContain('ran below home')
  // A stranger's project is still never asked for a Python.
  expect(await onPath('python3', { PATH: shims }, shims, home)).toBeNull()
})
