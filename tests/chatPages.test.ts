// Which browser page belongs to which chat, without Electron.
import { afterAll, beforeEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createChatPages, HIDDEN_PAGES } from '../electron/chatPages.mjs'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

/** A call of a chat, from its start to its end. */
const use = (pages: any, chat: string) => pages.inOrder(chat, async () => pages.active(chat))

test('each chat has its own page, whichever was active last', () => {
  const pages = createChatPages()
  pages.register('a', 'tab-a', 1)
  pages.register('b', 'tab-b', 2)
  expect([pages.active('a'), pages.active('b'), pages.active('c')]).toEqual([1, 2, null])
  expect(pages.activate('a', 2)).toBe(false)
  expect(pages.active('a')).toBe(1)
  pages.register('a', 'tab-a2', 3)
  expect(pages.active('a')).toBe(1)
  expect(pages.activate('a', 3)).toBe(true)
  expect(pages.active('a')).toBe(3)
  pages.unregister(3)
  expect([pages.active('a'), pages.contents('tab-a'), pages.contents('tab-a2')]).toEqual([null, 1, null])
})

test('a shared page is used only by the chat it is active in', () => {
  const pages = createChatPages()
  pages.register(null, 'shared', 1)
  expect([pages.active('a'), pages.active('b')]).toEqual([null, null])
  pages.activate('a', 1)
  expect([pages.active('a'), pages.active('b')]).toEqual([1, null])
  pages.activate('a', null)
  expect(pages.active('a')).toBe(null)
})

test('a tab that is shared, or goes along to the address of a new chat, changes its owner', () => {
  const pages = createChatPages()
  pages.register('draft', 'tab', 1)
  pages.register('chat', 'tab', 1)
  expect([pages.active('draft'), pages.active('chat')]).toEqual([null, 1])
  pages.register(null, 'tab', 1)
  expect(pages.active('chat')).toBe(null)
})

test('a deleted chat has no page and gets none again', () => {
  const pages = createChatPages()
  pages.register('a', 'tab', 1)
  pages.drop('a')
  expect([pages.active('a'), pages.contents('tab'), pages.dropped('a'), pages.dropped('b')]).toEqual([null, null, true, false])
  expect(pages.register('a', 'late', 2)).toBe(false)
  expect(pages.active('a')).toBe(null)
})

test('four hidden pages stay, and the one unused longest closes first', async () => {
  const pages = createChatPages()
  expect(HIDDEN_PAGES).toBe(4)
  for (let n = 1; n <= 5; n++) {
    pages.register(`c${n}`, `t${n}`, n)
    await use(pages, `c${n}`)
  }
  expect(pages.unneeded()).toEqual(['t1'])
  await use(pages, 'c1')
  expect(pages.unneeded()).toEqual(['t2'])
  // What the person looks at is not hidden.
  pages.show(['t3'])
  expect(pages.unneeded()).toEqual([])
})

test('a page only the person used closes with its chat, as it always did', async () => {
  const pages = createChatPages()
  pages.register('a', 'mine', 1)
  pages.show(['mine'])
  expect(pages.unneeded()).toEqual([])
  pages.show([])
  expect(pages.unneeded()).toEqual(['mine'])
  await use(pages, 'a')
  expect(pages.unneeded()).toEqual([])
})

test('a page is not closed while a call uses it', async () => {
  const pages = createChatPages({ limit: 0 })
  let end = () => {}
  const call = pages.inOrder('a', () => new Promise<void>((resolve) => (end = resolve)))
  await Bun.sleep(1)
  pages.register('a', 'tab', 1)
  expect(pages.unneeded()).toEqual([])
  end()
  await call
  expect(pages.unneeded()).toEqual(['tab'])
})

test('calls of one chat run in order, another chat does not wait', async () => {
  const pages = createChatPages()
  const said: string[] = []
  let end = () => {}
  const first = pages.inOrder('a', () => new Promise<void>((resolve) => (end = () => (said.push('a1'), resolve()))))
  const second = pages.inOrder('a', async () => void said.push('a2'))
  await pages.inOrder('b', async () => void said.push('b1'))
  expect(said).toEqual(['b1'])
  end()
  await Promise.all([first, second])
  expect(said).toEqual(['b1', 'a1', 'a2'])
  // A call that fails does not stop the next one.
  await expect(pages.inOrder('a', () => Promise.reject(new Error('gone')))).rejects.toThrow('gone')
  expect(await pages.inOrder('a', async () => 'fine')).toBe('fine')
})

// ---------------------------------------------------------------------------
// The chat travels with a call: from a reply or a helper to the app's window.

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-chat-pages-')))
const root = path.join(dir, 'home/workspace')
mkdirSync(root, { recursive: true })
let used: unknown[][] = []
const note = (name: string) => async (...args: unknown[]) => (used.push([name, ...args]), name === 'preview' || name.startsWith('preview') ? true : `${name} done`)
const names = ['preview', 'previewFolder', 'previewClose', 'previewReload', 'webOpen', 'webRead', 'webClick', 'webType', 'webBack', 'webNavigate', 'webInfo', 'webSnapshot', 'webFind', 'webText', 'webHtml', 'webGet', 'webWait', 'webPress', 'webHover', 'webScroll', 'webSelect', 'webEval', 'webConsole', 'webScreenshot', 'webForward', 'webReload']
const service: { port: number; close(): Promise<void>; openFile(file: string): Promise<boolean> } = await startAgentService({ key: TEST_KEY, root, home: path.join(dir, 'home'), port: 0, dataFolder: path.join(dir, 'app'), host: Object.fromEntries(names.map((name) => [name, note(name)])), log() {} })

