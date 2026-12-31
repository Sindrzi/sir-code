// The file service and the window: moves and fetches that lose nothing, how far
// a preview reaches, whose server is loaded, and what pages may open or use.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { createCheckpoints, recording, replace } from '../electron/checkpoints.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { serverStarted, whoHas } from '../electron/ourServer.mjs'
import { createWindowGate } from '../electron/pageMenu.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { isFilePage, isSystemLink, pageAddress, watchGestures } from '../electron/webAddress.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { windowMay } from '../electron/webGuard.mjs'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'sircode-desktop-')))
const root = path.join(dir, 'home/workspace')
const shop = path.join(dir, 'shop')
const at = (...parts: string[]) => path.join(root, ...parts)
const OLD_KEY = 'cd'.repeat(16)
let url = ''
let service: { port: number; close(): Promise<void>; previewUrl(file: string): string; personUrl(file: string): Promise<string>; allowWorkspace(folder: string): void; gitDiff(folder: string, options?: object): Promise<{ diff: string }> }
let web: Server
let site = ''
/** Whether the endless answer was given up. */
let ended: Promise<void>

const put = (file: string, text: string | Buffer = path.basename(file)) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const tool = async (name: string, input: object, more: object = {}) =>
  (await (await fetch(`${url}/tool`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body: JSON.stringify({ root, name, input, ...more }) })).json()) as { output?: string; error?: string }

beforeAll(async () => {
  mkdirSync(root, { recursive: true })
  put(path.join(dir, 'old-key'), OLD_KEY)
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home'), previewTokenFile: path.join(dir, 'old-key'), host: { webOpen: async (address: string) => `opened ${address}`, webNavigate: async (address: string) => `opened ${address}` }, log() {} })
  url = `http://127.0.0.1:${service.port}`
  web = createServer((request, response) => {
    if (request.url === '/small') return void response.end('zażółć')
    if (request.url === '/broken') {
      response.write('half')
      return void setTimeout(() => response.destroy(), 50)
    }
    if (request.method === 'HEAD') return void response.writeHead(200, { 'content-length': 900_000_000 }).end()
    if (request.url === '/declared') return void response.writeHead(200, { 'content-length': 900_000_000 }).write('x')
    // No end and no size.
    const block = Buffer.alloc(1024 * 1024, 'x')
    let open = true
    ended = new Promise((resolve) => response.on('close', () => ((open = false), resolve())))
    const more = () => {
      while (open && response.write(block));
      if (open) response.once('drain', more)
    }
    more()
  })
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve))
  site = `http://127.0.0.1:${(web.address() as { port: number }).port}`
})
afterAll(async () => {
  web.closeAllConnections()
  web.close()
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  for (const name of readdirSync(root)) if (name !== '.sircode') rmSync(at(name), { recursive: true, force: true })
})

// --- Moving -----------------------------------------------------------------

test('a move onto a folder around it, or into itself, is refused and loses nothing', async () => {
  put(at('a/b/kept.txt'))
  put(at('a/c.txt'))
  symlinkSync(at('a'), at('link'))
  for (const [from, to] of [['a/b', 'a'], ['a/b', 'link/../a'], ['link/b', 'a'], ['a', 'a/b'], ['a', 'a/new/deep'], ['a', 'link/x'], ['a/c.txt', 'a'], ['a/c.txt', 'a/c.txt'], ['link/c.txt', 'a/c.txt']] as const) {
    const { error } = await tool('move_file', { from, to, overwrite: true })
    expect([from, to, error]).toEqual([from, to, expect.stringMatching(/inside|into itself|already there/)])
  }
  expect([readFileSync(at('a/b/kept.txt'), 'utf8'), readFileSync(at('a/c.txt'), 'utf8'), readdirSync(at('a')).sort()]).toEqual(['kept.txt', 'c.txt', ['b', 'c.txt']])
})

test('a move takes the place of a file or a folder, and leaves nothing beside it', async () => {
  put(at('new/one.txt'))
  put(at('old/two.txt'))
  put(at('x.txt'), 'x')
  put(at('y.txt'), 'y')
  expect((await tool('move_file', { from: 'new', to: 'old', overwrite: true })).error).toBeUndefined()
  expect((await tool('move_file', { from: 'x.txt', to: 'y.txt', overwrite: true })).error).toBeUndefined()
  expect([readdirSync(at('old')), readFileSync(at('y.txt'), 'utf8')]).toEqual([['one.txt'], 'x'])
  expect(readdirSync(root).filter((name) => name !== '.sircode').sort()).toEqual(['old', 'y.txt'])
})

