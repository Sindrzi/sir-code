// The computer's end of the phone connection. It signs in to a relay, checks
// each phone, and performs what a phone may ask for on the local app. Knows
// nothing of a window: another program can run it with its own pieces.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import os from 'node:os'

import WebSocket from 'ws'

import { handshake, newKeyPair, sixDigits } from '../../src/shared/remote/noise.ts'
import { serverTunnel } from '../../src/shared/remote/tunnel.ts'
import { networkAddresses } from './addresses.mjs'
import { DEFAULT_OPTIONS, changedOptions } from './devices.mjs'
import { allowed, forPhone, onlyOnComputer, routeKind } from './routes.mjs'

const MB = 1024 * 1024
export const PAIRING_TIME = 120_000
const LIMITS = {
  /** One request's body, and all unfinished ones of a phone together. The
   * tunnel limits how many requests there are. */
  body: 25 * MB,
  bodies: 100 * MB,
  /** From a connection's opening to its first encrypted message. */
  hello: 10_000,
  /** Connections at once. The relay allows fewer. */
  links: 16,
}
const PING = 15_000
/** Silent for this long, the relay is gone, whatever the socket believes. */
const SILENCE = 40_000
const LONGEST_WAIT = 30_000

const PASSED_ON = ['accept', 'content-type']
const PASSED_BACK = ['cache-control', 'content-disposition', 'content-type', 'retry-after', 'x-sircode-missing-pictures']

const REFUSED = {
  network: 'The relay refused this computer.',
  relay: "The relay refused this computer. Check that its id is in the relay's COMPUTERS.",
}

const base64url = (bytes) => Buffer.from(bytes).toString('base64url')
const sha256 = (...parts) => {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest()
}

/** What the phone signs in to the relay with while pairing. */
const ticketOf = (secret) => sha256('sircode-ticket|', secret)

