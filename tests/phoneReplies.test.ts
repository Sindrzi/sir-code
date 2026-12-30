// What a phone's words do on the server: they join, wait and stop as asked.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { replies } from '../src/worker/replyRegistry'
import type { ChatEvent } from '../src/shared/types'
import type { QueuedPrompt } from '../src/worker/queue'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-phone-replies-')))
const root = path.join(dir, 'repo')
const db = memoryD1()
const ctx = { waitUntil: (promise: Promise<unknown>) => void promise.catch(() => {}), passThroughOnException() {} } as unknown as ExecutionContext
let env: Env
let service: { port: number; close(): Promise<void> }
/** Says nothing until it is let go, then asks for one risky command. */
let letGo = () => {}
let asked = 0
const command = 'echo ran > ran.txt'
const model = createServer(async (request, response) => {
  if (request.method === 'GET') return void response.setHeader('content-type', 'application/json').end('{"data":[]}')
  let body = ''
  for await (const part of request) body += part
  const say = (message: object) => void response.setHeader('content-type', 'application/json').end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', ...message } }] }))
  // A title: only the reply itself brings tools.
  if (!JSON.parse(body).tools) return say({ content: 'Title' })
  const call = { id: `call-${++asked}`, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command }) } }
  letGo = () => {
    letGo = () => {}
    say({ content: null, tool_calls: [call] })
  }
})

const until = async <T>(look: () => T | undefined | null | false, ms = 8_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(10)) {
    const found = look()
    if (found) return found
  }
  throw new Error('It did not happen in time.')
}
const call = (route: string, method = 'GET', json?: unknown) =>
  app.fetch(
    new Request(`http://localhost/api${route}`, {
      method,
      headers: { 'x-sircode-key': TEST_KEY, 'content-type': 'application/json', origin: 'http://localhost' },
      ...(json ? { body: JSON.stringify(json) } : {}),
    }),
    env,
    ctx,
  )

beforeAll(async () => {
  mkdirSync(root, { recursive: true })
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home') })
  env = {
    SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}`,
    SIRCODE_LOCAL_KEY: TEST_KEY,
    OPENAI_API_KEY: 'test',
    OPENAI_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
    DB: db,
  } as unknown as Env
})
afterAll(async () => {
  for (const { conversationId } of replies.running()) replies.stop(conversationId)
  await until(() => replies.running().length === 0).catch(() => {})
  model.closeAllConnections()
  model.close()
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A reply in Auto that waits for its model. */
async function reply(more = {}) {
  const before = asked
  const response = await call('/chat', 'POST', { content: 'work', approvals: 'auto', workdir: root, ...more })
  expect(response.status).toBe(200)
  void response.text().catch(() => {})
  await until(() => asked > before)
  const entry = replies.running().find((item) => !item.ended)!
  return entry
}
const approval = (events: ChatEvent[]) => events.find((event) => event.type === 'approval')
const modeOf = async (chat: string) => (await db.prepare(`SELECT approvals FROM conversations WHERE id = ?`).bind(chat).first<{ approvals: string }>())?.approvals

test('a direction from the phone makes a reply in Auto ask from then on', async () => {
  const entry = await reply()
  const target = { conversationId: entry.conversationId, replyId: entry.replyId }
  const sent = await call('/chat/steer', 'POST', { ...target, content: 'do this', approvals: 'ask' })
  expect(sent.status).toBe(200)
  // Saved at once: a wake after the reply goes on in the chat's mode.
  expect(await modeOf(entry.conversationId)).toBe('ask')
  await until(() => (letGo(), approval(entry.events)))
  expect(existsSync(path.join(root, 'ran.txt'))).toBe(false)
  await call('/chat/stop', 'POST', { conversationId: entry.conversationId })
}, 20_000)

test('a direction from the computer leaves the mode alone', async () => {
  const entry = await reply()
  await call('/chat/steer', 'POST', { conversationId: entry.conversationId, replyId: entry.replyId, content: 'do this' })
  await until(() => (letGo(), existsSync(path.join(root, 'ran.txt'))))
  expect(approval(entry.events)).toBeUndefined()
  expect(await modeOf(entry.conversationId)).toBe('auto')
  await call('/chat/stop', 'POST', { conversationId: entry.conversationId })
}, 20_000)

test('a queued prompt keeps the mode the phone gave it', async () => {
  const chat = crypto.randomUUID()
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?, 'dev-user', 'x', 'm', 1, 1)`).bind(chat).run()
  const items = async (response: Response) => ((await response.json()) as { items: QueuedPrompt[] }).items
  await call('/queue', 'POST', { conversationId: chat, content: 'mine' })
  const both = await items(await call('/queue', 'POST', { conversationId: chat, content: 'from the phone', approvals: 'ask' }))
  expect(both.map(({ content, approvals }) => [content, approvals])).toEqual([
    ['mine', undefined],
    ['from the phone', 'ask'],
  ])
  // Rewritten by the phone, the words are the phone's; by the computer, the mode stays.
  const edited = await items(await call(`/queue/${both[0].id}`, 'PATCH', { conversationId: chat, content: 'changed', approvals: 'ask' }))
  expect(edited[0]).toMatchObject({ content: 'changed', approvals: 'ask' })
  const again = await items(await call(`/queue/${both[0].id}`, 'PATCH', { conversationId: chat, content: 'back' }))
  expect(again[0]).toMatchObject({ content: 'back', approvals: 'ask' })
})

test('what one phone started stops together, and it starts nothing more', async () => {
  const theirs = await reply({ startedBy: 'phone:removed' })
  const running = call('/shell', 'POST', { command: 'sleep 20; echo late > late.txt', workdir: root, startedBy: 'phone:removed' })
  const own = call('/shell', 'POST', { command: 'sleep 1; echo own', workdir: root })
  await Bun.sleep(400)
  const began = Date.now()
  expect((await call('/shell/stop', 'POST', { startedBy: 'phone:removed' })).status).toBe(200)
  expect((await call('/chat/stop', 'POST', { startedBy: 'phone:removed' })).status).toBe(200)
  expect(((await (await running).json()) as { output: string }).output).toContain('stopped before it finished')
  expect(Date.now() - began).toBeLessThan(8_000)
  expect(theirs.ended).toBe(true)
  expect(((await (await own).json()) as { output: string }).output).toContain('own')
  expect((await call('/chat', 'POST', { content: 'more', startedBy: 'phone:removed' })).status).toBe(403)
  expect(((await (await call('/shell', 'POST', { command: 'echo more', workdir: root, startedBy: 'phone:removed' })).json()) as { output: string }).output).not.toContain('exit code 0')
}, 30_000)
