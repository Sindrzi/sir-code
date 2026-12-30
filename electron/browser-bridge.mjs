// The bridge between Sir Code's browser tools and the Chromium extension.
//
// The extension opens one WebSocket to this service on loopback. A tool call
// becomes one command message, the extension runs it in the person's real
// browser, and the answer comes back on the same socket. Nothing is exposed
// beyond 127.0.0.1, and only origins that belong to a browser extension (not a
// web page) may attach.

import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { WebSocketServer } from 'ws'

const here = path.dirname(fileURLToPath(import.meta.url))

/** The folder a person selects in chrome://extensions (Load unpacked). */
export const EXTENSION_DIR = path.resolve(here, '..', 'browser-extension')

export const BRIDGE_PATH = '/browser-bridge'
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const EXTENSION_ORIGIN = /^(chrome|moz)-extension:\/\/[a-z0-9-]+$/i
const MAX_MESSAGE = 8 * 1024 * 1024

let bridge = null

/** Creates the bridge and attaches it to the agent service's HTTP server. */
export function attachBrowserBridge(server, { log = () => {} } = {}) {
  bridge = new BrowserBridge(log)
  bridge.attach(server)
  return bridge
}

export function getBrowserBridge() {
  if (!bridge) throw new Error('The browser bridge is not running. Open the Sir Code desktop app and try again.')
  return bridge
}

class BrowserBridge {
  constructor(log) {
    this.log = log
    this.clients = new Set()
    this.pending = new Map()
    this.wss = null
  }

  attach(server) {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE })
    server.on('upgrade', (req, socket, head) => {
      let pathname = ''
      try {
        pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      } catch {
        socket.destroy()
        return
      }
      if (pathname !== BRIDGE_PATH) {
        socket.destroy()
        return
      }
      const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '')
      const origin = req.headers.origin ?? ''
      if (!LOOPBACK.has(remote) || !EXTENSION_ORIGIN.test(origin)) {
        this.log(`browser bridge refused ${origin || 'an unknown origin'} from ${remote || 'an unknown address'}`)
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, req))
    })
  }

  accept(ws, req) {
    const client = {
      ws,
      browser: 'Chromium',
      version: '',
      ready: false,
      connectedAt: Date.now(),
      lastSeen: Date.now(),
    }
    try {
      const address = new URL(req.url ?? '/', 'http://127.0.0.1')
      client.browser = (address.searchParams.get('browser') || 'Chromium').slice(0, 60)
      client.version = (address.searchParams.get('version') || '').slice(0, 30)
    } catch {
      /* keep the defaults */
    }
    this.clients.add(client)
    ws.on('message', (data) => this.receive(client, data))
    ws.on('error', (error) => {
      this.log(`browser extension socket error: ${error?.message || error}`)
    })
    ws.on('close', (code, reason) => {
      this.log(`browser extension disconnected (${code}${reason?.length ? `: ${reason.toString()}` : ''})`)
      this.drop(client)
    })
    try {
      ws.send(JSON.stringify({ type: 'welcome', protocol: 1 }))
    } catch {
      /* the close handler cleans up */
    }
    this.log(`browser extension connected from ${client.browser} (origin ${req.headers.origin || 'none'})`)
  }

  drop(client) {
    this.clients.delete(client)
    for (const [id, entry] of this.pending) {
      if (entry.client !== client) continue
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.reject(new Error('The browser extension disconnected before it answered. Reconnect it in chrome://extensions and try again.'))
    }
  }

  receive(client, raw) {
    client.lastSeen = Date.now()
    let message
    try {
      message = JSON.parse(raw.toString())
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    if (message.type === 'hello') {
      client.ready = true
      this.log(`browser extension ready: ${message.browser || client.browser} ${message.version || ''}`)
      if (typeof message.browser === 'string' && message.browser.trim()) client.browser = message.browser.trim().slice(0, 60)
      if (typeof message.version === 'string') client.version = message.version.slice(0, 30)
      return
    }
    if (message.type === 'ping') {
      try {
        client.ws.send(JSON.stringify({ type: 'pong', at: Date.now() }))
      } catch {
        /* close follows */
      }
      return
    }
    if (message.type !== 'result' || typeof message.id !== 'string') return
    const entry = this.pending.get(message.id)
    if (!entry || entry.client !== client) return
    clearTimeout(entry.timer)
    this.pending.delete(message.id)
    if (message.ok) entry.resolve(message.result ?? null)
    else entry.reject(new Error(String(message.error || 'The browser extension could not run that command.')))
  }

  /** Connected extensions, for browser_status. */
  status() {
    return {
      extensionDir: EXTENSION_DIR,
      bridgeUrl: `ws://127.0.0.1:${process.env.SIRCODE_FILES_PORT || 4319}${BRIDGE_PATH}`,
      clients: [...this.clients]
        .filter((client) => client.ready && client.ws.readyState === 1)
        .map((client) => ({ browser: client.browser, version: client.version, connectedAt: client.connectedAt })),
    }
  }

  /** Sends one command and waits for the extension's result. */
  async command(command, params = {}, { timeout = 30_000 } = {}) {
    const client = [...this.clients].find((entry) => entry.ready && entry.ws.readyState === 1)
    if (!client) {
      throw new Error(
        `The Sir Code browser extension is not connected. Load it once in chrome://extensions (Developer mode → Load unpacked) from "${EXTENSION_DIR}", then keep the browser and Sir Code open.`,
      )
    }
    const id = randomUUID()
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`The browser extension did not answer "${command}" within ${Math.round(timeout / 1000)} s.`))
      }, Math.max(2000, Math.min(120_000, timeout)))
      this.pending.set(id, { resolve, reject, timer, client })
      try {
        client.ws.send(JSON.stringify({ type: 'command', id, command, params }))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new Error(`Could not reach the browser extension: ${error?.message ?? error}`))
      }
    })
  }

  close() {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('The browser bridge stopped.'))
    }
    this.pending.clear()
    for (const client of this.clients) {
      try {
        client.ws.close(1001, 'Sir Code is closing')
      } catch {
        /* already gone */
      }
    }
    this.clients.clear()
    try {
      this.wss?.close()
    } catch {
      /* already closed */
    }
  }
}
