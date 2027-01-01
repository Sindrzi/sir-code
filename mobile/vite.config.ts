import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// @ts-expect-error a plain module of the desktop app
import { serviceAddress } from '../electron/sync/service.mjs'
import app from '../package.json'
// @ts-expect-error a plain build script
import { pageless } from '../scripts/pageless.mjs'

/** Where accounts are and the agent without a computer, the same as the desktop's; '' while there is none. */
const service: string = serviceAddress(process.env.SIRCODE_SERVICE || app.service) ?? ''

/** Python as its own package gives it, without what the app never asks for. */
const PYTHON = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip']
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/** The packages a program can import: all of Pyodide's, and some plain ones from PyPI. Each has its hash, and is checked against it on the phone. */
function pythonLock() {
  const lock = JSON.parse(readFileSync(at('node_modules/pyodide/pyodide-lock.json'), 'utf8')) as { packages: Record<string, { file_name: string }> }
  const { version } = JSON.parse(readFileSync(at('node_modules/pyodide/package.json'), 'utf8')) as { version: string }
  const more = JSON.parse(readFileSync(at('frames/python-packages.json'), 'utf8')) as Record<string, { version: string; url: string; sha256: string; imports: string[]; depends: string[] }>
  const packages: Record<string, unknown> = Object.fromEntries(Object.entries(lock.packages).filter(([name]) => !name.endsWith('-tests')))
  const urls: Record<string, string> = {}
  for (const [name, { url, ...rest }] of Object.entries(more)) {
    const file_name = url.slice(url.lastIndexOf('/') + 1)
    urls[file_name] = url
    packages[name] = { name, file_name, install_dir: 'site', package_type: 'package', unvendored_tests: false, ...rest }
  }
  return JSON.stringify({ version, from: `https://cdn.jsdelivr.net/pyodide/v${version}/full/`, urls, lock: { ...lock, packages } })
}

const hashes = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => `'sha256-${createHash('sha256').update(match[1]).digest('base64')}'`).join(' ')

/** A frame for Python has no network at all; the one for an agent's page may load what the page names. */
function frame(name: string) {
  const html = readFileSync(at(`frames/${name}`), 'utf8')
  const rule = `default-src 'none'; script-src ${hashes(html)} blob: 'unsafe-eval' 'wasm-unsafe-eval'; worker-src blob:`
  return name === 'python.html' ? swap(html, '<meta charset="utf-8" />', `<meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="${rule}" />`) : html
}

const swap = (html: string, from: string, to: string) => {
  if (!html.includes(from)) throw new Error(`index.html no longer has ${from}`)
  return html.replace(from, to)
}

/** What the packaged page may load. The answers come from an agent, so nothing it writes can add a script or reach a plain http address. */
const policy = (html: string) => {
  return [
    "default-src 'self'",
    // blob: is the microphone's worklet.
    `script-src 'self' blob: ${hashes(html)}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    // ws: carries only the tunnel, which is encrypted end to end. The last two have Python's packages.
    `connect-src 'self' data: blob: ws: wss: ${service} https://cdn.jsdelivr.net/pyodide/ https://files.pythonhosted.org/packages/`,
    // 'self' is frames/: both run without the app's origin.
    "frame-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/** Plain enough for the oldest web view: it is what those see instead of the app. */
const UPDATE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sir Code</title>
<body style="font:16px/1.5 sans-serif;padding:32px;background:#f8f7f3;color:#1a1916"><h1 style="font-size:20px">Sir Code could not open</h1>
<p>Update “Android System WebView” in Google Play, then open Sir Code again.</p></body>`

/** The desktop's own page, started by the phone's entry file. */
const phonePage = (): Plugin[] => [
  {
    name: 'sircode-phone-entry',
    transformIndexHtml: {
      order: 'pre',
      // Without viewport-fit=cover Capacitor keeps the page clear of the system
      // bars, the camera cutout and the keyboard, on every web view version.
      handler: (html) => swap(swap(html, 'src="/src/main.tsx"', 'src="/mobile/src/main.tsx"'), ', viewport-fit=cover', ''),
    },
  },
  {
    name: 'sircode-phone-update',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'update.html', source: UPDATE })
    },
  },
  {
    name: 'sircode-phone-frames',
    generateBundle() {
      const emit = (fileName: string, source: string | Uint8Array) => this.emitFile({ type: 'asset', fileName: `frames/${fileName}`, source })
      for (const name of ['python.html', 'page.html']) emit(name, frame(name))
      emit('python-worker.js', readFileSync(at('frames/python-worker.js')))
      emit('python-lock.json', pythonLock())
      for (const name of PYTHON) emit(name, readFileSync(at(`node_modules/pyodide/${name}`)))
    },
  },
  {
    name: 'sircode-phone-policy',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => swap(html, '<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy(html)}" />`),
    },
  },
]

// The same screens as the desktop. What answers is the computer, the service, or the agent in the phone.
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  resolve: { alias: { ...pageless, 'node:async_hooks': at('src/noHooks.ts') } },
  plugins: [react(), tailwindcss(), phonePage()],
  define: { 'import.meta.env.VITE_SIRCODE_SERVICE': JSON.stringify(service) },
  // The agent of a guest (src/engine.ts).
  worker: { format: 'es' },
  build: { outDir: 'mobile/www', emptyOutDir: true, target: 'chrome111', chunkSizeWarningLimit: 4000 },
})