type Call = { name: string; input: object }
let calls: Call[] = []
let helperCalls: Call[] = []
let turn = 0
const model = Bun.serve({
  port: 0,
  async fetch(request) {
    if (!request.url.endsWith('/chat/completions')) return new Response('', { status: 404 })
    const text = await request.text()
    if (!(JSON.parse(text) as { tools?: unknown[] }).tools?.length) return Response.json({ choices: [{ message: { content: 'A title' } }] })
    const next = (text.includes('HELPER-TASK') && !text.includes('"spawn_subagent","arguments') ? helperCalls : calls).shift()
    return Response.json({ choices: [{ message: next ? { tool_calls: [{ id: `c${++turn}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.input) } }] } : { content: 'Done.' } }] })
  },
})
afterAll(async () => {
  model.stop(true)
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  used = []
  calls = []
  helperCalls = []
})

const reply = async (chat: string) => {
  const db = memoryD1()
  const pending: Promise<unknown>[] = []
  const send = (route: string, json: object) =>
    app.fetch(
      new Request(`http://sir.test/api${route}`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json' }, body: JSON.stringify(json) }),
      { DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1`, SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}` } as unknown as Env,
      { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException() {} } as unknown as ExecutionContext,
    )
  // The first request makes the tables.
  await send('/secrets/reset', {})
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, titled) VALUES (?, 'dev-user', 'Chat', 'gpt-5', 1, 1, 1)`).bind(chat).run()
  await (await send('/chat', { conversationId: chat, content: 'Work', approvals: 'auto' })).text()
  await Promise.allSettled(pending)
}

test('a call of a reply says which chat it is from', async () => {
  calls = [{ name: 'web_open', input: { url: 'https://example.com' } }, { name: 'artifact_create', input: { title: 'Mine', html: '<p>x</p>' } }]
  await reply('chat-a')
  expect(used).toEqual([['webOpen', 'https://example.com', 'chat-a'], ['preview', expect.stringContaining('mine.html'), 'chat-a']])
})

test('a call of a helper is from the chat of that helper', async () => {
  calls = [{ name: 'spawn_subagent', input: { task: 'HELPER-TASK' } }, { name: 'wait_subagent', input: { wait_seconds: 20 } }]
  helperCalls = [{ name: 'web_text', input: {} }]
  await reply('chat-b')
  expect(used).toEqual([['webText', {}, 'chat-b']])
})

test('every browser and preview tool gets the chat; the person’s own click has none', async () => {
  const input = { url: 'https://example.com', selector: '#a', text: 'x', query: 'x', key: 'Enter', code: '1' }
  const tool = async (name: string, body: object) =>
    await (await fetch(`http://127.0.0.1:${service.port}/tool`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ name, input, ...body }) })).json()
  const tools = ['web_open', 'web_click', 'web_type', 'web_back', 'web_navigate', 'web_info', 'web_snapshot', 'web_find', 'web_text', 'web_html', 'web_get', 'web_wait', 'web_press', 'web_hover', 'web_scroll', 'web_select', 'web_eval', 'web_console', 'web_screenshot', 'web_forward', 'web_reload', 'preview_close', 'preview_reload']
  for (const name of tools) expect([name, await tool(name, { chat: 'c' })]).toEqual([name, { output: expect.any(String) }])
  expect(used.map((call) => call.at(-1))).toEqual(tools.map(() => 'c'))
  used = []
  // A call that names no chat is still an agent's: it must not count as the person's.
  await tool('web_text', {})
  expect(used).toEqual([['webText', input, '']])
  used = []
  await service.openFile('.')
  expect(used).toEqual([['previewFolder', root]])
})

const never = () => new Promise<string>(() => {})
const soon = <T,>(value: T) => new Promise<T>((resolve) => setTimeout(resolve, 5, value))

test('a call that never ends stops the chat only for its time', async () => {
  const pages = createChatPages({ callTime: 40, patience: 10 })
  const stuck = pages.inOrder('a', never)
  const next = pages.inOrder('a', () => soon('next'))
  await expect(stuck).rejects.toThrow('web_reload')
  expect(await next).toBe('next')
})

test('opening a page gets past a stuck call, but not past one that is only at work', async () => {
  const pages = createChatPages({ callTime: 10_000, patience: 40 })
  const order: string[] = []
  const work = pages.inOrder('a', () => soon('').then(() => void order.push('work')))
  await pages.inOrder('a', async () => void order.push('open'), { restarts: true })
  await work
  expect(order).toEqual(['work', 'open'])
  void pages.inOrder('a', never).catch(() => {})
  expect(await pages.inOrder('a', () => soon('open'), { restarts: true })).toBe('open')
})

test('running and queued calls of a deleted chat say that it was deleted', async () => {
  const pages = createChatPages()
  let ran = false
  const running = pages.inOrder('a', never)
  const queued = pages.inOrder('a', async () => void (ran = true))
  const ended = Promise.allSettled([running, queued])
  await soon('')
  pages.drop('a')
  expect((await ended).map((call) => call.status === 'rejected' && call.reason.message)).toEqual(['This chat was deleted.', 'This chat was deleted.'])
  expect(ran).toBe(false)
})

test('an agent works in a page nobody sees, and on screen until its turn ends', async () => {
  const pages = createChatPages()
  pages.register('a', 'tab', 1)
  pages.register('b', 'mine', 2)
  pages.show(['tab', 'mine'])
  expect([pages.agents(1), pages.agents(9)]).toEqual([false, false])
  await pages.inOrder('a', () => soon(''))
  expect([pages.agents(1), pages.agents(2)]).toEqual([true, false])
  pages.rest('a')
  expect(pages.agents(1)).toBe(false)
  pages.show([])
  expect([pages.agents(1), pages.agents(2)]).toEqual([true, false])
})
