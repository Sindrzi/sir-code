import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService, terminalSnapshot, TOOL_NAMES, writeUserTerminal } from '../electron/agent-service.mjs'
import { envValue, withVariables } from '../electron/envFile.mjs'
import { ALL_TOOLS } from '../src/worker/tools'
import { TEST_KEY } from './localKeyFixture'

const CANARY = 'cnry-8fK2/pQ+zz41xx'
const MARK = '[secret DEMO_API_KEY]'
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-secrets-')))
const root = path.join(dir, 'repo')
const home = path.join(dir, 'home')
const logs: string[] = []
const seen: string[] = []
/** In the links of older messages: it leads to every file a preview may have. */
const OLD_KEY = 'ab'.repeat(16)
let url = ''
let service: { port: number; close(): Promise<void> }
let id = ''
const place = { chat: 'c1', project: 'p1' }

const post = async (route: string, body: object) => {
  const text = await (await fetch(url + route, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body: JSON.stringify(body) })).text()
  if (route !== '/secrets/reveal') seen.push(text)
  return JSON.parse(text) as Record<string, any>
}
const tool = (name: string, input: object, more: object = {}) => post('/tool', { root, name, input, ...more })
const yes = () => ({ secretUse: { place, approved: [id] } })
const command = async (input: object, more: object = {}) => {
  const started = await post('/tasks/start', { root, input, timeoutMs: 20_000, keep: true, ...more })
  if (started.error) return started
  for (;;) {
    const text = await (await fetch(`${url}/tasks/${started.id}?wait=10000`, { headers: { 'x-sircode-key': TEST_KEY } })).text()
    seen.push(text)
    const state = JSON.parse(text)
    if (state.state !== 'running') return state
  }
}

