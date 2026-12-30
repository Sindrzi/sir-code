// The relay on plain Node: Sir Code opens it itself, for a phone on the same
// Wi-Fi or in the same Tailscale network.

import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { LIMITS, PATH, createRelay, memoryStore } from './core.mjs'

const HEARTBEAT = 15_000
/** Connections from one address and from all, not counting this computer's own. */
const PER_ADDRESS = 16
const OUTSIDE = 256

/** @param {string} address */
const isOwn = (address) => address === '::1' || /^(::ffff:)?127\./.test(address)

/**
 * @param {object} options
 * @param {number} [options.port] 0 picks a free one.
 * @param {string} [options.host]
 * @param {string[]} [options.computers] The only computer ids served; left out means any.
 * @param {import('./core.mjs').Store} [options.store] What outlives a restart; without one the computer brings its list again.
 * @param {number} [options.heartbeat] Milliseconds between pings; two without an answer end a connection.
 * @param {number} [options.signInTime]
 * @returns {Promise<{ port: number, close(): Promise<void> }>}
 */
export async function createRelayServer({ port = 0, host = '127.0.0.1', computers, store = memoryStore(), heartbeat = HEARTBEAT, signInTime = LIMITS.signInTime }) {
  const relay = createRelay({ store, computers, signInTime, silence: heartbeat * 2.5 })
  // Whoever connects and says nothing has as long as for signing in.
  const patience = { headersTimeout: signInTime, requestTimeout: signInTime, connectionsCheckingInterval: signInTime / 5 }
  const server = createServer(patience, (request, response) => {
    response.writeHead(request.url === PATH ? 426 : 404, { connection: 'close' }).end()
  })
  /** @type {Set<import('node:net').Socket>} */
  const raws = new Set()
  const sockets = new WebSocketServer({ noServer: true, maxPayload: LIMITS.message + 4, perMessageDeflate: false, closeTimeout: 5_000 })

  server.on('connection', (raw) => {
    const address = raw.remoteAddress ?? ''
    if (!isOwn(address)) {
      const outside = [...raws].filter((other) => !isOwn(other.remoteAddress ?? ''))
      if (outside.length >= OUTSIDE || outside.filter((other) => other.remoteAddress === address).length >= PER_ADDRESS) return raw.destroy()
    }
    raws.add(raw)
    raw.once('close', () => raws.delete(raw))
  })

  server.on('upgrade', (request, raw, head) => {
    raw.on('error', () => {})
    if (request.method !== 'GET' || request.url !== PATH) {
      // Ending is not enough: the other side may keep its half open for good.
      return raw.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n', () => raw.destroy())
    }
    sockets.handleUpgrade(request, raw, head, (ws) => join(ws, raw))
  })

  /** @param {import('ws').WebSocket} ws @param {import('node:net').Socket} raw */
  function join(ws, raw) {
    let heard = Date.now()
    let backlog = 0
    const alive = () => void (heard = Date.now())
    const socket = {
      address: raw.remoteAddress ?? '',
      state: null,
      send: (data) => ws.send(data, () => {}),
      close: (code, reason) => ws.close(code, reason),
      waiting: () => ws.bufferedAmount,
      heard: () => heard,
    }
    ws.on('message', (data, binary) => {
      alive()
      relay.message(socket, binary ? data : data.toString())
    })
    ws.on('pong', alive)
    ws.on('error', () => {})
    const beat = setInterval(() => {
      // Its answer waits behind what it is still taking in.
      if (ws.bufferedAmount < backlog) alive()
      backlog = ws.bufferedAmount
      if (ws.readyState === ws.OPEN) ws.ping()
    }, heartbeat)
    const late = setTimeout(() => relay.sweep(), signInTime + 50)
    ws.on('close', () => {
      clearInterval(beat)
      clearTimeout(late)
      relay.close(socket)
    })
    // `ws` has one size limit for every message, so what a stranger may send
    // before signing in is counted here.
    const start = raw.bytesRead
    const count = () => {
      if (socket.state?.role !== 'new') raw.off('data', count)
      else if (raw.bytesRead - start > LIMITS.signIn * 2) ws.terminate()
    }
    raw.on('data', count)
    relay.open(socket)
  }

  const sweeping = setInterval(() => relay.sweep(), heartbeat)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve(undefined)
    })
  }).catch((error) => {
    clearInterval(sweeping)
    throw error
  })

  return {
    port: /** @type {import('node:net').AddressInfo} */ (server.address()).port,
    close: () => {
      clearInterval(sweeping)
      const closed = new Promise((resolve) => server.close(() => resolve(undefined)))
      for (const raw of raws) raw.destroy()
      return closed
    },
  }
}
