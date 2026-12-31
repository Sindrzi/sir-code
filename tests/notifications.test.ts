import { afterEach, beforeEach, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { claimAgentService, startAgentService } from '../electron/agent-service.mjs'
import { chatInUrl, createNotifier, shortcutPlan } from '../electron/notifications.mjs'
import { TEST_KEY } from './localKeyFixture'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sircode-notify-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

type Behaviour = 'show' | 'failed' | 'late-failed' | 'silent' | 'throws'

const setup = (behaviour: Behaviour, over: Record<string, unknown> = {}) => {
  const shown: FakeNotification[] = []
  const inApp: Record<string, unknown>[] = []
  const opened: (string | null)[] = []
  let flashes = 0
  class FakeNotification extends EventEmitter {
    static isSupported = () => true
    closed = false
    constructor(public options: { title: string; body: string }) {
      super()
    }
    show() {
      if (behaviour === 'throws') throw new Error('no presenter')
      shown.push(this)
      if (behaviour === 'show' || behaviour === 'late-failed') queueMicrotask(() => this.emit('show', {}))
      if (behaviour === 'failed') queueMicrotask(() => this.emit('failed', {}, 'dropped'))
      if (behaviour === 'late-failed') setTimeout(() => this.emit('failed', {}, 'Settings prevent it'), 5)
    }
    close() {
      this.closed = true
    }
  }
  const state = { focused: false, chat: null as string | null }
  const notifier = createNotifier({
    Notification: FakeNotification,
    settingsFile: path.join(dir, 'notifications.json'),
    isFocused: () => state.focused,
    shownChat: () => state.chat,
    showInApp: (payload: Record<string, unknown>) => {
      inApp.push(payload)
      return true
    },
    flash: () => {
      flashes++
    },
    open: (id: string | null) => opened.push(id),
    timeout: 40,
    grace: 15,
    ...over,
  })
  return { notifier, shown, inApp, opened, state, flashes: () => flashes }
}

const notice = { kind: 'done', conversationId: 'c1', title: 'Chat', body: 'Finished.' }

test('an accepted notification is reported as shown, and a click opens its chat', async () => {
  const s = setup('show')
  expect(await s.notifier.announce(notice)).toEqual({ shown: true, via: 'system' })
  expect(s.shown[0].options).toMatchObject({ title: 'Chat', body: 'Finished.' })
  expect(s.inApp).toEqual([])
  s.shown[0].emit('click', {})
  expect(s.opened).toEqual(['c1'])
})

test('every way the system can refuse falls back to the app window', async () => {
  for (const [behaviour, reason] of [
    ['failed', 'dropped'],
    ['late-failed', 'Settings prevent it'],
    ['silent', 'The system did not confirm the notification'],
    ['throws', 'no presenter'],
  ] as const) {
    const s = setup(behaviour)
    expect(await s.notifier.announce(notice)).toEqual({ shown: true, via: 'app', reason })
    expect(s.inApp).toEqual([{ ...notice }])
    expect(s.flashes()).toBe(1)
  }
})

test('Allow and Deny answer the card without opening the window', async () => {
  const decided: string[][] = []
  const s = setup('show', { decide: async (...answer: string[]) => void decided.push(answer) })
  await s.notifier.announce({ ...notice, kind: 'approval', approvalId: 'a1' })
  expect(s.shown[0].options).toMatchObject({ actions: [{ type: 'button', text: 'Allow' }, { type: 'button', text: 'Deny' }] })
  s.shown[0].emit('action', { actionIndex: 1 }, 1)
  expect([decided, s.opened]).toEqual([[['a1', 'deny']], []])
  // Without a card there is nothing to press.
  await s.notifier.announce({ ...notice, kind: 'approval' })
  expect(s.shown[1].options).toEqual({ title: 'Chat', body: 'Finished.' })
})

test('an answer that does not get through opens the chat', async () => {
  const s = setup('show', { decide: () => Promise.reject(new Error('gone')) })
  await s.notifier.announce({ ...notice, kind: 'approval', approvalId: 'a1' })
  s.shown[0].emit('action', { actionIndex: 0 }, 0)
  await Bun.sleep(1)
  expect(s.opened).toEqual(['c1'])
})

test('no app window to fall back to is a failure', async () => {
  const s = setup('failed', { showInApp: () => false })
  expect(await s.notifier.message('Hi', '')).toEqual({ shown: false, reason: 'dropped' })
})

test('nothing pops up for the chat being looked at', async () => {
  const s = setup('show')
  Object.assign(s.state, { focused: true, chat: 'c1' })
  expect(await s.notifier.announce(notice)).toEqual({ shown: false, reason: 'watching' })
  // Same chat, but the window is behind another one.
  s.state.focused = false
  expect((await s.notifier.announce(notice)).via).toBe('system')
})

test('another chat open in the focused window gets one in-app notice', async () => {
  const s = setup('show')
  Object.assign(s.state, { focused: true, chat: 'c2' })
  expect(await s.notifier.announce(notice)).toEqual({ shown: true, via: 'app' })
  expect(s.shown).toEqual([])
  expect(s.inApp.length).toBe(1)
  expect(s.flashes()).toBe(0)
})

test('each switch is saved and turns its kinds off', async () => {
  const s = setup('show')
  expect(s.notifier.settings()).toEqual({ done: true, error: true, needsYou: true })
  await s.notifier.saveSettings({ needsYou: false, junk: 1, done: 'x' })
  expect(JSON.parse(readFileSync(path.join(dir, 'notifications.json'), 'utf8'))).toEqual({ done: true, error: true, needsYou: false })
  const again = setup('show')
  for (const kind of ['approval', 'question']) expect(await again.notifier.announce({ ...notice, kind })).toEqual({ shown: false, reason: 'off' })
  expect((await again.notifier.announce(notice)).via).toBe('system')
  expect((await again.notifier.announce({ ...notice, kind: 'error' })).via).toBe('system')
  // The agent's own notify tool and the test button do not depend on them.
  expect((await again.notifier.test()).via).toBe('system')
})

test('chat ids come only from the chat route', () => {
  expect(chatInUrl('http://localhost:5173/c/abc-1?x=1#y')).toBe('abc-1')
  expect(chatInUrl('http://localhost:5173/settings')).toBeNull()
  expect(chatInUrl('')).toBeNull()
})

test("Start Menu shortcut: ours is kept or refreshed, the person's own is left alone", () => {
  const wanted = { target: 'C:\\e.exe', args: '"C:\\p\\main.mjs"', cwd: 'C:\\p', appUserModelId: 'SirCode.Desktop', toastActivatorClsid: '{A}' }
  expect(shortcutPlan(null, wanted)).toBe('write')
  expect(shortcutPlan({ ...wanted, target: 'c:\\E.exe' }, wanted)).toBe('keep')
  expect(shortcutPlan({ ...wanted, cwd: 'C:\\old' }, wanted)).toBe('write')
  // One written before the app had its own icon.
  expect(shortcutPlan({ ...wanted, icon: '' }, { ...wanted, icon: 'C:\\p\\icon.ico' })).toBe('write')
  expect(shortcutPlan({ target: 'C:\\Start.bat', appUserModelId: '' }, wanted)).toBe('foreign')
})

const post = (port: number, route: string, body: unknown, headers: Record<string, string> = { 'x-sircode-key': TEST_KEY }) =>
  fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers, body: JSON.stringify(body) })

