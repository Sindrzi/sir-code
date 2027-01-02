import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { addToMenu, cleanEnv, dataHomeOf, entryText, LINUX_ID, removeFromMenu } from '../electron/linuxApp.mjs'
import { bundleOf, canReplace, createMacUpdater, feedOf, isLoose, readRelease } from '../electron/macUpdater.mjs'
import { joinPaths, pathIn, shellPath } from '../electron/shellPath.mjs'
import { installKind, removeProgram } from '../electron/uninstallApp.mjs'
import { startAgain } from '../electron/startAgain.mjs'
import { createUpdates } from '../electron/updates.mjs'

let base = ''
beforeAll(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'sircode-unix-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))
const folder = () => mkdtempSync(path.join(base, 'f'))
const read = (file: string) => readFileSync(path.join(import.meta.dir, '..', file), 'utf8')

const SHA = createHash('sha512').update('new app').digest('base64')
const YML = `version: 1.2.0-alpha
files:
  - url: Sir-Code-1.2.0-alpha.zip
    sha512: ${SHA}
    size: 7
    blockMapSize: 228547
  - url: Sir-Code-1.2.0-alpha.dmg
    sha512: ${createHash('sha512').update('dmg').digest('base64')}
    size: 3
path: Sir-Code-1.2.0-alpha.zip
releaseDate: '2026-12-31T23:42:26.870Z'
`

test('the description of a release is read, whichever file comes first', () => {
  const wanted = { version: '1.2.0-alpha', name: 'Sir-Code-1.2.0-alpha.zip', sha512: SHA, size: 7 }
  expect(readRelease(YML)).toEqual(wanted)
  const [head, zip, dmg] = [YML.slice(0, YML.indexOf('  - url')), YML.slice(YML.indexOf('  - url'), YML.indexOf('  - url: Sir-Code-1.2.0-alpha.dmg')), YML.slice(YML.indexOf('  - url: Sir-Code-1.2.0-alpha.dmg'))]
  expect(readRelease(head + dmg.replace(/path:[\s\S]*/, '') + zip)).toEqual(wanted)
  expect(readRelease('version: 1.0.0\nfiles: []\n')).toBeNull()
  // Without a checksum nothing is installed.
  expect(readRelease(YML.replaceAll('sha512', 'md5'))).toBeNull()
})

test('where new versions are', () => {
  expect(feedOf('owner: sindrzi\nrepo: sir-code\nprovider: github\n')).toEqual({ repo: 'sindrzi/sir-code' })
  expect(feedOf('provider: generic\nurl: http://127.0.0.1:1/\n')).toEqual({ url: 'http://127.0.0.1:1' })
  expect(feedOf('provider: s3\n')).toBeNull()
})

test('a Mac app that cannot be replaced is known', () => {
  expect(bundleOf('/Applications/Sir Code.app/Contents/MacOS/Sir Code')).toBe('/Applications/Sir Code.app')
  expect(bundleOf('/usr/bin/sir-code')).toBeNull()
  expect(isLoose('/Volumes/Sir Code/Sir Code.app')).toBe(true)
  expect(isLoose('/private/var/folders/x/T/AppTranslocation/1/d/Sir Code.app')).toBe(true)
  expect(isLoose('/Applications/Sir Code.app')).toBe(false)
  expect(canReplace(null)).toBe(false)
  expect(canReplace(path.join(base, 'none.app'))).toBe(false)
  const bundle = path.join(folder(), 'Sir Code.app')
  mkdirSync(bundle)
  expect(canReplace(bundle)).toBe(true)
})

const makeUpdater = (answer: (url: string) => Response) => {
  const place = folder()
  const feedFile = path.join(place, 'app-update.yml')
  writeFileSync(feedFile, 'owner: sindrzi\nrepo: sir-code\nprovider: github\n')
  const cache = path.join(place, 'cache')
  const asked: string[] = []
  const app = Object.assign(new EventEmitter(), { quit() {} })
  const updater = createMacUpdater({ app, bundle: path.join(place, 'Sir Code.app'), cache, feedFile, fetch: (async (url: string) => (asked.push(url), answer(url))) as unknown as typeof fetch })
  return { updater, cache, asked }
}

test('a damaged download is thrown away', async () => {
  const { updater, cache, asked } = makeUpdater((url) =>
    url.includes('api.github.com') ? Response.json({ tag_name: 'v1.2.0-alpha', body: '- New', assets: [{ name: 'latest-mac.yml' }] }) : new Response(url.endsWith('.yml') ? YML : 'bad app'))
  expect(await updater.checkForUpdates()).toEqual({ updateInfo: { version: '1.2.0-alpha', releaseNotes: '- New' } })
  await expect(updater.downloadUpdate()).rejects.toThrow('sha512 checksum mismatch')
  expect(existsSync(cache)).toBe(false)
  expect(asked.at(-1)).toBe('https://github.com/sindrzi/sir-code/releases/download/v1.2.0-alpha/Sir-Code-1.2.0-alpha.zip')
})

test('a release without a Mac version is not offered', async () => {
  const { updater } = makeUpdater(() => Response.json({ tag_name: 'v1.1.0', assets: [{ name: 'latest.yml' }] }))
  expect(await updater.checkForUpdates()).toBeNull()
})

test('an AppImage gets into the menu, follows the file and leaves no trace', () => {
  const dataHome = folder()
  const icon = path.join(base, 'icon.png')
  writeFileSync(icon, 'icon')
  const entry = path.join(dataHome, 'applications', `${LINUX_ID}.desktop`)
  addToMenu({ file: '/home/me/Sir-Code.AppImage', icon, dataHome })
  expect(readFileSync(entry, 'utf8')).toContain('Exec="/home/me/Sir-Code.AppImage"\n')
  addToMenu({ file: '/home/me/My "apps" 100%/Sir-Code.AppImage', icon, dataHome })
  expect(readFileSync(entry, 'utf8')).toContain('Exec="/home/me/My \\\\"apps\\\\" 100%%/Sir-Code.AppImage"\n')
  const picture = /^Icon=(.*)$/m.exec(entryText('/x', path.join(dataHome, 'icons', 'hicolor', '512x512', 'apps', `${LINUX_ID}.png`)))![1]
  expect(existsSync(picture)).toBe(true)
  removeFromMenu(dataHome)
  expect(existsSync(entry) || existsSync(picture)).toBe(false)
  expect(dataHomeOf('/home/me', { XDG_DATA_HOME: '/data' })).toBe('/data')
  expect(dataHomeOf('/home/me', {})).toBe(path.join('/home/me', '.local', 'share'))
})

test('commands do not get the folders of the AppImage', () => {
  const env: Record<string, string> = {
    APPIMAGE: '/home/me/Sir-Code.AppImage',
    APPDIR: '/tmp/.mount_x',
    PATH: '/tmp/.mount_x:/tmp/.mount_x/usr/sbin:/usr/bin:/tmp/.mount_xy/bin',
    LD_LIBRARY_PATH: '/tmp/.mount_x/usr/lib',
    XDG_DATA_DIRS: '/tmp/.mount_x/usr/share/::/usr/share/gnome:/usr/share/',
  }
  cleanEnv(env)
  expect(env).toEqual({ APPIMAGE: '/home/me/Sir-Code.AppImage', PATH: '/usr/bin:/tmp/.mount_xy/bin', XDG_DATA_DIRS: '/usr/share/gnome:/usr/share/' })
})

test("the person's own PATH is found among what their shell prints", () => {
  expect(pathIn('Welcome!\n__SIRCODE_PATH__\n/opt/homebrew/bin:/usr/bin\n__SIRCODE_PATH__\n')).toBe('/opt/homebrew/bin:/usr/bin')
  expect(pathIn('zsh: broken')).toBe('')
  expect(joinPaths('/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin', undefined)).toBe('/opt/homebrew/bin:/usr/bin:/bin')
})

test.skipIf(process.platform === 'win32')('a shell that is missing or hangs does not stop the start', async () => {
  expect(await shellPath({ env: { ...process.env, SHELL: '/none' } })).toBe('')
  const slow = path.join(folder(), 'slow')
  writeFileSync(slow, '#!/bin/sh\nsleep 30\n', { mode: 0o755 })
  const from = Date.now()
  expect(await shellPath({ env: { ...process.env, SHELL: slow }, timeoutMs: 200 })).toBe('')
  expect(Date.now() - from).toBeLessThan(5_000)
  expect(await shellPath({ env: { ...process.env, SHELL: '/bin/bash' } })).toContain('/bin')
})

test('what a copy can remove of itself', () => {
  const kind = (more: object) => installKind({ packed: true, platform: 'linux', env: {}, program: '/opt/Sir Code/sir-code', ...more })
  expect(kind({ env: { APPIMAGE: '/a' }, hasPackage: true })).toBe('appimage')
  expect(kind({ hasPackage: true })).toBe('deb')
  expect(kind({})).toBeNull()
  expect(kind({ packed: false, hasPackage: true })).toBeNull()
  expect(kind({ platform: 'win32' })).toBeNull()
  expect(kind({ platform: 'darwin', program: '/Volumes/Sir Code/Sir Code.app/Contents/MacOS/Sir Code' })).toBeNull()
})

test('the program goes to the trash, or the person is told what is left to do', async () => {
  const home = folder()
  const gone: string[] = []
  const env = { APPIMAGE: '/home/me/Sir-Code.AppImage' }
  mkdirSync(path.join(home, '.cache', 'sir-code-updater'), { recursive: true })
  expect(await removeProgram({ kind: 'appimage', home, env, trash: async (file: string) => void gone.push(file) })).toBe('')
  expect(gone).toEqual([env.APPIMAGE])
  expect(existsSync(path.join(home, '.cache', 'sir-code-updater'))).toBe(false)
  expect(await removeProgram({ kind: 'appimage', home, env, trash: () => Promise.reject(new Error('no trash')) })).toContain(env.APPIMAGE)
  const asked: unknown[] = []
  expect(await removeProgram({ kind: 'deb', home, env: {}, trash: async () => {}, exec: (async (...call: unknown[]) => asked.push(call)) as never })).toBe('')
  expect(asked).toEqual([['pkexec', ['apt-get', 'remove', '-y', 'sir-code']]])
  expect(await removeProgram({ kind: 'deb', home, env: {}, trash: async () => {}, exec: (() => Promise.reject(new Error('no'))) as never })).toContain('sudo apt remove sir-code')
})

test('an update the person refuses the password for can be tried again', async () => {
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    checkForUpdates: async () => ({ updateInfo: { version: '0.2.0', releaseNotes: '' } }),
    downloadUpdate: async () => {},
    quitAndInstall: () => void updater.emit('error', new Error('Request dismissed')),
  })
  let kept = 0
  const updates = createUpdates({ version: '0.1.0', updater, onQuit: false, file: path.join(folder(), 'updates.json'), notInstalled: () => kept++ })
  await updates.check()
  await Bun.sleep(5)
  expect(updates.state()).toMatchObject({ status: 'ready', auto: true, onQuit: false })
  // Quitting must not ask for a password.
  updates.setAuto(true)
  expect(updater.autoInstallOnAppQuit).toBe(false)
  expect(await updates.install()).toBe(false)
  expect(kept).toBe(1)
  expect(updates.state()).toMatchObject({ status: 'error', latest: '0.2.0' })
  await updates.download()
  expect(updates.state().status).toBe('ready')
})