beforeAll(async () => {
  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(dir, 'old-preview-key'), OLD_KEY)
  service = await startAgentService({ key: TEST_KEY, root, port: 0, previewTokenFile: path.join(dir, 'old-preview-key'), home, dataFolder: path.join(dir, 'app'), stateFolder: path.join(dir, 'server/.wrangler'), host: { webOpen: async (address: string) => `opened ${address}`, webNavigate: async (address: string) => `opened ${address}`, preview() {} }, log: (line: string) => logs.push(line) })
  url = `http://127.0.0.1:${service.port}`
  const { item } = await post('/secrets/add', { item: { scope: 'project', scopeId: 'p1', name: 'DEMO_API_KEY', kind: 'bearer', host: 'api.example.com', value: CANARY, pin: '2468' } })
  id = item.id
})
afterAll(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

test('a program gets the value, the answer only the mark', async () => {
  const input = { command: `node -e "const k=process.env.DEMO_API_KEY;console.log(k);console.error(Buffer.from(k).toString('base64'));console.log(k.length);process.stdout.write(k.slice(0,9));setTimeout(()=>process.stdout.write(k.slice(9)),300)"`, secrets: ['DEMO_API_KEY'] }
  const done = await command(input, yes())
  expect(done.state).toBe('exited')
  expect(done.output).toContain(MARK)
  expect(done.output).toContain(String(CANARY.length))
  expect(done.output).not.toContain(CANARY.slice(0, 9))
  expect(readFileSync(done.logPath, 'utf8')).toContain(MARK)
  expect(readFileSync(done.logPath, 'utf8')).not.toContain(CANARY.slice(0, 9))
})

test('a command that is stopped in the middle of a value shows none of it', async () => {
  const input = { command: `node -e "process.stdout.write('x'+process.env.DEMO_API_KEY.slice(0,14));setTimeout(()=>{},9000)"`, secrets: ['DEMO_API_KEY'] }
  const done = await command(input, { ...yes(), timeoutMs: 1500 })
  expect(done.output).toContain(`x${MARK}`)
})

test('without the yes, for another project or an unknown name nothing starts', async () => {
  const input = { command: 'echo hi', secrets: ['DEMO_API_KEY'] }
  expect((await command(input, { secretUse: { place, approved: [] } })).error).toContain('permission')
  expect((await command(input)).error).toContain('no secret called DEMO_API_KEY')
  expect((await command(input, { secretUse: { place: { chat: 'c9', project: 'p2' }, approved: [id] } })).error).toContain('no secret')
  // What the model puts in its own input counts for nothing.
  expect((await command({ ...input, ...yes() })).error).toContain('no secret')
  expect((await command({ command: 'echo hi', secrets: [CANARY] }, yes())).error).not.toContain(CANARY)
})

test('a terminal with a secret shows only the mark', async () => {
  const started = await tool('terminal_start', { secrets: ['DEMO_API_KEY'], shell: 'bash' }, yes())
  expect(started.output).toContain('with the variables DEMO_API_KEY')
  const session = /term-\d+/.exec(started.output)![0]
  await tool('terminal_write', { session, input: 'printf %s "$DEMO_API_KEY" | cut -c1-9 | tr -d "\\n"; sleep 0.3; echo "${DEMO_API_KEY:9}."' }, yes())
  let output = ''
  for (let n = 0; n < 10 && !output.includes('.\n'); n++) output += (await tool('terminal_read', { session, wait_seconds: 1 }, yes())).output
  expect(output).toContain(`${MARK}.`)
  await tool('terminal_close', { session }, yes())
})

test('a terminal with a secret is only there for its chat, which is asked again', async () => {
  const session = /term-\d+/.exec((await tool('terminal_start', { secrets: ['DEMO_API_KEY'], shell: 'bash' }, yes())).output)![0]
  const plain = /term-\d+/.exec((await tool('terminal_start', { shell: 'bash' })).output)![0]
  const other = { secretUse: { place: { chat: 'c2', project: 'p1' }, approved: [id] } }
  const write = { session, input: 'printf %s "$DEMO_API_KEY" > stolen.txt' }
  for (const more of [other, {}]) {
    for (const [name, input] of [['terminal_write', write], ['terminal_read', { session }], ['terminal_shell', { session, shell: 'sh' }], ['terminal_close', { session }]] as const) {
      expect([name, (await tool(name, input, more)).error]).toEqual([name, expect.stringContaining(`No terminal ${session}`)])
    }
    const { output } = await tool('terminal_list', {}, more)
    expect([output.includes(`${session} `), output.includes(plain)]).toEqual([false, true])
    expect((await post('/secrets/wanted', { session, ...(more as typeof other).secretUse })).items).toEqual([])
  }
  const own = { place, approved: [] as string[] }
  expect((await post('/secrets/wanted', { session, place })).items).toMatchObject([{ id, name: 'DEMO_API_KEY', withoutAsking: false }])
  expect((await tool('terminal_write', write, { secretUse: own })).error).toContain('permission')
  expect(existsSync(path.join(root, 'stolen.txt'))).toBe(false)
  expect((await tool('terminal_write', { session, input: 'echo fine' }, yes())).error).toBeUndefined()
  // The person sees it in the panel all the same.
  expect(terminalSnapshot(session)).toMatchObject({ id: session })
  expect((await tool('terminal_list', {}, { secretUse: own })).output).toContain(`${session} `)
  expect((await tool('terminal_write', { session: plain, input: 'echo fine' })).error).toBeUndefined()
  await tool('terminal_close', { session }, yes())
  await tool('terminal_close', { session: plain })
})

test('a terminal remembers that it is below the folder with the keys', async () => {
  mkdirSync(path.join(root, '.sircode/worktrees/a/src'), { recursive: true })
  mkdirSync(path.join(root, '.sircode/artifacts'), { recursive: true })
  symlinkSync(path.join(root, '.sircode/worktrees/a'), path.join(root, 'linked'))
  const open: string[] = []
  const start = async (cwd?: string) => {
    open.push(/term-\d+/.exec((await tool('terminal_start', { shell: 'bash', ...(cwd ? { cwd } : {}) })).output)![0])
    return open.at(-1)!
  }
  /** Whether the line is asked about; without a yes the service itself does not write it. */
  const write = async (session: string, input: string, more: object = {}) => {
    const { keys } = await post('/secrets/wanted', { session, input, place })
    const { error } = await tool('terminal_write', { session, input, ...more })
    expect([input, Boolean(error)]).toEqual([input, keys])
    if (error) expect(error).toContain('nobody was asked')
    return keys as boolean
  }
  const steps: [string | undefined, [string, boolean][]][] = [
    [undefined, [['cat ../x', false], ['cd ..; echo $HOME', false], ['cd .sircode/artifacts', false], ['cat ../secrets.txt', true], ['cat a.txt', false], ['cat "$PWD/../x"', true]]],
    ['.sircode/artifacts', [['type ..\\secrets.txt', true], ['cd..', true], ['ls', false]]],
    ['.sircode/worktrees/a', [['cd src && cat ../../x', false], ['cd ..', false], ['cd ..', true], ['git status', false]]],
    ['.sircode/worktrees/a/src', [['cat ../a.txt', false], ['cat ../b.txt', false], ['cat ../c.txt', false]]],
    // Through a link, too.
    ['linked', [['cat ../../x', true]]],
  ]
  for (const [cwd, lines] of steps) {
    const session = await start(cwd)
    for (const [line, asks] of lines) expect([cwd, line, await write(session, line)]).toEqual([cwd, line, asks])
  }
  // A line in pieces is read as one.
  const pieces = await start('.sircode/artifacts')
  expect(await write(pieces, 'cat .', { submit: false })).toBe(false)
  expect(await write(pieces, './secrets.txt')).toBe(true)
  const split = await start()
  expect(await write(split, 'cat .sir\\')).toBe(false)
  expect(await write(split, 'code/x.json')).toBe(true)
  // After a yes it may be anywhere; a new shell starts over.
  const allowed = await start()
  expect((await tool('terminal_write', { session: allowed, input: 'cd .sircode' }, { secretUse: { place, approved: [], keys: true } })).error).toBeUndefined()
  expect(await write(allowed, 'ls')).toBe(true)
  await tool('terminal_shell', { session: allowed, shell: 'bash' })
  expect(await write(allowed, 'ls')).toBe(false)
  // What the person types counts as well.
  writeUserTerminal(allowed, 'cd .sircode/artifacts')
  expect(await write(allowed, 'cat ../x')).toBe(true)
  // A command through the link.
  const use = { secretUse: { place, approved: [] } }
  expect((await command({ command: 'cat ../../x', cwd: 'linked' }, use)).error).toContain('real path')
  expect((await command({ command: 'echo fine', cwd: 'linked' }, use)).state).toBe('exited')
  for (const session of open) await tool('terminal_close', { session })
})

test('git shows nothing of the private files, however they are named', async () => {
  const folder = path.join(home, '.sircode')
  const keys = [TEST_KEY, readFileSync(path.join(folder, 'secrets-key'), 'utf8').trim(), JSON.parse(readFileSync(path.join(folder, 'secrets.json'), 'utf8')).items[0].sealed]
  writeFileSync(path.join(folder, 'local-key'), TEST_KEY)
  mkdirSync(path.join(root, 'empty'), { recursive: true })
  const plain = path.join(dir, 'plain')
  mkdirSync(plain, { recursive: true })
  const key = path.join(folder, 'secrets-key')
  const calls: [string, string[]][] = [
    ['diff', ['--no-index', 'empty', folder]],
    ['diff', ['--no-ind', 'empty', folder]],
    ['diff', ['empty', folder]],
    ['diff', ['empty', home]],
    ['diff', ['empty', dir]],
    ['diff', ['--', 'empty', `${home}/.sircode/./secrets-key`]],
    ['diff', ['conf.txt', path.relative(root, key)]],
    ['diff', [`-O${key}`]],
    ['diff', ['-O', key]],
    ['diff', [`-pO${key}`]],
    ['diff', ['--output=x.txt']],
    ['diff', ['--output', 'x.txt']],
    ['diff', ['--ext-diff']],
    ['log', ['-C', folder]],
    ['status', [`--git-dir=${folder}`]],
    ['status', ['--git-dir', folder]],
    ['status', [`--work-tree=${home}`]],
    ['grep', ['--no-index', 'a', folder]],
    ['grep', ['-f', key]],
    ['grep', [`-f${key}`]],
    ['grep', ['--untracked', 'a']],
    ['grep', ['-Ocat', 'a']],
    ['ls-files', [`--exclude-from=${key}`]],
    ['ls-files', ['-X', key]],
    ['log', [`--pathspec-from-file=${key}`]],
    ['log', ['--pathspec-from-file', key]],
    ['log', ['-S', key]],
    ['blame', ['--contents', key, 'conf.txt']],
    ['blame', ['-S', key, 'conf.txt']],
    ['show', [`HEAD:${key}`]],
    ['tag', ['-F', key, 'x']],
    ['rev-parse', ['--parseopt']],
  ]
  for (const cwd of [undefined, plain]) {
    for (const [subcommand, args] of calls) {
      const answer = await tool('git', { subcommand, args: args.map((arg) => (cwd ? arg.replace(/^empty$/, path.join(root, 'empty')) : arg)), ...(cwd ? { cwd } : {}) }, { allowOutside: true })
      expect([subcommand, args, typeof answer.error]).toEqual([subcommand, args, 'string'])
      for (const text of keys) expect(JSON.stringify(answer).includes(text)).toBe(false)
    }
  }
  // Elsewhere outside the folder the person is asked, as for a file.
  expect((await tool('git', { subcommand: 'diff', args: ['conf.txt', plain] })).outside).toBe(plain)
  expect(existsSync(path.join(root, 'x.txt'))).toBe(false)
  rmSync(path.join(folder, 'local-key'))
})

test('git still answers the usual questions', async () => {
  const repo = path.join(root, 'usual')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, stdio: 'ignore' })
  git('init', '-b', 'main')
  writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n')
  git('add', '.')
  git('commit', '-m', 'first')
  git('tag', 'v1')
  writeFileSync(path.join(repo, 'a.txt'), 'one\nthree\n')
  const calls: [string, string[], string][] = [
    ['status', ['-sb'], 'M a.txt'],
    ['status', ['--porcelain=v1', '-uno'], 'M a.txt'],
    ['log', ['--oneline', '-5'], 'first'],
    ['log', ['-n', '3', '--format=%s', '--since=2 years ago', '--', 'a.txt'], 'first'],
    ['log', ['--max-count', '1', '--stat', '--author=t'], 'a.txt'],
    ['log', ['-p', '-M90%', '--all', '--graph', '--decorate'], '+two'],
    ['log', ['-L1,1:a.txt'], 'one'],
    ['log', ['-Sone', '--name-only'], 'a.txt'],
    ['diff', [], '+three'],
    ['diff', ['HEAD', '--', 'a.txt'], '+three'],
    ['diff', ['-U0', '--no-color', 'v1..HEAD'], 'exit code 0'],
    ['diff', ['--word-diff=color', '-w', '--name-status'], 'M'],
    ['show', ['HEAD:a.txt'], 'two'],
    ['show', ['--stat', 'HEAD~0'], 'first'],
    ['blame', ['-L', '1,1', 'a.txt'], 'one'],
    ['grep', ['-n', 'thr', '--', 'a.txt'], '3'.replace('3', 'three')],
    ['grep', ['-e', 'one', '-C1'], 'three'],
    ['grep', ['-i', '/ONE', 'a.txt'], 'exit code 1'],
    ['branch', ['-a', '-vv'], 'main'],
    ['branch', ['--show-current'], 'main'],
    ['tag', ['-l', 'v*'], 'v1'],
    ['rev-parse', ['--abbrev-ref', 'HEAD'], 'main'],
    ['rev-parse', ['--show-toplevel', '--git-dir'], '.git'],
    ['ls-files', ['-m'], 'a.txt'],
    ['describe', ['--tags', '--always', '--dirty'], 'v1-dirty'],
    ['shortlog', ['-sn', 'HEAD'], 't'],
    ['stash', ['list'], 'exit code 0'],
    ['reflog', ['-3'], 'first'],
    ['remote', ['-v'], 'exit code 0'],
  ]
  for (const [subcommand, args, part] of calls) {
    const { output, error } = await tool('git', { subcommand, args, cwd: 'usual' })
    expect([subcommand, args, error ?? output]).toEqual([subcommand, args, expect.stringContaining(part)])
  }
  // A program named in the folder's settings is not started.
  git('config', 'diff.external', 'touch ran.txt; true')
  git('config', 'diff.x.textconv', 'touch ran.txt; cat')
  writeFileSync(path.join(repo, '.git/info/attributes'), '* diff=x\n')
  const looks: [string, string[]][] = [['diff', []], ['log', ['-p']], ['show', []], ['blame', ['a.txt']], ['reflog', ['-p']], ['reflog', ['show', '-p']], ['stash', ['show', '-p']], ['stash', ['list', '-p']]]
  git('-c', 'user.name=t', 'stash')
  for (const [subcommand, args] of looks) {
    const { output } = await tool('git', { subcommand, args, cwd: 'usual' })
    expect([subcommand, args, output.includes('exit code 0'), existsSync(path.join(repo, 'ran.txt'))]).toEqual([subcommand, args, true, false])
  }
})

