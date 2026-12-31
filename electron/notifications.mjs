// Notifications for the person: when a chat finishes, stops or needs them, and
// when the agent's notify tool has something to say.
//
// The system can refuse a notification without telling anyone, so every one is
// followed until the system confirms it. When it does not, the message goes to
// the app window instead and the taskbar button asks for attention.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** The identity Windows files the app's notifications under. */
export const APP_USER_MODEL_ID = 'SirCode.Desktop'
export const TOAST_ACTIVATOR_CLSID = '{7A0F5C1E-3B64-4D0B-9C1A-5E0B7C2D9F41}'

const DEFAULTS = { done: true, error: true, needsYou: true }
const SWITCH = { done: 'done', error: 'error', approval: 'needsYou', question: 'needsYou' }
// Kept for clicks from the notification centre, long after they left the screen.
const MAX_LIVE = 50

/** The chat a page address shows, or null. */
export function chatInUrl(url) {
  try {
    return /^\/c\/([\w-]+)\/?$/.exec(new URL(url).pathname)?.[1] ?? null
  } catch {
    return null
  }
}

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase()

/** What to do with a Start Menu shortcut that has our name: keep, (re)write, or leave the person's own alone. */
export function shortcutPlan(existing, wanted) {
  if (!existing) return 'write'
  if (!same(existing.appUserModelId, wanted.appUserModelId)) return 'foreign'
  return Object.keys(wanted).every((key) => same(existing[key], wanted[key])) ? 'keep' : 'write'
}

/**
 * Windows drops notifications, without an error, from a program that has no
 * Start Menu shortcut carrying its AppUserModelID. The installer makes one, which
 * gets the click handler here; an app run from its folder has no `main` in the
 * program itself, so its shortcut names it.
 */
export function registerWithWindows({ app, shell, main, cwd, icon, log = () => {} }) {
  if (process.platform !== 'win32') return
  const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  const read = (file) => {
    try {
      return shell.readShortcutLink(file)
    } catch {
      return null
    }
  }
  try {
    // Electron writes an Electron.lnk of its own and takes the click handler's
    // id from it when it is already there. Both shortcuts must agree on it.
    const clsid = read(path.join(programs, 'Electron.lnk'))?.toastActivatorClsid || TOAST_ACTIVATOR_CLSID
    app.setToastActivatorCLSID(clsid)
    const wanted = { target: process.execPath, args: main ? `"${main}"` : '', cwd, icon, appUserModelId: APP_USER_MODEL_ID, toastActivatorClsid: clsid }
    for (const name of ['Sir Code.lnk', 'Sir Code (desktop).lnk']) {
      const file = path.join(programs, name)
      const plan = shortcutPlan(read(file), wanted)
      if (plan === 'foreign') continue
      if (plan === 'write' && !shell.writeShortcutLink(file, 'create', { ...wanted, iconIndex: 0, description: 'Sir Code' })) log(`[notify] could not write ${file}`)
      return
    }
  } catch (error) {
    log(`[notify] could not register with Windows: ${error?.message ?? error}`)
  }
}

/**
 * @param showInApp shows a notice in the app window; false when there is no window
 * @param flash asks for attention on the taskbar
 * @param open brings the window to the front, on the given chat
 * @param decide answers a card with 'approve' or 'deny'
 */
export function createNotifier({ Notification, settingsFile, isFocused, shownChat, showInApp, flash, open, decide = async () => {}, timeout = 4_000, grace = 700 }) {
  let settings = null
  const live = new Set()

  const readSettings = () => {
    if (settings) return settings
    settings = { ...DEFAULTS }
    try {
      const saved = JSON.parse(readFileSync(settingsFile, 'utf8'))
      for (const key of Object.keys(DEFAULTS)) if (typeof saved?.[key] === 'boolean') settings[key] = saved[key]
    } catch {
      /* nothing saved yet */
    }
    return settings
  }

  const saveSettings = async (changes) => {
    const next = { ...readSettings() }
    for (const key of Object.keys(DEFAULTS)) if (typeof changes?.[key] === 'boolean') next[key] = changes[key]
    mkdirSync(path.dirname(settingsFile), { recursive: true })
    writeFileSync(settingsFile, JSON.stringify(next))
    settings = next
    return next
  }

  /** Null when the system took the notification, otherwise why it did not. */
  const system = ({ title, body, conversationId, buttons = [] }) =>
    new Promise((resolve) => {
      let timer = null
      let notification = null
      const settle = (reason) => {
        clearTimeout(timer)
        if (reason) live.delete(notification)
        resolve(reason && reason.trim().replace(/\.$/, ''))
      }
      try {
        if (!Notification.isSupported()) return settle('This system does not support notifications.')
        notification = new Notification({ title, body, ...(buttons.length ? { actions: buttons.map(({ text }) => ({ type: 'button', text })) } : {}) })
        // Electron holds it only weakly: once collected, it is neither shown
        // nor clickable.
        live.add(notification)
        if (live.size > MAX_LIVE) live.delete(live.values().next().value)
        // Windows says "shown" on hand-over and may still refuse just after.
        notification.on('show', () => {
          clearTimeout(timer)
          timer = setTimeout(() => settle(null), grace)
        })
        notification.on('failed', (_event, error) => settle(String(error || 'The system refused the notification.')))
        notification.on('action', (details, index) => {
          live.delete(notification)
          buttons[details?.actionIndex ?? index]?.click()
        })
        notification.on('click', () => {
          live.delete(notification)
          open(conversationId ?? null)
        })
        timer = setTimeout(() => settle('The system did not confirm the notification.'), timeout)
        notification.show()
      } catch (error) {
        settle(String(error?.message ?? error))
      }
    })

  /** Allow and Deny for a card that the notification shows whole. When the answer does not get through, the window has the card. */
  const answers = ({ approvalId, conversationId }) => {
    if (!approvalId) return []
    const answer = (decision) => () => void Promise.resolve(decide(approvalId, decision)).catch(() => open(conversationId ?? null))
    return [
      { text: 'Allow', click: answer('approve') },
      { text: 'Deny', click: answer('deny') },
    ]
  }

  const deliver = async (notice) => {
    const reason = await system({ ...notice, buttons: answers(notice) })
    if (!reason) return { shown: true, via: 'system' }
    const inApp = showInApp(notice)
    if (inApp) flash()
    return inApp ? { shown: true, via: 'app', reason } : { shown: false, reason }
  }

  return {
    settings: readSettings,
    saveSettings,
    /** A chat finished, stopped or needs the person. */
    announce: async (notice) => {
      if (!readSettings()[SWITCH[notice.kind]]) return { shown: false, reason: 'off' }
      if (isFocused()) {
        if (shownChat() === notice.conversationId) return { shown: false, reason: 'watching' }
        // They are in the app already, so the app can say it itself.
        if (showInApp(notice)) return { shown: true, via: 'app' }
      }
      return deliver(notice)
    },
    /** What the agent's notify tool, or the app itself, wants to say. */
    message: (title, body) => deliver({ title, body }),
    /** Only as a system notification, with its own buttons; the window has no use for it. */
    notice: (notice) => system(notice),
    test: () => deliver({ title: 'Sir Code', body: 'This is a test notification.' }),
    /** Takes them out of the notification centre, where a click could no longer be answered. */
    closeAll: () => {
      for (const notification of live) notification.close()
      live.clear()
    },
  }
}
