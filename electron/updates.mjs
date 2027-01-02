// New versions, from the releases on GitHub. The app always looks: at the start
// and every six hours. With automatic updates on it also downloads, and installs
// when the app quits, never while it is in use. Off, it only says that there is
// one, and the person decides.
//
// The choice is a file that the installer writes too (build/installer.nsh).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const RELEASES = 'https://github.com/sindrzi/sir-code/releases'
const LATEST = 'https://api.github.com/repos/sindrzi/sir-code/releases/latest'
const EVERY = 6 * 60 * 60_000

/** Whether `one` is a later version than `two`; both like 1.2.3 or 1.2.3-alpha.2, which comes before 1.2.3. */
export function isNewer(one, two) {
  const read = (version) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9a-z.-]+))?/i.exec(String(version))
  const [a, b] = [read(one), read(two)]
  if (!a || !b) return false
  for (const at of [1, 2, 3]) if (a[at] !== b[at]) return Number(a[at]) > Number(b[at])
  if (!a[4] || !b[4]) return !a[4] && Boolean(b[4])
  return a[4].localeCompare(b[4], 'en', { numeric: true }) > 0
}

/** GitHub gives the notes as HTML through the updater and as Markdown itself. */
const plainNotes = (notes) => {
  const text = Array.isArray(notes) ? notes.map((entry) => `${entry.version}\n${entry.note ?? ''}`).join('\n\n') : String(notes ?? '')
  return text
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/(p|li|h\d|ul|ol|div)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 8_000)
}

/** What went wrong, for the person. */
const reasonOf = (error) => {
  const text = String(error?.message ?? error)
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONN|ERR_INTERNET|ERR_NAME|ERR_NETWORK|fetch failed|timeout/i.test(text)) return 'GitHub did not answer. Check the internet connection.'
  if (/sha512|checksum|signature/i.test(text)) return 'The downloaded file was damaged, so it was not installed. Try again.'
  if (/ENOSPC/.test(text)) return 'There is no room on the disk for the update.'
  return `The update did not work: ${text.split('\n')[0].slice(0, 200)}`
}

/**
 * @param updater electron-updater's autoUpdater, or null when this copy cannot replace itself: it then only says what is new
 * @param why without one: 'source' for a copy run from its source folder, 'place' for one that stands where it cannot be replaced
 * @param onQuit whether quitting may install: not where the system asks for a password
 * @param tell gets the state after each change
 * @param beforeInstall runs before the app closes for the installer
 * @param notInstalled runs when it then does not close, because the person said no
 */
export function createUpdates({ version, updater = null, why = updater ? null : 'source', onQuit = true, file, tell = () => {}, fetch: ask = fetch, beforeInstall = async () => {}, notInstalled = () => {}, every = EVERY }) {
  let auto = true
  try {
    auto = JSON.parse(readFileSync(file, 'utf8')).auto !== false
  } catch {
    /* on until someone turns it off */
  }
  let state = { version, installed: Boolean(updater), why, onQuit, auto, status: 'idle', latest: null, notes: '', percent: 0, checkedAt: 0, error: '' }
  const set = (changes) => {
    state = { ...state, ...changes }
    tell(state)
  }
  let checking = null
  let downloading = null
  let timer = null
  let problem = null

  if (updater) {
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = auto && onQuit
    updater.allowDowngrade = false
    // An alpha would look for a file of its own; every release has latest.yml.
    updater.allowPrerelease = false
    updater.on('download-progress', ({ percent }) => state.status === 'downloading' && set({ percent: Math.floor(percent) }))
    // Every failure also rejects the call it belongs to; without a listener it would end the app.
    updater.on('error', (error) => (problem = error ?? true))
  }

  const look = async () => {
    if (updater) {
      const found = (await updater.checkForUpdates())?.updateInfo
      return found ? { latest: found.version, notes: found.releaseNotes } : null
    }
    const response = await ask(LATEST, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Sir-Code' }, signal: AbortSignal.timeout(20_000) })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
    const found = await response.json()
    return { latest: String(found.tag_name ?? '').replace(/^v/, ''), notes: found.body }
  }

  const download = () =>
    (downloading ??= (async () => {
      if (!updater || !['available', 'error'].includes(state.status) || !isNewer(state.latest, version)) return
      set({ status: 'downloading', percent: 0, error: '' })
      try {
        await updater.downloadUpdate()
        set({ status: 'ready', percent: 100 })
      } catch (error) {
        set({ status: 'error', error: reasonOf(error) })
      }
    })().finally(() => (downloading = null)))

  const check = () =>
    (checking ??= (async () => {
      // A download that is there or on its way stays.
      if (state.status === 'downloading' || state.status === 'ready') return
      const before = state
      set({ status: 'checking', error: '' })
      try {
        const found = await look()
        const newer = Boolean(found && isNewer(found.latest, version))
        set({ status: newer ? 'available' : 'current', latest: found?.latest || version, notes: newer ? plainNotes(found.notes) : '', checkedAt: Date.now() })
        if (newer && state.auto) void download()
      } catch (error) {
        set({ status: 'error', latest: before.latest, error: reasonOf(error) })
      }
    })().finally(() => (checking = null)))

  return {
    state: () => state,
    check: async () => {
      await check()
      return state
    },
    download: async () => {
      await download()
      return state
    },
    /** Quitting installs nothing this time. */
    skip() {
      if (updater) updater.autoInstallOnAppQuit = false
    },
    setAuto(on) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify({ auto: on === true }))
      if (updater) updater.autoInstallOnAppQuit = on === true && onQuit
      set({ auto: on === true })
      if (on === true && state.status === 'available') void download()
      return state
    },
    /** Closes the app, installs and opens it again. */
    async install() {
      if (!updater || state.status !== 'ready') return false
      await beforeInstall()
      problem = null
      updater.quitAndInstall(true, true)
      if (!problem) return true
      set({ status: 'error', error: 'The update was not installed. Download it again to try once more.' })
      notInstalled()
      return false
    },
    start() {
      void check()
      timer = setInterval(() => void check(), every)
      timer.unref?.()
    },
    stop: () => clearInterval(timer),
  }
}