/** A name to show in a question to the person: one short line of visible text. */
const cleanName = (name) =>
  (typeof name === 'string' ? name : '')
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/["“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim() || 'Phone'

/** The mark on everything a phone starts. A phone paired again after it was removed gets a new id. */
const starter = (device) => `phone:${device.id}`

const answer = (status, error, message) => Response.json({ error, message }, { status })
const pick = (headers, names) => Object.fromEntries([...new Headers(headers)].filter(([name]) => names.includes(name)))

const dial = (url) => new WebSocket(url, { perMessageDeflate: false, maxPayload: MB + 4, handshakeTimeout: 10_000 })

/**
 * @param {object} options
 * @param options.store See devices.mjs.
 * @param options.request `(path, { method, headers, body, signal }) => Promise<Response>` on the local app; `path` leaves out "/api".
 * @param options.openRelay `({ computers, store }) => Promise<{ port, close() }>`: opens a relay on this computer, see relay/node.mjs.
 * @param options.connect Opens a WebSocket.
 * @param options.onChange Gets the new status after every change.
 */
export function createGateway({ store, request, openRelay, connect = dial, onChange = () => {}, now = Date.now, name = os.hostname(), addresses = networkAddresses }) {
  let enabled = false
  let options = DEFAULT_OPTIONS
  let devices = []
  let identity = null
  let computerId = ''

  /** Counts starts and stops, so what an earlier one still waits for does nothing. */
  let run = 0
  let relay = null
  let socket = null
  let online = false
  let error = null
  let attempt = 0
  let retry = null
  /** Live connections by the relay's number. */
  const links = new Map()
  let pairing = null
  /** How the last pairing ended: 'done', 'refused', 'expired' or 'left'. */
  let ended = null

  // --- What the window shows ---------------------------------------------

  const phoneAddress = () => {
    if (options.way === 'relay') return options.relay || null
    const found = addresses()
    const chosen = found.find((entry) => entry.address === options.address) ?? found[0]
    return chosen && relay ? `ws://${chosen.address}:${relay.port}` : null
  }

  function status() {
    return {
      enabled,
      computerId: computerId || null,
      options: { ...options },
      state: !enabled ? 'off' : online ? 'online' : 'connecting',
      error,
      addresses: addresses(),
      devices: devices.map(({ id, name, pairedAt, lastSeen }) => ({ id, name, pairedAt, lastSeen, online: readyLinks(id).length > 0 })),
      pairing: pairing && {
        text: pairing.link ? null : pairing.text,
        expires: pairing.expires,
        phone: pairing.phone && { name: pairing.phone.name, digits: pairing.phone.digits },
      },
      ended,
    }
  }
  const changed = () => onChange(status())

  /** What a phone is told once it is in, and again when the person changes what phones may do. */
  const greeting = () => ({ ready: true, computer: name, options: { allowShell: options.allowShell, neverAuto: options.neverAuto } })
  const readyLinks = (id) => [...links.values()].filter((link) => link.state === 'ready' && link.device.id === id)
  const save = () => store.save({ enabled, options, devices })
  /** For changes nobody waits for. */
  const saveQuietly = () => void save().catch(() => console.warn('[phone] could not save when a phone was last here'))

  // --- The connection to the relay ---------------------------------------

  const tell = (message) => {
    if (online) socket.send(JSON.stringify(message))
  }
  const sendAllowed = () => tell({ allow: devices.map((device) => device.tokenHash) })

  /** What an own relay starts with: knowing the phones, it does not turn one
   * away in the moment before this computer has signed in to it. */
  function relayStore() {
    const rooms = new Map([[computerId, { allow: devices.map((device) => device.tokenHash) }]])
    return { get: (id) => rooms.get(id), put: (id, room) => void rooms.set(id, room), delete: (id) => rooms.delete(id) }
  }

  async function loadIdentity() {
    if (identity) return
    try {
      identity = await store.identity()
    } catch {
      // Starting over would lock out phones that are still listed.
      if (devices.length) throw new Error('The key of this computer could not be opened. Remove the phones below, then connect them again.')
    }
    if (!identity) {
      const made = { ...newKeyPair(), secret: new Uint8Array(randomBytes(32)) }
      try {
        await store.saveIdentity(made)
      } catch {
        throw new Error('This computer has no safe place for the key of the phone connection, so it stays off.')
      }
      identity = made
    }
    computerId = base64url(sha256(identity.secret))
  }

  async function start() {
    const mine = ++run
    clearTimeout(retry)
    retry = null
    try {
      await loadIdentity()
      if (mine !== run) return
      if (options.way === 'relay' && !options.relay) throw new Error('Type the address of the relay.')
      if (options.way === 'network' && !relay) {
        const opened = await openRelay({ computers: [computerId], store: relayStore() })
        if (mine !== run) return void opened.close()
        relay = opened
      }
      signIn(mine, options.way === 'network' ? `ws://127.0.0.1:${relay.port}` : options.relay)
    } catch (failure) {
      if (mine !== run) return
      lost(mine, failure?.code === 'EADDRINUSE' ? `Another program on this computer uses port ${failure.port}.` : failure instanceof Error ? failure.message : 'The connection could not start.')
    }
  }

  /** Tries again later, a little longer after each failure. */
  function lost(mine, why = null) {
    if (mine !== run) return
    socket = null
    online = false
    if (why) error = why
    for (const link of [...links.values()]) link.close()
    const wait = Math.min(LONGEST_WAIT, 500 * 2 ** attempt++) * (0.5 + Math.random() / 2)
    clearTimeout(retry)
    retry = setTimeout(() => void start(), wait)
    changed()
  }

  function signIn(mine, address) {
    const ws = connect(`${address}/v1/connect`)
    ws.binaryType = 'arraybuffer'
    socket = ws
    let heard = Date.now()
    let since = 0
    let over = false
    const end = (why) => {
      if (over) return
      over = true
      clearInterval(beat)
      try {
        ws.close()
      } catch {
        /* already closed */
      }
      // A connection that held for a while was a good one.
      if (since && Date.now() - since > 10_000) attempt = 0
      if (socket === ws) lost(mine, why)
    }
    const beat = setInterval(() => {
      if (socket !== ws) return end()
      if (Date.now() - heard > SILENCE) return end('The relay does not answer.')
      if (online) ws.send('ping')
    }, PING)
    ws.onopen = () => ws.send(JSON.stringify({ role: 'computer', id: computerId, secret: base64url(identity.secret) }))
    ws.onerror = () => end('The relay cannot be reached.')
    ws.onclose = () => end(online ? null : 'The relay cannot be reached.')
    ws.onmessage = ({ data }) => {
      if (over || socket !== ws) return
      heard = Date.now()
      if (typeof data !== 'string') return online ? fromPhone(new Uint8Array(data)) : end('The relay does not answer as a relay does.')
      if (data === 'pong') return
      let message
      try {
        message = JSON.parse(data)
      } catch {
        return end('The relay does not answer as a relay does.')
      }
      if (!online) {
        if (message?.ok !== true) return end(message?.reason === 'refused' ? REFUSED[options.way] : 'The relay is not letting this computer in right now.')
        online = true
        error = null
        since = Date.now()
        sendAllowed()
        if (pairing && !pairing.link) sendTicket()
        return changed()
      }
      // The relay counts by these how much has arrived here.
      if (message?.mark !== undefined) return void ws.send(data)
      if (Number.isInteger(message?.open)) return opened(message)
      if (Number.isInteger(message?.closed)) links.get(message.closed)?.close()
    }
  }

  function stop() {
    run++
    clearTimeout(retry)
    retry = null
    endPairing(null)
    for (const link of [...links.values()]) link.close()
    const ws = socket
    socket = null
    online = false
    error = null
    attempt = 0
    ws?.close()
    const server = relay
    relay = null
    return server?.close()
  }

  // --- One phone's connection --------------------------------------------

  function fromPhone(bytes) {
    if (bytes.length < 4) return
    const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0)
    links.get(n)?.receive(bytes.subarray(4))
  }

  function opened({ open: n, via, token }) {
    links.get(n)?.close()
    const device = via === 'token' ? devices.find((entry) => entry.tokenHash === token) : null
    const invited = via === 'ticket' && pairing && !pairing.link && now() < pairing.expires
    if ((!device && !invited) || links.size >= LIMITS.links) return tell({ close: n })
    const link = createLink(n, device, invited ? pairing : null)
    links.set(n, link)
    if (!invited) return
    pairing.link = link
    changed()
  }

  /**
   * A link goes through these states: 'handshake', 'hello' (encrypted, but the
   * phone has not proved it is really there), 'asking' while the person
   * decides, 'ready', and 'closed'.
   */
  function createLink(n, device, invitation) {
    const noise = handshake({
      pattern: invitation ? 'IKpsk2' : 'IK',
      initiator: false,
      prologue: new TextEncoder().encode(`sircode-remote-1|${computerId}`),
      own: identity,
      ...(invitation ? { psk: invitation.secret } : {}),
    })
    let session = null
    let tunnel = null
    let toTunnel = () => {}
    let tunnelClosed = () => {}
    const late = setTimeout(() => link.close(), LIMITS.hello)

    const send = (payload) => {
      const framed = new Uint8Array(payload.length + 4)
      new DataView(framed.buffer).setUint32(0, n)
      framed.set(payload, 4)
      socket.send(framed)
    }

    const link = {
      state: 'handshake',
      device,
      bytes: 0,
      control: (body) => tunnel?.control(body),
      receive(message) {
        if (link.state === 'closed') return
        try {
          if (session) return toTunnel(session.decrypt(message))
          noise.read(message)
          // A token alone is not enough: it must come with the key it was given to.
          if (device && base64url(noise.remoteKey) !== device.key) return link.close()
          send(noise.write())
          session = noise.done
          link.state = 'hello'
          tunnel = serverTunnel(
            {
              send: (frame) => send(session.encrypt(frame)),
              onMessage: (listener) => void (toTunnel = listener),
              onClose: (listener) => void (tunnelClosed = listener),
              close: () => link.close(),
              buffered: () => socket?.bufferedAmount ?? 0,
            },
            (request) => serve(link, request),
          )
          tunnel.onControl(control)
        } catch {
          link.close()
        }
      },
      ready() {
        // Removed since the connection began.
        if (!devices.includes(link.device)) return link.close()
        link.state = 'ready'
        // The same phone on a new network: its old connection is dead.
        for (const other of readyLinks(link.device.id)) if (other !== link) other.close()
        link.device.lastSeen = now()
        saveQuietly()
        link.control(greeting())
        changed()
      },
      close() {
        if (link.state === 'closed') return
        const before = link.state
        link.state = 'closed'
        clearTimeout(late)
        links.delete(n)
        tunnelClosed()
        tell({ close: n })
        if (pairing && pairing.link === link) endPairing('left')
        if (before !== 'ready' || !devices.includes(link.device)) return
        link.device.lastSeen = now()
        saveQuietly()
        changed()
      },
    }

    function control(body) {
      if (link.state !== 'hello') return
      if (body?.hello !== 1) return link.close()
      clearTimeout(late)
      if (!invitation) return link.ready()
      if (pairing !== invitation) return link.close()
      link.state = 'asking'
      // The person gets the full time to compare the digits, however late the scan.
      setExpiry(now() + PAIRING_TIME)
      pairing.phone = { name: cleanName(body.name), digits: sixDigits(session.handshakeHash), key: base64url(session.remoteKey) }
      link.control({ wait: true })
      changed()
    }

    return link
  }

  // --- Requests -----------------------------------------------------------

  const refusal = () => answer(403, 'not_allowed', 'This can only be done on the computer.')

  async function serve(link, { method, path, headers, body, signal }) {
    if (link.state !== 'ready') {
      link.close()
      throw new Error('This phone is not connected yet')
    }
    if (!allowed(method, path, options)) return refusal()
    let held = 0
    try {
      let content
      if (body) {
        // Read whole: it comes slower than the app would take it, and the
        // mode it names may have to change.
        const parts = []
        for await (const part of body) {
          parts.push(part)
          held += part.length
          link.bytes += part.length
          if (held > LIMITS.body || link.bytes > LIMITS.bodies) return answer(413, 'too_large', 'The phone can send at most 25 MB at once.')
        }
        content = Buffer.concat(parts)
        if (routeKind(method, path) !== 'bytes') {
          try {
            const text = content.toString('utf8')
            if (onlyOnComputer(path, text)) return refusal()
            content = Buffer.from(forPhone(path, text, { neverAuto: options.neverAuto, startedBy: starter(link.device) }))
          } catch {
            return answer(400, 'body', 'This request could not be read.')
          }
        }
      }
      // The person may have changed their mind while the body came in.
      if (link.state !== 'ready' || !allowed(method, path, options)) throw new Error('This phone is no longer connected')
      const response = await request(path, { method, headers: pick(headers, PASSED_ON), body: content, signal })
      return new Response(response.body, { status: response.status, headers: pick(response.headers, PASSED_BACK) })
    } finally {
      link.bytes -= held
    }
  }

  // --- Pairing ------------------------------------------------------------

  function setExpiry(at) {
    pairing.expires = at
    clearTimeout(pairing.timer)
    pairing.timer = setTimeout(() => endPairing('expired'), Math.max(0, at - now()))
  }

  const sendTicket = () => tell({ ticket: { hash: base64url(sha256(ticketOf(pairing.secret))), expires: pairing.expires } })

  /** Forgets the code and whoever used it. `how` is null when nobody needs to hear of it. */
  function endPairing(how) {
    if (!pairing) return
    const { link, timer } = pairing
    clearTimeout(timer)
    pairing = null
    ended = how
    tell({ ticket: null })
    if (link?.state === 'asking') link.control({ refused: true })
    if (link?.state !== 'ready') link?.close()
    changed()
  }

  function startPairing() {
    const address = phoneAddress()
    if (!enabled || !online || !address) throw new Error(options.way === 'network' && online ? 'This computer is not on a network.' : 'Wait until the connection is ready.')
    endPairing(null)
    ended = null
    const secret = new Uint8Array(randomBytes(32))
    const code = { v: 1, relay: address, id: computerId, key: base64url(identity.publicKey), secret: base64url(secret), name }
    pairing = { secret, link: null, phone: null, deciding: false, timer: null, expires: 0, text: `sircode://pair#${base64url(JSON.stringify(code))}` }
    setExpiry(now() + PAIRING_TIME)
    sendTicket()
    changed()
  }

  /** The person's answer to "Allow this phone?". Before a phone asked, `false` takes the code back. */
  async function confirm(accept) {
    const asked = pairing
    if (!asked || asked.deciding) return
    if (accept !== true) return endPairing(asked.phone ? 'refused' : null)
    if (!asked.phone) return
    if (now() >= asked.expires) return endPairing('expired')
    asked.deciding = true
    clearTimeout(asked.timer)
    const { link, phone } = asked
    const token = randomBytes(32)
    // The same phone pairing again takes the place of its older self.
    const old = devices.find((entry) => entry.key === phone.key)
    const device = { id: old?.id ?? randomUUID(), name: phone.name, key: phone.key, tokenHash: base64url(sha256(token)), pairedAt: now(), lastSeen: now() }
    devices = [...devices.filter((entry) => entry !== old), device]
    try {
      await save()
    } catch {
      if (devices.includes(device)) devices = [...devices.filter((entry) => entry !== device), ...(old ? [old] : [])]
      endPairing('refused')
      throw new Error('The phone could not be saved, so it was not connected.')
    }
    if (link.state !== 'asking' || !devices.includes(device)) {
      // It left before it got its token, so it could never come back; or the
      // person removed it meanwhile, and then its older self goes too.
      const removed = !devices.includes(device)
      devices = [...devices.filter((entry) => entry !== device), ...(old && !removed ? [old] : [])]
      if (pairing === asked) endPairing('left')
      changed()
      return save()
    }
    if (old) for (const other of readyLinks(old.id)) other.close()
    link.device = device
    sendAllowed()
    link.control({ paired: true, token: base64url(token), computer: name })
    link.ready()
    endPairing('done')
  }

  /** Ends the replies and commands a phone started; the app takes no more in its name. */
  function stopWork(device) {
    const body = JSON.stringify({ startedBy: starter(device) })
    for (const path of ['/chat/stop', '/shell/stop']) {
      request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.from(body), signal: AbortSignal.timeout(20_000) })
        .then((response) => response.body?.cancel())
        .catch(() => console.warn('[phone] could not stop what the removed phone started'))
    }
  }

  // --- What the window can do --------------------------------------------

  async function apply(next, turnedOn) {
    // A code already shown leads to the old address.
    if (next.address !== options.address && !pairing?.link) endPairing(null)
    const moved = next.way !== options.way || next.relay !== options.relay
    options = next
    if (enabled !== turnedOn || (enabled && moved)) {
      enabled = turnedOn
      await stop()
      if (enabled) void start()
    }
    for (const link of links.values()) if (link.state === 'ready') link.control(greeting())
    changed()
    await save()
  }

  const loaded = store.load().then((saved) => {
    ;({ enabled, options, devices } = saved)
    if (enabled) void start()
    changed()
  })
  /** Nothing is changed before the saved state is known. */
  const after =
    (action) =>
    async (...args) => {
      await loaded
      await action(...args)
      return status()
    }

  return {
    loaded,
    status,
    enable: after((changes) => apply(changedOptions(options, changes), true)),
    disable: after(() => apply(options, false)),
    setOptions: after((changes) => apply(changedOptions(options, changes), enabled)),
    startPairing: after(startPairing),
    confirm: after(confirm),
    remove: after(async (deviceId) => {
      const device = devices.find((entry) => entry.id === deviceId)
      if (!device) return
      devices = devices.filter((entry) => entry !== device)
      for (const link of [...links.values()].filter((entry) => entry.device?.id === deviceId)) {
        if (link.state === 'ready') link.control({ removed: true })
        link.close()
      }
      sendAllowed()
      stopWork(device)
      changed()
      await save()
    }),
    /** Ends every connection but stays switched on for the next start. */
    close: async () => {
      await loaded
      await stop()
      // Waits for what is still being written.
      await save().catch(() => {})
    },
  }
}