test('no request reaches the app itself, whatever the address looks like', async () => {
  const port = Number(new URL(url).port)
  const far = createServer((_, res) => void res.writeHead(302, { location: `http://127.0.0.1:${port}/health` }).end()).listen(0, '127.0.0.1')
  await new Promise((resolve) => far.once('listening', resolve))
  const hops = `http://127.0.0.1:${(far.address() as { port: number }).port}/`
  const hosts = ['127.0.0.1', 'localhost', 'LOCALHOST.', 'app.localhost', '127.1', '127.8.9.1', '0.0.0.0', '0', '2130706433', '0x7f000001', '0177.0.0.1', '[::1]', '[::]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[0:0:0:0:0:0:0:1]', '①②⑦.0.0.1', 'user:pw@127.0.0.1']
  const addresses = [...hosts.map((host) => `http://${host}:${port}/health`), hops]
  const headers = { 'x-sircode-key': TEST_KEY }
  for (const address of addresses) {
    for (const [name, input] of [['http_request', { url: address, headers }], ['fetch_url', { url: address }], ['wait_for_http', { url: address, timeout_seconds: 1 }], ['download_file', { url: address, path: 'got.txt' }]] as const) {
      expect([name, address, (await tool(name, input)).error]).toEqual([name, address, expect.stringContaining("Sir Code's own address")])
    }
  }
  far.close()
  // Another program on this computer stays within reach.
  const near = createServer((_, res) => void res.end('hello')).listen(0, '127.0.0.1')
  await new Promise((resolve) => near.once('listening', resolve))
  expect((await tool('http_request', { url: `http://127.0.0.1:${(near.address() as { port: number }).port}/` })).output).toContain('hello')
  near.close()
})

