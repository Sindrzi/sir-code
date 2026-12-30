import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// @ts-expect-error a plain build script
import { pageless } from '../scripts/pageless.mjs'

const swap = (html: string, from: string, to: string) => {
  if (!html.includes(from)) throw new Error(`index.html no longer has ${from}`)
  return html.replace(from, to)
}

/** What the packaged page may load. The answers come from an agent, so nothing it writes can add a script or reach a plain http address. */
const policy = (html: string) => {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => `'sha256-${createHash('sha256').update(match[1]).digest('base64')}'`)
  return [
    "default-src 'self'",
    // blob: is the microphone's worklet.
    `script-src 'self' blob: ${inline.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    // ws: carries only the tunnel, which is encrypted end to end.
    "connect-src 'self' data: blob: ws: wss:",
    'frame-src blob: data:',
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
    name: 'sircode-phone-policy',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => swap(html, '<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy(html)}" />`),
    },
  },
]

// The same screens as the desktop, without the Worker: the computer answers.
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  resolve: { alias: pageless },
  plugins: [react(), tailwindcss(), phonePage()],
  build: { outDir: 'mobile/www', emptyOutDir: true, target: 'chrome111', chunkSizeWarningLimit: 4000 },
})
