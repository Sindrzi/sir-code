// wait_for in whole replies: the real app, the real file service and a real MCP
// server, with a model that calls what the test wants.
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import type { ChatEvent } from '../src/shared/types'
import { settleTasks } from '../src/worker/backgroundTasks'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { planAllows } from '../src/worker/planMode'
import { readWait, waitedCall } from '../src/worker/waitCall'
import { replies } from '../src/worker/replyRegistry'
import { happened, type Look } from '../src/worker/waiting'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const OWNER = 'dev-user'
let asked: { messages: { role: string; content: string }[] }[] = []
let calls: { name: string; input: object }[] = []
let turn = 0
const model = Bun.serve({
  port: 0,
  async fetch(request) {
    if (!request.url.endsWith('/chat/completions')) return new Response('', { status: 404 })
    const body = (await request.json()) as (typeof asked)[number] & { tools?: unknown[] }
    if (!body.tools?.length) return Response.json({ choices: [{ message: { content: 'A title' } }] })
    asked.push(body)
    const next = calls.shift()
    return Response.json({ choices: [{ message: next ? { tool_calls: [{ id: `c${++turn}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.input) } }] } : { content: 'Done.' } }] })
  },
})

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-wait-')))
const root = path.join(dir, 'home/workspace')
const at = (name: string) => path.join(root, name)
/** What the stand-in for Roblox Studio says its mode is. */
const mode = path.join(dir, 'mode.txt')
mkdirSync(path.join(dir, 'home/.sircode'), { recursive: true })
mkdirSync(root, { recursive: true })
writeFileSync(
  path.join(dir, 'studio.mjs'),
  `import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const answer = ({ method, params }) =>
  method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'studio', version: '1' } }
  : method === 'tools/list' ? { tools: [{ name: 'get_studio_mode', description: 'The mode', inputSchema: { type: 'object', properties: {} } }] }
  : { content: [{ type: 'text', text: readFileSync(${JSON.stringify(mode)}, 'utf8') }] }
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)
  if (message.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answer(message) }))
}
`,
)
writeFileSync(path.join(dir, 'home/.sircode/mcp.json'), JSON.stringify({ mcpServers: { studio: { command: process.execPath, args: [path.join(dir, 'studio.mjs')] } } }))
const service: { port: number; close(): Promise<void> } = await startAgentService({ key: TEST_KEY, root, home: path.join(dir, 'home'), port: 0, log() {} })
afterAll(async () => {
  model.stop(true)
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

let db = memoryD1()
const env = () => ({ DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1`, SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}` }) as unknown as Env
const waitUntil = (promise: Promise<unknown>) => void promise.catch(() => {})
const send = (route: string, json: unknown) =>
  app.fetch(new Request(`http://sir.test/api${route}`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json' }, body: JSON.stringify(json) }), env(), { waitUntil, passThroughOnException() {} } as unknown as ExecutionContext)

/** One message and its whole reply; every card is answered with yes. */
async function reply(content: string, approvals = 'auto') {
  await idle()
  const response = await send('/chat', { conversationId: 'chat', content, approvals })
  const cards: Extract<ChatEvent, { type: 'approval' }>['approval'][] = []
  let rest = ''
  for await (const value of response.body!.pipeThrough(new TextDecoderStream() as never) as unknown as AsyncIterable<string>) {
    const parts = (rest + value).split('\n\n')
    rest = parts.pop()!
    for (const part of parts.filter((each) => each.startsWith('data:'))) {
      const event = JSON.parse(part.slice(5)) as ChatEvent
      if (event.type !== 'approval') continue
      cards.push(event.approval)
      await send(`/approvals/${event.approval.id}`, { decision: 'approve' })
    }
  }
  return cards
}
const wait = async (input: object, approvals?: string) => {
  calls = [{ name: 'wait_for', input: { what: 'the event', every_seconds: 1, ...input } }]
  const cards = await reply('Wait', approvals)
  return { cards, result: asked.at(-1)!.messages.filter((message) => message.role === 'tool').at(-1)!.content }
}
const tasks = async () => (await db.prepare(`SELECT * FROM background_tasks ORDER BY started_at`).all<{ id: string; kind: string; status: string; output: string; title: string }>()).results
const until = async <T>(check: () => T | Promise<T>): Promise<NonNullable<T>> => {
  for (let tries = 0; tries < 200; tries++) {
    const value = await check()
    if (value) return value as NonNullable<T>
    await Bun.sleep(50)
  }
  throw new Error('It never happened.')
}
/** Until a reply that a notice started is over. */
const idle = () => until(() => !replies.current('chat'))
/** The notice the model was woken with. */
const woken = () => until(() => asked.flatMap((request) => request.messages).find((message) => message.role === 'user' && String(message.content).includes('# Background task finished'))?.content)

beforeEach(async () => {
  asked = []
  calls = []
  db = memoryD1()
  // The first request makes the tables.
  await send('/conversations', {})
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('chat', ?1, 'Chat', 'gpt-5', 1, 1)`).bind(OWNER).run()
})
// No wait of one test looks on into the next.
afterEach(async () => {
  await db.prepare(`UPDATE background_tasks SET status = 'stopped'`).run().catch(() => {})
  await idle()
})

test('a new line in a log wakes the chat, and the old ones do not', async () => {
  writeFileSync(at('game.log'), 'ERROR from yesterday\n')
  const { result } = await wait({ path: 'game.log', until: 'new_line', pattern: 'error' })
  expect(result).toMatch(/^Waiting \(task id task-\w+\) for up to 2\.0 h: the event/)
  expect(await tasks()).toMatchObject([{ kind: 'wait', status: 'running', title: 'the event' }])
  const requests = asked.length
  appendFileSync(at('game.log'), 'all is well\nhalf a li')
  await Bun.sleep(1_500)
  expect(asked.length).toBe(requests)
  appendFileSync(at('game.log'), 'ne with an Error: x = 5\n')
  const notice = await woken()
  expect(notice).toContain('it happened')
  expect(notice).toContain('Line in game.log: half a line with an Error: x = 5')
  expect(notice).not.toContain('yesterday')
}, 20_000)

test('what is so already needs no wait', async () => {
  writeFileSync(at('ready.log'), 'Server ready on 3000\n')
  expect((await wait({ path: 'ready.log', pattern: 'ready on \\d+' })).result).toContain('Already so, no need to wait: the event\nLine in ready.log: Server ready on 3000')
  expect((await wait({ path: 'nowhere.txt', until: 'deleted' })).result).toContain('Already so')
  expect(await tasks()).toEqual([])
})

test('Play mode in Roblox Studio: the tool of a connector is asked until its answer is another', async () => {
  writeFileSync(mode, 'start_play')
  const { result, cards } = await wait({ tool: 'mcp__studio__get_studio_mode', input: {}, until: 'matches', pattern: '^stop$', every_seconds: 2 }, 'ask')
  expect(result).toStartWith('Waiting')
  // One question for the whole wait, and no rule is offered on it.
  expect(cards).toMatchObject([{ tool: 'wait_for' }])
  expect(cards[0].always).toBeUndefined()
  writeFileSync(mode, 'stop')
  expect(await woken()).toMatch(/It happened after \d+ s: the event\nstop$/)
}, 20_000)

test('a command, a folder, a file that comes and one that goes', async () => {
  mkdirSync(at('out'), { recursive: true })
  writeFileSync(at('lock'), 'x')
  rmSync(at('flag'), { force: true })
  for (const input of [
    // The word is in the command itself too, which is not what it printed.
    { tool: 'run_command', input: { command: 'cat flag || echo no' }, until: 'matches', pattern: 'flag up' },
    { tool: 'run_command', input: { command: 'test -f flag' }, until: 'succeeds' },
    { path: 'flag', until: 'created' },
    { path: 'lock', until: 'deleted' },
    { path: 'out', until: 'changed' },
  ]) expect((await wait(input)).result).toStartWith('Waiting')
  await Bun.sleep(1_200)
  expect((await tasks()).map((task) => task.status)).toEqual(Array(5).fill('running'))
  writeFileSync(at('flag'), 'flag up')
  writeFileSync(at('out/a.txt'), 'x')
  rmSync(at('lock'))
  const ended = await until(async () => { const all = await tasks(); return all.every((task) => task.status !== 'running') && all })
  expect(ended.map((task) => task.status)).toEqual(Array(5).fill('done'))
}, 30_000)

test('it ends by itself, or when it is stopped, and says so', async () => {
  await wait({ path: 'never', until: 'created', timeout_seconds: 1 })
  expect(await woken()).toMatch(/ended without it[\s\S]*It did not happen within 1 s[\s\S]*never is not there/)
  asked = []
  await wait({ path: 'never', until: 'created' })
  const { id } = (await tasks()).at(-1)!
  calls = [{ name: 'list_tasks', input: {} }, { name: 'task_stop', input: { task_id: id } }]
  await reply('Stop')
  expect(asked.at(-1)!.messages.at(-1)!.content).toContain('Stopped wait "the event"')
  writeFileSync(at('never'), 'x')
  await Bun.sleep(1_500)
  rmSync(at('never'))
  expect((await tasks()).at(-1)).toMatchObject({ status: 'stopped' })
}, 20_000)

test('a path outside the folder is asked about once, and the yes holds', async () => {
  const outside = path.join(dir, 'elsewhere.txt')
  const { cards } = await wait({ path: outside, until: 'created' }, 'ask')
  // Without a folder the chat has the whole computer.
  expect(cards).toEqual([])
  await db.prepare(`INSERT INTO projects (id, owner_sub, name, path, created_at, updated_at) VALUES ('p1', ?1, 'Shop', ?2, 1, 1)`).bind(OWNER, root).run()
  await db.prepare(`UPDATE conversations SET project_id = 'p1'`).run()
  await db.prepare(`UPDATE background_tasks SET status = 'stopped'`).run()
  const asks = await wait({ path: outside, until: 'created' }, 'ask')
  expect(asks.cards).toMatchObject([{ kind: 'outside', detail: outside }])
  expect(asks.result).toStartWith('Waiting')
  writeFileSync(outside, 'x')
  expect(await woken()).toContain('is there')
}, 20_000)

test('a wait does not outlive the app, and the chat hears of it', async () => {
  await wait({ path: 'never', until: 'created' })
  await db.prepare(`UPDATE background_tasks SET boot = 'before'`).run()
  await settleTasks({ env: env(), db, owner: OWNER, waitUntil })
  expect(await tasks()).toMatchObject([{ status: 'stopped', output: expect.stringContaining('wait again if it is still needed') }])
  expect((await db.prepare(`SELECT content FROM messages WHERE kind = 'task'`).first<{ content: string }>())!.content).toContain('was stopped')
})

test('a wait that cannot work is refused at once', async () => {
  for (const [input, why] of [
    [{}, 'either a path'],
    [{ path: 'a', tool: 'grep' }, 'either a path'],
    [{ tool: 'write_file', input: { path: 'a', content: 'x' } }, 'cannot repeat write_file'],
    [{ tool: 'wait_for', input: { path: 'a' } }, 'cannot repeat wait_for'],
    [{ tool: 'http_request', input: { url: 'http://127.0.0.1:1/', method: 'POST' } }, 'may only read'],
    [{ tool: 'run_command', input: { commands: ['a', 'b'] } }, 'one command'],
    [{ path: 'a', until: 'fails' }, 'until is one of'],
    [{ path: 'a', until: 'matches' }, 'needs a pattern'],
    [{ path: 'a', pattern: '(' }, 'valid regular expression'],
    [{ path: '.', pattern: 'x' }, 'folder has no lines'],
    [{ tool: 'mcp__studio__nothing', until: 'succeeds' }, 'no tool called'],
  ] as [object, string][]) expect([input, (await wait(input)).result]).toEqual([input, expect.stringContaining(why)])
  expect(await tasks()).toEqual([])
}, 20_000)

test('its permission is that of the call it repeats', async () => {
  const command = (line: string) => ({ tool: 'run_command', input: { command: line } })
  expect(waitedCall('wait_for', { path: 'a.log' })).toEqual({ name: 'file_info', input: { path: 'a.log' } })
  expect(waitedCall('read_file', { path: 'a.log' })).toBeNull()
  expect(planAllows('wait_for', command('git status'))).toBe(true)
  expect(planAllows('wait_for', command('npm install'))).toBe(false)
  expect(planAllows('wait_for', { tool: 'mcp__studio__get_studio_mode' })).toBe(false)
  expect(planAllows('wait_for', { tool: 'mcp__studio__get_studio_mode' }, new Set(['mcp__studio__get_studio_mode']))).toBe(true)
  // A file that no saved result may replace.
  expect(readWait({ tool: 'grep', input: { query: 'x', output_file: 'a.txt', run_in_background: true } })).toMatchObject({ call: { input: { query: 'x' } } })
  const { cards } = await wait({ ...command('touch made'), until: 'succeeds' }, 'ask')
  expect(cards).toMatchObject([{ tool: 'wait_for', input: { tool: 'run_command', input: { command: 'touch made' } } }])
})

test('a look that failed is no answer', () => {
  const look = (text: string, more: Partial<Look> = {}): Look => ({ ok: true, text, ...more })
  const gone = look('timed out', { ok: false, failed: true })
  expect(happened({ until: 'not_matches', pattern: 'play' }, look('play'), gone)).toBe(false)
  expect(happened({ until: 'changed', pattern: '' }, look('play'), gone)).toBe(false)
  expect(happened({ until: 'fails', pattern: '' }, look('play'), gone)).toBe(true)
  expect(happened({ until: 'not_matches', pattern: 'play' }, look('play'), look('stop'))).toBe(true)
})
