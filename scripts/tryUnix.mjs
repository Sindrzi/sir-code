// Tries the built packages on a real macOS or Linux, as tryInstaller.mjs does on
// Windows: install, start, look but not update, update at once and when
// the app quits, remove data, uninstall. GitHub Actions runs it; it changes the account it
// runs in, so do not run it where you use Sir Code.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.on('uncaughtException', (error) => {
  console.log(`::error::${String(error.message).split('\n')[0]}`)
  console.error(error)
  process.exit(1)
})
if (!['darwin', 'linux'].includes(process.platform) || !process.env.CI) throw new Error('This runs on macOS and Linux in GitHub Actions only: it installs, updates and removes Sir Code.')

const mac = process.platform === 'darwin'
const home = os.homedir()
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(root, 'release', 'out')
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version
const data = mac ? path.join(home, 'Library', 'Application Support', 'Sir Code') : path.join(home, '.config', 'Sir Code')
const cache = mac ? path.join(home, 'Library', 'Caches', 'sir-code-updater') : path.join(home, '.cache', 'sir-code-updater')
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
const versionIn = (folder) => {
  try {
    return JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')).version
  } catch {
    return null
  }
}
const answers = () => fetch(`${APP}/api/health`, { signal: AbortSignal.timeout(2000) }).then((response) => response.ok, () => false)
const key = () => readFileSync(path.join(home, '.sircode', 'local-key'), 'utf8').trim()
const api = (at, options = {}) => fetch(`${APP}/api${at}`, { ...options, headers: { 'x-sircode-key': key(), origin: APP, 'content-type': 'application/json' } })
const sudo = process.getuid() === 0 ? [] : ['sudo']
const asRoot = (...command) => execFileSync([...sudo, ...command][0], [...sudo, ...command].slice(1), { stdio: 'inherit' })

/** How one kind of package is installed, started and found. */
const KINDS = {
  mac: {
    program: '/Applications/Sir Code.app/Contents/MacOS/Sir Code',
    version: () => versionIn('/Applications/Sir Code.app/Contents/Resources/app'),
    feed: () => '/Applications/Sir Code.app/Contents/Resources/app-update.yml',
    install() {
      const dmg = path.join(out, `Sir-Code-${version}.dmg`)
      const at = '/tmp/sir-code-dmg'
      execFileSync('hdiutil', ['attach', dmg, '-nobrowse', '-mountpoint', at], { stdio: 'inherit' })
      check('the .dmg shows the app and the Applications folder', existsSync(path.join(at, 'Sir Code.app')) && existsSync(path.join(at, 'Applications')))
      execFileSync('ditto', [path.join(at, 'Sir Code.app'), '/Applications/Sir Code.app'])
      execFileSync('hdiutil', ['detach', at, '-force'], { stdio: 'inherit' })
      execFileSync('codesign', ['--verify', '--deep', '--strict', '/Applications/Sir Code.app'], { stdio: 'inherit' })
      say('ok: the seal of the app is whole')
    },
  },
  appimage: {
    program: path.join(home, 'Applications', 'Sir-Code.AppImage'),
    version() {
      const into = path.join(root, 'release', 'look')
      rmSync(into, { recursive: true, force: true })
      mkdirSync(into, { recursive: true })
      spawnSync(this.program, ['--appimage-extract', 'resources/app/package.json'], { cwd: into })
      return versionIn(path.join(into, 'squashfs-root', 'resources', 'app')) ?? versionIn(path.join(into, 'AppDir', 'resources', 'app'))
    },
    install(from = out) {
      mkdirSync(path.dirname(this.program), { recursive: true })
      rmSync(this.program, { force: true })
      copyFileSync(path.join(from, 'Sir-Code.AppImage'), this.program)
      chmodSync(this.program, 0o755)
    },
  },
  deb: {
    program: '/usr/bin/sir-code',
    version: () => versionIn('/opt/Sir Code/resources/app'),
    install: () => asRoot('apt-get', 'install', '-y', path.join(out, `Sir-Code-${version}.deb`)),
  },
}