test('when the rename fails, what was there is back', async () => {
  put(at('old/two.txt'))
  await expect(replace(at('gone'), at('old'))).rejects.toThrow('ENOENT')
  expect(readdirSync(at('old'))).toEqual(['two.txt'])
  expect(readdirSync(root).filter((name) => name !== '.sircode')).toEqual(['old'])
})

test('a move onto something can be undone', async () => {
  const kept = createCheckpoints({ dir: path.join(dir, 'store') })
  put(at('new/one.txt'), 'one')
  put(at('old/two.txt'), 'two')
  await recording(kept.recorder({ chat: 'chat', message: 'r' }, root), () => replace(at('new'), at('old')))
  expect(readdirSync(at('old'))).toEqual(['one.txt'])
  expect((await kept.restore('chat', 'r')).left).toEqual([])
  expect([readFileSync(at('new/one.txt'), 'utf8'), readFileSync(at('old/two.txt'), 'utf8'), existsSync(at('old/one.txt'))]).toEqual(['one', 'two', false])
})

// --- Fetching ---------------------------------------------------------------

test('an answer without an end is given up at the limit', async () => {
  for (const name of ['fetch_url', 'http_request', 'wait_for_http']) {
    const { error } = await tool(name, { url: `${site}/endless`, ...(name === 'wait_for_http' ? { text: 'never', timeout_seconds: 20 } : {}) })
    expect([name, error]).toEqual([name, expect.stringContaining('larger than 10.0 MB')])
    await ended
  }
  expect((await tool('fetch_url', { url: `${site}/small` })).output).toContain('zażółć')
  expect((await tool('http_request', { url: `${site}/small`, method: 'HEAD' })).output).toContain('Status: 200')
}, 30_000)

test('a download is whole or not there at all', async () => {
  put(at('there.txt'), 'before')
  for (const from of ['endless', 'broken', 'declared']) {
    for (const file of ['new/file.bin', 'there.txt']) {
      const { error } = await tool('download_file', { url: `${site}/${from}`, path: file, overwrite: true })
      expect([from, file, error]).toEqual([from, file, expect.stringMatching(/Nothing was saved|the limit is 100/)])
    }
  }
  expect([readFileSync(at('there.txt'), 'utf8'), readdirSync(root).filter((name) => name.includes('part'))]).toEqual(['before', []])
  expect(existsSync(at('new')) ? readdirSync(at('new')) : []).toEqual([])
  chmodSync(at('there.txt'), 0o755)
  expect((await tool('download_file', { url: `${site}/small`, path: 'there.txt', overwrite: true })).output).toContain('10 B')
  expect([readFileSync(at('there.txt'), 'utf8'), statSync(at('there.txt')).mode & 0o777]).toEqual(['zażółć', 0o755])
}, 30_000)

// --- What programs print ----------------------------------------------------