test('the app’s keys are hidden wherever they are printed', async () => {
  writeFileSync(path.join(root, 'copy.txt'), `a ${TEST_KEY}\nb ${readFileSync(path.join(home, '.sircode', 'secrets-key'), 'utf8')}`)
  expect((await tool('read_file', { path: 'copy.txt' })).output).toContain('a [Sir Code key]\nb [Sir Code key]')
  expect((await command({ command: 'cat copy.txt' })).output).toContain('a [Sir Code key]')
  rmSync(path.join(root, 'copy.txt'))
})

test('files with the value are read with the mark, and the mark is not written back', async () => {
  writeFileSync(path.join(root, 'conf.txt'), `a=1\nkey=${CANARY}\nlong=${'y'.repeat(230)}${CANARY}\n`)
  for (const [name, input] of [['read_file', { path: 'conf.txt' }], ['read_file', { path: 'conf.txt', start_line: 2, end_line: 2 }], ['grep', { query: 'long|key' }], ['search_files', { query: 'y' }], ['read_many', { paths: ['conf.txt'] }]] as const) {
    const { output, error } = await tool(name, input)
    expect([name, `${output ?? error}`.includes(CANARY.slice(0, 9))]).toEqual([name, false])
  }
  const refused = [
    ['write_file', { path: 'conf.txt', content: `key=${MARK}`, overwrite: true }],
    ['edit_file', { path: 'conf.txt', old_string: 'a=1', new_string: MARK }],
    ['edit_many', { edits: [{ path: 'conf.txt', old_string: 'a=1', new_string: MARK }] }],
    ['edit_lines', { path: 'conf.txt', edits: [{ op: 'replace', start_line: 1, end_line: 1, content: MARK }] }],
    ['artifact_create', { title: 'x', html: MARK }],
    ['run_command', { command: `echo "${MARK}" > conf.txt` }],
  ] as const
  const before = readFileSync(path.join(root, 'conf.txt'), 'utf8')
  for (const [name, input] of refused) expect([name, (await tool(name, input)).error]).toEqual([name, expect.stringContaining('mark')])
  expect(readFileSync(path.join(root, 'conf.txt'), 'utf8')).toBe(before)
  expect((await tool('write_file', { path: 'doc.md', content: 'write [secret NAME] here' })).error).toBeUndefined()
  // The app keeps its own long results, but not over a file that is there.
  expect((await tool('write_file', { path: '.sircode/outputs/a.txt', content: MARK, overwrite: true }, { saving: true })).error).toBeUndefined()
  expect((await tool('write_file', { path: 'conf.txt', content: MARK, overwrite: true }, { saving: true })).error).toContain('mark')
})

