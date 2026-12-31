// The small voice panel in the corner of the screen. It stands in for the
// voice bar of the chat while the window is closed or minimised: who talks,
// both mutes, hang up and the way back. The conversation itself stays in the
// app's page, which says here what it does and is told what was pressed.

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { panelPlace } from './background.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SIZE = { width: 384, height: 76 }
const TONES = ['you', 'agent', 'idle', 'problem']
const DEEDS = ['mute', 'quiet', 'talk', 'end', 'open']

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** What the page says about its conversation, or null when there is none. */
export function readVoice(value) {
  if (!value || typeof value !== 'object') return null
  return {
    label: text(value.label, 80),
    title: text(value.title, 80),
    tone: TONES.includes(value.tone) ? value.tone : 'idle',
    muted: value.muted === true,
    quiet: value.quiet === true,
    canMute: value.canMute === true,
    canTalk: value.canTalk === true,
    dark: value.dark === true,
  }
}

/**
 * @param isAway whether the app's window is out of sight
 * @param tell gives the page what was pressed
 * @param open brings the app's window back
 */
export function createVoicePanel({ BrowserWindow, screen, ipcMain, isAway, tell, open }) {
  let voice = null
  let panel = null

  const show = () => {
    if (!panel || panel.isDestroyed()) {
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      const window = new BrowserWindow({
        ...panelPlace(area, SIZE),
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        title: 'Sir Code voice',
        backgroundColor: voice.dark ? '#201e1a' : '#f8f7f3',
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(here, 'voicePanel.cjs') },
      })
      panel = window
      window.setAlwaysOnTop(true, 'floating')
      window.setVisibleOnAllWorkspaces(true)
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-navigate', (event) => event.preventDefault())
      // It does not take the keyboard from what the person is doing.
      window.once('ready-to-show', () => {
        if (window === panel && voice && isAway()) window.showInactive()
      })
      window.on('closed', () => {
        if (panel === window) panel = null
      })
      void window.loadFile(path.join(here, 'voicePanel.html'))
    } else {
      panel.webContents.send('sircode:voice-panel', voice)
      if (!panel.isVisible()) panel.showInactive()
    }
  }
  const settle = () => {
    if (voice && isAway()) return show()
    const window = panel
    panel = null
    if (window && !window.isDestroyed()) window.destroy()
  }

  const fromPanel = (event) => Boolean(panel && !panel.isDestroyed() && event.sender === panel.webContents)
  ipcMain.handle('sircode:voice-panel-state', (event) => (fromPanel(event) ? voice : null))
  ipcMain.handle('sircode:voice-panel-do', (event, deed) => {
    if (!fromPanel(event) || !DEEDS.includes(deed)) return
    if (deed === 'open') open()
    else tell(deed)
  })

  return {
    /** The page's conversation began, changed or ended (null). */
    say(value) {
      voice = readVoice(value)
      settle()
    },
    talking: () => Boolean(voice),
    /** The window went away or came back. */
    settle,
    close() {
      voice = null
      settle()
    },
  }
}
