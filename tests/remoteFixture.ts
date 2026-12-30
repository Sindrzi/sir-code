import { createHash } from 'node:crypto'
import { createServer, connect as connectTcp, type AddressInfo } from 'node:net'

import { handshake, newKeyPair, sixDigits, type KeyPair, type NoiseSession } from '../src/shared/remote/noise.ts'
import { clientTunnel, type Pipe } from '../src/shared/remote/tunnel.ts'

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'))

export type Code = { v: number; relay: string; id: string; key: string; secret: string; name: string }
export const readCode = (text: string): Code => {
  if (!text.startsWith('sircode://pair#')) throw new Error('not a pairing link')
  return JSON.parse(Buffer.from(text.slice('sircode://pair#'.length), 'base64url').toString())
}

export async function until<T>(what: () => T | null | undefined | false | '', ms = 5_000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = what()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Waited in vain: ${what}`)
}

type PhoneOptions = { own?: KeyPair; token?: string; secret?: string; port?: number; hello?: unknown; raw?: (session: NoiseSession, send: (sealed: Uint8Array) => void) => void }

/** A phone made only from the shared channel, so it checks the wire and not the app. */
export async function phone(code: Code, options: PhoneOptions = {}) {
  const own = options.own ?? newKeyPair()
  const ticket = createHash('sha256').update('sircode-ticket|').update(bytes(code.secret)).digest('base64url')
  const ws = new WebSocket(`ws://127.0.0.1:${options.port ?? new URL(code.relay).port}/v1/connect`)
  ws.binaryType = 'arraybuffer'
  const controls: Record<string, unknown>[] = []
  const state = { closed: false, answered: false, relay: null as null | { ok: boolean; reason?: string }, digits: '' }
  let tunnel: ReturnType<typeof clientTunnel> | null = null
  let session: NoiseSession | null = null
  let toTunnel = (_: Uint8Array) => {}
  let lost = () => {}
  const noise = handshake({
    pattern: options.token ? 'IK' : 'IKpsk2',
    initiator: true,
    prologue: new TextEncoder().encode(`sircode-remote-1|${code.id}`),
    own,
    remote: bytes(code.key),
    ...(options.token ? {} : { psk: bytes(options.secret ?? code.secret) }),
  })
  ws.onopen = () => ws.send(JSON.stringify({ role: 'phone', id: code.id, ...(options.token ? { token: options.token } : { ticket }) }))
  ws.onclose = () => {
    state.closed = true
    lost()
  }
  ws.onmessage = ({ data }) => {
    if (typeof data === 'string') {
      if (state.relay) return
      state.relay = JSON.parse(data)
      if (state.relay?.ok) ws.send(noise.write())
      return
    }
    state.answered = true
    if (session) return toTunnel(session.decrypt(new Uint8Array(data)))
    try {
      noise.read(new Uint8Array(data))
    } catch {
      return ws.close()
    }
    session = noise.done!
    state.digits = sixDigits(session.handshakeHash)
    if (options.raw) return options.raw(session, (sealed) => ws.send(sealed))
    const pipe: Pipe = {
      send: (frame) => ws.send(session!.encrypt(frame)),
      onMessage: (listener) => void (toTunnel = listener),
      onClose: (listener) => void (lost = listener),
      close: () => ws.close(),
      buffered: () => ws.bufferedAmount,
    }
    tunnel = clientTunnel(pipe)
    tunnel.onControl((body) => void controls.push(body as Record<string, unknown>))
    tunnel.control(options.hello ?? { hello: 1, ...(options.token ? {} : { name: 'Pixel 9' }) })
  }
  return {
    own,
    controls,
    get closed() {
      return state.closed
    },
    get digits() {
      return state.digits
    },
    get relay() {
      return state.relay
    },
    /** Whether anything but the relay's own answer came back. */
    get answered() {
      return state.answered
    },
    control: (name: string) => until(() => controls.find((body) => name in body)),
    send: (path: string, request?: Parameters<ReturnType<typeof clientTunnel>['send']>[1]) => tunnel!.send(path, request),
    close: () => ws.close(),
  }
}

/** Passes TCP on to `port` and keeps what the server there sent. Only that
 * way WebSocket leaves the bytes unmasked, and it carries both sides' words. */
export async function recorder(port: number) {
  const seen: Buffer[] = []
  const server = createServer((from) => {
    const to = connectTcp(port, '127.0.0.1')
    from.on('error', () => to.destroy()).on('close', () => to.destroy())
    to.on('error', () => from.destroy()).on('close', () => from.destroy())
    to.on('data', (part: Buffer) => void seen.push(part))
    from.pipe(to)
    to.pipe(from)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as AddressInfo).port, seen: () => Buffer.concat(seen), close: () => server.close() }
}