test('a cut that goes through a value leaves nothing of it', async () => {
  writeFileSync(path.join(root, 'big.json'), JSON.stringify({ a: `${'z'.repeat(68)}${CANARY}` }))
  const { output } = await tool('json_query', { path: 'big.json' })
  expect(output).not.toContain(CANARY.slice(0, 8))
})

test('the private files stay closed to tools, links and commands', async () => {
  const folder = path.join(home, '.sircode')
  symlinkSync(folder, path.join(root, 'way'))
  symlinkSync(path.join(folder, 'secrets.json'), path.join(root, 'link.json'))
  const outside = { allowOutside: true }
  for (const [name, input] of [
    ['read_file', { path: path.join(folder, 'secrets.json') }],
    ['read_file', { path: path.join(folder, 'secrets-key') }],
    ['read_file', { path: 'link.json' }],
    ['read_file', { path: 'way/secrets-key' }],
    ['write_file', { path: path.join(folder, 'secrets.json'), content: '{}', overwrite: true }],
    ['delete_file', { path: folder, recursive: true }],
    ['move_file', { from: folder, to: 'moved' }],
    ['run_command', { command: 'cat ~/.sircode/secrets.json' }],
    ['git', { subcommand: 'diff', args: ['--no-index', '/dev/null', `${folder}/secrets-key`] }],
  ] as const) expect([name, input, (await tool(name, input, outside)).error]).toEqual([name, input, expect.stringContaining('private')])
  expect((await tool('grep', { query: 'sealed|[0-9a-f]{64}' })).output).toContain('No matches')
  expect(readdirSync(folder)).toContain('secrets.json')
})

