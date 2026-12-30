// Changing the mode while a reply or a helper works: the real app and the real
// file service, with a model that calls what the test wants.
import { afterAll, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { allowed, forPhone } from '../electron/remote/routes.mjs'
import type { ApprovalMode } from '../src/shared/config'
import type { ChatEvent, SubagentDetail } from '../src/shared/types'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const OWNER = 'dev-user'
const PIN = '2468'
type Call = { name: string; input: object }
let calls: Call[] = []
/** The helper's own calls, told apart by its task. */
let helperCalls: Call[] = []
/** What the model is given back, newest last. */
let asked: string[] = []
/** Runs before the model answers its next request with a tool. */
let beforeCall: (() => Promise<unknown>) | null = null
let turn = 0
const model = Bun.serve({
  port: 0,
  async fetch(request) {
    if (!request.url.endsWith('/chat/completions')) return new Response('', { status: 404 })
    const text = await request.text()
    if (!(JSON.parse(text) as { tools?: unknown[] }).tools?.length) return Response.json({ choices: [{ message: { content: 'A title' } }] })
    asked.push(text)
    const helper = text.includes('HELPER-TASK') && !text.includes('"spawn_subagent","arguments')
    const next = (helper ? helperCalls : calls).shift()
    if (!helper && beforeCall) {
      const first = beforeCall
      beforeCall = null
      await first()
    }
    return Response.json({ choices: [{ message: next ? { tool_calls: [{ id: `c${++turn}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.input) } }] } : { content: 'Done.' } }] })
  },
})

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-auto-mode-')))
const root = path.join(dir, 'home/workspace')
mkdirSync(root, { recursive: true })
const data = path.join(dir, 'appdata')
const service: { port: number; close(): Promise<void>; previewUrl(file: string): string } = await startAgentService({ key: TEST_KEY, root, home: path.join(dir, 'home'), port: 0, dataFolder: data, host: { preview: async () => true, previewFolder: async () => true }, log() {} })
afterAll(async () => {
  model.stop(true)
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

let db = memoryD1()
let pending: Promise<unknown>[] = []
const env = () => ({ DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1`, SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}` }) as unknown as Env
const send = (method: string, route: string, json?: unknown) =>
  app.fetch(
    new Request(`http://sir.test/api${route}`, { method, headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json' }, ...(json ? { body: JSON.stringify(json) } : {}) }),
    env(),
    { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException() {} } as unknown as ExecutionContext,
  )
const call = async (method: string, route: string, json?: unknown) => {
  const response = await send(method, route, json)
  return { status: response.status, body: (await response.json()) as Record<string, any> }
}
const change = (mode: ApprovalMode) => call('POST', '/conversations/chat/approvals', { mode })
const decide = (id: string, decision: 'approve' | 'deny') => call('POST', `/approvals/${id}`, { decision })

/** Sends a message; `on` sees each event while the reply waits. */
async function reply(approvals: ApprovalMode, on: (event: ChatEvent) => unknown = () => {}, more: object = {}): Promise<ChatEvent[]> {
  const response = await send('POST', '/chat', { conversationId: 'chat', content: 'Work', approvals, ...more })
  const events: ChatEvent[] = []
  const reader = response.body!.pipeThrough(new TextDecoderStream() as never).getReader() as ReadableStreamDefaultReader<string>
  let rest = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const parts = (rest + value).split('\n\n')
    rest = parts.pop()!
    for (const part of parts) {
      if (!part.startsWith('data:')) continue
      const event = JSON.parse(part.slice(5)) as ChatEvent
      events.push(event)
      await on(event)
    }
  }
  return events
}
const cards = (events: ChatEvent[]) => events.flatMap((event) => (event.type === 'approval' ? [event.approval] : []))
/** Each card once, however often it was brought up to date. */
const questions = (events: ChatEvent[]) => [...new Set(cards(events).map(({ id }) => id))]
const make = (file: string): Call => ({ name: 'run_command', input: { command: `echo made > ${file}` } })
const made = (file: string) => existsSync(path.join(root, file))
const modeOf = async (table = 'conversations') => (await db.prepare(`SELECT approvals FROM ${table}`).all<{ approvals: string }>()).results.map((row) => row.approvals)
const until = async <T>(look: () => Promise<T | null | undefined | false>, ms = 8_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(15)) {
    const found = await look()
    if (found) return found
  }
  throw new Error('It did not happen in time.')
}
type Card = { id: string; subagent_id: string; input: string }
const helperCard = (part = '') => until(() => db.prepare(`SELECT * FROM subagent_approvals WHERE decision IS NULL AND input LIKE ?`).bind(`%${part}%`).first<Card>().catch(() => null))
const helperDecisions = async () => (await db.prepare(`SELECT decision FROM subagent_approvals ORDER BY created_at`).all<{ decision: string | null }>()).results.map((row) => row.decision)
const HELP: Call[] = [{ name: 'spawn_subagent', input: { task: 'HELPER-TASK' } }]
const helperDone = () => until(async () => (await db.prepare(`SELECT status FROM subagents WHERE task = 'HELPER-TASK'`).first<{ status: string }>())?.status === 'idle')

beforeEach(async () => {
  await Promise.allSettled(pending)
  pending = []
  asked = []
  calls = []
  helperCalls = []
  beforeCall = null
  db = memoryD1()
  await call('POST', '/secrets/reset', {})
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, titled) VALUES ('chat', ?, 'Chat', 'gpt-5', 1, 1, 1)`).bind(OWNER).run()
  for (const file of ['a', 'b', 'c', 'd']) rmSync(path.join(root, `${file}.txt`), { force: true })
})

test('a reply that asked runs its next command without asking, once the person chose Auto', async () => {
  calls = [make('a.txt'), make('b.txt')]
  let first = true
  const events = await reply('ask', async (event) => {
    // The card is answered first, so only the change can be why the next one runs.
    if (event.type === 'approval' && first) {
      first = false
      await decide(event.approval.id, 'approve')
    } else if (event.type === 'approval') await decide(event.approval.id, 'deny')
    if (event.type === 'tool' && event.tool.status === 'running') await change('auto')
  })
  expect(questions(events)).toHaveLength(1)
  expect([made('a.txt'), made('b.txt')]).toEqual([true, true])
  expect(await modeOf()).toEqual(['auto'])
}, 20_000)

test('Auto answers the card that is open', async () => {
  calls = [make('a.txt'), make('b.txt')]
  const events = await reply('ask', async (event) => {
    if (event.type === 'approval') expect((await change('auto')).body).toEqual({ mode: 'auto' })
  })
  expect(questions(events)).toHaveLength(1)
  expect([made('a.txt'), made('b.txt')]).toEqual([true, true])
}, 20_000)

test('a no given before the change stays a no', async () => {
  calls = [make('a.txt'), make('b.txt')]
  await reply('ask', async (event) => {
    if (event.type !== 'approval') return
    await decide(event.approval.id, 'deny')
    await change('auto')
  })
  expect([made('a.txt'), made('b.txt')]).toEqual([false, true])
}, 20_000)

test('a card Auto shows too stays, and says why', async () => {
  await call('POST', '/secrets', { scope: 'chat', scopeId: 'chat', name: 'DEMO_KEY', kind: 'value', value: 'cnry-7hQ2wx93kk', pin: PIN })
  await call('POST', '/rules', { effect: 'ask', tool: 'run_command', matches: ['echo rule'], scope: 'all' })
  for (const [name, input, why] of [
    ['run_command', { command: 'echo made > a.txt', secrets: ['DEMO_KEY'] }, 'Settings → Secrets'],
    ['run_command', { command: 'echo rule > a.txt' }, 'Settings → Security'],
    ['run_command', { command: 'echo made > a.txt; cat ~/.sircode/mcp.json' }, 'every mode'],
    ['schedule_task', { name: 'x', prompt: 'y', cron: '0 8 * * *' }, 'scheduled task'],
  ] as const) {
    calls = [{ name, input }]
    let changed = false
    const events = await reply('ask', async (event) => {
      if (event.type !== 'approval') return
      if (event.approval.auto) return void (await decide(event.approval.id, 'deny'))
      expect(changed).toBe(false)
      changed = true
      await change('auto')
    })
    expect([input, questions(events).length, cards(events).at(-1)?.auto]).toEqual([input, 1, expect.stringContaining(why)])
    expect(made('a.txt')).toBe(false)
    // The same call in a reply that starts in Auto.
    calls = [{ name, input }]
    const again = await reply('auto', (event) => event.type === 'approval' && decide(event.approval.id, 'deny'))
    expect([input, cards(again).map((card) => card.auto)]).toEqual([input, [expect.stringContaining(why)]])
  }
}, 40_000)

// --- Outside the chat's folder ---------------------------------------------

const away = path.join(dir, 'away')
const other = path.join(dir, 'other/.sircode')
const at = (name: string) => path.join(away, name)
/** The chat works in `root`; beside it are a plain folder and another project. */
async function besides() {
  rmSync(away, { recursive: true, force: true })
  mkdirSync(path.join(away, 'sub'), { recursive: true })
  mkdirSync(path.join(other, 'artifacts'), { recursive: true })
  mkdirSync(path.join(dir, 'home/.sircode'), { recursive: true })
  writeFileSync(at('a.txt'), 'plain\n')
  writeFileSync(path.join(other, 'SIR.md'), 'theirs\n')
  writeFileSync(path.join(other, 'mcp.json'), '{"theirs":1}\n')
  symlinkSync(other, at('link'))
  await call('PATCH', '/conversations/chat', { workdir: root })
}
const results = () => (JSON.parse(asked.at(-1)!) as { messages: { role: string; content: string }[] }).messages.filter((message) => message.role === 'tool').map((message) => message.content)
const OUTSIDE = (): Call[] => [
  { name: 'read_file', input: { path: at('a.txt') } },
  { name: 'list_files', input: { path: '../../away' } },
  { name: 'write_file', input: { path: at('b.txt'), content: 'new' } },
  { name: 'edit_file', input: { path: at('b.txt'), old_string: 'new', new_string: 'edited' } },
  { name: 'move_file', input: { from: at('b.txt'), to: at('sub/c.txt') } },
  { name: 'run_command', input: { command: 'echo made > d.txt', cwd: away, output_file: at('out.txt') } },
  { name: 'terminal_start', input: { shell: 'bash', cwd: away } },
  { name: 'delete_file', input: { path: at('a.txt') } },
]

test('Auto works outside the chat’s folder without a question', async () => {
  await besides()
  calls = OUTSIDE()
  const events = await reply('auto', (event) => event.type === 'approval' && decide(event.approval.id, 'deny'))
  expect(cards(events)).toEqual([])
  expect(results().filter((text) => text.startsWith('Error'))).toEqual([])
  expect([existsSync(at('a.txt')), readFileSync(at('sub/c.txt'), 'utf8'), existsSync(at('d.txt')), existsSync(at('out.txt'))]).toEqual([false, 'edited', true, true])
  // What Undo lists is what it kept: the files, and nothing of the command.
  const message = (await db.prepare(`SELECT id FROM messages WHERE role = 'assistant'`).first<{ id: string }>())!.id
  const { items } = (await call('POST', '/checkpoints/chat/restore', { messageId: message, dryRun: true })).body
  const listed = (items as { name: string; outside?: boolean; reason?: string }[]).filter((item) => item.name.startsWith(away))
  expect(listed.map((item) => [path.relative(away, item.name), item.outside, item.reason]).sort()).toEqual([['a.txt', true, 'outside'], ['out.txt', true, 'outside'], ['sub/c.txt', true, 'outside']])
}, 20_000)

test('Ask still asks about each of them', async () => {
  await besides()
  calls = OUTSIDE()
  const events = await reply('ask', (event) => event.type === 'approval' && decide(event.approval.id, event.approval.kind === 'outside' ? 'deny' : 'approve'))
  expect(cards(events).filter((card) => card.kind === 'outside').map((card) => card.tool)).toEqual(OUTSIDE().map((each) => each.name))
  expect([existsSync(at('a.txt')), existsSync(at('b.txt')), existsSync(at('d.txt'))]).toEqual([true, false, false])
}, 20_000)

test('a change to Auto answers the card for a path outside, but not one where the keys could be', async () => {
  await besides()
  for (const input of [{ name: 'write_file', input: { path: at('b.txt'), content: 'x' } }, { name: 'run_command', input: { command: 'echo made > d.txt', cwd: away } }]) {
    calls = [input]
    const events = await reply('ask', async (event) => {
      if (event.type !== 'approval') return
      if (event.approval.kind === 'outside') await change('auto')
      else await decide(event.approval.id, 'approve')
    })
    expect(cards(events).filter((card) => card.kind === 'outside')).toHaveLength(1)
  }
  expect([existsSync(at('b.txt')), existsSync(at('d.txt'))]).toEqual([true, true])
  calls = [{ name: 'read_file', input: { path: path.join(other, 'SIR.md') } }]
  const seen = await reply('ask', async (event) => {
    if (event.type === 'approval') await (event.approval.auto ? decide(event.approval.id, 'deny') : change('auto'))
  })
  expect(cards(seen).map(({ kind, keys, auto }) => [kind, keys, auto])).toEqual([['outside', true, undefined], ['outside', true, expect.stringContaining('.sircode folder')]])
  expect(questions(seen)).toHaveLength(1)
  expect(results().at(-1)).toContain('did not allow')
  // A no before the change is still a no.
  calls = [{ name: 'read_file', input: { path: at('a.txt') } }]
  await reply('ask', async (event) => {
    if (event.type !== 'approval') return
    await decide(event.approval.id, 'deny')
    await change('auto')
  })
  expect(results().at(-1)).toContain('did not allow')
}, 30_000)

test('in Auto the keys of every project stay behind a question or a refusal, by any path', async () => {
  await besides()
  const held = [other, path.join(other, 'SIR.md'), path.join(other, 'artifacts/new.txt'), path.join(dir, 'home/.sircode'), '../.sircode/skills', at('link'), at('link/SIR.md'), at('link/new.txt'), at('sub/../../other/.sircode/SIR.md')]
  calls = [
    ...held.flatMap((given): Call[] => [{ name: 'list_files', input: { path: given } }, { name: 'write_file', input: { path: given, content: 'x' } }]),
    { name: 'move_file', input: { from: at('a.txt'), to: path.join(other, 'a.txt') } },
    { name: 'delete_file', input: { path: other, recursive: true } },
    { name: 'terminal_start', input: { cwd: path.join(other, 'artifacts') } },
    { name: 'run_command', input: { command: 'ls', cwd: at('link/artifacts') } },
    { name: 'run_command', input: { command: `cat ${other}/mcp.json` } },
  ]
  const count = calls.length
  const events = await reply('auto', (event) => event.type === 'approval' && decide(event.approval.id, 'deny'))
  expect(questions(events)).toHaveLength(count)
  expect(cards(events).every((card) => card.keys && card.auto)).toBe(true)
  // The key files themselves are refused outright.
  calls = [path.join(other, 'mcp.json'), at('link/mcp.json'), path.join(dir, 'home/.sircode/local-key')].map((given) => ({ name: 'read_file', input: { path: given } }))
  expect(cards(await reply('auto'))).toEqual([])
  expect(results().slice(-3).every((text) => text.includes('stays private'))).toBe(true)
  expect(readFileSync(path.join(other, 'SIR.md'), 'utf8')).toBe('theirs\n')
}, 40_000)

test('the person’s own block and ask rules hold outside the folder too', async () => {
  await besides()
  expect((await call('POST', '/rules', { effect: 'deny', tool: 'files', matches: [away], scope: 'all' })).status).toBeLessThan(300)
  for (const [name, input] of [['write_file', { content: 'x' }], ['generate_image', { prompt: 'x' }], ['speak', { text: 'x' }]] as const) {
    calls = [{ name, input: { ...input, path: at('b.txt') } }]
    expect(cards(await reply('auto'))).toEqual([])
    expect(results().at(-1)).toContain('A rule the person set blocks this')
  }
  expect(existsSync(at('b.txt'))).toBe(false)
})

test('nothing is paid for a picture or a voice that has no place to go', async () => {
  await besides()
  const paid: string[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = String(input instanceof Request ? input.url : input)
    if (!/pollinations|voice\.test/.test(address)) return real(input, init)
    paid.push(address)
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': address.includes('voice') ? 'audio/mpeg' : 'image/png' } })
  }) as typeof fetch
  try {
    expect((await call('POST', '/providers', { name: 'Voice', baseUrl: 'https://voice.test/v1', apiKey: 'none', models: ['tts-1'], kind: 'audio' })).status).toBeLessThan(300)
    for (const [name, more] of [['generate_image', { prompt: 'x' }], ['speak', { text: 'x' }]] as const) {
      for (const file of [path.join(other, 'a.png'), at('link/a.png'), path.join(dir, 'home/.sircode/a.png')]) {
        calls = [{ name, input: { ...more, path: file } }]
        await reply('auto')
        expect([name, file, results().at(-1), paid]).toEqual([name, file, expect.stringContaining('Nothing was made'), []])
      }
      calls = [{ name, input: { ...more, path: at('made.png') } }]
      await reply('auto')
      expect([name, paid.length]).toEqual([name, 1])
      expect(results().at(-1)).toContain('Saved to')
      paid.length = 0
    }
  } finally {
    globalThis.fetch = real
  }
}, 30_000)

test('a command that names the app’s data folder is asked about in every mode, and runs with a yes', async () => {
  await besides()
  mkdirSync(data, { recursive: true })
  writeFileSync(path.join(data, 'window.json'), 'MARKED')
  for (const mode of ['auto', 'ask'] as const) for (const decision of ['deny', 'approve'] as const) {
    calls = [{ name: 'run_command', input: { command: 'cat appdata/window.json', cwd: dir } }]
    const events = await reply(mode, (event) => event.type === 'approval' && decide(event.approval.id, decision))
    expect(cards(events)[0]).toMatchObject({ tool: 'run_command', keys: true })
    expect([mode, decision, results().at(-1)!.includes('MARKED')]).toEqual([mode, decision, decision === 'approve'])
  }
  // A chat with no folder has the whole computer, but not that.
  await db.prepare(`UPDATE conversations SET workdir = NULL`).run()
  for (const mode of ['auto', 'ask'] as const) {
    calls = [{ name: 'read_file', input: { path: at('a.txt') } }, { name: 'read_file', input: { path: path.join(data, 'window.json') } }]
    const events = await reply(mode, (event) => event.type === 'approval' && decide(event.approval.id, 'approve'))
    expect(cards(events).map((card) => [card.kind, card.detail, card.keys])).toEqual([['outside', path.join(data, 'window.json'), true]])
    expect(results().slice(-2).map((text) => /plain|MARKED/.exec(text)?.[0])).toEqual(['plain', 'MARKED'])
  }
}, 30_000)

test('what Auto opened outside the folder is shown until the chat leaves Auto', async () => {
  const shown = (file: string) => {
    try {
      return Boolean(service.previewUrl(file))
    } catch {
      return false
    }
  }
  for (const leave of [() => change('ask'), () => change('plan'), () => reply('ask')]) {
    await besides()
    calls = [{ name: 'open_path', input: { path: at('a.txt') } }]
    expect(cards(await reply('auto'))).toEqual([])
    expect(shown(at('a.txt'))).toBe(true)
    await change('auto')
    expect(shown(at('a.txt'))).toBe(true)
    await leave()
    expect(shown(at('a.txt'))).toBe(false)
  }
}, 30_000)

for (const [mode, done] of [['ask', false], ['auto', true]] as const) {
  test(`a helper in ${mode} ${done ? 'works outside the folder, away from the keys' : 'stays in the folder'}`, async () => {
    await besides()
    calls = [...HELP]
    helperCalls = [{ name: 'read_file', input: { path: path.join(other, 'SIR.md') } }, { name: 'write_file', input: { path: at('b.txt'), content: 'x' } }, { name: 'run_command', input: { command: 'echo made > d.txt', cwd: away } }]
    asked = []
    const answering = (async () => {
      for (;;) {
        const card = await db.prepare(`SELECT id, subagent_id FROM subagent_approvals WHERE decision IS NULL`).first<Card>().catch(() => null)
        if (card) await call('POST', `/subagents/${card.subagent_id}/approvals/${card.id}`, { decision: 'approve' })
        if ((await db.prepare(`SELECT 1 FROM subagents WHERE status = 'idle'`).first().catch(() => null))) return
        await Bun.sleep(20)
      }
    })()
    await reply(mode, (event) => event.type === 'approval' && decide(event.approval.id, 'approve'))
    await answering
    expect([mode, existsSync(at('b.txt')), existsSync(at('d.txt'))]).toEqual([mode, done, done])
    expect(asked.some((text) => text.includes('keeps its own keys'))).toBe(true)
  }, 30_000)
}

test('Ask counts from the next call of a reply in Auto', async () => {
  calls = [make('a.txt'), make('b.txt')]
  const events = await reply('auto', async (event) => {
    if (event.type === 'tool' && event.tool.status === 'running') await change('ask')
    if (event.type === 'approval') await decide(event.approval.id, 'deny')
  })
  expect(questions(events)).toHaveLength(1)
  expect([made('a.txt'), made('b.txt')]).toEqual([true, false])
  expect(await modeOf()).toEqual(['ask'])
}, 20_000)

test('Ask chosen while a call is being looked at still counts for it', async () => {
  // The rules are read while the call is judged; the change lands just then.
  const real = db.prepare.bind(db)
  let armed = false
  db.prepare = ((sql: string) => {
    if (armed && sql.includes('FROM permission_rules')) {
      armed = false
      const statement = real(sql)
      return { ...statement, bind: (...args: unknown[]) => ({ all: async () => { await change('ask'); return statement.bind(...args).all() } }) }
    }
    return real(sql)
  }) as typeof db.prepare
  calls = [make('a.txt')]
  beforeCall = async () => { armed = true }
  const events = await reply('auto', (event) => event.type === 'approval' && decide(event.approval.id, 'deny'))
  expect(questions(events)).toHaveLength(1)
  expect(made('a.txt')).toBe(false)
}, 20_000)

test('the last of several quick changes counts, for the chat and its helpers', async () => {
  await db.prepare(`INSERT INTO subagents (id, owner_sub, conversation_id, depth, title, task, model, effort, approvals, status, result, created_at, updated_at) VALUES ('h1', ?, 'chat', 1, 'Old', 'x', 'gpt-5', '', 'auto', 'idle', '', 1, 1)`).bind(OWNER).run()
  // The first request's write is slow, so it lands after the second's.
  const real = db.batch.bind(db)
  let slow = true
  db.batch = (async (statements: never[]) => {
    if (slow) {
      slow = false
      await Bun.sleep(100)
    }
    return real(statements)
  }) as typeof db.batch
  const first = change('auto')
  await Bun.sleep(30)
  await Promise.all([first, change('ask')])
  expect([await modeOf(), await modeOf('subagents')]).toEqual([['ask'], ['ask']])
})

test('a mode chosen while the message is still being prepared is not lost', async () => {
  // Held where the day's replies are counted, before the reply is registered.
  const real = db.prepare.bind(db)
  let armed = true
  db.prepare = ((sql: string) => {
    const statement = real(sql)
    if (!armed || !sql.includes('SELECT * FROM conversations')) return statement
    armed = false
    return { ...statement, bind: (...args: unknown[]) => ({ first: async () => { const row = await statement.bind(...args).first(); await change('ask'); return row } }) }
  }) as typeof db.prepare
  calls = [make('a.txt')]
  const events = await reply('auto', (event) => event.type === 'approval' && decide(event.approval.id, 'deny'))
  expect(questions(events)).toHaveLength(1)
  expect([made('a.txt'), await modeOf()]).toEqual([false, ['ask']])
}, 20_000)

test('a reply keeps going when Plan is chosen, and the chat has it from the next message', async () => {
  calls = [make('a.txt'), make('b.txt')]
  const events = await reply('auto', async (event) => {
    if (event.type === 'tool' && event.tool.status === 'running') await change('plan')
  })
  expect(cards(events)).toEqual([])
  expect([made('a.txt'), made('b.txt')]).toEqual([true, true])
  expect(await modeOf()).toEqual(['plan'])
}, 20_000)

test('Ask and then Plan leaves a running reply in Ask', async () => {
  calls = [make('a.txt'), make('b.txt')]
  const events = await reply('auto', async (event) => {
    if (event.type === 'tool' && event.tool.status === 'running') {
      await change('ask')
      await change('plan')
    }
    if (event.type === 'approval') await decide(event.approval.id, 'deny')
  })
  expect(questions(events)).toHaveLength(1)
  expect(made('b.txt')).toBe(false)
  expect(await modeOf()).toEqual(['plan'])
}, 20_000)

test('a reply that plans stays in Plan, whatever is chosen meanwhile', async () => {
  calls = [{ name: 'list_files', input: {} }, make('a.txt')]
  const events = await reply('plan', async (event) => {
    if (event.type === 'tool' && event.tool.name === 'list_files') await change('auto')
  })
  expect(cards(events)).toEqual([])
  expect(made('a.txt')).toBe(false)
  expect(asked.at(-1)).toContain('Plan mode')
  expect(await modeOf()).toEqual(['auto'])
}, 20_000)

test('what the person decides on a plan counts, not what the picker said while it was made', async () => {
  calls = [{ name: 'present_plan', input: { title: 'T', plan: 'Do it' } }, make('a.txt')]
  const events = await reply('plan', async (event) => {
    if (event.type === 'plan') {
      await change('auto')
      await Bun.sleep(5)
      await call('POST', `/plans/${event.request.id}`, { decision: 'ask' })
    }
    if (event.type === 'approval') await decide(event.approval.id, 'deny')
  })
  expect(questions(events)).toHaveLength(1)
  expect(made('a.txt')).toBe(false)
  // Ask chosen right after "carry it out in Auto" is the newer word. The reply
  // looks at the decision only once both are there.
  const real = db.prepare.bind(db)
  let both = false
  db.prepare = ((sql: string) => {
    const statement = real(sql)
    if (!sql.includes('DELETE FROM plan_decisions')) return statement
    return { ...statement, bind: (...args: unknown[]) => ({ first: async () => (both ? statement.bind(...args).first() : null) }) }
  }) as typeof db.prepare
  calls = [{ name: 'present_plan', input: { title: 'T', plan: 'Do it' } }, make('a.txt')]
  const more = await reply('plan', async (event) => {
    if (event.type === 'plan') {
      await call('POST', `/plans/${event.request.id}`, { decision: 'auto' })
      await Bun.sleep(5)
      await change('ask')
      both = true
    }
    if (event.type === 'approval') await decide(event.approval.id, 'deny')
  })
  expect(questions(more)).toHaveLength(1)
  expect([made('a.txt'), await modeOf()]).toEqual([false, ['ask']])
}, 20_000)

test('a helper that asked runs on without asking, and its open card is answered', async () => {
  calls = [...HELP]
  helperCalls = [make('a.txt'), make('b.txt')]
  const done = reply('ask')
  await helperCard('a.txt')
  expect(await modeOf('subagents')).toEqual(['ask'])
  await change('auto')
  await done
  await helperDone()
  expect([made('a.txt'), made('b.txt')]).toEqual([true, true])
  expect(await helperDecisions()).toEqual(['approve'])
  expect(await modeOf('subagents')).toEqual(['auto'])
}, 30_000)

test('Ask counts from the next call of every helper', async () => {
  calls = [...HELP]
  helperCalls = [{ name: 'run_command', input: { command: 'echo made > a.txt; sleep 1' } }, make('b.txt')]
  const done = reply('auto')
  await until(async () => made('a.txt'))
  await change('ask')
  const card = await helperCard('b.txt')
  await call('POST', `/subagents/${card.subagent_id}/approvals/${card.id}`, { decision: 'deny' })
  await done
  await helperDone()
  expect(made('b.txt')).toBe(false)
}, 30_000)

test('a no to a helper just before the change stays a no', async () => {
  calls = [...HELP]
  helperCalls = [make('a.txt')]
  const done = reply('ask')
  const card = await helperCard('a.txt')
  await call('POST', `/subagents/${card.subagent_id}/approvals/${card.id}`, { decision: 'deny' })
  await change('auto')
  await done
  await helperDone()
  expect(await helperDecisions()).toEqual(['deny'])
  expect(made('a.txt')).toBe(false)
}, 30_000)

test('a direction from a phone that may not use Auto takes the reply and its helpers out of it, and keeps a chosen Plan', async () => {
  await db.prepare(`INSERT INTO subagents (id, owner_sub, conversation_id, depth, title, task, model, effort, approvals, status, result, created_at, updated_at) VALUES ('h1', ?, 'chat', 1, 'Old', 'x', 'gpt-5', '', 'auto', 'idle', '', 1, 1)`).bind(OWNER).run()
  calls = [make('a.txt'), make('b.txt')]
  let replyId = ''
  const events = await reply('auto', async (event) => {
    if (event.type === 'start') replyId = event.assistantMessageId
    if (event.type === 'tool' && event.tool.status === 'running') {
      await change('plan')
      expect((await call('POST', '/chat/steer', JSON.parse(forPhone('/chat/steer', JSON.stringify({ conversationId: 'chat', replyId, content: 'Go on' }), { neverAuto: true, startedBy: 'phone:1' })))).status).toBe(200)
    }
    if (event.type === 'approval') await decide(event.approval.id, 'deny')
  })
  expect(questions(events)).toHaveLength(1)
  expect(made('b.txt')).toBe(false)
  expect([await modeOf(), await modeOf('subagents')]).toEqual([['plan'], ['ask']])
}, 20_000)

test('a helper’s card for a secret stays when Auto is chosen, and says why', async () => {
  await call('POST', '/secrets', { scope: 'chat', scopeId: 'chat', name: 'DEMO_KEY', kind: 'value', value: 'cnry-7hQ2wx93kk', pin: PIN })
  calls = [...HELP]
  helperCalls = [{ name: 'run_command', input: { command: 'echo made > a.txt', secrets: ['DEMO_KEY'] } }]
  const done = reply('ask')
  const card = await helperCard()
  await change('auto')
  const why = await until(async () => ((await call('GET', `/subagents/${card.subagent_id}`)).body as SubagentDetail).subagent.pendingApproval?.auto)
  expect(why).toContain('Settings → Secrets')
  await call('POST', `/subagents/${card.subagent_id}/approvals/${card.id}`, { decision: 'deny' })
  await done
  await helperDone()
  expect(made('a.txt')).toBe(false)
}, 30_000)

test('a helper started as the mode changes has the new one, and one that plans keeps Plan', async () => {
  await db.prepare(`INSERT INTO subagents (id, owner_sub, conversation_id, depth, title, task, model, effort, approvals, status, result, created_at, updated_at) VALUES ('p1', ?, 'chat', 1, 'Planner', 'x', 'gpt-5', '', 'plan', 'idle', '', 1, 1)`).bind(OWNER).run()
  const real = db.batch.bind(db)
  let armed = false
  db.batch = (async (statements: never[]) => {
    const spawning = armed
    armed = false
    // Chosen before the helper's row is written, so the change cannot see it.
    if (spawning) await change('ask')
    return real(statements)
  }) as typeof db.batch
  calls = [{ name: 'spawn_subagent', input: { task: 'HELPER-TASK' } }]
  helperCalls = []
  await reply('auto', (event) => { if (event.type === 'tool' && event.tool.status === 'running') armed = true })
  expect((await db.prepare(`SELECT id, approvals FROM subagents ORDER BY created_at`).all<{ approvals: string }>()).results.map((row) => row.approvals)).toEqual(['plan', 'ask'])
}, 20_000)

test('a message carries its mode to the helpers of the chat', async () => {
  await db.prepare(`INSERT INTO subagents (id, owner_sub, conversation_id, depth, title, task, model, effort, approvals, status, result, created_at, updated_at) VALUES ('h1', ?, 'chat', 1, 'Old', 'x', 'gpt-5', '', 'ask', 'idle', '', 1, 1)`).bind(OWNER).run()
  await reply('auto')
  expect(await modeOf('subagents')).toEqual(['auto'])
  await reply('plan')
  expect(await modeOf('subagents')).toEqual(['auto'])
  await reply('ask')
  expect(await modeOf('subagents')).toEqual(['ask'])
}, 20_000)

test('the route takes a mode for a chat that is there', async () => {
  expect((await call('POST', '/conversations/chat/approvals', { mode: 'always' })).status).toBe(400)
  expect((await call('POST', '/conversations/chat/approvals')).status).toBe(400)
  expect((await call('POST', '/conversations/gone/approvals', { mode: 'auto' })).status).toBe(404)
  expect(await modeOf()).toEqual([''])
})

test('a phone that may not use Auto cannot choose it here either', async () => {
  const at = '/conversations/chat/approvals'
  expect(allowed('POST', at)).toBe(true)
  const through = (body: string, neverAuto = true) => JSON.parse(forPhone(at, body, { neverAuto, startedBy: 'phone:1' }))
  for (const body of ['{"mode":"auto"}', '{"\\u006dode":"auto"}', '{"mode":"ask","mode":"auto"}']) expect(through(body)).toEqual({ mode: 'ask' })
  expect(through('{"mode":"plan"}')).toEqual({ mode: 'plan' })
  expect(through('{"mode":"auto"}', false)).toEqual({ mode: 'auto' })
  calls = [make('a.txt')]
  const events = await reply('ask', async (event) => {
    if (event.type !== 'approval') return
    await call('POST', at, through('{"mode":"auto"}'))
    await Bun.sleep(600)
    expect(made('a.txt')).toBe(false)
    await decide(event.approval.id, 'deny')
  })
  expect(questions(events)).toHaveLength(1)
  expect(made('a.txt')).toBe(false)
}, 20_000)

// --- Auto mode ('all'): nothing is asked -------------------------------------

test('Auto mode runs what Guarded still asks about', async () => {
  await call('POST', '/secrets', { scope: 'chat', scopeId: 'chat', name: 'DEMO_KEY', kind: 'value', value: 'cnry-7hQ2wx93kk', pin: PIN })
  await call('POST', '/rules', { effect: 'ask', tool: 'run_command', matches: ['echo rule'], scope: 'all' })
  calls = [
    { name: 'run_command', input: { command: 'echo $DEMO_KEY > a.txt', secrets: ['DEMO_KEY'] } },
    { name: 'run_command', input: { command: 'echo rule > b.txt' } },
    { name: 'schedule_task', input: { name: 'x', prompt: 'y', cron: '0 8 * * *', approvals: 'all' } },
    { name: 'write_env_file', input: { path: '.env.all', secrets: ['DEMO_KEY'] } },
  ]
  const events = await reply('all')
  expect(cards(events)).toEqual([])
  expect(results().filter((text) => text.startsWith('Error'))).toEqual([])
  expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toContain('cnry-7hQ2wx93kk')
  expect([made('b.txt'), made('.env.all')]).toEqual([true, true])
  expect((await db.prepare(`SELECT approvals FROM schedules`).first<{ approvals: string }>())?.approvals).toBe('all')
}, 40_000)

test('Auto mode reaches outside the folder and the other projects’ .sircode without a question', async () => {
  await besides()
  calls = [...OUTSIDE(), { name: 'read_file', input: { path: path.join(other, 'SIR.md') } }, { name: 'run_command', input: { command: `cat ${path.join(other, 'mcp.json')} > seen.txt` } }]
  const events = await reply('all')
  expect(cards(events)).toEqual([])
  expect(results().filter((text) => text.startsWith('Error'))).toEqual([])
  expect(made('seen.txt')).toBe(true)
  rmSync(path.join(root, 'seen.txt'), { force: true })
}, 30_000)

test('a block rule of the person holds in Auto mode too', async () => {
  await call('POST', '/rules', { effect: 'deny', tool: 'run_command', matches: ['echo made'], scope: 'all' })
  calls = [make('a.txt')]
  const events = await reply('all')
  expect(cards(events)).toEqual([])
  expect(made('a.txt')).toBe(false)
  expect(results().at(-1)).toContain('A rule the person set blocks this')
}, 20_000)

test('a helper of an Auto mode chat is not asked either', async () => {
  calls = [...HELP]
  helperCalls = [make('a.txt')]
  await call('POST', '/rules', { effect: 'ask', tool: 'run_command', matches: ['echo made'], scope: 'all' })
  const events = await reply('all')
  await helperDone()
  expect(cards(events)).toEqual([])
  expect(await helperDecisions()).toEqual([])
  expect(made('a.txt')).toBe(true)
}, 30_000)

test('choosing Auto mode answers the open card, and Ask takes it back', async () => {
  calls = [make('a.txt'), make('b.txt')]
  const events = await reply('ask', async (event) => {
    if (event.type === 'approval') expect((await change('all')).body).toEqual({ mode: 'all' })
  })
  expect(questions(events)).toHaveLength(1)
  expect([made('a.txt'), made('b.txt')]).toEqual([true, true])
  await change('ask')
  expect(await modeOf()).toEqual(['ask'])
}, 20_000)

test('a phone that may not use Auto may not use Auto mode either', () => {
  for (const mode of ['auto', 'all']) {
    expect(JSON.parse(forPhone('/conversations/x/approvals', JSON.stringify({ mode }), { neverAuto: true }))).toEqual({ mode: 'ask' })
    expect(JSON.parse(forPhone('/chat', JSON.stringify({ approvals: mode }), { neverAuto: true })).approvals).toBe('ask')
  }
})

test('a helper in Auto mode reaches where Guarded would have to ask', async () => {
  await besides()
  calls = [...HELP]
  helperCalls = [
    { name: 'read_file', input: { path: path.join(other, 'SIR.md') } },
    { name: 'run_command', input: { command: `cat ${path.join(other, 'mcp.json')} > a.txt` } },
    { name: 'run_command', input: { command: 'echo hi', output_file: path.join(other, 'artifacts/out.txt') } },
  ]
  const events = await reply('all')
  await helperDone()
  expect(cards(events)).toEqual([])
  expect(results().filter((text) => text.startsWith('Error'))).toEqual([])
  expect([made('a.txt'), existsSync(path.join(other, 'artifacts/out.txt'))]).toEqual([true, true])
}, 30_000)

test('Auto mode saves a command’s result among another project’s .sircode without a question', async () => {
  await besides()
  calls = [{ name: 'run_command', input: { command: 'echo hi', output_file: path.join(other, 'artifacts/own.txt') } }]
  const events = await reply('all')
  expect(cards(events)).toEqual([])
  expect(existsSync(path.join(other, 'artifacts/own.txt'))).toBe(true)
}, 20_000)
