// Several commands in one run_command call: how they run, what the model reads
// back, and that nothing which judges a call overlooks one of them.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import { commandProblem, commandsOf, commandText, readCommandEnds } from '../src/shared/commandList'
import { runCall, type CallHost } from '../src/worker/callRunner'
import { commandOffers } from '../src/worker/commandRules'
import type { Env } from '../src/worker/env'
import { toolsGuide } from '../src/worker/toolGuide'
import { ALL_TOOLS } from '../src/worker/tools'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-list-')))
const root = path.join(dir, 'repo')
const env = { SIRCODE_LOCAL_KEY: TEST_KEY } as Env
let service: { port: number; close(): Promise<void> }

beforeAll(async () => {
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home') })
  env.SIRCODE_FILES_URL = `http://127.0.0.1:${service.port}`
})
afterAll(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

const call = async (route: string, body?: unknown) =>
  (await (
    await fetch(`${env.SIRCODE_FILES_URL}${route}`, {
      headers: { 'x-sircode-key': TEST_KEY, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
  ).json()) as Record<string, any>
const run = (input: object) => call('/tool', { name: 'run_command', input })
const made = (name: string) => existsSync(path.join(root, name))
const alive = (pid: number) => {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'))
  } catch {
    return false
  }
}

const WRONG: object[] = [
  {},
  { command: null },
  { command: ' ' },
  { command: ['ls'] },
  { command: 'ls', commands: ['ls'] },
  { command: '', commands: ['ls'] },
  { commands: [] },
  { commands: 'ls' },
  { commands: { 0: 'ls', length: 1 } },
  { commands: ['ls', ''] },
  { commands: ['ls', 5] },
  { commands: ['ls', null] },
  { commands: ['ls', ['rm', 'x']] },
  { commands: ['ls', { command: 'rm x' }] },
  { commands: ['ls', 'a\0b'] },
  { commands: Array(21).fill('ls') },
  { commands: ['ls'], mode: 'all' },
]

// --- Reading a call -------------------------------------------------------

test('one command or a list of up to twenty is read', () => {
  expect(commandsOf({ command: ' ls ' })).toEqual(['ls'])
  expect(commandsOf({ command: null, commands: ['ls', ' pwd '] })).toEqual(['ls', 'pwd'])
  expect(commandsOf({ commands: Array(20).fill('ls'), mode: 'parallel' })).toHaveLength(20)
  expect(commandText(['ls'])).toBe('ls')
  expect(commandText(['ls', 'pwd'])).toBe('1. ls\n2. pwd')
})

test.each(WRONG)('refused by the helper and by the service, and nothing runs: %j', async (input) => {
  expect(commandProblem(input)).toEqual(expect.any(String))
  expect(() => commandsOf(input)).toThrow()
  expect((await run(input)).error).toBe(commandProblem(input))
  expect((await call('/tasks/start', { input, timeoutMs: 5_000 })).error).toBe(commandProblem(input))
})

// --- Running --------------------------------------------------------------

test('one command answers as before, also as a list of one', async () => {
  const plain = '$ echo hi; echo bad >&2; exit 3\nin .\n\nhi\n\nstderr:\nbad\n\nexit code 3'
  expect((await run({ command: 'echo hi; echo bad >&2; exit 3' })).output).toBe(plain)
  expect((await run({ commands: ['echo hi; echo bad >&2; exit 3'] })).output).toBe(plain)
})

test('a list stops at the first error and says what was not run', async () => {
  const { output } = await run({ commands: ['echo one', 'echo two >&2; exit 4', 'touch after-error'] })
  expect(output).toBe(
    'Commands: 1 exit code 0 · 2 exit code 4 · 3 not run\nin .\n\n[1] $ echo one\none\n\nexit code 0\n\n[2] $ echo two >&2; exit 4\nstderr:\ntwo\n\nexit code 4\n\n[3] $ touch after-error\nnot run',
  )
  expect(made('after-error')).toBe(false)
  expect(readCommandEnds(output, 3)).toEqual(['exit code 0', 'exit code 4', 'not run'])
  expect(readCommandEnds(output, 2)).toBeNull()
})

test('continue runs them all', async () => {
  const { output } = await run({ commands: ['exit 2', 'echo still'], mode: 'continue' })
  expect(output).toStartWith('Commands: 1 exit code 2 · 2 exit code 0\n')
  expect(output).toContain('[1] $ exit 2\n(no output)\n\nexit code 2')
  expect(output).toContain('still')
})

test('parallel runs at once and answers in the given order', async () => {
  // Each waits for a file the other makes, so one after another would never end.
  const wait = (own: string, other: string) => `touch ${own}; until [ -e ${other} ]; do sleep 0.02; done; echo ${own}`
  const { output } = await run({ commands: [`${wait('p1', 'p2')}; sleep 0.2`, wait('p2', 'p1')], mode: 'parallel', timeout_seconds: 10 })
  expect(output).toStartWith('Commands: 1 exit code 0 · 2 exit code 0\n')
  expect(output.indexOf('\np1\n')).toBeGreaterThan(0)
  expect(output.indexOf('\np2\n')).toBeGreaterThan(output.indexOf('\np1\n'))
})

test('cwd holds for every command, and cd for none after it', async () => {
  await run({ command: 'mkdir -p sub/deep' })
  const { output } = await run({ commands: ['cd deep && pwd', 'pwd'], cwd: 'sub' })
  expect(output).toContain(`${path.join(root, 'sub/deep')}\n\nexit code 0`)
  expect(output).toContain(`[2] $ pwd\n${path.join(root, 'sub')}\n`)
})

test('the deadline is for the whole list', async () => {
  const { output } = await run({ commands: ['echo first', 'sleep 20', 'touch too-late'], timeout_seconds: 1 })
  expect(output).toStartWith('Commands: 1 exit code 0 · 2 stopped after 1s (timeout) · 3 not run\n')
  expect(output).toContain('[2] $ sleep 20\n(no output)\n\nstopped after 1s (timeout)\n')
  await Bun.sleep(100)
  expect(made('too-late')).toBe(false)
})

test('stopping ends every command that runs', async () => {
  const { id } = await call('/tasks/start', { input: { commands: ['echo $$; sleep 30', 'echo $$; sleep 30'], mode: 'parallel' }, timeoutMs: 60_000 })
  let pids: number[] = []
  for (let n = 0; n < 100 && pids.length < 2; n++) {
    await Bun.sleep(20)
    pids = ((await call(`/tasks/${id}`)).tail.match(/^\d+$/gm) ?? []).map(Number)
  }
  expect(pids.map(alive)).toEqual([true, true])
  await call(`/tasks/${id}/stop`, {})
  await Bun.sleep(100)
  expect(pids.map(alive)).toEqual([false, false])
  const done = await call(`/tasks/${id}?wait=2000`)
  expect(done.state).toBe('killed')
  expect(done.output).toStartWith('Commands: 1 stopped before it finished · 2 stopped before it finished\n')
})

/** The log of a list, once it has ended. */
async function logOf(input: object): Promise<string> {
  const { id, logPath } = await call('/tasks/start', { input, timeoutMs: 15_000, keep: true })
  await call(`/tasks/${id}?wait=15000`)
  return readFileSync(logPath, 'utf8')
}

test('the log of a parallel list says whose output it is, also when they take turns', async () => {
  const until = (file: string) => `until [ -e ${file} ]; do sleep 0.02; done; sleep 0.3`
  // The first leaves its line open, and the second writes into the gap.
  const one = `printf a1; touch t1; ${until('t2')}; echo a2; echo a3`
  const two = `${until('t1')}; echo b1; touch t2`
  expect(await logOf({ commands: [one, two], mode: 'parallel' })).toBe(`[1] $ ${one}\n[2] $ ${two}\n[1] …\na1\n[2] …\nb1\n[1] …\na2\na3\n`)
})

test('in the log every command starts on its own line, and one alone is not marked', async () => {
  expect(await logOf({ commands: ['printf x', 'echo y; echo z'] })).toBe('[1] $ printf x\nx\n[2] $ echo y; echo z\ny\nz\n')
  expect(await logOf({ command: 'printf x; echo y' })).toBe('xy\n')
})

test('long outputs share the room, and a short one is whole', async () => {
  const long = `node -e "process.stdout.write('x'.repeat(60000))"`
  const { output } = await run({ commands: [...Array(5).fill(long), 'echo short'] })
  expect(output.length).toBeLessThan(50_000)
  expect(output.match(/\[cut: /g)).toHaveLength(5)
  expect(output).toContain('[6] $ echo short\nshort\n')
})

test('one command that names the keys stops the whole list', async () => {
  expect((await run({ commands: ['touch before-keys', 'cat ~/.sircode/secrets.json'] })).error).toContain('private')
  expect(made('before-keys')).toBe(false)
})

// --- As the reply runs it -------------------------------------------------

const host = (saved: { path: string; content: string }[] = []) =>
  ({
    target: { env },
    folder: root,
    stopped: () => false,
    paused: () => false,
    detached: () => false,
    setDetachable: () => {},
    auto: false,
    askOutside: async () => ({ refusal: 'No.' }),
    exec: async (_: string, input: { path: string; content: string }) => {
      saved.push(input)
      return { output: `Created ${input.path}.` }
    },
  }) as unknown as CallHost

test('output_file takes the whole result, and the answer says how each ended', async () => {
  const saved: { path: string; content: string }[] = []
  const { output } = await runCall(host(saved), 'run_command', { commands: ['echo one', 'exit 5', 'echo three'], output_file: 'auto' })
  expect(output).toBe(`Result saved, not shown. Created ${saved[0].path}.\nCommands: 1 exit code 0 · 2 exit code 5 · 3 not run`)
  expect(saved[0].content).toContain('[1] $ echo one\none\n')
  expect(readCommandEnds(output!, 3)).toEqual(['exit code 0', 'exit code 5', 'not run'])
  // What a command prints is never taken for how the list ended.
  expect(readCommandEnds('$ x\nin .\n\nCommands: 1 exit code 0 · 2 exit code 0', 2)).toBeNull()
})

test('a call that is wrong does not reach the service', async () => {
  for (const input of WRONG) expect(await runCall({} as CallHost, 'run_command', input)).toEqual({ error: commandProblem(input)! })
})

// --- What the card offers -------------------------------------------------

test('an offered rule covers every command, or none is offered', () => {
  const matches = (lines: string[]) => commandOffers(lines).map((offer) => offer.matches)
  expect(matches(['bun test a.ts', 'git status', 'bun test b.ts'])).toEqual([
    ['bun test a.ts', 'git status', 'bun test b.ts'],
    ['bun test *', 'git status *'],
  ])
  expect(matches(['git status', 'rm -rf x'])).toEqual([])
  expect(matches(['git status', 'echo $HOME'])).toEqual([])
  // Too many to name one by one, but one beginning covers them.
  expect(matches(['a', 'b', 'c', 'd', 'e'].map((name) => `bun test ${name}.ts`))).toEqual([['bun test *']])
})

// --- Nobody reads less than all of it -------------------------------------

test('whatever reads a command of a call reads all of them', () => {
  const files = [
    ...(readdirSync('src', { recursive: true }) as string[]).map((file) => path.join('src', file)),
    ...readdirSync('electron').map((file) => path.join('electron', file)),
  ].filter((file) => /\.(ts|tsx|mjs)$/.test(file))
  const reads = (pattern: RegExp) => files.filter((file) => pattern.test(readFileSync(file, 'utf8'))).map((file) => file.replaceAll('\\', '/')).sort()

  expect(reads(/\b(commandsOf|readCommands)\(/)).toEqual([
    'electron/agent-service.mjs',
    'src/app/components/CallInput.tsx',
    'src/app/components/ToolCallCard.tsx',
    'src/shared/commandList.ts',
    'src/worker/callRunner.ts',
    'src/worker/notify.ts',
    'src/worker/planMode.ts',
    'src/worker/rules.ts',
    'src/worker/secrets.ts',
    'src/worker/waitCall.ts',
    'src/worker/waiting.ts',
  ])
  // A field `command` taken from an input by hand.
  expect(reads(/\b(input|record|args|given|unknown>\))\??\.command\b|\[['"]command['"]\]|\{[^{}\n]*\bcommand\b[^{}\n]*\}\)? *(=>|= *\(?(input|record|args)\b)/)).toEqual([
    // Claude Code's own terminal tool, which takes one line and no list.
    'electron/agent-service.mjs',
    'electron/claude-agent.mjs',
    'src/shared/commandList.ts',
    'src/worker/claudeAgent.ts',
    // What the person typed after "!": one line, and typing it was the approval.
    'src/worker/routes/shell.ts',
  ])
})

test('the model is told how a list works, and that the terminal is an equal choice', () => {
  const { description, parameters } = ALL_TOOLS.find((tool) => tool.function.name === 'run_command')!.function
  expect(description).toContain('does not carry over')
  expect(description).toContain('leaves running in the background')
  expect(Object.keys(parameters.properties as object)).toEqual(['command', 'commands', 'mode', 'cwd', 'timeout_seconds', 'secrets'])
  expect(toolsGuide()).toContain('whichever does the work with fewer calls')
  expect(toolsGuide()).not.toContain('for single steps')
})
