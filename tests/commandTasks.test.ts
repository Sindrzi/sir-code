import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { createTaskManager } from '../electron/tasks.mjs'
import { TEST_KEY } from './localKeyFixture'

const dir = mkdtempSync(path.join(tmpdir(), 'sircode-tasks-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const make = () => createTaskManager({ dir })
/** How long a busy machine may take. A wait ends as soon as what it waits for is there. */
const LONG = 30_000
setDefaultTimeout(2 * LONG)
const until = async (check: () => boolean) => {
  for (const end = Date.now() + LONG; !check() && Date.now() < end; ) await Bun.sleep(25)
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    // A killed child nobody has reaped yet still answers the signal.
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'))
  } catch {
    return false
  }
}

test('runs a command and keeps its output in a log', async () => {
  const tasks = make()
  const { id, logPath } = await tasks.start({ command: 'echo hi; echo bad >&2; exit 3', cwd: dir, timeoutMs: LONG, keep: true })
  const done = await tasks.wait(id, LONG)
  expect(done).toMatchObject({ state: 'exited', exitCode: 3 })
  expect(done.stdout.trim()).toBe('hi')
  expect(done.stderr.trim()).toBe('bad')
  expect(readFileSync(logPath, 'utf8')).toContain('hi')
})

test('stop kills the process tree', async () => {
  const tasks = make()
  const { id } = await tasks.start({ command: 'sleep 300 & echo $!; sleep 300', cwd: dir, timeoutMs: 300_000 })
  let child = 0
  await until(() => (child = Number(tasks.status(id)!.tail.trim())) > 0)
  expect(alive(child)).toBe(true)
  expect(tasks.stop(id)).toBe(true)
  expect((await tasks.wait(id, LONG)).state).toBe('killed')
  await until(() => !alive(child))
  expect(alive(child)).toBe(false)
  expect(tasks.stop(id)).toBe(false)
})

test('timeout kills and says so', async () => {
  const tasks = make()
  const { id } = await tasks.start({ command: 'sleep 300', cwd: dir, timeoutMs: 300 })
  expect((await tasks.wait(id, LONG)).state).toBe('timeout')
})

test('extend moves the deadline and keeps the log', async () => {
  const tasks = make()
  const { id, logPath } = await tasks.start({ command: 'sleep 0.6; echo late', cwd: dir, timeoutMs: 300 })
  expect(tasks.extend(id, LONG)).toBe(true)
  expect(await tasks.wait(id, LONG)).toMatchObject({ state: 'exited', exitCode: 0 })
  expect(readFileSync(logPath, 'utf8')).toContain('late')
})

test('tail holds the last 4000 characters', async () => {
  const tasks = make()
  const { id } = await tasks.start({ command: `printf 'x%.0s' $(seq 1 5000); printf END`, cwd: dir, timeoutMs: LONG })
  const { tail } = await tasks.wait(id, LONG)
  expect(tail.length).toBe(4_000)
  expect(tail.endsWith('END')).toBe(true)
})

test('a foreground command leaves no log behind', async () => {
  const tasks = make()
  const { id, logPath } = await tasks.start({ command: 'echo hi', cwd: dir, timeoutMs: LONG })
  await tasks.wait(id, LONG)
  expect(existsSync(logPath)).toBe(false)
})

test('wait gives up without stopping the command', async () => {
  const tasks = make()
  const { id } = await tasks.start({ command: 'sleep 300', cwd: dir, timeoutMs: 300_000 })
  expect((await tasks.wait(id, 100)).state).toBe('running')
  tasks.stop(id)
})

test('a task cut off by a restart reads as killed', () => {
  writeFileSync(path.join(dir, 'cmd-old.json'), JSON.stringify({ id: 'cmd-old', command: 'sleep 9', state: 'running', exitCode: null, logPath: path.join(dir, 'cmd-old.log') }))
  expect(make().status('cmd-old')?.state).toBe('killed')
  expect(make().status('nope')).toBeNull()
})

test('the service starts, reports and stops a command', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sircode-service-'))
  // It takes a free port by itself, and knows it as its own.
  const service = await startAgentService({ key: TEST_KEY, root, port: 0 })
  const { port } = service
  const call = async (route: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      headers: { 'x-sircode-key': TEST_KEY, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    return (await response.json()) as Record<string, unknown>
  }
  try {
    const plain = await call('/tool', { name: 'run_command', input: { command: 'echo hi' } })
    expect(plain.output).toBe('$ echo hi\nin .\n\nhi\n\nexit code 0')
    expect(new URL(service.previewUrl(path.join(root, 'a.html'))).port).toBe(String(port))
    expect((await call('/tool', { name: 'fetch_url', input: { url: `http://127.0.0.1:${port}/health` } })).error).toContain("Sir Code's own address")
    const quick = await call('/tasks/start', { input: { command: 'echo hi' }, timeoutMs: LONG, keep: true })
    const done = await call(`/tasks/${quick.id}?wait=${LONG}`)
    expect(done).toMatchObject({ state: 'exited', exitCode: 0, output: '$ echo hi\nin .\n\nhi\n\nexit code 0' })
    expect(String(done.logPath).startsWith(path.join(root, '.sircode', 'tasks'))).toBe(true)
    const slow = await call('/tasks/start', { input: { command: 'sleep 300' }, timeoutMs: 300_000 })
    expect((await call(`/tasks/${slow.id}/stop`, {})).stopped).toBe(true)
    expect((await call(`/tasks/${slow.id}`)).state).toBe('killed')
    expect((await call('/tasks/start', { input: { command: 'ls', cwd: '/' } })).outside).toBe('/')
  } finally {
    await service.close()
    rmSync(root, { recursive: true, force: true })
  }
})