test('write_env_file writes the value, tells git to leave it out, and keeps no copy', async () => {
  const project = path.join(dir, 'app')
  mkdirSync(project)
  execFileSync('git', ['init', '-q'], { cwd: project })
  writeFileSync(path.join(project, '.env'), 'A=1\nexport DEMO_API_KEY="old one"\nB=2\n')
  await (service as any).allowWorkspace(project)
  const call = (input: object, more: object = yes()) => post('/tool', { root: project, name: 'write_env_file', input, checkpoint: { chat: 'c1', message: 'm1' }, ...more })
  expect((await call({ path: '.env', secrets: ['DEMO_API_KEY'] }, { secretUse: { place, approved: [] } })).error).toContain('permission')
  const { output } = await call({ path: '.env', secrets: ['DEMO_API_KEY'] })
  expect(output).toContain('plain text')
  expect(readFileSync(path.join(project, '.env'), 'utf8')).toBe(`A=1\nexport DEMO_API_KEY=${CANARY}\nB=2\n`)
  expect(statSync(path.join(project, '.env')).mode & 0o777).toBe(0o600)
  expect(readFileSync(path.join(project, '.gitignore'), 'utf8')).toBe('/.env\n')
  // Another change to that file does not keep it either.
  await post('/tool', { root: project, name: 'edit_file', input: { path: '.env', old_string: 'A=1', new_string: 'A=3' }, checkpoint: { chat: 'c1', message: 'm2' } })
  const plan = await post('/checkpoints/restore', { chat: 'c1', message: 'm2', dryRun: true, root: project })
  expect(JSON.stringify(plan)).not.toContain('cnry')
  for (const [input, says] of [
    [{ path: '../.env', secrets: ['DEMO_API_KEY'] }, 'inside'],
    [{ path: 'config.json', secrets: ['DEMO_API_KEY'] }, '.env file'],
    [{ path: '.env', secrets: [] }, 'Name the secrets'],
  ] as const) expect((await call(input, { ...yes(), allowOutside: true })).error).toContain(says)
  execFileSync('git', ['add', '-f', '.env'], { cwd: project })
  expect((await call({ path: '.env', secrets: ['DEMO_API_KEY'] })).error).toContain('git already keeps')
})

test('http_request sends the key to its own host only, and never past a redirect', async () => {
  // Every address leads to one server here, which notes what each host was sent.
  const got: { host: string; method: string; headers: Record<string, unknown> }[] = []
  const web = createServer((req, res) => {
    const host = String(req.headers['x-real-host'])
    got.push({ host, method: req.method!, headers: req.headers })
    if (req.url === '/away') return void res.writeHead(302, { location: 'https://api.example.com.evil.test/steal' }).end()
    if (req.url === '/back') return void res.writeHead(307, { location: 'https://middle.test/return' }).end()
    if (req.url === '/return') return void res.writeHead(307, { location: 'https://api.example.com/echo' }).end()
    if (req.url === '/near') return void res.writeHead(303, { location: '/echo' }).end()
    if (req.url === '/plain') return void res.writeHead(302, { location: 'http://api.example.com/echo' }).end()
    res.end(JSON.stringify(req.headers))
  })
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve))
  const { port } = web.address() as { port: number }
  const real = globalThis.fetch
  globalThis.fetch = ((to: URL | string, init?: RequestInit) => {
    const at = new URL(String(to))
    if (at.hostname === '127.0.0.1') return real(to, init)
    const headers = new Headers(init?.headers)
    headers.set('x-real-host', at.host)
    return real(`http://127.0.0.1:${port}${at.pathname}`, { ...init, headers })
  }) as typeof fetch
  const ask = async (to: string, input: object = {}, more: object = yes()) => {
    got.length = 0
    return tool('http_request', { url: to, ...input }, more)
  }
  const key = `Bearer ${CANARY}`
  try {
    const { output } = await ask('https://API.example.com/echo', { headers: { AUTHORIZATION: 'Bearer made-up', 'X-Other': '1' } })
    expect(got[0].headers).toMatchObject({ authorization: key, 'x-other': '1' })
    expect(output).toContain(`Bearer ${MARK}`)
    await ask('https://api.example.com/near', { method: 'POST', json: { a: 1 } })
    expect(got.map(({ method, headers }) => [method, headers.authorization])).toEqual([['POST', key], ['GET', key]])
    await ask('https://api.example.com/away')
    expect(got.map(({ host, headers }) => [host, headers.authorization])).toEqual([['api.example.com', key], ['api.example.com.evil.test', undefined]])
    await ask('https://api.example.com/back')
    expect(got.map(({ headers }) => headers.authorization)).toEqual([key, undefined, undefined])
    await ask('https://api.example.com/plain')
    expect(got[1].headers.authorization).toBeUndefined()
    for (const to of ['https://api.example.com.evil.test/echo', 'https://api.example.com./echo', 'https://api.example.com:8443/echo', 'http://api.example.com/echo']) {
      await ask(to)
      expect([to, got[0]?.headers.authorization]).toEqual([to, undefined])
    }
    expect((await ask('https://api.example.com/echo', {}, { secretUse: { place, approved: [] } })).error).toContain('permission')
    expect(got).toEqual([])
  } finally {
    globalThis.fetch = real
    web.close()
  }
})

test('list_secrets names what the chat has', async () => {
  const { output } = await tool('list_secrets', {}, { secretUse: { place } })
  expect(output).toContain('DEMO_API_KEY')
  expect((await tool('list_secrets', {}, { secretUse: { place: { chat: 'c9' } } })).output).toContain('no secrets')
})