test('git shows letters that fall on the edge of two chunks', async () => {
  const repo = at('repo')
  mkdirSync(repo)
  const git = (...args: string[]) => expect(spawnSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.test', ...args], { cwd: repo }).status).toBe(0)
  git('init', '-q')
  put(path.join(repo, 'a.txt'), 'start\n')
  git('add', '.')
  git('commit', '-qm', 'one')
  // Three bytes a letter: no chunk of a power of two ends between two of them.
  const line = '語'.repeat(40)
  put(path.join(repo, 'a.txt'), `${line}\n`.repeat(1_500))
  const { diff } = await service.gitDiff(repo)
  expect(diff.split('\n').filter((each) => each.startsWith('+') && !each.startsWith('+++')).every((each) => each === `+${line}`)).toBe(true)
  const { output } = await tool('git', { subcommand: 'diff', cwd: 'repo' }, { full: true })
  expect(output!.split('\n').filter((each) => each.startsWith('+語')).every((each) => each === `+${line}`)).toBe(true)
})

test('a command that names the folder many times is looked through at once', async () => {
  const start = performance.now()
  await tool('git', { subcommand: 'log', args: ['.sircode '.repeat(40_000)] })
  expect(performance.now() - start).toBeLessThan(2_000)
  for (const line of ['cat ~/.sircode/own-tools.json', 'cd .sircode; cat own-tools.json', 'cat ".SIRCODE"/secrets-key']) expect([line, (await tool('git', { subcommand: 'log', args: [line] })).error]).toEqual([line, expect.stringContaining('private')])
})

// --- Previews ---------------------------------------------------------------

test('a page in the preview reaches its own project, not hidden files and not other projects', async () => {
  for (const file of ['docs/page.html', 'docs/style.css', 'img/a.png', '.env', '.git/config', 'docs/.secret/key', 'other.html', '.site/dist/index.html', '.site/dist/a.css', '.site/.env']) put(path.join(shop, file))
  put(at('notes.txt'))
  put(at('page.html'))
  put(at('inner/plan.txt'))
  service.allowWorkspace(shop)
  service.allowWorkspace(at('inner'))
  const page = service.previewUrl(path.join(shop, 'docs/page.html'))
  const status = async (base: string, given: string, headers = {}) => (await fetch(new URL(given, base), { headers })).status
  for (const given of ['', 'style.css', '../img/a.png', '../other.html']) expect([given, await status(page, given)]).toEqual([given, 200])
  for (const given of ['../.env', '../.git/config', '.secret/key', `/${page.split('/').slice(3, 5).join('/')}/${at('notes.txt')}`]) expect([given, await status(page, given)]).toEqual([given, 403])
  // The page of a site that was built into a hidden folder.
  const built = service.previewUrl(path.join(shop, '.site/dist/index.html'))
  expect([await status(built, ''), await status(built, 'a.css'), await status(built, '../../docs/style.css')]).toEqual([200, 200, 403])
  // In the workspace: its own files, but not those of a project inside it.
  const own = service.previewUrl(at('page.html'))
  expect([await status(own, 'notes.txt'), await status(own, 'inner/plan.txt')]).toEqual([200, 403])
  // A file that is no page opens nothing else, but itself, whatever its name.
  const hidden = service.previewUrl(path.join(shop, '.env'))
  expect([await status(hidden, ''), await status(hidden, 'docs/style.css')]).toEqual([200, 403])
  const image = service.previewUrl(path.join(shop, 'img/a.png'))
  expect([await status(image, ''), await status(image, '../other.html')]).toEqual([200, 403])
})

test('a page the person opened from elsewhere has what is beside it, and several are open at once', async () => {
  for (const site of ['one', 'two']) for (const file of ['index.html', 'a.css', '.env']) put(path.join(dir, 'away', site, file))
  const pages = [await service.personUrl(path.join(dir, 'away/one/index.html')), await service.personUrl(path.join(dir, 'away/two/index.html'))]
  for (const page of pages) expect(await Promise.all(['', 'a.css', '.env'].map(async (given) => (await fetch(new URL(given, page))).status))).toEqual([200, 200, 403])
  expect((await fetch(new URL('../two/a.css', pages[0]))).status).toBe(403)
})

test('an artifact shows, with a picture beside it', async () => {
  put(at('.sircode/artifacts/deck/index.html'))
  put(at('.sircode/artifacts/deck/a.png'))
  put(at('chats/0/a.png'))
  const page = service.previewUrl(at('.sircode/artifacts/deck/index.html'))
  for (const given of ['', 'a.png', '../../../chats/0/a.png']) expect([given, (await fetch(new URL(given, page))).status]).toEqual([given, 200])
})

test('links in older messages still open, but give a page no more than a new one', async () => {
  put(path.join(shop, 'docs/page.html'))
  service.allowWorkspace(shop)
  const old = `${url}/preview/${OLD_KEY}/${path.join(shop, 'docs/page.html')}`
  const answer = await fetch(`${old}?download=1`)
  expect([answer.status, answer.url.includes(OLD_KEY), answer.headers.get('content-disposition')]).toEqual([200, false, 'attachment; filename="page.html"'])
  expect((await fetch(old, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(403)
  expect((await fetch(`${url}/preview/${OLD_KEY}/${path.join(dir, 'old-key')}`)).status).toBe(403)
  // The agent's browser may look at both, and at nothing else of the service.
  expect((await tool('web_open', { url: `${url}/preview/${'0'.repeat(32)}/${at('page.html')}` })).error).toContain('own address')
})

// --- The browser ------------------------------------------------------------

test('the agent opens web pages, not files or other programs', async () => {
  expect(['example.com/a', 'example.com:8080', 'localhost:3000', '127.0.0.1', 'http://a.test', 'HTTPS://a.test', 'about:blank'].map(pageAddress)).toEqual(['https://example.com/a', 'https://example.com:8080', 'http://localhost:3000', 'http://127.0.0.1', 'http://a.test', 'HTTPS://a.test', 'about:blank'])
  for (const address of ['file:///etc/passwd', 'FILE:/etc/passwd', ' file://localhost/etc/passwd', 'view-source:file:///etc/passwd', 'view-source:https://a.test', 'data:text/html,x', 'javascript:alert(1)', 'chrome://settings', 'C:\\a.txt', 'ms-settings:x', 'blob:null/x'])
    for (const name of ['web_open', 'web_navigate']) expect([address, (await tool(name, { url: address })).error]).toEqual([address, expect.stringContaining('only http and https')])
  expect((await tool('web_open', { url: 'example.com' })).output).toBe('opened example.com')
  expect([isFilePage('file:///a'), isFilePage('view-source:file:///a'), isFilePage('https://a.test/file:'), isFilePage('')]).toEqual([true, true, false, false])
})

test('only web and mail links leave the app, and only after a click', () => {
  expect(['https://a.test', 'http://a.test', 'mailto:a@b.test', 'search-ms:query=x', 'file:///a', 'javascript:x', 'smb://a/b', 'ms-word:ofe|u|https://a.test', '', 'a.test'].map(isSystemLink)).toEqual([true, true, true, false, false, false, false, false, false, false])
  let time = 0
  const contents = new EventEmitter()
  const clicked = watchGestures(contents, () => time)
  expect(clicked()).toBe(false)
  contents.emit('before-mouse-event', {}, { type: 'mouseMove' })
  expect(clicked()).toBe(false)
  contents.emit('before-mouse-event', {}, { type: 'mouseDown' })
  expect(clicked()).toBe(true)
  time = 60_000
  expect(clicked()).toBe(false)
  contents.emit('before-input-event', {}, { type: 'keyDown' })
  expect(clicked()).toBe(true)
  const gate = createWindowGate(() => time)
  expect(gate('mailto:a@b.test', false, false)).toBe('no')
  for (let count = 0; count < 5; count++) expect(gate('mailto:a@b.test', false, true)).toBe('system')
  expect(gate('mailto:a@b.test', false, true)).toBe('no')
})

test('a preview in the app window gets no place, camera, microphone or notifications', () => {
  for (const permission of ['geolocation', 'media', 'notifications', 'midi', 'clipboard-read', 'openExternal', 'usb']) expect([permission, windowMay(permission, false, ['audio'])]).toEqual([permission, false])
  for (const permission of ['fullscreen', 'pointerLock', 'clipboard-sanitized-write']) expect([permission, windowMay(permission, false)]).toEqual([permission, true])
  expect([windowMay('media', true, ['audio']), windowMay('media', true, ['audio', 'video']), windowMay('notifications', true), windowMay('clipboard-sanitized-write', true)]).toEqual([true, false, true, true])
})

// --- Whose server it is -----------------------------------------------------

const listen = async (handler: (url: URL) => object | null) => {
  const server = createServer((request, response) => {
    const body = handler(new URL(request.url!, 'http://a.test'))
    response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, close: () => new Promise((resolve) => server.close(resolve)) }
}

test('the app server proves that it knows the local key', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  const ask = async (key: string | undefined, query: string) => (await (await app.fetch(new Request(`http://sir.test/api/health${query}`), { DB: db, SIRCODE_LOCAL_KEY: key } as Env, {} as ExecutionContext)).json()) as { ok: boolean; proof?: string }
  const challenge = 'a'.repeat(64)
  const { ok, proof } = await ask(TEST_KEY, `?challenge=${challenge}`)
  expect([ok, proof]).toEqual([true, createHmac('sha256', TEST_KEY).update(`sircode-app:${challenge}`).digest('hex')])
  for (const answer of [await ask(TEST_KEY, ''), await ask(TEST_KEY, '?challenge=x'), await ask(undefined, `?challenge=${challenge}`)]) expect(answer).toEqual({ ok: true })
  const ours = await listen(() => null)
  await ours.close()
  expect(await whoHas(ours.port, TEST_KEY)).toBe('free')
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app.fetch(request, { DB: db, SIRCODE_LOCAL_KEY: TEST_KEY } as Env, {} as ExecutionContext) })
  expect([await whoHas(server.port, TEST_KEY), await whoHas(server.port, 'f'.repeat(64))]).toEqual(['ours', 'other'])
  await server.stop(true)
})

test('another web server on the port is not taken for the app', async () => {
  for (const handler of [() => ({ ok: true }), () => null, (url: URL) => ({ ok: true, proof: url.searchParams.get('challenge') }), () => ({ proof: 7 })]) {
    const { port, close } = await listen(handler)
    expect(await whoHas(port, TEST_KEY)).toBe('other')
    await close()
  }
})

test('a server that cannot start says why, instead of waiting or ending the app', async () => {
  const { port, close } = await listen(() => null)
  await close()
  const start = (program: string, ...args: string[]) => serverStarted(spawn(program, args), port, TEST_KEY, { pause: 20, patience: 3_000 })
  await expect(start('sircode-no-such-program')).rejects.toThrow('"bun" was not found')
  await expect(start('sh', '-c', 'echo broken config >&2; exit 3')).rejects.toThrow(/exit 3[^]*broken config/)
  const slow = spawn('sleep', ['30'])
  await expect(serverStarted(slow, port, TEST_KEY, { pause: 20, patience: 100 })).rejects.toThrow('did not start')
  slow.kill()
})

// --- Commands from a phone --------------------------------------------------

test('a phone runs commands in folders the computer knows, not in one it names', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  const known = path.join(dir, 'known')
  const hidden = path.join(dir, 'private')
  for (const folder of [path.join(known, 'sub'), hidden]) mkdirSync(folder, { recursive: true })
  const env = { DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, SIRCODE_FILES_URL: url } as Env
  const context = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  const run = async (body: object, phone = true) => {
    const response = await app.fetch(new Request('http://sir.test/api/shell', { method: 'POST', headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json' }, body: JSON.stringify({ command: 'pwd', ...body, ...(phone ? { startedBy: 'phone:1' } : {}) }) }), env, context)
    return { status: response.status, text: await response.text() }
  }
  const { sub } = ((await (await app.fetch(new Request('http://sir.test/api/me', { headers: { 'x-sircode-key': TEST_KEY } }), env, context)).json()) as { user: { sub: string } }).user
  await db.prepare(`INSERT INTO projects (id, owner_sub, name, path, instructions, created_at, updated_at) VALUES ('p', ?, 'P', ?, '', 1, 1)`).bind(sub, known).run()
  for (const body of [{ workdir: hidden }, { workdir: hidden, projectId: 'p' }, { workdir: '/' }, { workdir: path.join(known, '../private') }]) expect([body, (await run(body)).status]).toEqual([body, 403])
  for (const [body, folder] of [[{ projectId: 'p' }, known], [{ workdir: path.join(known, 'sub') }, path.join(known, 'sub')], [{}, root]] as const) {
    const { status, text } = await run(body)
    expect([status, text]).toEqual([200, expect.stringContaining(folder)])
  }
  expect((await run({ workdir: hidden }, false)).text).toContain(hidden)
  // A chat that was given that folder on the computer keeps it.
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, workdir) VALUES ('c', ?, 'C', 'm', 1, 1, ?)`).bind(sub, hidden).run()
  expect((await run({ conversationId: 'c', workdir: '/' })).text).toContain(hidden)
})

test('a line written to a terminal ends without a carriage return', async () => {
  const id = /terminal\S*|[\w-]*\d+/.exec((await tool('terminal_start', {})).output!)![0]
  await tool('terminal_write', { session: id, input: 'printf "<%s>" done' })
  const { output } = await tool('terminal_read', { session: id, wait_seconds: 3 })
  expect(output).toContain('<done>')
  await tool('terminal_close', { session: id })
})
