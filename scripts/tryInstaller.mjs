// Tries the built installers on a real Windows, as a person would meet them:
// install, start, update to a newer version by closing the app, remove data,
// uninstall, and the same through the .msi. GitHub Actions runs it; it changes
// the account it runs in, so do not run it where you use Sir Code.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Shown on the pull request, beside the failed check.
process.on('uncaughtException', (error) => {
  console.log(`::error::${String(error.message).split('\n')[0]}`)
  console.error(error)
  process.exit(1)
})

if (process.platform !== 'win32' || !process.env.CI) throw new Error('This runs on Windows in GitHub Actions only: it installs, updates and removes Sir Code.')

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(root, 'release', 'out')
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version
const installDir = path.join(process.env.LOCALAPPDATA, 'Programs', 'Sir Code')
const program = path.join(installDir, 'Sir Code.exe')
const data = path.join(process.env.APPDATA, 'Sir Code')
const startMenu = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Sir Code.lnk')
const desktopLink = () => path.join(os.homedir(), 'Desktop', 'Sir Code.lnk')
const APP = 'http://localhost:41730'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const say = (text) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${text}`)
function check(what, ok, more = '') {
  if (!ok) throw new Error(`FAILED: ${what} ${more}`)
  say(`ok: ${what}`)
}
async function until(what, test, seconds) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    if (await test()) return say(`ok: ${what}`)
    if (Date.now() > end) throw new Error(`FAILED: ${what} (waited ${seconds} s)`)
    await wait(500)
  }
}
const installedVersion = () => {
  try {
    return JSON.parse(readFileSync(path.join(installDir, 'resources', 'app', 'package.json'), 'utf8')).version
  } catch {
    return null
  }
}
/** What Settings → Installed apps lists. */
const listed = () =>
  spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'Sir Code', '/d', '/v', 'DisplayName'], { encoding: 'utf8' }).stdout.split('\n').filter((line) => /DisplayName\s+REG_SZ\s+Sir Code\s*$/.test(line)).length
const running = () => /Sir Code\.exe/.test(spawnSync('tasklist', ['/FI', 'IMAGENAME eq Sir Code.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout)
const answers = () => fetch(`${APP}/api/health`, { signal: AbortSignal.timeout(2000) }).then((response) => response.ok, () => false)
const key = () => readFileSync(path.join(os.homedir(), '.sircode', 'local-key'), 'utf8').trim()
const api = (at) => fetch(`${APP}/api${at}`, { headers: { 'x-sircode-key': key(), origin: APP } })

async function start() {
  const child = spawn(program, [], { stdio: ['ignore', 'inherit', 'inherit'], detached: true })
  child.unref()
  await until('the app answers', answers, 90)
}
/** Closes the window, as the person does. */
const closeWindow = () => spawnSync('taskkill', ['/IM', 'Sir Code.exe'], { stdio: 'inherit' })
/** Asks the running app to quit, as the installer does. */
async function close() {
  spawnSync(program, ['--quit'], { stdio: 'inherit', timeout: 30_000 })
  await until('the app quit', () => !running(), 40)
}
const uninstall = async () => {
  spawnSync(path.join(installDir, 'Uninstall Sir Code.exe'), ['/currentuser', '/S'], { stdio: 'inherit' })
  await until('the program is gone', () => !existsSync(program) && listed() === 0, 90)
}

const setup = path.join(out, `Sir-Code-Setup-${version}.exe`)
const msi = path.join(out, `Sir-Code-Setup-${version}.msi`)
check('both installers were built', existsSync(setup) && existsSync(msi), readdirSync(out).join(', '))

say('--- .exe')
execFileSync(setup, ['/S'], { stdio: 'inherit' })
check('installed', installedVersion() === version && existsSync(program))
check('listed once in Installed apps', listed() === 1, String(listed()))
check('in the Start Menu', existsSync(startMenu))
check('a shortcut on the desktop', existsSync(desktopLink()))
const powershell = (command) => spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' }).stdout.trim()
// What the search of the Start menu goes through.
await until('found by Windows search', () => powershell("(Get-StartApps | Where-Object Name -eq 'Sir Code').AppID") === 'SirCode.Desktop', 60)
const uninstallKey = "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object DisplayName -eq 'Sir Code'"
check('Installed apps shows the icon of the program', powershell(`(${uninstallKey}).DisplayIcon`).toLowerCase().includes('sir code'), powershell(`(${uninstallKey}).DisplayIcon`))
// The dark tile and the white crown on it, not Electron's atom.
const pixels = (file) => powershell(`Add-Type -AssemblyName System.Drawing; $b = [Drawing.Icon]::ExtractAssociatedIcon('${file}').ToBitmap(); $b.GetPixel(16,5).Name + ' ' + $b.GetPixel(16,17).Name`)
for (const file of [program, setup, path.join(installDir, 'Uninstall Sir Code.exe')]) check(`our icon on ${path.basename(file)}`, /^ff1[a-d]1[a-d]1[5-9] fff[0-9a-f]f[0-9a-f]f[0-9a-f]$/.test(pixels(file)), pixels(file))
await start()
const me = await api('/me')
check('the page server and its database work', me.status === 200, `${me.status} ${await me.text()}`)
check('a stranger without the key is turned away', (await fetch(`${APP}/api/me`)).status === 401)
check('the page is there', /<div id="root"/.test(await (await fetch(APP)).text()))
const made = await fetch(`${APP}/api/profile`, { method: 'PUT', headers: { 'x-sircode-key': key(), origin: APP, 'content-type': 'application/json' }, body: JSON.stringify({ fullName: 'Installer Test' }) })
check('it saves', made.ok, `${made.status} ${await made.text()}`)
closeWindow()
await wait(5_000)
check('it goes on when the window is closed', running() && (await answers()))
// Installing again over the one in the tray, whose files are in use.
execFileSync(setup, ['/S'], { stdio: 'inherit' })
check('the installer ends the one that runs', !running() && installedVersion() === version)
// From here on closing the window quits: that is when an update is installed.
writeFileSync(path.join(data, 'background.json'), '{"keep":false,"notice":false}')

say('--- update')
const next = path.join(root, 'release', 'next')
const unpacked = path.join(root, 'release', 'next-unpacked')
cpSync(path.join(out, 'win-unpacked'), unpacked, { recursive: true })
for (const file of [path.join(unpacked, 'resources', 'app', 'package.json'), path.join(root, 'release', 'app', 'package.json')]) writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version: '99.0.0' }))
const config = path.join(root, 'release', 'next.mjs')
writeFileSync(config, `import base from ${JSON.stringify(pathToFileURL(path.join(root, 'build', 'electron-builder.mjs')).href)}\nexport default { ...base, compression: 'store', directories: { ...base.directories, output: ${JSON.stringify(next)} } }\n`)
execFileSync(process.execPath, ['x', 'electron-builder', '--win', 'nsis', '--x64', '--prepackaged', unpacked, '--projectDir', path.join(root, 'release', 'app'), '--config', config, '--publish', 'never'], { stdio: 'inherit', cwd: root })
let served = 0
const server = http.createServer((request, response) => {
  const file = path.join(next, path.basename(decodeURIComponent(new URL(request.url, 'http://x').pathname)))
  if (!existsSync(file)) return response.writeHead(404).end()
  const body = readFileSync(file)
  served += body.length
  response.writeHead(200, { 'content-length': body.length }).end(body)
})
await new Promise((resolve) => server.listen(41999, '127.0.0.1', resolve))
writeFileSync(path.join(installDir, 'resources', 'app-update.yml'), 'provider: generic\nurl: http://127.0.0.1:41999\nupdaterCacheDirName: sir-code-updater\n')
mkdirSync(data, { recursive: true })

writeFileSync(path.join(data, 'updates.json'), '{"auto":false}')
await start()
await wait(15_000)
check('with automatic updates off it only looks', served > 0 && served < 1_000_000, `${served} bytes were downloaded`)
await close()
await wait(5_000)
check('and installs nothing', installedVersion() === version)

writeFileSync(path.join(data, 'updates.json'), '{"auto":true}')
await start()
const cache = path.join(process.env.LOCALAPPDATA, 'sir-code-updater', 'pending')
await until('with them on it downloads by itself', () => existsSync(path.join(cache, 'update-info.json')), 180)
await wait(3_000)
closeWindow()
await until('and installs when the app closes', () => installedVersion() === '99.0.0' && listed() === 1, 180)
await until('the installer finished', () => existsSync(program) && !/Sir-Code-Setup/i.test(spawnSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout), 60)
await start()
check('the data is still there', /Installer Test/.test(await (await api('/profile')).text()))
check('the database was copied before the new version opened it', existsSync(path.join(data, 'data', 'backup')))
check('the desktop shortcut stayed', existsSync(desktopLink()))
check('the choice stayed', readFileSync(path.join(data, 'updates.json'), 'utf8') === '{"auto":true}')
await close()
server.close()

say('--- uninstall')
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
spawnSync('reg', ['add', RUN, '/v', 'SirCode.Desktop', '/d', `"${program}" --hidden`, '/f'], { stdio: 'inherit' })
await uninstall()
check('it no longer starts with the computer', spawnSync('reg', ['query', RUN, '/v', 'SirCode.Desktop']).status !== 0)
check('the desktop shortcut went too', !existsSync(desktopLink()) && !existsSync(startMenu))
check('a quiet uninstall keeps the data', existsSync(path.join(data, 'data', 'state')))

say('--- .msi')
execFileSync('msiexec', ['/i', msi, '/qn', '/norestart'], { stdio: 'inherit' })
await until('installed', () => installedVersion() === version && listed() === 1, 120)
await start()
check('the kept data is back', /Installer Test/.test(await (await api('/profile')).text()))
await close()

say('--- removing data')
const workspace = path.join(os.homedir(), 'Sir Code Workspace')
mkdirSync(workspace, { recursive: true })
writeFileSync(path.join(workspace, 'mine.txt'), 'mine')
const removed = spawnSync(program, ['--remove-data=chats,'], { stdio: 'inherit', timeout: 60_000 })
check('chats only', removed.status === 0 && !existsSync(path.join(data, 'data')) && existsSync(path.join(data, 'updates.json')), String(removed.status))
const rest = spawnSync(program, ['--remove-data=settings,keys,models,'], { stdio: 'inherit', timeout: 60_000 })
check('everything else', rest.status === 0 && !existsSync(data), `${rest.status} ${existsSync(data) ? readdirSync(data) : ''}`)
check("the person's own files stay", existsSync(path.join(workspace, 'mine.txt')))
await uninstall()
say('All of it works.')
process.exit(0)