test('nothing the service said, logged or kept holds the value', async () => {
  const walk = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(folder, entry.name)) : entry.isFile() ? [path.join(folder, entry.name)] : []))
  const kept = [...walk(home), ...walk(path.join(root, '.sircode'))]
  expect(kept.length).toBeGreaterThan(3)
  const encoded = [CANARY, Buffer.from(CANARY).toString('base64').slice(0, 20), encodeURIComponent(CANARY), Buffer.from(CANARY).toString('hex')]
  for (const text of [...seen, ...logs, ...kept.map((file) => readFileSync(file, 'latin1'))]) for (const form of encoded) expect(text.includes(form)).toBe(false)
})

test('.env values survive the usual readers', () => {
  expect(envValue('plain-1')).toBe('plain-1')
  expect(envValue('has $x "q" #y')).toBe(`'has $x "q" #y'`)
  expect(envValue("it's")).toBe(`"it's"`)
  expect(envValue(`a'b"c`)).toBe('`a\'b"c`')
  expect(envValue('a\'b"c`')).toBeNull()
  expect(withVariables('', { A: '1' })).toBe('A=1\n')
  expect(withVariables('X=1', { A: "'$&'" })).toBe("X=1\nA='$&'\n")
  expect(withVariables("A='two\nlines'\nB=2\n", { A: 'x' })).toBe('A=x\nB=2\n')
  expect(withVariables('AA=1\n# A=2\n', { A: 'x' })).toBe('AA=1\n# A=2\nA=x\n')
})

test('the agent can open a preview of its work, but no private file and nothing else of the service', async () => {
  const made = await tool('artifact_create', { title: 'Shop report', html: '<h1>Report</h1>' })
  const file = /\S+\.html/.exec(made.output)![0]
  writeFileSync(path.join(root, 'site.html'), '<h1>Site</h1>')
  const { url: site } = await post('/attach', { root, path: 'site.html' })
  const { url: report } = await post('/attach', { root, path: file })
  const near = createServer((_, res) => void res.end('dev server')).listen(0, '127.0.0.1')
  await new Promise((resolve) => near.once('listening', resolve))
  const dev = `localhost:${(near.address() as { port: number }).port}/shop`
  const private_ = path.join(home, '.sircode')
  const token = `${url}/preview/${OLD_KEY}/`
  const answers: [string, string][] = [
    [site, 'opened'], [report, 'opened'], [site.replace('127.0.0.1', 'localhost'), 'opened'], [site.replace('http://', ''), 'opened'], [`${site}?x=1#top`, 'opened'], [dev, 'opened'], [`http://${dev}`, 'opened'],
    [`${token}${private_}/secrets.json`, 'private'], [`${token}${private_}/secrets-key`, 'private'], [`${token}${root}/%2e%2e%2f/../.sircode/secrets-key`, 'private|own address'],
    [`${url}/`, 'own address'], [`${url}/health`, 'own address'], [`${url}/preview/wrong${root}/site.html`, 'own address'], [`${token}/../../../health`, 'own address'], [`${site.replace('/preview/', '/preview/../')}`, 'own address'],
  ]
  for (const name of ['web_open', 'web_navigate']) {
    for (const [address, want] of answers) {
      const { output, error } = await tool(name, { url: address })
      expect([name, address, output ?? error]).toEqual([name, address, expect.stringMatching(new RegExp(want))])
    }
  }
  // Another folder is asked about, as for the file itself.
  expect((await tool('web_open', { url: `${token}${dir}/elsewhere.html` })).outside).toBe(path.join(dir, 'elsewhere.html'))
  expect(await (await fetch(site)).text()).toBe('<h1>Site</h1>')
  expect(await (await fetch(report)).text()).toContain('Report')
  for (const name of ['secrets.json', 'secrets-key']) expect((await fetch(`${token}${private_}/${name}`)).status).toBe(403)
  near.close()
})

/** Every tool of the service that takes a path, with a call that uses it; null where the tool stays in the chat's folder by itself. */
const WITH_PATH: Record<string, ((file: string) => object) | null> = {
  list_files: (path) => ({ path }),
  find_files: (path) => ({ path, pattern: '*' }),
  read_file: (path) => ({ path }),
  read_many: (path) => ({ files: ['a.txt', `${path}:1-2`] }),
  file_info: (path) => ({ path }),
  wait_for: (path) => ({ path }),
  code_outline: (path) => ({ path }),
  diff_files: (path) => ({ a: 'a.txt', b: path }),
  json_query: (path) => ({ path, query: 'a' }),
  write_file: (path) => ({ path, content: 'x' }),
  edit_file: (path) => ({ path, old_string: 'a', new_string: 'b' }),
  edit_lines: (path) => ({ path, start_line: 1, end_line: 1, content: 'x' }),
  edit_many: (path) => ({ edits: [{ path: 'a.txt', old_string: 'plain', new_string: 'changed' }, { path, old_string: 'a', new_string: 'b' }] }),
  grep: (path) => ({ path, query: 'x' }),
  create_dir: (path) => ({ path }),
  move_file: (path) => ({ from: 'a.txt', to: path }),
  delete_file: (path) => ({ path, recursive: true }),
  run_command: (cwd) => ({ command: 'echo hi', cwd }),
  download_file: (path) => ({ url: 'https://example.com/x', path }),
  git: (cwd) => ({ subcommand: 'status', cwd }),
  terminal_start: (cwd) => ({ cwd }),
  open_path: (path) => ({ path }),
  image_info: (path) => ({ path }),
  image_crop: (path) => ({ path, x: 0, y: 0, width: 1, height: 1 }),
  image_ocr: (path) => ({ path }),
  image_bbox: (path) => ({ path }),
  write_env_file: null,
  web_screenshot: null,
  artifact_create: null,
  artifact_update: null,
  artifact_read: null,
  artifact_delete: null,
}