test('/notify hands a valid notice to the desktop app', async () => {
  const got: unknown[] = []
  const host = { announce: async (value: unknown) => got.push(value), notify: async () => ({ shown: true, via: 'app', reason: 'dropped' }) }
  const service = await startAgentService({ key: TEST_KEY, root: dir, port: 0, host })
  const { port } = service
  try {
    expect((await post(port, '/notify', notice, {})).status).toBe(403)
    expect((await post(port, '/notify', { ...notice, kind: 'spam' })).status).toBe(400)
    expect((await post(port, '/notify', null)).status).toBe(400)
    expect((await post(port, '/notify', { ...notice, extra: 1 })).status).toBe(200)
    expect(got).toEqual([notice])
    const tool = (await (await post(port, '/tool', { name: 'notify', input: { title: 'Hi' } })).json()) as { output: string }
    expect(tool.output).toContain('dropped')
    expect(tool.output).not.toContain('Notification shown')
    // The desktop app's own service is never given away.
    expect((await post(port, '/yield', {})).status).toBe(409)
  } finally {
    await service.close()
  }
})

test('the service says whether the window is closed, and drops buttons for a text it had to cut', async () => {
  const got: Record<string, unknown>[] = []
  let closed = false
  const service = await startAgentService({ key: TEST_KEY, root: dir, port: 0, host: { announce: async (value: Record<string, unknown>) => got.push(value), windowClosed: () => closed } })
  const { port } = service
  const look = async () => (await fetch(`http://127.0.0.1:${port}/window`, { headers: { 'x-sircode-key': TEST_KEY } })).json()
  try {
    expect(await look()).toEqual({ closed: false })
    closed = true
    expect(await look()).toEqual({ closed: true })
    for (const over of [{}, { body: 'x'.repeat(500) }, { kind: 'done' }]) await post(port, '/notify', { ...notice, kind: 'approval', approvalId: 'a1', ...over })
    expect(got.map((item) => item.approvalId)).toEqual(['a1', undefined, undefined])
  } finally {
    await service.close()
  }
})

test('the notify tool fails when nothing reached the person', async () => {
  const service = await startAgentService({ key: TEST_KEY, root: dir, port: 0, host: { notify: async () => ({ shown: false, reason: 'dropped' }) } })
  const { port } = service
  try {
    const tool = (await (await post(port, '/tool', { name: 'notify', input: { title: 'Hi' } })).json()) as { error: string }
    expect(tool.error).toContain('dropped')
  } finally {
    await service.close()
  }
})

test("the desktop app takes the port over from the dev server's service", async () => {
  let yielded = 0
  const plain = await startAgentService({
    key: TEST_KEY,
    root: dir,
    port: 0,
    onYield: () => {
      yielded++
      void plain.close()
    },
  })
  const { port } = plain
  expect((await post(port, '/notify', notice)).status).toBe(503)
  const got: unknown[] = []
  const mine = await claimAgentService({ key: TEST_KEY, root: dir, port, host: { announce: async (value: unknown) => got.push(value) } })
  try {
    expect(yielded).toBe(1)
    expect((await post(port, '/notify', notice)).status).toBe(200)
    expect(got).toEqual([notice])
  } finally {
    await mine.close()
  }
})
