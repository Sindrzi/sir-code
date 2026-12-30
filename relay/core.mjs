// The relay's rules, the same for both hosts (worker.ts and node.mjs): who may
// connect, and whose bytes go to whom. It never looks into the bytes, and keeps
// only hashes. Everything here is synchronous, so no two messages can mix.

import { createHash } from 'node:crypto'

export const PATH = '/v1/connect'
const MB = 1024 * 1024

export const LIMITS = {
  /** Phones connected to one computer. */
  phones: 8,
  /** Phones a computer may know. */
  allow: 100,
  /** Bytes of one message, without the connection number. */
  message: MB,
  /** Bytes of the first message. */
  signIn: 1024,
  signInTime: 5_000,
  /** Connections that have not signed in yet; the oldest makes room. */
  unsigned: 64,
  failures: 10,
  failureTime: 60_000,
  /** The longest a pairing ticket lives, whatever the computer asks for. */
  ticketTime: 120_000,
  /** Bytes held for one receiver that does not keep up. */
  waiting: 8 * MB,
  /** The same for all receivers together; over it, the slowest phone goes. */
  live: 32 * MB,
  /** With those already cut, whose bytes stay until the connection is really gone. */
  held: 64 * MB,
  goodbyeTime: 60_000,
  /** Without a sign of life for this long, a connection counts as dead. */
  silence: 40_000,
}

/** @type {Record<string, [number, string]>} */
const CLOSE = {
  large: [1009, 'message too large'],
  refused: [4001, 'refused'],
  late: [4002, 'no sign-in'],
  replaced: [4003, 'replaced'],
  removed: [4004, 'removed'],
  slow: [4005, 'too slow'],
  fast: [4006, 'too fast'],
  silent: [4007, 'silent'],
  bad: [4008, 'bad message'],
  away: [4009, 'computer left'],
  asked: [4010, 'closed by the computer'],
}

/**
 * @typedef {{ allow: string[], ticket: { hash: string, expires: number } | null, next: number }} Saved
 * @typedef {{ get(id: string): Partial<Saved> | undefined, put(id: string, room: Saved): void, delete(id: string): unknown }} Store
 * @typedef {{ role: 'new', since: number } | { role: 'computer', id: string } | { role: 'phone', id: string, n: number, token: string | null } | { role: 'gone' }} State
 * @typedef {object} Socket One connection, as a host gives it to the relay.
 * @property {string} address
 * @property {State | null} state Set by the relay. Plain JSON, so a host can keep it over a sleep.
 * @property {() => void} [save] Called after `state` changed.
 * @property {(data: string | Uint8Array) => void} send
 * @property {(code: number, reason: string) => void} close
 * @property {() => number} waiting Bytes sent that the other side has not taken yet.
 * @property {() => number} heard When the other side last gave a sign of life.
 * @typedef {{ saved: Saved, computer: Socket | null, phones: Map<number, Socket> }} Room
 */

const HASH = /^[A-Za-z0-9_-]{43}$/
/** @type {(value: unknown) => value is string} */
const is32Bytes = (value) => typeof value === 'string' && HASH.test(value)

/** The sha256 of 32 bytes; both sides written as base64url. @param {string} value */
export const hashOf = (value) => createHash('sha256').update(Buffer.from(value, 'base64url')).digest('base64url')