let running = null
async function start(kind, more = {}) {
  const child = spawn(kind.program, ['--remote-debugging-port=41998'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true, env: { ...process.env, ...more } })
  running = child
  child.on('exit', () => running === child && (running = null))
  await until('the app answers', () => {
    if (!running) throw new Error(`FAILED: the app ended by itself (${child.exitCode ?? child.signalCode})`)
    return answers()
  }, 120)
}
async function close(kind) {
  spawnSync(kind.program, ['--quit'], { stdio: 'inherit', timeout: 60_000 })
  await until('the app quit', async () => !running && !(await answers()), 60)
}
const DEBUG = 'http://127.0.0.1:41998/json'
async function tell(address, method, params = {}) {
  const socket = new WebSocket(address)
  await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: () => reject(new Error('The app does not answer')) }))
  const answer = new Promise((resolve) => Object.assign(socket, { onmessage: (event) => resolve(JSON.parse(event.data)), onclose: () => resolve({}) }))
  socket.send(JSON.stringify({ id: 1, method, params }))
  const { result } = await answer
  socket.close()
  return result
}
/** Runs a line in the app's window, as its buttons do. */
async function inWindow(expression) {
  const page = (await (await fetch(`${DEBUG}/list`)).json()).find((one) => one.type === 'page' && one.url.startsWith(APP))
  if (!page) throw new Error('The app has no window')
  const result = await tell(page.webSocketDebuggerUrl, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'The line failed')
  return result?.result.value
}
/** Quits as a person does; `--quit` is for installers, and leaves a waiting update alone. */
async function quit() {
  await tell((await (await fetch(`${DEBUG}/version`)).json()).webSocketDebuggerUrl, 'Browser.close')
  await until('the app quit', async () => !running && !(await answers()), 60)
}
const updateState = () => inWindow('window.sircodeDesktop.updates.state()').catch(() => null)
/** Without automatic updates: only looks, then downloads and installs when told to. */
async function updateAtOnce(kind) {
  writeFileSync(path.join(data, 'updates.json'), '{"auto":false}')
  await start(kind)
  await until('it finds the new version', async () => (await updateState())?.status === 'available', 60)
  await wait(3_000)
  check('with automatic updates off it only looks', served < 1_000_000 && (await updateState()).status === 'available', `${served} bytes were downloaded`)
  await close(kind)
  await wait(3_000)
  check('and installs nothing', kind.version() === version)
  await start(kind)
  await until('it finds it again', async () => (await updateState())?.status === 'available', 60)
  void inWindow('window.sircodeDesktop.updates.download()').catch(() => {})
  await until('it downloads when told to', async () => (await updateState())?.status === 'ready', 180)
  void inWindow('window.sircodeDesktop.updates.install()').catch(() => {})
  await until('"Restart and install" puts the new one in place', () => kind.version() === '99.0.0', 90)
  await until('the old one ended', () => !running, 60)
  await until('and the new one starts by itself', answers, 120)
  if (!mac) {
    const all = spawnSync('pgrep', ['-x', 'sir-code'], { encoding: 'utf8' }).stdout.trim().split('\n')
    // Its helpers are shut in a sandbox; the program itself is not. One that has just ended has no command.
    const main = all.filter((pid) => /^(?!.*--type=)./s.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8')))
    check('it may still ask for rights', main.length === 1 && /NoNewPrivs:\s*0/.test(readFileSync(`/proc/${main[0]}/status`, 'utf8')), main.map((pid) => `${pid} ${readFileSync(`/proc/${pid}/cmdline`, 'utf8')}`).join())
  }
  await keepsData()
  await close(kind)
}
const removeWith = async (kind, kinds, gone) => {
  await start(kind)
  await until('its window is there', () => inWindow('Boolean(window.sircodeDesktop.uninstall)').catch(() => false), 60)
  void inWindow(`window.sircodeDesktop.uninstall.run(${JSON.stringify(kinds)})`).catch(() => {})
  await until('the program is gone', gone, 90).catch((error) => {
    // What it waits for: a question on the screen, the system's password, a lock.
    for (const line of ['ps -eo pid,ppid,stat,etimes,args | grep -v "]$" | tail -60', `ls -la '${data}'`, ...(mac ? [] : ['command -v pkexec', 'sudo -n ls -la /etc/polkit-1/rules.d', 'timeout 20 pkexec id', 'xwininfo -root -tree | head -40'])]) {
      const { stdout, stderr } = spawnSync('sh', ['-c', line], { encoding: 'utf8' })
      say(`$ ${line}\n${stdout}${stderr}`)
    }
    throw error
  })
}

/** The same app as version 99, with what the updater reads. */
function buildNext() {
  const next = path.join(root, 'release', 'next')
  const app = path.join(root, 'release', 'app')
  const own = readFileSync(path.join(app, 'package.json'), 'utf8')
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ ...JSON.parse(own), version: '99.0.0' }))
  const config = path.join(root, 'release', 'next.mjs')
  writeFileSync(config, `import base from ${JSON.stringify(pathToFileURL(path.join(root, 'build', 'electron-builder.mjs')).href)}\nexport default { ...base, compression: 'store', deb: { ...base.deb, compression: 'gz' }, directories: { ...base.directories, output: ${JSON.stringify(next)} } }\n`)
  execFileSync(process.execPath, ['x', 'electron-builder', ...(mac ? ['--mac', 'zip', '--arm64'] : ['--linux', 'AppImage', 'deb', '--x64']), '--projectDir', app, '--config', config, '--publish', 'never'], {
    stdio: 'inherit',
    cwd: root,
    // Signed like the first one (package.mjs): the updater refuses a Mac app that is not.
    env: { ...process.env, CSC_FOR_PULL_REQUEST: 'true' },
  })
  writeFileSync(path.join(app, 'package.json'), own)
  return next
}
let served = 0
function serve(folder) {
  const server = http.createServer((request, response) => {
    const file = path.join(folder, path.basename(decodeURIComponent(new URL(request.url, 'http://x').pathname)))
    if (!existsSync(file)) return response.writeHead(404).end()
    const body = readFileSync(file)
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '')
    const part = range ? body.subarray(Number(range[1]), Number(range[2]) + 1) : body
    served += part.length
    response.writeHead(range ? 206 : 200, { 'content-length': part.length, ...(range ? { 'content-range': `bytes ${range[1]}-${range[2]}/${body.length}` } : {}) }).end(part)
  })
  return new Promise((resolve) => server.listen(41999, '127.0.0.1', () => resolve(server)))
}
const LOCAL = 'provider: generic\nurl: http://127.0.0.1:41999\nupdaterCacheDirName: sir-code-updater\n'

