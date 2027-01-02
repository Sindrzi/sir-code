// Builds the installers in release/out: `bun scripts/package.mjs` gives the .exe and
// the .msi on Windows, the .dmg and the .zip that updates use on a Mac, and the
// AppImage and the .deb on Linux. `--dir` stops at the unpacked app (any system), and
// `--publish` makes the GitHub release that installed copies update from.
//
// The app is put together in release/app with only what it needs to run, so the
// tools that build it are not in the installer.

import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(root, 'release')
const app = path.join(out, 'app')
const flag = (name) => process.argv.includes(`--${name}`)
const platform = flag('win') || process.platform === 'win32' ? 'win32' : process.platform
// Only Macs with Apple's own chip: the library behind search by meaning has no Intel build any more.
const cpu = platform === 'darwin' ? 'arm64' : 'x64'
const otherCpu = cpu === 'arm64' ? 'x64' : 'arm64'

/** What the desktop part loads while it runs; the page and the Worker are in dist/ already. */
const RUNTIME = ['@anthropic-ai/claude-agent-sdk', '@anthropic-ai/sdk', '@huggingface/transformers', '@lydell/node-pty', '@modelcontextprotocol/sdk', '@napi-rs/keyring', '@noble/ciphers', '@noble/curves', '@noble/hashes', 'electron-updater', 'jszip', 'mammoth', 'miniflare', 'sharp', 'tesseract.js', 'ws', 'zod']

function run(command, args, options = {}) {
  console.log(`> ${command} ${args.join(' ')}`)
  const { status, error } = spawnSync(command, args, { stdio: 'inherit', cwd: root, ...options })
  if (error) throw error
  if (status !== 0) process.exit(status ?? 1)
}

const read = (...parts) => JSON.parse(readFileSync(path.join(...parts), 'utf8'))
const own = read(root, 'package.json')
const installed = (name) => read(root, 'node_modules', name, 'package.json').version

run(process.execPath, ['run', 'build'])

rmSync(out, { recursive: true, force: true })
mkdirSync(app, { recursive: true })
const LEFT_OUT = [path.join('electron', 'computer-use', '.venv'), path.join('electron', 'computer-use', 'macros.json')]
for (const folder of ['electron', path.join('src', 'shared'), 'relay', 'dist', 'browser-extension'])
  cpSync(path.join(root, folder), path.join(app, folder), { recursive: true, filter: (from) => !LEFT_OUT.includes(path.relative(root, from)) })
writeFileSync(
  path.join(app, 'package.json'),
  JSON.stringify(
    {
      name: own.name,
      productName: own.productName,
      // The name of the menu entry on Linux: electron/linuxApp.mjs.
      desktopName: 'io.github.sindrzi.SirCode.desktop',
      version: own.version,
      // Where accounts are kept (cloud/README.md). Empty: the app says they are not open yet.
      service: process.env.SIRCODE_SERVICE || own.service,
      description: 'An AI coding app',
      homepage: 'https://github.com/sindrzi/sir-code',
      author: { name: 'Sindrzi', email: '275423823+Sindrzi@users.noreply.github.com' },
      private: true,
      type: 'module',
      main: 'electron/main.mjs',
      dependencies: Object.fromEntries(RUNTIME.map((name) => [name, installed(name)])),
      // Claude Code itself is not part of this app: build/none takes its place.
      overrides: own.overrides,
    },
    null,
    2,
  ),
)
// The same versions of what those packages need.
cpSync(path.join(root, 'bun.lock'), path.join(app, 'bun.lock'))
cpSync(path.join(root, 'build', 'none'), path.join(app, 'build', 'none'), { recursive: true })
run(process.execPath, ['install', '--os', platform, '--cpu', cpu, '--linker', 'hoisted'], { cwd: app })
// Building for another system leaves that of this one behind too.
if (platform !== process.platform) rmSync(path.join(app, 'node_modules', 'workerd', 'bin'), { recursive: true, force: true })
const foreign = ['darwin', 'linux', 'win32', 'windows'].filter((system) => !platform.replace('win32', 'win32 windows').split(' ').includes(system))
const modules = path.join(app, 'node_modules')
for (const folder of ['@img', '@lydell', '@napi-rs', '@cloudflare', path.join('onnxruntime-node', 'bin', 'napi-v6')])
  for (const name of existsSync(path.join(modules, folder)) ? readdirSync(path.join(modules, folder)) : [])
    if (foreign.some((system) => name.includes(system))) rmSync(path.join(modules, folder, name), { recursive: true })
for (const system of ['darwin', 'linux', 'win32']) rmSync(path.join(modules, 'onnxruntime-node', 'bin', 'napi-v6', system, otherCpu), { recursive: true, force: true })

const target = platform === 'win32' ? ['--win'] : platform === 'darwin' ? ['--mac'] : ['--linux']
run(
  process.execPath,
  ['x', 'electron-builder', ...target, ...(flag('dir') ? ['--dir'] : []), `--${cpu}`, '--projectDir', app, '--config', path.join(root, 'build', 'electron-builder.mjs'), '--publish', flag('publish') ? 'always' : 'never'],
  // A build of a pull request is otherwise left unsigned. There is no certificate here to protect: build/electron-builder.mjs signs without one.
  { env: { ...process.env, CSC_FOR_PULL_REQUEST: 'true' } },
)