/** @param {string} text @returns {Record<string, any> | null} */
function parse(text) {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/** A store that forgets everything with the process. @returns {Store} */
export function memoryStore() {
  const rooms = new Map()
  return { get: (id) => rooms.get(id), put: (id, room) => void rooms.set(id, room), delete: (id) => rooms.delete(id) }
}

/**
 * @param {object} options
 * @param {Store} options.store
 * @param {() => number} [options.now]
 * @param {string[]} [options.computers] The only computers this relay serves; left out means any, empty means none.
 * @param {number} [options.signInTime]
 * @param {number} [options.silence]
 * @param {Socket[]} [options.sockets] Connections that outlived a sleep of the host.
 */
export function createRelay({ store, now = Date.now, computers, signInTime = LIMITS.signInTime, silence = LIMITS.silence, sockets = [] }) {
  /** @type {Map<string, Room>} */
  const rooms = new Map()
  /** @type {Set<Socket>} */
  const unsigned = new Set()
  /** Cut, but not gone yet, and until when to count them. @type {Map<Socket, number>} */
  const leaving = new Map()
  /** @type {Map<string, { count: number, until: number }>} */
  const failures = new Map()

  /** @param {string} id @returns {Room} */
  function load(id) {
    const saved = store.get(id)
    return { saved: { allow: saved?.allow ?? [], ticket: saved?.ticket ?? null, next: saved?.next ?? 1 }, computer: null, phones: new Map() }
  }

  /** @param {string} id */
  function enter(id) {
    let room = rooms.get(id)
    if (!room) rooms.set(id, (room = load(id)))
    return room
  }

  /** Lets go of a room nobody is in, and of what was stored for it when no phone could use it.
   * @param {string} id @param {Room} room */
  function tidy(id, room) {
    if (room.computer || room.phones.size) return
    rooms.delete(id)
    const { allow, ticket } = room.saved
    if (!allow.length && !(ticket && ticket.expires > now()) && store.get(id)) store.delete(id)
  }

  /** @param {Socket} socket @param {State} state */
  function become(socket, state) {
    socket.state = state
    socket.save?.()
  }

  /** @param {Socket | null} socket @param {unknown} message */
  const tell = (socket, message) => socket?.send(JSON.stringify(message))

  /** Forgets a connection and tells the other side. @param {Socket} socket */
  function forget(socket) {
    const state = socket.state
    unsigned.delete(socket)
    become(socket, { role: 'gone' })
    if (state?.role !== 'computer' && state?.role !== 'phone') return
    const room = rooms.get(state.id)
    if (!room) return
    if (state.role === 'phone') {
      if (!room.phones.delete(state.n)) return
      tell(room.computer, { closed: state.n })
    } else {
      if (room.computer !== socket) return
      room.computer = null
      for (const phone of [...room.phones.values()]) {
        // A ticket let the phone in to that computer connection and no other.
        if (phone.state?.role === 'phone' && phone.state.token === null) drop(phone, CLOSE.away)
        else tell(phone, { online: false })
      }
    }
    tidy(state.id, room)
  }

  /** @param {Socket} socket @param {[number, string]} why */
  function drop(socket, why) {
    forget(socket)
    leaving.set(socket, now() + LIMITS.goodbyeTime)
    socket.close(...why)
  }

  /** @param {string} id @param {string} address */
  const failed = (id, address) => {
    const entry = failures.get(`${id} ${address}`)
    return entry && entry.until > now() ? entry.count : 0
  }

  /** @param {string} id @param {string} address */
  function fail(id, address) {
    const key = `${id} ${address}`
    const entry = failures.get(key)
    if (entry && entry.until > now()) return void entry.count++
    failures.delete(key)
    failures.set(key, { count: 1, until: now() + LIMITS.failureTime })
    // In order of age, so the first is the one closest to its end.
    const [oldest] = failures.keys()
    if (failures.size > 1_000) failures.delete(oldest)
  }

  /** @param {Socket} socket @param {string} reason */
  function refuse(socket, reason) {
    tell(socket, { ok: false, reason })
    drop(socket, CLOSE.refused)
  }

  /** @param {Socket} socket @param {string | Uint8Array} data */
  function signIn(socket, data) {
    const hello = typeof data === 'string' && Buffer.byteLength(data) <= LIMITS.signIn ? parse(data) : null
    const id = is32Bytes(hello?.id) ? hello.id : ''
    // Only a wrong try counts and waits. A right secret or token cannot be
    // guessed, and its owner may share an address with one that keeps failing.
    const wrong = () => {
      const tooMany = failed(id, socket.address) >= LIMITS.failures
      if (!tooMany) fail(id, socket.address)
      refuse(socket, tooMany ? 'slow down' : 'refused')
    }
    if (!hello || !id || (computers && !computers.includes(id))) return wrong()
    if (hello.role === 'computer') {
      if (!is32Bytes(hello.secret) || hashOf(hello.secret) !== id) return wrong()
      return welcomeComputer(socket, id)
    }
    const { token, ticket } = hello
    if (hello.role !== 'phone' || (token === undefined) === (ticket === undefined) || !is32Bytes(token ?? ticket)) return wrong()
    welcomePhone(socket, id, hashOf(token ?? ticket), token === undefined, wrong)
  }

  /** @param {Socket} socket @param {string} id */
  function welcomeComputer(socket, id) {
    const room = enter(id)
    const old = room.computer
    // The old one goes first, so every phone hears that its session is over.
    // The new one is put in place later: `rooms` may have let the room go.
    if (old) drop(old, CLOSE.replaced)
    rooms.set(id, room)
    room.computer = socket
    unsigned.delete(socket)
    become(socket, { role: 'computer', id })
    tell(socket, { ok: true, online: true })
    for (const [n, phone] of room.phones) {
      if (phone.state?.role === 'phone') tell(socket, { open: n, via: 'token', token: phone.state.token })
      tell(phone, { online: true })
    }
  }

  /** @param {Socket} socket @param {string} id @param {string} hash @param {boolean} pairing @param {() => void} wrong */
  function welcomePhone(socket, id, hash, pairing, wrong) {
    const known = rooms.get(id) ?? load(id)
    const { allow, ticket } = known.saved
    if (pairing ? !ticket || ticket.hash !== hash || ticket.expires <= now() : !allow.includes(hash)) return wrong()
    if (known.computer && silent(known.computer)) drop(known.computer, CLOSE.silent)
    if (pairing && !known.computer) return refuse(socket, 'offline')
    // A phone that changed networks is back before its old connection is found dead.
    if (!pairing) for (const phone of [...known.phones.values()]) if (phone.state?.role === 'phone' && phone.state.token === hash) drop(phone, CLOSE.replaced)
    if (known.phones.size >= LIMITS.phones) return refuse(socket, 'busy')
    rooms.set(id, known)
    const n = known.saved.next++
    if (pairing) known.saved.ticket = null
    store.put(id, known.saved)
    known.phones.set(n, socket)
    unsigned.delete(socket)
    become(socket, { role: 'phone', id, n, token: pairing ? null : hash })
    tell(known.computer, pairing ? { open: n, via: 'ticket' } : { open: n, via: 'token', token: hash })
    tell(socket, { ok: true, online: known.computer !== null })
  }

  /** @param {Room} room @param {string} id @param {string} text @returns {boolean} whether it was a command */
  function command(room, id, text) {
    const message = parse(text)
    if (!message || Object.keys(message).length !== 1) return false
    const { allow, ticket, close } = message
    if (Array.isArray(allow)) {
      if (allow.length > LIMITS.allow || !allow.every(is32Bytes)) return false
      if (JSON.stringify(allow) !== JSON.stringify(room.saved.allow)) {
        room.saved.allow = allow
        store.put(id, room.saved)
      }
      for (const phone of [...room.phones.values()]) {
        if (phone.state?.role === 'phone' && phone.state.token !== null && !allow.includes(phone.state.token)) drop(phone, CLOSE.removed)
      }
      return true
    }
    if (ticket === null || (is32Bytes(ticket?.hash) && Number.isFinite(ticket.expires))) {
      if (ticket?.hash !== room.saved.ticket?.hash) {
        room.saved.ticket = ticket && { hash: ticket.hash, expires: Math.min(ticket.expires, now() + LIMITS.ticketTime) }
        store.put(id, room.saved)
      }
      return true
    }
    if (Number.isInteger(close)) {
      const phone = room.phones.get(close)
      if (phone) drop(phone, CLOSE.asked)
      return true
    }
    return false
  }

  /** @param {Socket} socket @param {number} more */
  const full = (socket, more) => socket.waiting() + more > LIMITS.waiting

  /** @param {Iterable<Socket>} list */
  const bytes = (list) => [...list].reduce((sum, socket) => sum + socket.waiting(), 0)

  /** Whether there is memory for one more message, cutting the slowest phones to get it. @param {number} more */
  function makeRoom(more) {
    for (const [socket, until] of leaving) if (until <= now()) leaving.delete(socket)
    const phones = [...rooms.values()].flatMap((room) => [...room.phones.values()])
    const desks = [...rooms.values()].flatMap((room) => room.computer ?? [])
    let live = bytes(phones) + bytes(desks)
    if (live + bytes(leaving.keys()) + more > LIMITS.held) return false
    phones.sort((a, b) => a.waiting() - b.waiting())
    while (live + more > LIMITS.live) {
      const slowest = phones.pop()
      const waiting = slowest?.waiting()
      if (!slowest || !waiting) return false
      live -= waiting
      drop(slowest, CLOSE.slow)
    }
    return true
  }

  /** @param {Socket} socket */
  const silent = (socket) => now() - socket.heard() >= silence

  for (const socket of sockets) {
    const state = socket.state
    if (state?.role === 'new') unsigned.add(socket)
    else if (state?.role === 'computer') enter(state.id).computer = socket
    else if (state?.role === 'phone') enter(state.id).phones.set(state.n, socket)
    else if (state) leaving.set(socket, now() + LIMITS.goodbyeTime)
  }

  return {
    /** A new connection. The host calls `sweep` when its time to sign in is over. @param {Socket} socket */
    open(socket) {
      become(socket, { role: 'new', since: now() })
      unsigned.add(socket)
      if (unsigned.size > LIMITS.unsigned) drop(/** @type {Socket} */ (unsigned.values().next().value), CLOSE.late)
    },

    /** @param {Socket} socket @param {string | Uint8Array} data */
    message(socket, data) {
      const state = socket.state
      if (!state || state.role === 'gone') return
      if (data === 'ping') return socket.send('pong')
      if (state.role === 'new') return signIn(socket, data)
      const room = rooms.get(state.id)
      if (!room) return drop(socket, CLOSE.bad)
      const size = typeof data === 'string' ? Buffer.byteLength(data) : data.length
      if (state.role === 'computer') {
        if (size > LIMITS.message + (typeof data === 'string' ? 0 : 4)) return drop(socket, CLOSE.large)
        if (typeof data === 'string') {
          if (!command(room, state.id, data)) drop(socket, CLOSE.bad)
          return
        }
        if (size < 4) return drop(socket, CLOSE.bad)
        const n = new DataView(data.buffer, data.byteOffset, 4).getUint32(0)
        const phone = room.phones.get(n)
        // The phone may have left a moment ago.
        if (!phone) return
        if (full(phone, size) || !makeRoom(size)) return drop(phone, CLOSE.slow)
        if (room.phones.get(n) !== phone) return
        return phone.send(data.subarray(4))
      }
      if (size > LIMITS.message) return drop(socket, CLOSE.large)
      if (typeof data === 'string') return drop(socket, CLOSE.bad)
      if (!room.computer) return
      // Cutting the computer would cut every phone, so the sender goes.
      if (full(room.computer, size) || !makeRoom(size)) return drop(socket, CLOSE.fast)
      if (!room.phones.has(state.n)) return
      const framed = new Uint8Array(size + 4)
      new DataView(framed.buffer).setUint32(0, state.n)
      framed.set(data, 4)
      room.computer.send(framed)
    },

    /** The connection ended. @param {Socket} socket */
    close(socket) {
      forget(socket)
      leaving.delete(socket)
    },

    /** Closes who did not sign in in time and who has gone silent. */
    sweep() {
      for (const socket of [...unsigned]) {
        if (socket.state?.role === 'new' && now() - socket.state.since >= signInTime) drop(socket, CLOSE.late)
      }
      for (const room of [...rooms.values()]) {
        for (const socket of [room.computer, ...room.phones.values()]) if (socket && silent(socket)) drop(socket, CLOSE.silent)
      }
    },

    /** Whether any phone is connected. */
    hasPhones: () => [...rooms.values()].some((room) => room.phones.size > 0),
  }
}
