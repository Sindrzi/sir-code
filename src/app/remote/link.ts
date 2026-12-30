// One WebSocket to the relay, and through it one encrypted session with the
// computer. It never reconnects; connection.ts opens the next one.

import { handshake, type KeyPair, type NoiseSession } from '../../shared/remote/noise'
import { clientTunnel, type Pipe } from '../../shared/remote/tunnel'

type Tunnel = ReturnType<typeof clientTunnel>

export type LinkOptions = {
  relay: string
  computerId: string
  computerKey: Uint8Array
  own: KeyPair
  /** What the relay checks: a paired phone's token, or the ticket of a pairing code. */
  credential: { token: string } | { ticket: string }
  /** Pairing only: the secret from the code, and this phone's name. */
  pairing?: { secret: Uint8Array; name: string }
}

export type LinkEvents = {
  /** The relay says whether the computer is there. A session ends when it goes. */
  computer?(there: boolean): void
  /** The handshake is done; its hash gives the six digits. */
  met?(handshakeHash: Uint8Array): void
  /** The computer's own words, so they can be trusted. */
  control?(body: Record<string, unknown>): void
  /** `reason` is the relay's, or why this side gave up. */
  closed?(reason: LinkEnd): void
}

export type LinkEnd = 'refused' | 'offline' | 'busy' | 'slow down' | 'unreachable' | 'silent' | 'broken' | 'lost'

export type Link = {
  /** Whoever holds the link now. Pairing hands it over to the connection. */
  events: LinkEvents
  readonly open: boolean
  readonly tunnel: Tunnel | null
  /** What the computer said when it began to take requests. */
  readonly ready: Record<string, unknown> | null
  /** Asks the computer for a sign of life now, and gives up when none comes. */
  probe(): void
  close(): void
}

export const LINK_TIMES = {
  /** To reach the relay and be let in. */
  signIn: 8_000,
  /** For the computer to answer the handshake. */
  meet: 6_000,
  /** For an answer to `probe`. Between probes the tunnel watches over itself. */
  answer: 5_000,
  tick: 1_000,
  /** The relay closes connections that say nothing, and answers these. */
  ping: 15_000,
  pong: 25_000,
}

const PROBE = '/chat/running'

export const prologueOf = (computerId: string) => new TextEncoder().encode(`sircode-remote-1|${computerId}`)

export function openLink(options: LinkOptions, events: LinkEvents = {}, times: Partial<typeof LINK_TIMES> = {}): Link {
  const time = { ...LINK_TIMES, ...times }
  const { pairing } = options
  const socket = new WebSocket(`${options.relay.replace(/\/+$/, '')}/v1/connect`)
  socket.binaryType = 'arraybuffer'

  let open = true
  let signedIn = false
  let tunnel: Tunnel | null = null
  let ready: Record<string, unknown> | null = null
  let greeting: ReturnType<typeof handshake> | null = null
  let session: NoiseSession | null = null
  let receive: ((bytes: Uint8Array) => void) | null = null
  let cut: (() => void) | null = null
  let deadline = Date.now() + time.signIn
  let heardAt = 0
  let askedAt = 0
  let pingAt = Date.now() + time.ping
  let pingedAt = 0

  const link: Link = {
    events,
    get open() {
      return open
    },
    get tunnel() {
      return ready ? tunnel : null
    },
    get ready() {
      return ready
    },
    probe,
    close: () => end('lost'),
  }

  function end(reason: LinkEnd) {
    if (!open) return
    open = false
    clearInterval(timer)
    leave()
    socket.close()
    link.events.closed?.(reason)
  }

  /** Forgets the session; the connection to the relay stays. */
  function leave() {
    const gone = cut
    greeting = session = receive = cut = tunnel = ready = null
    askedAt = 0
    deadline = Infinity
    gone?.()
  }

  function meet() {
    leave()
    greeting = handshake({
      pattern: pairing ? 'IKpsk2' : 'IK',
      initiator: true,
      prologue: prologueOf(options.computerId),
      own: options.own,
      remote: options.computerKey,
      ...(pairing ? { psk: pairing.secret } : {}),
    })
    socket.send(greeting.write())
    deadline = Date.now() + time.meet
  }

  function begin(done: NoiseSession) {
    greeting = null
    session = done
    heardAt = Date.now()
    const pipe: Pipe = {
      send: (bytes) => socket.send(done.encrypt(bytes)),
      onMessage: (listener) => void (receive = listener),
      onClose: (listener) => void (cut = listener),
      // The tunnel met something it does not understand, or heard nothing for long.
      close: () => session === done && end(Date.now() - heardAt > time.answer ? 'silent' : 'broken'),
      buffered: () => socket.bufferedAmount,
    }
    tunnel = clientTunnel(pipe)
    tunnel.onControl((body) => {
      if (session !== done || typeof body !== 'object' || body === null) return
      const words = body as Record<string, unknown>
      if (words.ready === true) {
        ready = words
        deadline = Infinity
      } else if (words.wait === true) deadline = Infinity
      link.events.control?.(words)
    })
    tunnel.control(pairing ? { hello: 1, name: pairing.name } : { hello: 1 })
    link.events.met?.(done.handshakeHash)
  }

  function fromRelay(text: string) {
    if (text === 'pong') return
    const words = JSON.parse(text) as { ok?: boolean; reason?: LinkEnd; online?: boolean; mark?: number }
    // It counts what has arrived by what comes back.
    if (words.mark !== undefined) return socket.send(text)
    if (!signedIn) {
      if (words.ok !== true) return end(words.reason && ['refused', 'offline', 'busy', 'slow down'].includes(words.reason) ? words.reason : 'refused')
      signedIn = true
    }
    if (words.online === true) meet()
    else if (words.online === false) {
      leave()
      link.events.computer?.(false)
    }
  }

  function fromComputer(bytes: Uint8Array) {
    heardAt = Date.now()
    askedAt = 0
    if (session) return receive?.(session.decrypt(bytes))
    if (!greeting) return
    greeting.read(bytes)
    begin(greeting.done!)
  }

  function probe() {
    if (!ready || !tunnel || askedAt) return
    askedAt = Date.now()
    tunnel
      .send(PROBE)
      .then((response) => response.text())
      .catch(() => {})
  }

  socket.onopen = () => socket.send(JSON.stringify({ role: 'phone', id: options.computerId, ...options.credential }))
  socket.onmessage = ({ data }) => {
    if (!open) return
    pingedAt = 0
    try {
      if (typeof data === 'string') fromRelay(data)
      else fromComputer(new Uint8Array(data as ArrayBuffer))
    } catch {
      end('broken')
    }
  }
  socket.onerror = () => {}
  // 4004: the computer took this phone off its list while it was connected.
  socket.onclose = ({ code }) => end(code === 4004 ? 'refused' : signedIn ? 'lost' : 'unreachable')

  const timer = setInterval(() => {
    const now = Date.now()
    if (now > deadline) return end(signedIn ? 'silent' : 'unreachable')
    if (pingedAt && now - pingedAt > time.pong) return end('lost')
    if (askedAt && now - askedAt > time.answer) return end('silent')
    if (signedIn && now > pingAt) {
      pingAt = now + time.ping
      pingedAt = now
      socket.send('ping')
    }
  }, time.tick)

  return link
}
