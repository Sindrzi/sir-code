// The global shortcut that takes a screenshot of the window in front: which
// one it is, kept in a file, and its registration with the system.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Asks the running app for a screenshot, for desktops where a key can only start a command. */
export const SHOT = '--screenshot'

/** Option + P types a letter on a Mac. */
export const standardShortcut = (platform = process.platform) => (platform === 'darwin' ? 'Control+Alt+P' : 'Alt+P')

const VALID = /^(?:(?:Control|Alt|Shift|Command|Super)\+)*(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Tab|Return|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|PrintScreen|[,./;'[\]\\`=-])$/

export function createShotShortcut({ file, globalShortcut, take, pressed, platform = process.platform, now = Date.now, log = console.warn }) {
  const standard = standardShortcut(platform)
  let shortcut = standard
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')).shortcut
    if (saved === null || (typeof saved === 'string' && VALID.test(saved))) shortcut = saved
  } catch {
    /* nothing saved yet */
  }
  let taken = false
  let refused = null
  let recordsUntil = 0
  const onPress = () => (now() < recordsUntil ? pressed() : take())
  const register = (accelerator) => {
    try {
      return globalShortcut.register(accelerator, onPress) !== false
    } catch {
      return false
    }
  }
  return {
    state: () => ({ shortcut, standard, taken, refused }),
    start() {
      taken = shortcut !== null && !register(shortcut)
      if (taken) log(`[screenshot] ${shortcut} could not be registered; another application may own it.`)
    },
    /** null turns it off, 'default' goes back to the standard one. One that is taken is refused and the old one stays. */
    save(wanted) {
      recordsUntil = 0
      refused = null
      const next = wanted === 'default' ? standard : wanted
      if (next !== null && !(typeof next === 'string' && VALID.test(next))) throw new Error('That is not a shortcut.')
      if (next !== shortcut || taken) {
        if (next !== null && !register(next)) {
          refused = next
          return
        }
        if (shortcut !== null && shortcut !== next && !taken) globalShortcut.unregister(shortcut)
        taken = false
        shortcut = next
      }
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify({ shortcut }))
    },
    /** A window that went away while recording must not keep the shortcut silent. */
    recording(on) {
      recordsUntil = on ? now() + 60_000 : 0
    },
  }
}