test('the names the packages, the menu and the updates share', () => {
  expect(read('scripts/package.mjs')).toContain(`desktopName: '${LINUX_ID}.desktop'`)
  const builder = read('build/electron-builder.mjs')
  // The menu entry leads to this file; a version in its name would move it at every update.
  expect(builder).toContain("appImage: { artifactName: 'Sir-Code.${ext}' }")
  expect(builder).toContain("target: ['dmg', 'zip']")
  expect(read('.github/workflows/installers.yml')).toContain('needs: [version, windows, unix]')
})

test('the next start comes from the file of the AppImage, after this one', () => {
  const app = Object.assign(new EventEmitter(), { relaunch: () => void relaunched++ })
  let relaunched = 0
  const started: string[][] = []
  const start = ((_program: string, args: string[]) => (started.push(args), { unref() {} })) as never
  startAgain(app, ['--x'], { platform: 'linux', program: '/home/me/Sir-Code.AppImage', start })
  expect(started).toEqual([])
  app.emit('quit')
  expect(started[0].slice(-3)).toEqual([String(process.pid), '/home/me/Sir-Code.AppImage', '--x'])
  // Electron's own way takes the right to ask for a password away on Linux.
  expect(relaunched).toBe(0)
  startAgain(app, ['--x'], { platform: 'darwin', program: '/x', start })
  expect(relaunched).toBe(1)
  expect(read('electron/main.mjs')).not.toContain('app.relaunch(')
})
