import { afterEach, beforeEach, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createBackgroundSettings, followWork, paintMark, panelPlace, trayMark, trayTemplate, trayTip } from '../electron/background.mjs'
import { createVoicePanel, readVoice } from '../electron/voicePanel.mjs'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sircode-background-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const reply = (id: string, waiting = false, title = id) => ({ conversationId: id, replyId: `r-${id}`, waiting, title })
const act = { open() {}, newChat() {}, stopAll() {}, install() {}, quit() {} }

test('closing the window keeps the app running until someone turns that off', () => {
  const file = path.join(dir, 'background.json')
  const settings = createBackgroundSettings(file)
  expect(settings.read()).toEqual({ keep: true, notice: true })
  settings.save({ keep: false, notice: 'x', login: true })
  expect(createBackgroundSettings(file).read()).toEqual({ keep: false, notice: true })
  writeFileSync(file, 'broken')
  expect(createBackgroundSettings(file).read()).toEqual({ keep: true, notice: true })
})

test('the icon says that a chat waits before it says that one works', () => {
  expect([trayMark([]), trayMark([reply('a')]), trayMark([reply('a'), reply('b', true)])]).toEqual([null, 'working', 'waiting'])
  expect([trayTip([]), trayTip([reply('a')]), trayTip([reply('a'), reply('b')]), trayTip([reply('a'), reply('b', true)])]).toEqual(['Sir Code', 'Sir Code: 1 chat working', 'Sir Code: 2 chats working', 'Sir Code: 1 chat waits for you'])
})

test('the menu lists the working chats, those that wait first, and opens the one clicked', () => {
  const opened: (string | null)[] = []
  const menu = trayTemplate({ replies: [reply('a', false, 'Fix & test'), reply('b', true, '')], act: { ...act, open: (id: string | null) => opened.push(id) } })
  expect(menu.map((item) => item.label)).toEqual(['Open Sir Code', 'New chat', undefined, 'New chat: waits for you', 'Fix && test: working', 'Stop all replies', undefined, 'Quit Sir Code'])
  ;(menu[4] as { click: () => void }).click()
  expect(opened).toEqual(['a'])
  const idle = trayTemplate({ replies: [], update: '1.2.0', act }).map((item) => item.label)
  expect(idle).toContain('No chat is working')
  expect(idle).toContain('Restart and install version 1.2.0')
  expect(idle).not.toContain('Stop all replies')
  expect(trayTemplate({ replies: Array.from({ length: 12 }, (_, at) => reply(String(at))), act }).map((item) => item.label)).toContain('and 2 more')
})

test('the dot is in the lower right corner and leaves the rest of the icon alone', () => {
  const plain = Buffer.alloc(16 * 16 * 4, 9)
  expect(paintMark(plain, 16, null)).toBe(plain)
  const dotted = paintMark(plain, 16, 'waiting')
  const pixel = (x: number, y: number) => [...dotted.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)]
  expect(pixel(11, 11)).toEqual([0x37, 0x9a, 0xf0, 255])
  expect(pixel(2, 2)).toEqual([9, 9, 9, 9])
  expect([...plain].every((byte) => byte === 9)).toBe(true)
})

test('work is followed with the titles of its chats, and told only when it changes', async () => {
  let items = [reply('a')]
  let title = ''
  const seen: string[] = []
  const work = followWork({
    ask: async (at: string) => (at === '/chat/running' ? { items } : { items: [{ id: 'a', title }] }),
    changed: (replies: { title: string; waiting: boolean }[]) => seen.push(replies.map((item) => `${item.title}/${item.waiting}`).join()),
    every: 1e6,
  })
  await Bun.sleep(5)
  title = 'Named'
  await work.look()
  await work.look()
  items = [reply('a', true)]
  await work.look()
  items = []
  await work.look()
  work.stop()
  expect(seen).toEqual(['/false', 'Named/false', 'Named/true', ''])
})

test('a server that does not answer changes nothing', async () => {
  const work = followWork({ ask: async () => Promise.reject(new Error('gone')), changed: () => expect.unreachable(), every: 1e6 })
  await work.look()
  expect(work.replies()).toEqual([])
  work.stop()
})

const voice = { label: 'Listening', title: 'Chat', tone: 'you', muted: false, quiet: false, canMute: true, canTalk: false, dark: true }

test('the panel takes only what it knows', () => {
  expect(readVoice(null)).toBeNull()
  expect(readVoice({ ...voice, label: `a\n${'b'.repeat(200)}`, tone: 'x', muted: 'yes', html: '<b>' })).toEqual({ ...voice, label: `a ${'b'.repeat(78)}`, tone: 'idle' })
})

test('the panel sits in the lower right corner of the usable screen', () => {
  expect(panelPlace({ x: 100, y: 0, width: 1920, height: 1040 }, { width: 300, height: 70 })).toEqual({ x: 1704, y: 954, width: 300, height: 70 })
})

test('the panel is there only during a conversation with the window away, and only it can press its buttons', () => {
  const windows: FakeWindow[] = []
  class FakeWindow extends EventEmitter {
    visible = false
    destroyed = false
    sent: unknown[] = []
    webContents = Object.assign(new EventEmitter(), { send: (_channel: string, state: unknown) => this.sent.push(state), setWindowOpenHandler() {} })
    constructor() {
      super()
      windows.push(this)
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    loadFile = async () => {}
    isVisible = () => this.visible
    isDestroyed = () => this.destroyed
    showInactive = () => (this.visible = true)
    destroy = () => {
      this.destroyed = true
      this.emit('closed')
    }
  }
  const handlers: Record<string, (event: { sender: unknown }, deed?: string) => unknown> = {}
  let away = false
  const told: string[] = []
  let opened = 0
  const panel = createVoicePanel({
    BrowserWindow: FakeWindow,
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }) },
    ipcMain: { handle: (channel: string, run: (typeof handlers)[string]) => (handlers[channel] = run) },
    isAway: () => away,
    tell: (deed: string) => told.push(deed),
    open: () => opened++,
  })
  panel.say(voice)
  expect(windows).toEqual([])
  away = true
  panel.settle()
  expect(windows.length).toBe(1)
  windows[0].emit('ready-to-show')
  expect(windows[0].visible).toBe(true)
  panel.say({ ...voice, muted: true })
  expect(windows[0].sent).toEqual([{ ...voice, muted: true }])

  const sender = windows[0].webContents
  for (const deed of ['mute', 'open', 'format-disk']) handlers['sircode:voice-panel-do']({ sender }, deed)
  handlers['sircode:voice-panel-do']({ sender: {} }, 'end')
  expect([told, opened]).toEqual([['mute'], 1])
  expect(handlers['sircode:voice-panel-state']({ sender: {} })).toBeNull()

  away = false
  panel.settle()
  expect(windows[0].destroyed).toBe(true)
  away = true
  panel.settle()
  expect(windows.length).toBe(2)
  panel.say(null)
  expect(windows[1].destroyed).toBe(true)
  expect(panel.talking()).toBe(false)
})
