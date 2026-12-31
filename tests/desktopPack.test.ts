import { afterAll, beforeAll, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { APP_USER_MODEL_ID } from '../electron/notifications.mjs'
import { backupBefore, bringChats, bringSettings, countChats, findSourceFolder, noteSourceFolder, sourceState } from '../electron/moveData.mjs'
import { KINDS, removalAsked, removeData } from '../electron/uninstallData.mjs'
import { createUpdates, isNewer } from '../electron/updates.mjs'
import { versionLabel } from '../src/app/lib/updates'

let base = ''
let count = 0
beforeAll(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'sircode-pack-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))
const folder = () => {
  const made = path.join(base, String(++count))
  mkdirSync(made)
  return made
}
const put = (...parts: string[]) => {
  const file = path.join(...parts)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, 'x')
}

const objects = (state: string) => path.join(state, 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject')
function database(state: string, chats: number) {
  mkdirSync(objects(state), { recursive: true })
  const made = new DatabaseSync(path.join(objects(state), 'abc.sqlite'))
  made.exec('CREATE TABLE conversations (id TEXT)')
  for (let at = 0; at < chats; at++) made.prepare('INSERT INTO conversations VALUES (?)').run(String(at))
  made.close()
}

test('chats of a source folder are found by its note, copied, and stay where they were', async () => {
  const [source, electronData, data] = [folder(), folder(), folder()]
  database(sourceState(source), 3)
  noteSourceFolder(electronData, source)
  expect(findSourceFolder({ userDatas: [data, electronData] })).toBe(source)
  const to = path.join(data, 'data')
  expect(await bringChats({ from: sourceState(source), to })).toEqual({ chats: 3, kept: null })
  expect(countChats(to)).toBe(3)
  expect(countChats(sourceState(source))).toBe(3)
})

test('a folder without chats is not offered', () => {
  const [empty, none] = [folder(), folder()]
  database(sourceState(empty), 0)
  noteSourceFolder(none, empty)
  expect(findSourceFolder({ userDatas: [none, folder()], others: [null, '', path.join(base, 'gone')] })).toBeNull()
})

test('bringing chats in later keeps the ones that were there', async () => {
  const [source, data] = [folder(), folder()]
  database(sourceState(source), 2)
  const to = path.join(data, 'data')
  database(to, 5)
  const { kept } = await bringChats({ from: sourceState(source), to, now: () => 7 })
  expect(countChats(to)).toBe(2)
  expect(countChats(kept!)).toBe(5)
})

test('a damaged database changes nothing', async () => {
  const [source, data] = [folder(), folder()]
  mkdirSync(objects(sourceState(source)), { recursive: true })
  writeFileSync(path.join(objects(sourceState(source)), 'abc.sqlite'), 'not a database at all, only some text '.repeat(200))
  const to = path.join(data, 'data')
  database(to, 5)
  await expect(bringChats({ from: sourceState(source), to })).rejects.toThrow('Nothing was changed')
  expect(countChats(to)).toBe(5)
  expect(readdirSync(data)).toEqual(['data'])
})

test('settings come along only from a copy of ours, and replace none', async () => {
  const [other, ours, to] = [folder(), folder(), folder()]
  put(other, 'search-apis.json')
  await bringSettings({ from: other, to })
  expect(readdirSync(to)).toEqual([])
  for (const name of ['preview-token', 'search-apis.json', 'notifications.json', 'Cookies']) put(ours, name)
  writeFileSync(path.join(to, 'notifications.json'), 'mine')
  await bringSettings({ from: ours, to })
  expect(readdirSync(to).sort()).toEqual(['notifications.json', 'preview-token', 'search-apis.json'])
  expect(readFileSync(path.join(to, 'notifications.json'), 'utf8')).toBe('mine')
})

test('a new version finds a copy of the database made before it', async () => {
  const state = path.join(folder(), 'data')
  expect(await backupBefore({ stateFolder: state, version: '1.0.0' })).toBeNull()
  database(state, 4)
  expect(await backupBefore({ stateFolder: state, version: '1.0.0' })).toBeNull()
  const backup = await backupBefore({ stateFolder: state, version: '1.1.0' })
  expect(countChats(backup!)).toBe(4)
  expect(await backupBefore({ stateFolder: state, version: '1.1.0' })).toBeNull()
})

test('the uninstaller names what goes; anything else is an ordinary start', () => {
  expect(removalAsked(['app.exe'])).toBeNull()
  expect(removalAsked(['app.exe', '--remove-data=chats,keys,'])).toEqual(['chats', 'keys'])
  expect(removalAsked(['app.exe', '--remove-data=everything,../..'])).toEqual([])
  const installer = readFileSync(path.join(import.meta.dir, '..', 'build', 'installer.nsh'), 'utf8')
  for (const kind of KINDS) expect(installer).toContain(`"${kind}"`)
})

test('uninstalling removes only what was asked, and never the files of the person', async () => {
  const [home, userData] = [folder(), folder()]
  const workspace = path.join(home, 'Sir Code Workspace')
  const fill = () => {
    for (const name of ['data/state/db', 'data.before-7/db', 'search-apis.json', 'chatgpt-auth.json', 'Cookies', 'updates.json']) put(userData, ...name.split('/'))
    for (const name of ['checkpoints/a', 'secrets.json', 'mcp.json', 'local-key', 'tools/mine.js', 'skills/mine/SKILL.md']) put(home, '.sircode', ...name.split('/'))
    for (const name of ['mine.txt', '.sircode/models/speech/a', '.sircode/outputs/a.png']) put(workspace, ...name.split('/'))
  }
  let cleared = 0
  const remove = (kinds: string[]) => removeData({ kinds, userData, home, workspace, clearKeys: async () => void cleared++ })
  const own = () => readdirSync(path.join(home, '.sircode')).sort()

  fill()
  expect(await remove(['chats'])).toEqual([])
  expect(readdirSync(userData).sort()).toEqual(['Cookies', 'chatgpt-auth.json', 'search-apis.json', 'updates.json'])
  expect(own()).toEqual(['local-key', 'mcp.json', 'secrets.json', 'skills', 'tools'])
  expect(cleared).toBe(0)

  fill()
  await remove(['keys'])
  expect(readdirSync(userData).sort()).toEqual(['Cookies', 'data', 'data.before-7', 'updates.json'])
  expect(own()).not.toContain('secrets.json')
  expect(cleared).toBe(1)

  fill()
  await remove(['settings'])
  expect(readdirSync(userData).sort()).toEqual(['chatgpt-auth.json', 'data', 'data.before-7', 'search-apis.json'])

  fill()
  await remove([...KINDS])
  expect(existsSync(userData)).toBe(false)
  // Tools and skills someone wrote are their files too.
  expect(own()).toEqual(['skills', 'tools'])
  expect(existsSync(path.join(workspace, 'mine.txt'))).toBe(true)
  expect(existsSync(path.join(workspace, '.sircode', 'outputs', 'a.png'))).toBe(true)
  expect(existsSync(path.join(workspace, '.sircode', 'models'))).toBe(false)
})

test('versions compare by their numbers', () => {
  expect(isNewer('0.10.0', '0.9.9')).toBe(true)
  expect(isNewer('v1.0.0', '0.9.9')).toBe(true)
  expect(isNewer('1.0.0', '1.0.0')).toBe(false)
  expect(isNewer('0.9.9', '1.0.0')).toBe(false)
  expect(isNewer('1.0.0-alpha', '0.1.0')).toBe(true)
  expect(isNewer('1.0.1-alpha', '1.0.0-alpha')).toBe(true)
  expect(isNewer('1.0.0', '1.0.0-alpha')).toBe(true)
  expect(isNewer('1.0.0-alpha.10', '1.0.0-alpha.9')).toBe(true)
  expect(isNewer('1.0.0-beta', '1.0.0-alpha.2')).toBe(true)
  expect(isNewer('1.0.0-alpha', '1.0.0')).toBe(false)
  expect(isNewer('1.0.0-alpha', '1.0.0-alpha')).toBe(false)
  for (const odd of ['', 'latest', undefined]) expect(isNewer(odd, '0.0.1')).toBe(false)
})

function fakeUpdater(latest: string, { fails = '' } = {}) {
  const made = Object.assign(new EventEmitter(), {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: true,
    downloads: 0,
    installs: 0,
    checkForUpdates: async () => ({ updateInfo: { version: latest, releaseNotes: '<ul><li>Faster &amp; better</li></ul>' } }),
    async downloadUpdate() {
      made.downloads++
      if (fails) throw new Error(fails)
      made.emit('download-progress', { percent: 41.7 })
    },
    quitAndInstall: () => void made.installs++,
  })
  return made
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

test('with automatic updates a new version is downloaded and waits for the app to close', async () => {
  const updater = fakeUpdater('0.2.0')
  const seen: string[] = []
  const updates = createUpdates({ version: '0.1.0', updater, file: path.join(folder(), 'updates.json'), tell: (state: { status: string }) => seen.push(state.status) })
  expect(updates.state()).toMatchObject({ auto: true, installed: true })
  await updates.check()
  await settle()
  expect(updater).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: true, downloads: 1, installs: 0 })
  expect(updates.state()).toMatchObject({ status: 'ready', latest: '0.2.0', notes: '- Faster & better' })
  expect(seen).toEqual(['checking', 'available', 'downloading', 'downloading', 'ready'])
  // Looking again does not throw away what was downloaded.
  await updates.check()
  expect(updates.state().status).toBe('ready')
  expect(await updates.install()).toBe(true)
  expect(updater.installs).toBe(1)
})

test('without them it only says so, until the person decides', async () => {
  const updater = fakeUpdater('0.2.0')
  const file = path.join(folder(), 'sub', 'updates.json')
  const first = createUpdates({ version: '0.1.0', updater, file })
  first.setAuto(false)
  // The installer reads exactly this (build/installer.nsh).
  expect(readFileSync(file, 'utf8')).toBe('{"auto":false}')
  const updates = createUpdates({ version: '0.1.0', updater, file })
  await updates.check()
  await settle()
  expect(updater).toMatchObject({ downloads: 0, autoInstallOnAppQuit: false })
  expect(updates.state()).toMatchObject({ status: 'available', auto: false })
  expect(await updates.install()).toBe(false)
  await updates.download()
  expect(updates.state().status).toBe('ready')
  expect(updater.autoInstallOnAppQuit).toBe(false)
})

test('a failed download says why and can be tried again', async () => {
  const updater = fakeUpdater('0.2.0', { fails: 'sha512 checksum mismatch' })
  const updates = createUpdates({ version: '0.1.0', updater, file: path.join(folder(), 'updates.json') })
  await updates.check()
  await settle()
  expect(updates.state()).toMatchObject({ status: 'error', latest: '0.2.0' })
  expect(updates.state().error).toContain('damaged')
  await updates.download()
  expect(updater.downloads).toBe(2)
})

test('an older or equal release is not an update', async () => {
  const updater = fakeUpdater('0.1.0')
  const updates = createUpdates({ version: '0.1.0', updater, file: path.join(folder(), 'updates.json') })
  await updates.check()
  await settle()
  expect(updates.state()).toMatchObject({ status: 'current', latest: '0.1.0' })
  expect(updater.downloads).toBe(0)
})

test('a copy that runs from its source folder only looks', async () => {
  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
  const make = (ask: typeof fetch) => createUpdates({ version: '0.1.0', file: path.join(folder(), 'updates.json'), fetch: ask })
  const found = make(answer(200, { tag_name: 'v0.3.0', body: '- New' }))
  expect(await found.check()).toMatchObject({ installed: false, status: 'available', latest: '0.3.0', notes: '- New' })
  await found.download()
  expect(found.state().status).toBe('available')
  // Before the first release GitHub answers 404.
  expect(await make(answer(404, {})).check()).toMatchObject({ status: 'current', latest: '0.1.0' })
  expect(await make((async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch).check()).toMatchObject({ status: 'error', error: 'GitHub did not answer. Check the internet connection.' })
})

test('the installer files things under the name notifications use', () => {
  expect(readFileSync(path.join(import.meta.dir, '..', 'build', 'electron-builder.mjs'), 'utf8')).toContain(`appId: '${APP_USER_MODEL_ID}'`)
})

test('a version is shown as people write it', () => {
  expect(versionLabel('1.0.0-alpha')).toBe('1.0 alpha')
  expect(versionLabel('1.0.0-alpha.2')).toBe('1.0 alpha 2')
  expect(versionLabel('1.0.1-alpha')).toBe('1.0.1 alpha')
  expect(versionLabel('1.2.3-beta')).toBe('1.2.3 beta')
  expect(versionLabel('1.0.0')).toBe('1.0.0')
})

test('the phone app has the version of the computer app', () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dir, '..', file), 'utf8')
  const { version } = JSON.parse(read('package.json'))
  expect(JSON.parse(read('mobile/package.json')).version).toBe(version)
  expect(read('mobile/android/app/build.gradle')).toContain(`versionName "${version}"`)
})
