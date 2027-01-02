// Updates on macOS. The system's own way (Squirrel) takes only apps signed with
// a paid Apple certificate, which Sir Code does not have. So the app downloads
// the .zip of the release itself, checks it against the release's checksum, and
// a small script swaps the two apps once this one has quit.
//
// Has the parts of electron-updater that updates.mjs uses.

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { accessSync, constants, createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** "/Applications/Sir Code.app" of the program in it, or null. */
export const bundleOf = (program) => /^(.*?\.app)\/Contents\/MacOS\//.exec(program)?.[1] ?? null

/** Opened from the .dmg, or from Downloads, where macOS runs a hidden read-only copy. */
export const isLoose = (bundle) => /^\/Volumes\//.test(bundle) || bundle.includes('/AppTranslocation/')

export function canReplace(bundle) {
  if (!bundle || isLoose(bundle)) return false
  try {
    for (const place of [bundle, path.dirname(bundle)]) accessSync(place, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Where the releases are, from the file the installer leaves beside the app. */
export function feedOf(text) {
  const read = (key) => new RegExp(`^${key}: *['"]?([^'"\\n]+?)['"]? *$`, 'm').exec(text)?.[1]
  if (read('provider') === 'generic' && read('url')) return { url: read('url').replace(/\/$/, '') }
  if (read('provider') === 'github' && read('owner') && read('repo')) return { repo: `${read('owner')}/${read('repo')}` }
  return null
}

/** The version and its .zip in latest-mac.yml. */
export function readRelease(text) {
  const version = /^version: *['"]?([^\s'"]+)/m.exec(text)?.[1]
  const file = /^ *- url: *['"]?([^\n'"]+\.zip)['"]?\n((?: {4,}\S.*\n?)*)/m.exec(text)
  const sha512 = /sha512: *['"]?([A-Za-z0-9+/=]{88})/.exec(file?.[2] ?? '')?.[1]
  return version && file && sha512 ? { version, name: file[1].trim(), sha512, size: Number(/size: *(\d+)/.exec(file[2])?.[1]) || 0 } : null
}

// $1 pid of the app, $2 the new app, $3 the installed one, $4 "open" to start it again.
const SWAP = `
n=0
while kill -0 "$1" 2>/dev/null; do
  n=$((n+1)); [ $n -gt 600 ] && exit 1
  sleep 0.1
done
old="$3.old"
rm -rf "$old"
if mv "$3" "$old"; then
  if mv "$2" "$3"; then rm -rf "$old"; else rm -rf "$3"; mv "$old" "$3"; fi
fi
[ "$4" = open ] && /usr/bin/open "$3"
exit 0
`

/**
 * @param bundle the installed .app; `cache` a folder for the download; `feedFile` app-update.yml
 * @param app Electron's, or anything with once('quit') and quit()
 */
export function createMacUpdater({ app, bundle, cache, feedFile, fetch: ask = fetch, start = spawn, pid = process.pid }) {
  const updater = new EventEmitter()
  let found = null
  let ready = null
  let swapping = false

  const get = async (url, timeoutMs, accept) => {
    const response = await ask(url, { headers: { 'user-agent': 'Sir-Code', ...(accept ? { accept } : {}) }, ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}) })
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
    return response
  }

  const swap = (open) => {
    if (swapping || !ready) return
    swapping = true
    start('/bin/sh', ['-c', SWAP, 'sir-code-update', String(pid), ready, bundle, open ? 'open' : ''], { detached: true, stdio: 'ignore', cwd: '/' }).unref()
  }
  app.once('quit', () => updater.autoInstallOnAppQuit && swap(false))

  return Object.assign(updater, {
    autoDownload: false,
    autoInstallOnAppQuit: false,

    async checkForUpdates() {
      const feed = feedOf(readFileSync(feedFile, 'utf8'))
      if (!feed) throw new Error('This copy does not know where new versions are.')
      let notes = ''
      let base = feed.url
      if (feed.repo) {
        const latest = await (await get(`https://api.github.com/repos/${feed.repo}/releases/latest`, 20_000, 'application/vnd.github+json')).json()
        // A release that has nothing for the Mac is none.
        if (!latest.assets?.some((asset) => asset.name === 'latest-mac.yml')) return null
        notes = latest.body
        base = `https://github.com/${feed.repo}/releases/download/${encodeURIComponent(latest.tag_name)}`
      }
      const release = readRelease(await (await get(`${base}/latest-mac.yml`, 20_000)).text())
      if (!release) throw new Error('The description of the new version could not be read.')
      found = { ...release, url: `${base}/${encodeURIComponent(release.name)}` }
      return { updateInfo: { version: found.version, releaseNotes: notes } }
    },

    async downloadUpdate() {
      if (!found) throw new Error('Look for a new version first.')
      const { url, sha512, size, version } = found
      await rm(cache, { recursive: true, force: true })
      await mkdir(cache, { recursive: true })
      const zip = path.join(cache, 'update.zip')
      const response = await get(url)
      const all = size || Number(response.headers.get('content-length')) || 0
      const hash = createHash('sha512')
      let had = 0
      const count = new Transform({
        transform(chunk, _encoding, done) {
          hash.update(chunk)
          had += chunk.length
          if (all) updater.emit('download-progress', { percent: Math.min(100, (had / all) * 100) })
          done(null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(response.body), count, createWriteStream(zip))
      if (hash.digest('base64') !== sha512) {
        await rm(cache, { recursive: true, force: true })
        throw new Error('sha512 checksum mismatch')
      }
      const folder = path.join(cache, 'new')
      await run('/usr/bin/ditto', ['-x', '-k', zip, folder])
      await rm(zip, { force: true })
      const name = (await readdir(folder)).find((entry) => entry.endsWith('.app'))
      const next = path.join(folder, name ?? '')
      if (!name || !existsSync(path.join(next, 'Contents', 'MacOS'))) throw new Error('The downloaded file holds no app.')
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', next]).catch(() => {
        throw new Error('The signature of the downloaded app is broken.')
      })
      if (JSON.parse(readFileSync(path.join(next, 'Contents', 'Resources', 'app', 'package.json'), 'utf8')).version !== version) throw new Error('The downloaded app is another version.')
      ready = next
    },

    /** The app has to quit for it; the script waits for that. */
    quitAndInstall(_silent, open) {
      swap(open)
      app.quit()
    },
  })
}
