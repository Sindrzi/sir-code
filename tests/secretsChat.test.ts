// Secrets in whole replies: the real app and the real file service, with a
// model that calls what the test wants. What it reads is searched for the value.
import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import { formsOf } from '../electron/secretMask.mjs'
import { draftFor } from '../src/app/lib/secrets'
import { secretOutcome, type Secret, type SecretList, type SecretRequest } from '../src/shared/secrets'
import type { ChatEvent } from '../src/shared/types'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { namesKeys } from '../src/worker/secrets'
import { launchChat } from '../src/worker/wake'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const OWNER = 'dev-user'
const CANARY = 'cnry-7hQ2/tV+wx93kk'
const PIN = '2468'
const MARK = '[secret DEMO_API_KEY]'
const PRINT = `node -e "console.log('it is '+process.env.DEMO_API_KEY)"`

let asked: string[] = []
let calls: { name: string; input: object }[] = []
/** The helper's own calls, told apart by its task. */
let helperCalls: { name: string; input: object }[] = []
let turn = 0
const model = Bun.serve({
  port: 0,
  async fetch(request) {
    if (!request.url.endsWith('/chat/completions')) return new Response('', { status: 404 })
    const text = await request.text()
    asked.push(text)
    if (!(JSON.parse(text) as { tools?: unknown[] }).tools?.length) return Response.json({ choices: [{ message: { content: 'A title' } }] })
    const next = (text.includes('HELPER-TASK') && !text.includes('"spawn_subagent","arguments') ? helperCalls : calls).shift()
    return Response.json({ choices: [{ message: next ? { tool_calls: [{ id: `c${++turn}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.input) } }] } : { content: 'Done.' } }] })
  },
})

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-secrets-chat-')))
const root = path.join(dir, 'home/workspace')
mkdirSync(root, { recursive: true })
const logs: string[] = []
const service: { port: number; close(): Promise<void> } = await startAgentService({ key: TEST_KEY, root, home: path.join(dir, 'home'), port: 0, log: (line: string) => logs.push(line) })
for (const method of ['log', 'warn', 'error', 'info', 'debug'] as const) {
  const real = console[method].bind(console)
  spyOn(console, method).mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
    real(...args)
  })
}
afterAll(async () => {
  model.stop(true)
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

let db = memoryD1()
let filesUrl = `http://127.0.0.1:${service.port}`
let pending: Promise<unknown>[] = []
let answers: string[] = []
const env = () => ({ DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1`, SIRCODE_FILES_URL: filesUrl }) as unknown as Env
const waitUntil = (promise: Promise<unknown>) => void pending.push(promise)
const send = (method: string, route: string, json?: unknown, signal?: AbortSignal) =>
  app.fetch(
    new Request(`http://sir.test/api${route}`, { method, signal, headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json' }, ...(json ? { body: JSON.stringify(json) } : {}) }),
    env(),
    { waitUntil, passThroughOnException() {} } as unknown as ExecutionContext,
  )
const call = async <T = Record<string, any>>(method: string, route: string, json?: unknown) => {
  const response = await send(method, route, json)
  const text = await response.text()
  if (!route.endsWith('/reveal')) answers.push(text)
  return { status: response.status, body: JSON.parse(text) as T }
}
const FORM = { scope: 'project', scopeId: 'p1', name: 'DEMO_API_KEY', kind: 'bearer', host: 'api.example.com' }
const save = (more: object = {}) => call('POST', '/secrets', { ...FORM, value: CANARY, pin: PIN, ...more })
const list = async (query = '') => (await call<SecretList>('GET', `/secrets${query}`)).body

/** Sends a message; `on` sees each event while the reply waits. */
async function reply(content: string, on: (event: ChatEvent) => unknown = () => {}, more: object = {}, signal?: AbortSignal): Promise<ChatEvent[]> {
  const response = await send('POST', '/chat', { conversationId: 'chat', content, approvals: 'ask', ...more }, signal)
  const events: ChatEvent[] = []
  const reader = response.body!.pipeThrough(new TextDecoderStream() as never).getReader() as ReadableStreamDefaultReader<string>
  let rest = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    answers.push(value)
    rest += value
    const parts = rest.split('\n\n')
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
const decide = (decision: 'approve' | 'deny') => async (event: ChatEvent) => {
  if (event.type === 'approval') await call('POST', `/approvals/${event.approval.id}`, { decision })
}
const cards = (events: ChatEvent[]) => events.flatMap((event) => (event.type === 'approval' ? [event.approval] : []))
const forms = (events: ChatEvent[]) => events.flatMap((event) => (event.type === 'secret' ? [event.request] : []))
const last = () => asked.at(-1)!
const results = () => (JSON.parse(last()) as { messages: { role: string; content: string }[] }).messages.filter((message) => message.role === 'tool').map((message) => message.content)

/** Every place the value could have come to rest, and everything that was sent. */
async function everything(): Promise<string> {
  const tables = (await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all<{ name: string }>()).results
  const rows = await Promise.all(tables.map(async ({ name }) => JSON.stringify((await db.prepare(`SELECT * FROM "${name}"`).all()).results)))
  const files = (readdirSync(dir, { recursive: true }) as string[]).map((file) => path.join(dir, file)).filter((file) => statSync(file).isFile())
  return [...rows, ...files.map((file) => readFileSync(file, 'latin1')), ...asked, ...answers, ...logs].join('\n')
}
async function nothingLeaked(but: RegExp = /$^/) {
  await Promise.allSettled(pending)
  const text = (await everything()).replace(but, '')
  expect(text.length).toBeGreaterThan(500)
  for (const form of [CANARY, JSON.stringify(CANARY).slice(1, -1), ...formsOf({ name: 'X', value: CANARY, username: '' }).map((entry: { text: string }) => entry.text)]) expect(text.includes(form)).toBe(false)
  expect(text.includes(CANARY.slice(0, 9))).toBe(false)
}

beforeEach(async () => {
  await Promise.allSettled(pending)
  pending = []
  asked = []
  answers = []
  calls = []
  helperCalls = []
  logs.length = 0
  db = memoryD1()
  await call('POST', '/secrets/reset', {})
  await db.prepare(`INSERT INTO projects (id, owner_sub, name, path, created_at, updated_at) VALUES ('p1', ?1, 'Shop', '', 1, 1), ('p2', ?1, 'Other', '', 1, 1)`).bind(OWNER).run()
  for (const [id, project] of [['chat', 'p1'], ['loose', null]]) {
    await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, project_id) VALUES (?1, ?2, ?1, 'gpt-5', 1, 1, ?3)`).bind(id, OWNER, project).run()
  }
})

test('the page: adding, looking, changing and deleting, with the value only in reveal', async () => {
  expect(await list()).toEqual({ items: [], protection: 'file', pin: false })
  expect((await save({ pin: undefined })).body.error).toBe('pin')
  const { status, body } = await save()
  expect([status, body.item.name, body.item.scope]).toEqual([200, 'DEMO_API_KEY', 'project'])
  const { id } = body.item as Secret
  expect((await list('?projectId=p1')).items[0]).toMatchObject({ id, placeName: 'Shop' })
  expect((await list('?projectId=p2')).items).toEqual([])

  expect((await call('POST', `/secrets/${id}/reveal`, { token: 'no' })).status).toBe(403)
  expect((await call('PATCH', `/secrets/${id}`, { label: 'x' })).status).toBe(403)
  expect((await call('POST', `/secrets/${id}/delete`, {})).status).toBe(403)
  expect((await call('POST', '/secrets/unlock', { pin: '0000' })).body).toMatchObject({ error: 'pin' })
  const { token } = (await call('POST', '/secrets/unlock', { pin: PIN })).body
  expect((await call('POST', `/secrets/${id}/reveal`, { token })).body).toEqual({ value: CANARY })
  expect((await call('PATCH', `/secrets/${id}`, { token, label: 'Demo', scope: 'all', scopeId: '' })).body.item).toMatchObject({ label: 'Demo', scope: 'all' })
  expect((await call('PATCH', `/secrets/${id}`, { token, scope: 'project', scopeId: 'gone' })).body.error).toBe('scope')
  expect((await call('POST', `/secrets/${id}/delete`, { token })).status).toBe(200)
  expect((await list()).items).toEqual([])
  await nothingLeaked()
})

test('a refused form says what is wrong without repeating the value', async () => {
  for (const wrong of [{ name: 'PATH' }, { name: 'x y' }, { host: 'https://api.example.com/x' }, { header: 'Host' }, { scopeId: 'gone' }, { label: CANARY }, { note: `use ${CANARY}` }, { kind: 'odd' }, { value: `${CANARY}\nmore` }]) {
    const { status, body } = await save(wrong)
    expect([wrong, status]).toEqual([wrong, 400])
    expect(body.message.length).toBeGreaterThan(5)
  }
  // Not JSON at all.
  const broken = await app.fetch(new Request('http://sir.test/api/secrets', { method: 'POST', headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test' }, body: `{"value":"${CANARY}` }), env(), { waitUntil, passThroughOnException() {} } as unknown as ExecutionContext)
  answers.push(await broken.text())
  await nothingLeaked()
})

test('five wrong PINs make the page wait', async () => {
  await save()
  for (let n = 0; n < 4; n++) expect((await call('POST', '/secrets/unlock', { pin: '0000' })).status).toBe(400)
  await call('POST', '/secrets/unlock', { pin: '0000' })
  const right = await call('POST', '/secrets/unlock', { pin: PIN })
  expect(right.status).toBe(429)
  expect(right.body.waitMs).toBeGreaterThan(20_000)
})

test('asked for, filled in under another name, and used after a yes: the model sees only the mark', async () => {
  calls = [{ name: 'request_secret', input: { name: 'DEMO_API_KEY', label: 'Demo', note: 'For the script.' } }, { name: 'run_command', input: { command: PRINT.replace('DEMO_API_KEY', 'SHOP_KEY'), secrets: ['SHOP_KEY'] } }]
  let told = ''
  const events = await reply('Make it', async (event) => {
    if (event.type === 'secret') {
      expect(event.request).toMatchObject({ name: 'DEMO_API_KEY', scope: 'project', projectId: 'p1', conversationId: 'chat', prefix: 'Bearer' })
      expect((await save({ name: 'SHOP_KEY', requestId: event.request.id })).status).toBe(200)
    }
    if (event.type === 'approval') told = results().at(-1)!
    await decide('approve')(event)
  })
  expect(forms(events)).toHaveLength(1)
  expect(told).toContain('use SHOP_KEY from now on')
  expect(secretOutcome(told)).toEqual({ added: true, name: 'SHOP_KEY' })
  expect(cards(events)).toMatchObject([{ tool: 'run_command', secrets: ['SHOP_KEY'] }])
  expect(last()).toContain('it is [secret SHOP_KEY]')
  await nothingLeaked()
})

test('a no is an answer, and a saved name opens no form', async () => {
  calls = [{ name: 'request_secret', input: { name: 'DEMO_API_KEY' } }]
  await reply('Ask', async (event) => event.type === 'secret' && call('POST', '/secrets/decline', { requestId: event.request.id }))
  expect(last()).toContain('declined')
  expect(secretOutcome(results().at(-1))).toEqual({ added: false, name: 'DEMO_API_KEY' })
  await save()
  calls = [{ name: 'request_secret', input: { name: 'DEMO_API_KEY' } }]
  expect(forms(await reply('Again'))).toEqual([])
  expect(last()).toContain('saved already')
  expect(secretOutcome(results().at(-1))).toBeNull()
})

test('stopping the reply ends it at once, with nothing saved', async () => {
  calls = [{ name: 'request_secret', input: { name: 'DEMO_API_KEY' } }]
  let id = ''
  const events = await reply('Ask', async (event) => {
    if (event.type !== 'secret') return
    id = event.request.id
    await call('POST', '/chat/stop', { conversationId: 'chat' })
  })
  expect(id).not.toBe('')
  expect(events.some((event) => event.type === 'tool' && event.tool.status === 'done')).toBe(false)
  expect((await call('GET', '/chat/running')).body.items ?? []).toEqual([])
  expect((await list()).items).toEqual([])
})

for (const approvals of ['ask', 'auto'] as const) {
  test(`${approvals}: an always-allow rule does not cover a secret, and a no starts nothing`, async () => {
    await save()
    await call('POST', '/rules', { effect: 'allow', tool: 'run_command', matches: ['node *'], scope: 'all' })
    calls = [{ name: 'run_command', input: { command: PRINT, secrets: ['DEMO_API_KEY'] } }]
    const events = await reply('Run', decide('deny'), { approvals })
    expect(cards(events)).toMatchObject([{ secrets: ['DEMO_API_KEY'] }])
    expect(results().at(-1)).not.toContain('it is ')
    await nothingLeaked()
  })
}

test('a secret that may be used without asking still follows the mode', async () => {
  await save({ withoutAsking: true })
  const use = { name: 'run_command', input: { command: PRINT, secrets: ['DEMO_API_KEY'] } }
  calls = [use]
  expect(cards(await reply('Run', decide('approve'), { approvals: 'auto' }))).toEqual([])
  expect(last()).toContain(`it is ${MARK}`)
  calls = [use]
  expect(cards(await reply('Run', decide('deny'), { approvals: 'ask' }))).toHaveLength(1)
  await nothingLeaked()
})

test('plan mode uses none and asks for none', async () => {
  await save({ withoutAsking: true })
  for (const next of [{ name: 'run_command', input: { command: 'ls', secrets: ['DEMO_API_KEY'] } }, { name: 'request_secret', input: { name: 'OTHER_KEY' } }, { name: 'write_env_file', input: { path: '.env', secrets: ['DEMO_API_KEY'] } }]) {
    calls = [next]
    const events = await reply('Plan', decide('approve'), { approvals: 'plan' })
    expect([next.name, cards(events).length, forms(events).length]).toEqual([next.name, 0, 0])
    expect(last().toLowerCase()).toContain('plan')
  }
  expect(readdirSync(root)).not.toContain('.env')
  await nothingLeaked()
})

test('a scheduled run opens no form', async () => {
  calls = [{ name: 'request_secret', input: { name: 'DEMO_API_KEY' } }]
  await db.prepare(`UPDATE conversations SET schedule_id = 's1' WHERE id = 'chat'`).bind().run()
  expect(await launchChat({ env: env(), db, owner: OWNER, waitUntil }, { conversationId: 'chat', content: 'Go', model: 'gpt-5', approvals: 'auto', schedule: 's1' })).toBe('ok')
  for (let n = 0; n < 200 && !last()?.includes('"role":"tool"'); n++) await Bun.sleep(20)
  expect(last()).toContain('scheduled')
})

test('another project’s secret and a wrong name are refused before anybody is asked', async () => {
  await save({ scopeId: 'p2' })
  calls = [{ name: 'run_command', input: { command: PRINT, secrets: ['DEMO_API_KEY'] } }]
  expect(cards(await reply('Run', decide('approve')))).toEqual([])
  expect(last()).toContain('no secret called DEMO_API_KEY')
})

test('a .env file is always asked about, has the value, and is read with the mark', async () => {
  await save({ withoutAsking: true })
  calls = [{ name: 'write_env_file', input: { path: '.env', secrets: ['DEMO_API_KEY'] } }, { name: 'read_file', input: { path: '.env' } }]
  const events = await reply('Write it', decide('approve'), { approvals: 'auto' })
  expect(cards(events)).toMatchObject([{ tool: 'write_env_file', secrets: ['DEMO_API_KEY'] }])
  expect(results().at(-1)).toContain(MARK)
  const file = path.join(root, '.env')
  expect(readFileSync(file, 'utf8')).toContain(CANARY)
  rmSync(file)
  await nothingLeaked()
})

test('a helper asks for the same yes and cannot open the form', async () => {
  await save()
  calls = [{ name: 'spawn_subagent', input: { task: 'HELPER-TASK' } }, { name: 'wait_subagent', input: { wait_seconds: 20 } }]
  helperCalls = [{ name: 'request_secret', input: { name: 'OTHER_KEY' } }, { name: 'run_command', input: { command: PRINT, secrets: ['DEMO_API_KEY'] } }]
  const waiting = (async () => {
    for (let n = 0; n < 400; n++) {
      const row = await db.prepare(`SELECT id, subagent_id, secrets FROM subagent_approvals WHERE decision IS NULL`).bind().first<{ id: string; subagent_id: string; secrets: string }>().catch(() => null)
      if (row) return row
      await Bun.sleep(20)
    }
    return null
  })()
  const events = reply('Split it', decide('approve'), { approvals: 'auto' })
  const row = await waiting
  expect(JSON.parse(row!.secrets)).toEqual(['DEMO_API_KEY'])
  await call('POST', `/subagents/${row!.subagent_id}/approvals/${row!.id}`, { decision: 'approve' })
  expect(forms(await events)).toEqual([])
  await Promise.allSettled(pending)
  const helper = asked.filter((text) => text.includes('it is '))
  expect(helper.some((text) => text.includes(`it is ${MARK}`))).toBe(true)
  await nothingLeaked()
}, 20_000)

test('deleting a project or a chat takes its secrets along', async () => {
  await save()
  await save({ scope: 'chat', scopeId: 'loose', name: 'LOOSE_KEY', pin: undefined })
  await save({ scope: 'all', scopeId: '', name: 'ALL_KEY', pin: undefined })
  expect((await call('DELETE', '/projects/p1')).body.secrets).toBe(1)
  await call('DELETE', '/conversations/loose')
  await Promise.allSettled(pending)
  expect((await list()).items.map((item) => item.name)).toEqual(['ALL_KEY'])
})

test('a terminal with a secret: another chat does not have it, and its own is asked before writing', async () => {
  await save()
  calls = [{ name: 'terminal_start', input: { secrets: ['DEMO_API_KEY'], shell: 'bash' } }]
  expect(cards(await reply('Start', decide('approve'), { approvals: 'auto' }))).toMatchObject([{ secrets: ['DEMO_API_KEY'] }])
  const session = /term-\d+/.exec(results().at(-1)!)![0]
  const write = { name: 'terminal_write', input: { session, input: 'echo "it is $DEMO_API_KEY" > there.txt' } }
  calls = [{ name: 'terminal_list', input: {} }, { name: 'terminal_read', input: { session } }, write]
  expect(cards(await reply('Look', decide('approve'), { approvals: 'auto', conversationId: 'loose' }))).toEqual([])
  for (const text of results().slice(-2)) expect(text).toContain('No terminal')
  expect(results().at(-3)).not.toContain(session)
  calls = [write]
  expect(cards(await reply('Write', decide('deny'), { approvals: 'auto' }))).toMatchObject([{ tool: 'terminal_write', secrets: ['DEMO_API_KEY'] }])
  expect(readdirSync(root)).not.toContain('there.txt')
  const id = (await list()).items[0].id
  const { token } = (await call('POST', '/secrets/unlock', { pin: PIN })).body
  await call('PATCH', `/secrets/${id}`, { ...FORM, withoutAsking: true, token })
  calls = [{ name: 'terminal_write', input: { session, input: 'echo hi' } }, { name: 'terminal_close', input: { session } }]
  expect(cards(await reply('Write', decide('deny'), { approvals: 'auto' }))).toEqual([])
  await nothingLeaked()
}, 20_000)

test('an address is read once: every spelling of it is asked about, and Plan sends no key', async () => {
  await save({ withoutAsking: true })
  const sent: string[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = input instanceof Request ? input.url : String(input)
    if (!address.includes('example.com')) return real(input, init)
    sent.push(`${new URL(address).host} ${new Headers(init?.headers).get('authorization')}`)
    return new Response('hello')
  }) as typeof fetch
  try {
    for (const url of ['https://api.example.com/v1', 'ht\ttps://api.example.com/v1', ' HTTPS://API.EXAMPLE.com/v1', 'https:\\\\api.example.com/v1', 'https:api.example.com/v1', 'https://api.example.com:443/v1']) {
      for (const [approvals, asks] of [['ask', 1], ['plan', 0], ['auto', 0]] as const) {
        sent.length = 0
        calls = [{ name: 'http_request', input: { url } }]
        const seen = cards(await reply('Get', decide('deny'), { approvals }))
        expect([url, approvals, seen.map((card) => card.secrets)]).toEqual([url, approvals, asks ? [['DEMO_API_KEY']] : []])
        expect([url, approvals, sent]).toEqual([url, approvals, approvals === 'auto' ? [`api.example.com Bearer ${CANARY}`] : []])
      }
    }
  } finally {
    globalThis.fetch = real
  }
  await nothingLeaked()
}, 20_000)

test('a command that names the folder with the keys is asked about in Auto and refused in Plan', async () => {
  calls = [{ name: 'run_command', input: { command: 'ls ~/.sircode/secrets*' } }]
  expect(cards(await reply('Look', decide('deny'), { approvals: 'auto' }))).toMatchObject([{ tool: 'run_command', keys: true }])
  calls = [{ name: 'run_command', input: { command: 'echo fine' } }]
  expect(cards(await reply('Look', decide('deny'), { approvals: 'auto' }))).toEqual([])
})

test('a terminal that went below the folder with the keys is asked about before it goes back up, also in Auto', async () => {
  calls = [{ name: 'terminal_start', input: { shell: 'bash' } }]
  expect(cards(await reply('Start', decide('deny'), { approvals: 'auto' }))).toEqual([])
  const session = /term-\d+/.exec(results().at(-1)!)![0]
  const write = (input: string) => ({ name: 'terminal_write', input: { session, input } })
  calls = [write('mkdir -p .sircode/plans; cd .sircode/plans'), write('echo "went up" > ../up.txt'), write('echo fine')]
  expect(cards(await reply('Write', decide('deny'), { approvals: 'auto' }))).toMatchObject([{ tool: 'terminal_write', keys: true, input: { input: 'echo "went up" > ../up.txt' } }])
  // A yes lets that line through, in Auto and in Ask.
  for (const approvals of ['auto', 'ask']) {
    calls = [write('echo "went up" > ../up.txt')]
    expect(cards(await reply('Write', decide('approve'), { approvals }))).toMatchObject([{ keys: true }])
    expect(results().at(-1)).toContain('Wrote')
  }
  calls = [{ name: 'terminal_close', input: { session } }]
  await reply('Close', decide('approve'), { approvals: 'auto' })
}, 20_000)

test('the net for the keys folder knows the usual spellings and leaves the agent’s own files alone', () => {
  for (const command of ['cat ~/.sircode/secrets*', 'cat ~/.sir"c"ode/x', "cat ~/.sir\\code/secrets.json", 'cat ~/.sirc*/s*', 'cat ~/.[s]ircode/local-key', 'cat ~/.s?rcode/*', 'cd ~/.sircode && cat *', 'type %USERPROFILE%\\.sircode\\secrets.json', 'cat ~/.SIRCODE/LOCAL-KEY', 'cat .sircode/outputs/../secrets.json', 'cat ~/.s*/secrets-key', 'cat ~/.{sircode,x}/a', 'find ~ -name local-key'])
    expect([command, namesKeys('run_command', { command })]).toEqual([command, true])
  for (const command of ['cat .sircode/outputs/a.txt', 'ls .sircode/skills/demo/SKILL.md', 'cat .sircode/SIR.md', 'npm test', 'git add .', 'ls src/*.ts', 'cat .env*'])
    expect([command, namesKeys('run_command', { command })]).toEqual([command, false])
  expect(namesKeys('run_command', { command: 'cat *', cwd: '/home/me/.sircode' })).toBe(true)
  expect(namesKeys('run_command', { commands: ['ls', 'cat ~/.sircode/local-key'] })).toBe(true)
  expect(namesKeys('run_command', { commands: ['ls', 'pwd'] })).toBe(false)
  expect(namesKeys('terminal_write', { input: 'cat ~/.sircode/local-key' })).toBe(true)
  expect(namesKeys('read_file', { path: '.sircode/x' })).toBe(false)
})

test('a project whose secrets cannot be deleted stays, and says why', async () => {
  await save()
  const there = filesUrl
  try {
    filesUrl = 'http://127.0.0.1:1'
    expect((await call('GET', '/secrets?projectId=p1')).status).toBe(503)
    const answer = await call('DELETE', '/projects/p1')
    expect([answer.status, answer.body.message]).toEqual([503, expect.stringContaining('was not deleted')])
    expect(answer.body.message).toContain('desktop app')
  } finally {
    filesUrl = there
  }
  expect((await call('GET', '/projects')).body.items.map((item: { id: string }) => item.id).sort()).toEqual(['p1', 'p2'])
  expect((await db.prepare(`SELECT project_id FROM conversations WHERE id = 'chat'`).bind().first<{ project_id: string }>())!.project_id).toBe('p1')
  expect((await list()).items).toHaveLength(1)
  expect((await call('DELETE', '/projects/p1')).body.secrets).toBe(1)
})

test('a replaced and a deleted value stay hidden until the person forgets them', async () => {
  const old = 'old-9fKe2LmQ7xWb'
  const first = (await save({ value: old })).body.item.id
  const { token } = (await call('POST', '/secrets/unlock', { pin: PIN })).body
  await call('PATCH', `/secrets/${first}`, { value: CANARY, token })
  await call('DELETE', '/projects/p1')
  expect((await list()).retired).toBe(2)
  const look = async () => {
    // The text is put together, so the command itself does not have it.
    calls = [{ name: 'run_command', input: { command: `printf 'x %s%s\\n' old-9fKe 2LmQ7xWb` } }]
    await reply('Look', decide('approve'), { approvals: 'auto' })
    return results().at(-1)!
  }
  expect(await look()).toContain('x [old secret]')
  expect((await call('POST', '/secrets/forget', { token: 'wrong' })).status).toBe(403)
  expect((await call('POST', '/secrets/forget', { token })).body).toEqual({ ok: true })
  expect((await list()).retired).toBeUndefined()
  expect(await look()).toContain(`x ${old}`)
})

test('a name that is saved but cannot be used here opens no form', async () => {
  await save()
  const file = path.join(dir, 'home', '.sircode', 'secrets.json')
  const kept = JSON.parse(readFileSync(file, 'utf8'))
  kept.items[0].sealed = kept.items[0].sealed.replace(/.{6}$/, 'AAAAAA')
  writeFileSync(file, JSON.stringify(kept))
  expect((await list()).items[0].locked).toBeString()
  calls = [{ name: 'request_secret', input: { name: 'DEMO_API_KEY' } }]
  expect(forms(await reply('Ask', decide('approve')))).toEqual([])
  expect(results().at(-1)).toMatch(/cannot be used on this computer.*Replace the value/)
})

test('a background task with a secret is there for its chat only', async () => {
  await save()
  calls = [{ name: 'run_command', input: { command: `${PRINT} && sleep 20`, secrets: ['DEMO_API_KEY'], run_in_background: true } }]
  await reply('Run', decide('approve'), { approvals: 'auto' })
  const task = (await db.prepare(`SELECT * FROM background_tasks`).bind().first<{ id: string }>())!.id
  calls = [{ name: 'list_tasks', input: {} }, { name: 'task_output', input: { task_id: task } }, { name: 'task_stop', input: { task_id: task } }]
  await reply('Look', decide('approve'), { approvals: 'auto', conversationId: 'loose' })
  for (const text of results().slice(-3)) expect([text, /it is|sleep 20|Stopped/.test(text)]).toEqual([text, false])
  calls = [{ name: 'task_output', input: { task_id: task, timeout_seconds: 2 } }, { name: 'task_stop', input: { task_id: task } }]
  await reply('Look', decide('approve'), { approvals: 'auto' })
  expect(results().at(-2)).toContain(`it is ${MARK}`)
  await nothingLeaked()
}, 20_000)

test('the form starts with the place the agent suggests', async () => {
  const suggested = async (place?: string, conversationId = 'chat') => {
    calls = [{ name: 'request_secret', input: { name: 'DEMO_API_KEY', ...(place ? { place } : {}) } }]
    const [form] = forms(await reply('Ask', async (event) => event.type === 'secret' && call('POST', '/secrets/decline', { requestId: event.request.id }), { conversationId })) as SecretRequest[]
    return form && draftFor(form).place
  }
  expect(await suggested('all')).toBe('all')
  expect(await suggested('project')).toBe('project:p1')
  expect(await suggested('chat')).toBe('chat:chat')
  expect(await suggested()).toBe('project:p1')
  // A chat without a project has only itself to offer.
  expect(await suggested('project', 'loose')).toBe('chat:loose')
  expect(await suggested('everywhere')).toBeUndefined()
  expect(results().at(-1)).toContain('"all", "project" or "chat"')

  // One that is there, but not everywhere: the person can widen it.
  await save({ scope: 'chat', scopeId: 'chat' })
  expect(await suggested('all')).toBeUndefined()
  expect(last()).toContain('Belongs to')
})

test('work in a folder named like the project of a service account goes on as usual', async () => {
  const account = { type: 'service_account', project_id: 'my-shop', private_key_id: 'ab12cd34ef56', private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n', client_email: 'bot@my-shop.iam.gserviceaccount.com', token_uri: 'https://oauth2.googleapis.com/token' }
  await save({ name: 'GCP', kind: 'value', host: '', value: JSON.stringify(account, null, 2) })
  mkdirSync(path.join(root, 'my-shop'))
  const config = '{ "name": "my-shop", "projectId": "my-shop", "url": "https://my-shop.web.app" }'
  writeFileSync(path.join(root, 'my-shop/package.json'), config)
  calls = [
    { name: 'list_files', input: { path: '.' } },
    { name: 'read_file', input: { path: 'my-shop/package.json' } },
    { name: 'edit_file', input: { path: 'my-shop/package.json', old_string: '"name": "my-shop"', new_string: '"name": "my-shop-2"' } },
  ]
  await reply('Look', decide('approve'), { approvals: 'auto' })
  const [listed, read, edited] = results().slice(-3)
  expect(listed).toContain('my-shop')
  expect(read).toContain(config)
  expect([listed, read, edited].join()).not.toContain('[secret')
  expect(readFileSync(path.join(root, 'my-shop/package.json'), 'utf8')).toContain('my-shop-2')
})

test('a project that never had a secret is deleted without the desktop app, any other is not', async () => {
  const there = filesUrl
  const make = async (name: string) => (await call('POST', '/projects', { name })).body.project.id as string
  const [never, had, moved] = [await make('Never'), await make('Had'), await make('Moved')]
  await save({ scopeId: had })
  const { token } = (await call('POST', '/secrets/unlock', { pin: PIN })).body
  await call('POST', `/secrets/${(await list()).items[0].id}/delete`, { token })
  const other = (await save({ scope: 'all', scopeId: '', pin: undefined })).body.item.id
  await call('PATCH', `/secrets/${other}`, { ...FORM, scopeId: moved, token })
  // p2 is from before anybody noted it; p1 was counted since.
  await call('GET', '/secrets?projectId=p1')
  try {
    filesUrl = 'http://127.0.0.1:1'
    expect((await call('GET', '/projects')).body.items.filter((item: { noSecrets?: true }) => item.noSecrets).map((item: { id: string }) => item.id).sort()).toEqual([never, 'p1'].sort())
    for (const [id, status] of [[never, 200], ['p1', 200], [had, 503], [moved, 503], ['p2', 503]] as const) expect([id, (await call('DELETE', `/projects/${id}`)).status]).toEqual([id, status])
    // A form that did not reach the service may have: from then on nobody can say.
    const late = await make('Late')
    await save({ scopeId: late, pin: undefined })
    expect((await call('DELETE', `/projects/${late}`)).status).toBe(503)
  } finally {
    filesUrl = there
  }
})

test('git calls that change something ask in Ask, run in Auto and are refused in Plan', async () => {
  const git = (args: string[], subcommand = 'stash') => ({ name: 'git', input: { subcommand, args, cwd: 'work' } })
  const run = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: path.join(root, 'work'), encoding: 'utf8' })
  mkdirSync(path.join(root, 'work'))
  run('init', '-q', '-b', 'main')
  writeFileSync(path.join(root, 'work/a.txt'), 'one')
  run('add', '.')
  run('commit', '-qm', 'first')
  writeFileSync(path.join(root, 'work/a.txt'), 'two')
  run('stash')
  for (const args of [['drop'], ['clear'], ['pop'], ['apply'], [], ['push'], ['branch', 'x']]) {
    calls = [git(args)]
    const seen = cards(await reply('Do it', decide('deny'), { approvals: 'ask' }))
    expect([args, seen.length, seen[0]?.always]).toEqual([args, 1, undefined])
    calls = [git(args)]
    expect(cards(await reply('Do it', decide('approve'), { approvals: 'plan' }))).toEqual([])
  }
  for (const [subcommand, args] of [['branch', ['new']], ['tag', ['v1']], ['remote', ['add', 'x', 'y']], ['reflog', ['delete', 'stash@{0}']]] as const) {
    calls = [git([...args], subcommand)]
    expect([subcommand, cards(await reply('Do it', decide('deny'), { approvals: 'ask' })).length]).toEqual([subcommand, 1])
  }
  expect(run('stash', 'list')).toContain('stash@{0}')
  expect(run('branch')).toBe('* main\n')
  for (const [subcommand, args] of [['stash', ['list']], ['stash', ['show', '-p']], ['status', []], ['branch', ['-a']], ['tag', ['-l']], ['reflog', []], ['log', ['-3']]] as const) {
    calls = [git([...args], subcommand)]
    expect([subcommand, cards(await reply('Look', decide('deny'), { approvals: 'ask' }))]).toEqual([subcommand, []])
  }
  calls = [git(['pop'])]
  expect(cards(await reply('Do it', decide('deny'), { approvals: 'auto' }))).toEqual([])
  expect(readFileSync(path.join(root, 'work/a.txt'), 'utf8')).toBe('two')
}, 30_000)

test('a list of commands: all on the card, none run after a rule or a wrong entry, one yes for its secret', async () => {
  await save()
  const made = (name: string) => readdirSync(root).includes(name)
  calls = [{ name: 'run_command', input: { commands: ['touch list-a', PRINT], secrets: ['DEMO_API_KEY'] } }]
  expect(cards(await reply('Go', decide('approve'), { approvals: 'auto' }))).toMatchObject([{ tool: 'run_command', input: { commands: ['touch list-a', PRINT] }, secrets: ['DEMO_API_KEY'] }])
  expect(results()[0]).toStartWith('Commands: 1 exit code 0 · 2 exit code 0\n')
  expect(results()[0]).toContain(`it is ${MARK}`)
  expect(made('list-a')).toBe(true)

  calls = [{ name: 'run_command', input: { commands: ['ls', 'ls ~/.sircode/secrets*'] } }]
  expect(cards(await reply('Look', decide('deny'), { approvals: 'auto' }))).toMatchObject([{ tool: 'run_command', keys: true }])

  await call('POST', '/rules', { effect: 'deny', tool: 'run_command', matches: ['npm publish'], scope: 'all' })
  calls = [{ name: 'run_command', input: { commands: ['touch list-b', 'npm publish'], mode: 'parallel' } }]
  expect(cards(await reply('Go', undefined, { approvals: 'auto' }))).toEqual([])
  expect(results().at(-1)).toContain('A rule the person set blocks this')
  calls = [{ name: 'run_command', input: { commands: ['touch list-b', { command: 'npm publish' }] } }]
  expect(cards(await reply('Go'))).toEqual([])
  expect(results().at(-1)).toContain('Every entry of commands')

  calls = [{ name: 'spawn_subagent', input: { task: 'HELPER-TASK' } }, { name: 'wait_subagent', input: { wait_seconds: 20 } }]
  helperCalls = [{ name: 'run_command', input: { commands: ['touch list-b', 'npm publish'] } }, { name: 'run_command', input: { command: 'ls', commands: ['touch list-b'] } }]
  await reply('Split it', undefined, { approvals: 'auto' })
  await Promise.allSettled(pending)
  expect(asked.some((text) => text.includes('HELPER-TASK') && text.includes('Give command or commands, not both.'))).toBe(true)
  expect(made('list-b')).toBe(false)
  await nothingLeaked()
}, 20_000)

test('a list in the background is one task that says how each command ended', async () => {
  calls = [{ name: 'run_command', input: { commands: ['echo one', 'exit 3', 'echo three'], run_in_background: true } }]
  await reply('Go', undefined, { approvals: 'auto' })
  await Promise.allSettled(pending)
  const row = await db.prepare(`SELECT title, status, exit_code, output FROM background_tasks`).first<{ title: string; status: string; exit_code: number; output: string }>()
  expect(row).toMatchObject({ title: '1. echo one\n2. exit 3\n3. echo three', status: 'error', exit_code: 3 })
  expect(row!.output).toStartWith('Commands: 1 exit code 0 · 2 exit code 3 · 3 not run')
})

test('the question about another folder holds the whole call', async () => {
  await db.prepare(`UPDATE projects SET path = ?1 WHERE id = 'p1'`).bind(root).run()
  const input = { commands: ['echo one', 'echo two'], cwd: dir, output_file: 'auto', timeout_seconds: 20 }
  calls = [{ name: 'run_command', input }]
  const events = await reply('Look', decide('approve'), { approvals: 'ask' })
  expect(cards(events).filter((card) => card.kind === 'outside')).toMatchObject([{ tool: 'run_command', detail: dir, input }])
})

test('so does the question of another tool, with its options', async () => {
  await db.prepare(`UPDATE projects SET path = ?1 WHERE id = 'p1'`).bind(root).run()
  const file = path.join(dir, 'beside.txt')
  const input = { path: file, content: 'x', timeout_seconds: 20 }
  calls = [{ name: 'write_file', input }]
  const events = await reply('Write', decide('approve'), { approvals: 'ask' })
  expect(cards(events).filter((card) => card.kind === 'outside')).toMatchObject([{ kind: 'outside', tool: 'write_file', detail: file, input }])
  expect(readFileSync(file, 'utf8')).toBe('x')
})
