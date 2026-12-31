// Going on without the window. Closing it hides it and leaves an icon in the
// tray: replies, scheduled tasks, the phone and a voice conversation go on.
// Quit, in the tray and in the menu, ends the app, and asks while a chat works.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Starts the app without its window, as signing in to the computer does. */
export const HIDDEN = '--hidden'
/** Asks the running app to quit without a question: the installer needs its files. */
export const QUIT = '--quit'

const DEFAULTS = { keep: true, notice: true }

/** keep: closing the window leaves the app running; notice: a notification says so. */
export function createBackgroundSettings(file) {
  let settings = null
  const read = () => {
    if (settings) return settings
    settings = { ...DEFAULTS }
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      for (const key of Object.keys(DEFAULTS)) if (typeof saved?.[key] === 'boolean') settings[key] = saved[key]
    } catch {
      /* nothing saved yet */
    }
    return settings
  }
  return {
    read,
    save(changes) {
      const next = { ...read() }
      for (const key of Object.keys(DEFAULTS)) if (typeof changes?.[key] === 'boolean') next[key] = changes[key]
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(next))
      return (settings = next)
    },
  }
}

const chats = (count) => (count === 1 ? '1 chat' : `${count} chats`)

/** What the icon says when the pointer rests on it. */
export function trayTip(replies) {
  const waiting = replies.filter((reply) => reply.waiting).length
  if (waiting) return `Sir Code: ${chats(waiting)} ${waiting === 1 ? 'waits' : 'wait'} for you`
  return replies.length ? `Sir Code: ${chats(replies.length)} working` : 'Sir Code'
}

/** The dot on the icon: a question for the person comes before work. */
export const trayMark = (replies) => (replies.some((reply) => reply.waiting) ? 'waiting' : replies.length ? 'working' : null)

const MAX_LISTED = 10
/** A single & would become an underlined letter in a menu. */
const inMenu = (text) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim() || 'New chat'
  return (line.length > 50 ? `${line.slice(0, 49).trimEnd()}…` : line).replace(/&/g, '&&')
}

/** The menu of the tray icon, as Electron's template. */
export function trayTemplate({ replies, update = null, act }) {
  const listed = [...replies].sort((a, b) => Number(b.waiting) - Number(a.waiting)).slice(0, MAX_LISTED)
  return [
    { label: 'Open Sir Code', click: () => act.open(null) },
    { label: 'New chat', click: () => act.newChat() },
    { type: 'separator' },
    ...(listed.length
      ? [
          ...listed.map((reply) => ({ label: `${inMenu(reply.title)}: ${reply.waiting ? 'waits for you' : 'working'}`, click: () => act.open(reply.conversationId) })),
          ...(replies.length > listed.length ? [{ label: `and ${replies.length - listed.length} more`, enabled: false }] : []),
          { label: 'Stop all replies', click: () => act.stopAll() },
        ]
      : [{ label: 'No chat is working', enabled: false }]),
    { type: 'separator' },
    ...(update ? [{ label: `Restart and install version ${update}`, click: () => act.install() }] : []),
    { label: 'Quit Sir Code', click: () => act.quit() },
  ]
}

const COLORS = { working: [0x5b, 0x9d, 0xf0], waiting: [0xf0, 0x9a, 0x37] }

/** Paints the dot into the lower right corner of a square BGRA picture. */
export function paintMark(bitmap, size, mark) {
  const color = COLORS[mark]
  if (!color) return bitmap
  const painted = Buffer.from(bitmap)
  const radius = size * 0.23
  const middle = size - radius - 0.5
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const away = Math.hypot(x + 0.5 - middle, y + 0.5 - middle)
      const at = (y * size + x) * 4
      // A clear ring sets it off from the icon.
      if (away <= radius) painted.set([color[2], color[1], color[0], 255], at)
      else if (away <= radius + size * 0.07) painted.fill(0, at, at + 4)
    }
  }
  return painted
}

/** The lower right corner of the part of the screen that windows may use. */
export const panelPlace = (area, { width, height }, margin = 16) => ({ x: area.x + area.width - width - margin, y: area.y + area.height - height - margin, width, height })

/**
 * Follows which chats work.
 *
 * @param ask gets an /api address, answers its JSON
 * @param changed gets the replies, each with the title of its chat
 */
export function followWork({ ask, changed, every = 2_000 }) {
  let replies = []
  let titles = new Map()
  let timer = null
  let stopped = false
  const look = async () => {
    try {
      const { items } = await ask('/chat/running')
      const key = (list) => list.map((item) => `${item.replyId}:${item.waiting}`).join()
      const same = key(items) === key(replies)
      // A new chat gets its name a moment after its reply begins.
      if (items.some((item) => !titles.get(item.conversationId))) {
        const found = await ask('/conversations')
        titles = new Map(found.items.map((chat) => [chat.id, chat.title]))
      } else if (same) return
      const next = items.map((item) => ({ ...item, title: titles.get(item.conversationId) ?? '' }))
      const renamed = next.some((item, at) => item.title !== replies[at]?.title)
      replies = next
      if (!stopped && (!same || renamed)) changed(replies)
    } catch {
      /* the server starts or ends; look again */
    }
  }
  const go = async () => {
    await look()
    if (!stopped) timer = setTimeout(go, every)
    timer?.unref?.()
  }
  void go()
  return {
    replies: () => replies,
    look,
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