async function works(kind) {
  const me = await api('/me')
  check('the page server and its database work', me.status === 200, `${me.status} ${await me.text()}`)
  check('a stranger without the key is turned away', (await fetch(`${APP}/api/me`)).status === 401)
  check('the page is there', /<div id="root"/.test(await (await fetch(APP)).text()))
  const made = await api('/profile', { method: 'PUT', body: JSON.stringify({ fullName: 'Installer Test' }) })
  check('it saves', made.ok, String(made.status))
  check('version', kind.version() === version, String(kind.version()))
}
const keepsData = async () => check('the data is still there', /Installer Test/.test(await (await api('/profile')).text()))

console.log(readdirSync(out).join('\n'))
const next = buildNext()
const server = await serve(next)

if (mac) {
  const kind = KINDS.mac
  say('--- .dmg')
  kind.install()
  await start(kind)
  await works(kind)
  await close(kind)
  writeFileSync(kind.feed(), LOCAL)
  say('--- update')
  served = 0
  await updateAtOnce(kind)
  rmSync('/Applications/Sir Code.app', { recursive: true })
  kind.install()
  writeFileSync(kind.feed(), LOCAL)
  writeFileSync(path.join(data, 'updates.json'), '{"auto":true}')
  await start(kind)
  await until('with them on it downloads by itself', async () => (await updateState())?.status === 'ready', 180)
  await quit()
  await until('and installs when the app closes', () => kind.version() === '99.0.0' && !existsSync('/Applications/Sir Code.app.old'), 60)
  execFileSync('codesign', ['--verify', '--deep', '--strict', '/Applications/Sir Code.app'], { stdio: 'inherit' })
  await start(kind)
  await keepsData()
  check('the database was copied before the new version opened it', existsSync(path.join(data, 'data', 'backup')))
  await close(kind)
  say('--- uninstall')
  await removeWith(kind, ['chats', 'settings'], () => !existsSync('/Applications/Sir Code.app'))
  await until('and the data that was chosen', () => !existsSync(path.join(data, 'data')), 20)
} else {
  say('--- AppImage')
  const image = KINDS.appimage
  const entry = path.join(home, '.local', 'share', 'applications', 'io.github.sindrzi.SirCode.desktop')
  image.install()
  await start(image)
  await works(image)
  check('it is in the menu', readFileSync(entry, 'utf8').includes(image.program))
  spawnSync('desktop-file-validate', [entry], { stdio: 'inherit' })
  await close(image)
  say('--- update of the AppImage')
  // The address is inside the file, so an image is made that asks here.
  const local = path.join(root, 'release', 'local')
  const config = path.join(root, 'release', 'local.mjs')
  writeFileSync(config, `import base from ${JSON.stringify(pathToFileURL(path.join(root, 'build', 'electron-builder.mjs')).href)}\nexport default { ...base, compression: 'store', publish: { provider: 'generic', url: 'http://127.0.0.1:41999' }, directories: { ...base.directories, output: ${JSON.stringify(local)} } }\n`)
  execFileSync(process.execPath, ['x', 'electron-builder', '--linux', 'AppImage', '--x64', '--projectDir', path.join(root, 'release', 'app'), '--config', config, '--publish', 'never'], { stdio: 'inherit', cwd: root })
  image.install(local)
  served = 0
  await updateAtOnce(image)
  image.install(local)
  writeFileSync(path.join(data, 'updates.json'), '{"auto":true}')
  await start(image)
  await until('with them on it downloads by itself', async () => (await updateState())?.status === 'ready', 180)
  await quit()
  await until('and installs when the app closes', () => image.version() === '99.0.0', 60)
  await start(image)
  await keepsData()
  check('the database was copied before the new version opened it', existsSync(path.join(data, 'data', 'backup')))
  await close(image)
  say('--- uninstall of the AppImage')
  await removeWith(image, [], () => !existsSync(image.program))
  check('the menu entry went too', !existsSync(entry))
  check('the data stays unless it was chosen', existsSync(path.join(data, 'data', 'state')))

  say('--- .deb')
  const deb = KINDS.deb
  deb.install()
  check('installed', deb.version() === version, String(deb.version()))
  check('it is in the menu', existsSync('/usr/share/applications/io.github.sindrzi.SirCode.desktop'))
  await start(deb)
  await keepsData()
  await close(deb)
  say('--- update of the .deb')
  // Nobody is here to type the password.
  if (existsSync('/etc/polkit-1/rules.d')) asRoot('sh', '-c', `echo 'polkit.addRule(function(action, subject) { if (action.id == "org.freedesktop.policykit.exec") return polkit.Result.YES })' > /etc/polkit-1/rules.d/00-try.rules`)
  writeFileSync(path.join(root, 'release', 'local.yml'), LOCAL)
  asRoot('cp', path.join(root, 'release', 'local.yml'), '/opt/Sir Code/resources/app-update.yml')
  served = 0
  await updateAtOnce(deb)
  say('--- uninstall of the .deb')
  await removeWith(deb, ['chats', 'settings', 'keys', 'models'], () => !existsSync(deb.program) && deb.version() === null)
  check('everything the app kept is gone', !existsSync(data), existsSync(data) ? readdirSync(data).join() : '')
}
server.close()
say('All of it works.')
process.exit(0)
