import { fileURLToPath } from 'node:url'

import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite'

// The desktop app starts this service itself. In the browser preview there is no
// Electron process, so without it every file tool reports the service as down.
// @ts-expect-error the Electron file service is plain JavaScript
import { PORT, defaultWorkspace, startAgentService } from './electron/agent-service.mjs'
// @ts-expect-error the Electron file service is plain JavaScript
import { ensureLocalKey } from './electron/local-key.mjs'
// @ts-expect-error a plain build script
import { pageless } from './scripts/pageless.mjs'
// @ts-expect-error a plain build script
import { openPreview } from './scripts/previewEnv.mjs'

function localFiles(key: string) {
  const run = async (server: ViteDevServer | PreviewServer) => {
    if (process.env.SIRCODE_DESKTOP === '1') return
    const start = async () => {
      const service = await startAgentService({
        root: process.env.SIRCODE_WORKSPACE || defaultWorkspace(),
        key,
        stateFolder: fileURLToPath(new URL('./.wrangler', import.meta.url)),
        // Known once the server listens, on whichever port it got.
        appUrl: () => {
          const address = server.httpServer?.address()
          return address && typeof address === 'object' ? `http://localhost:${address.port}` : null
        },
        log: (line: string) => console.log(`[files] ${line}`),
        // The desktop app brings a service that can also reach its window.
        // This one steps aside, and comes back when the app is closed.
        onYield: () => {
          console.log('[files] the desktop app takes over')
          void service.close()
          let missed = 0
          const timer = setInterval(async () => {
            const answer = await fetch(`http://127.0.0.1:${PORT}/health`).catch(() => null)
            missed = answer ? 0 : missed + 1
            if (missed < 3) return
            clearInterval(timer)
            await start().catch((error) => console.warn('[files] could not restart the local file service:', error))
          }, 3_000)
          timer.unref()
        },
      })
    }
    try {
      await start()
    } catch (error) {
      if ((error as { code?: string }).code !== 'EADDRINUSE') {
        console.warn('[files] could not start the local file service:', error)
      }
    }
  }
  return { name: 'sircode-local-files', apply: 'serve' as const, configureServer: run, configurePreviewServer: run }
}

/** The way in for a browser tab. The desktop app's window has its own. */
function browserLink(key: string) {
  const print = (server: ViteDevServer | PreviewServer) => {
    if (process.env.SIRCODE_DESKTOP === '1') return
    server.httpServer?.once('listening', () => {
      const address = server.httpServer?.address()
      if (address && typeof address === 'object') console.log(`\n  Open Sir Code: http://localhost:${address.port}/#key=${key}\n`)
    })
  }
  return { name: 'sircode-browser-link', apply: 'serve' as const, configureServer: print, configurePreviewServer: print }
}

export default defineConfig(async ({ command, isPreview }) => {
  // Only the running app needs the key; a build must never contain it.
  const key: string = command === 'serve' ? await ensureLocalKey() : ''
  // Cloudflare's local explorer answers any program with raw SQL on the
  // database that holds the chats and the provider keys.
  if (command === 'serve') process.env.X_LOCAL_EXPLORER = 'false'
  if (isPreview) openPreview(key, import.meta.dirname)
  return {
    resolve: { alias: pageless },
    plugins: [react(), tailwindcss(), cloudflare(key ? { config: () => ({ vars: { SIRCODE_LOCAL_KEY: key } }) } : {}), localFiles(key), browserLink(key)],
    server: { port: 5173, strictPort: false, watch: { ignored: ['**/.claude/**', '**/.sircode/**'] } },
  }
})
