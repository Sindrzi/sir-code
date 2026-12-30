// A relay and the computer behind it in one small server: enough to try the
// phone's side, and to break the connection at any moment.
import { sha256 } from '@noble/hashes/sha2.js'
import type { ServerWebSocket } from 'bun'

import { toBase64url } from '../src/app/remote/bytes'
import { prologueOf } from '../src/app/remote/link'
import type { Saved } from '../src/app/remote/store'
import { handshake, newKeyPair, sixDigits, type NoiseSession } from '../src/shared/remote/noise'
import { serverTunnel } from '../src/shared/remote/tunnel'

type Request = { method: string; path: string; body: ReadableStream<Uint8Array> | null; signal: AbortSignal }
type Phone = { signedIn: boolean; pairing: boolean; session: NoiseSession | null; receive: (bytes: Uint8Array) => void; cut: () => void; tunnel: ReturnType<typeof serverTunnel> | null }

export function fakeComputer(handle: (request: Request) => Promise<Response> | Response = () => Response.json({ items: [] })) {
  const key = newKeyPair()
  const secret = crypto.getRandomValues(new Uint8Array(32))
  const token = toBase64url(crypto.getRandomValues(new Uint8Array(32)))
  const id = toBase64url(sha256(new TextEncoder().encode('computer')))
  const ticket = toBase64url(sha256(new Uint8Array([...new TextEncoder().encode('sircode-ticket|'), ...secret])))
  const phones = new Set<ServerWebSocket<Phone>>()
  const fake = {
    id,
    here: true,
    /** Takes frames but never answers, like a computer that fell asleep. */
    asleep: false,
    refuse: null as string | null,
    /** What the person sees and decides while pairing. */
    asked: null as { name: string; digits: string; allow(): void; deny(): void } | null,
    connections: 0,
    paths: [] as string[],
    /** Text the phone sent after signing in. */
    toRelay: [] as string[],
    fromRelay: (body: unknown) => phones.forEach((phone) => phone.send(JSON.stringify(body))),
    link: '',
    saved: (own = newKeyPair()): Saved => ({ v: 1, relay: fake.address, id, key: toBase64url(key.publicKey), publicKey: toBase64url(own.publicKey), secretKey: toBase64url(own.secretKey), token, computer: 'Desk' }),
    address: '',
    control: (body: unknown) => phones.forEach((phone) => phone.data.tunnel?.control(body)),
    drop: () => phones.forEach((phone) => phone.terminate()),
    setHere(here: boolean) {
      fake.here = here
      for (const phone of phones) {
        reset(phone.data)
        phone.send(JSON.stringify({ online: here }))
      }
    },
    stop: () => server.stop(true),
  }
  const reset = (phone: Phone) => {
    const { cut } = phone
    Object.assign(phone, { session: null, tunnel: null, cut: () => {}, receive: () => {} })
    cut()
  }

  function meet(phone: ServerWebSocket<Phone>, message: Uint8Array) {
    const { data } = phone
    const noise = handshake({ pattern: data.pairing ? 'IKpsk2' : 'IK', initiator: false, prologue: prologueOf(id), own: key, ...(data.pairing ? { psk: secret } : {}) })
    noise.read(message)
    phone.send(noise.write())
    const session = (data.session = noise.done!)
    data.tunnel = serverTunnel(
      {
        send: (bytes) => void phone.send(session.encrypt(bytes)),
        onMessage: (listener) => void (data.receive = listener),
        onClose: (listener) => void (data.cut = listener),
        close: () => data.session === session && phone.terminate(),
      },
      async (request) => {
        fake.paths.push(request.path)
        return handle(request)
      },
    )
    const ready = () => data.tunnel!.control({ ready: true, computer: 'Desk', options: { allowShell: true } })
    data.tunnel.onControl((body) => {
      if (!data.pairing) return ready()
      data.tunnel!.control({ wait: true })
      fake.asked = {
        name: (body as { name: string }).name,
        digits: sixDigits(session.handshakeHash),
        allow() {
          data.tunnel!.control({ paired: true, token, computer: 'Desk' })
          ready()
        },
        deny: () => data.tunnel!.control({ refused: true }),
      }
    })
  }

  const server = Bun.serve<Phone>({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request, self) =>
      new URL(request.url).pathname === '/v1/connect' && self.upgrade(request, { data: { signedIn: false, pairing: false, session: null, tunnel: null, receive: () => {}, cut: () => {} } })
        ? undefined
        : new Response(null, { status: 404 }),
    websocket: {
      open: (phone) => {
        fake.connections++
        phones.add(phone)
      },
      close: (phone) => {
        phones.delete(phone)
        reset(phone.data)
      },
      message(phone, message) {
        if (typeof message === 'string' && phone.data.signedIn) {
          fake.toRelay.push(message)
          if (message === 'ping') phone.send('pong')
          return
        }
        if (typeof message !== 'string') {
          if (fake.asleep) return
          const bytes = new Uint8Array(message)
          return phone.data.session ? phone.data.receive(phone.data.session.decrypt(bytes)) : meet(phone, bytes)
        }
        const hello = JSON.parse(message) as { role: string; id: string; token?: string; ticket?: string }
        const reason = fake.refuse ?? (hello.role === 'phone' && hello.id === id && (hello.token === token || hello.ticket === ticket) ? null : 'refused')
        phone.data.signedIn = !reason
        phone.data.pairing = Boolean(hello.ticket)
        phone.send(JSON.stringify(reason ? { ok: false, reason } : { ok: true, online: fake.here }))
        if (reason) phone.close(4001, 'refused')
      },
    },
  })
  fake.address = `ws://127.0.0.1:${server.port}`
  fake.link = `sircode://pair#${toBase64url(new TextEncoder().encode(JSON.stringify({ v: 1, relay: fake.address, id, key: toBase64url(key.publicKey), secret: toBase64url(secret), name: 'Desk' })))}`
  return fake
}

export async function until(what: () => unknown, limit = 3_000): Promise<void> {
  for (const end = Date.now() + limit; Date.now() < end; await Bun.sleep(5)) if (await what()) return
  throw new Error(`Never came: ${what}`)
}