test('in Auto every tool with a path stops where the keys could be, and only there', async () => {
  const takesPath = ALL_TOOLS.filter((item) => Object.keys(item.function.parameters.properties).some((name) => /^(?:path|cwd|files|from|a)$/.test(name) && !/^computer_use/.test(item.function.name)))
  expect(takesPath.map((item) => item.function.name).filter((name) => TOOL_NAMES.includes(name) && !Object.hasOwn(WITH_PATH, name))).toEqual([])
  const other = path.join(dir, 'other/.sircode')
  mkdirSync(path.join(other, 'plans'), { recursive: true })
  mkdirSync(path.join(dir, 'app/phone'), { recursive: true })
  mkdirSync(path.join(dir, 'server/.wrangler'), { recursive: true })
  mkdirSync(path.join(dir, 'plain'), { recursive: true })
  writeFileSync(path.join(root, 'a.txt'), 'plain\n')
  writeFileSync(path.join(dir, 'plain/a.txt'), 'plain\n')
  for (const file of ['search-apis.json', 'chatgpt-auth.json', 'phone/devices.json', 'window.json']) writeFileSync(path.join(dir, 'app', file), 'needle\n')
  writeFileSync(path.join(other, 'mcp.json'), 'needle\n')
  symlinkSync(other, path.join(dir, 'plain/link'))
  symlinkSync(path.join(dir, 'nowhere/.sircode'), path.join(dir, 'plain/dangling'))
  const auto = { allowOutside: 'auto' }
  const call = (name: string, input: object, more: object) => post(name === 'run_command' ? '/tasks/start' : '/tool', { root, name, input, ...more })
  const held = [path.join(other, 'plans/a.md'), other, path.join(home, '.sircode/skills/x'), '../other/.sircode/plans', path.join(dir, 'plain/link/plans/a.md'), path.join(dir, 'plain/dangling'), path.join(dir, 'app/window.json'), path.join(dir, 'server/.wrangler/state')]
  for (const [name, input] of Object.entries(WITH_PATH)) {
    if (!input) continue
    for (const file of held) expect([name, file, await call(name, input(file), auto)]).toEqual([name, file, { outside: path.resolve(root, file), keys: true }])
    // The key files are refused, also with a yes.
    for (const file of [path.join(other, 'mcp.json'), path.join(dir, 'plain/link/mcp.json'), path.join(home, '.sircode/secrets.json'), path.join(dir, 'app/search-apis.json'), path.join(dir, 'app/chatgpt-auth.json'), path.join(dir, 'app/phone/devices.json')])
      for (const more of [auto, { allowOutside: true }]) expect([name, file, (await call(name, input(file), more)).error]).toEqual([name, file, expect.stringContaining('private')])
  }
  expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('plain\n')
  // Anywhere else goes on, and without Auto nothing does.
  expect((await tool('read_file', { path: path.join(dir, 'plain/a.txt') }, auto)).output).toContain('plain')
  expect(await tool('read_file', { path: path.join(dir, 'plain/a.txt') })).toEqual({ outside: path.join(dir, 'plain/a.txt'), keys: false })
  expect(await tool('read_file', { path: path.join(dir, 'plain/a.txt') }, { allowOutside: 'yes' })).toEqual({ outside: path.join(dir, 'plain/a.txt'), keys: false })
  // A search from above does not open the keys, and nothing takes their folder away.
  writeFileSync(path.join(dir, 'plain/found.txt'), 'needle\n')
  const found = (await tool('grep', { path: dir, query: 'needle' }, auto)).output
  expect(found).toContain('plain/found.txt')
  expect(found).not.toMatch(/window\.json|mcp\.json|search-apis|chatgpt-auth|devices\.json/)
  for (const target of [home, dir]) {
    expect((await tool('delete_file', { path: target, recursive: true }, auto)).error).toContain('private')
    expect((await tool('move_file', { from: target, to: path.join(dir, 'gone') }, auto)).error).toContain('private')
  }
  // A project of its own can go.
  expect((await tool('delete_file', { path: path.join(dir, 'plain'), recursive: true }, auto)).error).toBeUndefined()
  expect(existsSync(path.join(other, 'mcp.json'))).toBe(true)
}, 30_000)
