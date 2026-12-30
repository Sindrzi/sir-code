// The relay on Cloudflare. One Durable Object holds every connection: the
// computer's id comes in the first message, when the socket already has a home,
// and a single object, even awake all day, stays inside the Free plan.
import { DurableObject } from 'cloudflare:workers'

import { LIMITS, PATH, createRelay, type Socket, type State } from './core.mjs'

export type Env = { RELAY: DurableObjectNamespace<Relay>; COMPUTERS?: string }

const HEARTBEAT = 15_000
/** After this many bytes the receiver is asked to say that it has them. */
const MARK_EVERY = 1024 * 1024
/** Memory is gone after a sleep, so a sign of life is written down this often. */
const NOTE_EVERY = 10_000

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' || new URL(request.url).pathname !== PATH) return new Response(null, { status: 404 })
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 426 })
    return env.RELAY.get(env.RELAY.idFromName('relay')).fetch(request)
  },
} satisfies ExportedHandler<Env>

type Kept = { address: string; state: State | null; heard: number; sent: number; taken: number; marks: { mark: number; at: number }[] }

/** Random, so only a receiver that got it can send it back. Below 2^53, a safe integer in JSON. */
const newMark = () => Number(crypto.getRandomValues(new BigUint64Array(1))[0] >> 11n)

/** A socket whose state sleeps with it. */
class Line implements Socket {
  private kept: Kept
  private noted: number

  constructor(private ctx: DurableObjectState, readonly ws: WebSocket, address = '') {
    this.kept = (ws.deserializeAttachment() as Kept | null) ?? { address, state: null, heard: Date.now(), sent: 0, taken: 0, marks: [] }
    this.noted = this.kept.heard
  }

  get address() { return this.kept.address }
  get state() { return this.kept.state }
  set state(state) { this.kept.state = state }

  save() { this.ws.serializeAttachment(this.kept) }

  send(data: string | Uint8Array) {
    try {
      this.ws.send(data)
      this.kept.sent += data.length
      const { marks, sent, taken } = this.kept
      if (sent - (marks.at(-1)?.at ?? taken) < MARK_EVERY) return
      const mark = newMark()
      marks.push({ mark, at: sent })
      this.ws.send(JSON.stringify({ mark }))
      this.save()
    } catch {
      // It closed a moment ago; the runtime reports that on its own.
    }
  }

  close(code: number, reason: string) {
    try { this.ws.close(code, reason) } catch { /* already closed */ }
  }

  // The runtime does not say how much it still holds for a socket, so the
  // receiver sends every mark back.
  waiting() { return this.kept.sent - this.kept.taken }

  heard() { return Math.max(this.kept.heard, this.ctx.getWebSocketAutoResponseTimestamp(this.ws)?.getTime() ?? 0) }

  /** Notes a sign of life, and whether the message was only a mark coming back. */
  took(data: string | ArrayBuffer) {
    this.kept.heard = Date.now()
    if (this.kept.heard - this.noted > NOTE_EVERY) {
      this.noted = this.kept.heard
      this.save()
    }
    const mark = typeof data === 'string' && /^\{"mark":(\d{1,16})\}$/.exec(data)
    if (!mark) return false
    const index = this.kept.marks.findIndex((sent) => sent.mark === Number(mark[1]))
    if (index < 0) return true
    this.kept.taken = this.kept.marks.splice(0, index + 1)[index].at
    this.save()
    return true
  }
}

export class Relay extends DurableObject<Env> {
  private lines = new Map<WebSocket, Line>()
  private signInTime: number
  private relay: ReturnType<typeof createRelay>

  constructor(ctx: DurableObjectState, env: Env, options: { signInTime?: number; computers?: string[] } = {}) {
    super(ctx, env)
    this.signInTime = options.signInTime ?? LIMITS.signInTime
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    for (const ws of ctx.getWebSockets()) this.lines.set(ws, new Line(ctx, ws))
    this.relay = createRelay({
      store: ctx.storage.kv,
      // Nobody, until the owner names a computer: memory and the free plan are shared.
      computers: (env.COMPUTERS ?? '').split(/[\s,]+/).filter(Boolean),
      signInTime: this.signInTime,
      sockets: [...this.lines.values()],
      ...options,
    })
  }

  async fetch(request: Request) {
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    const line = new Line(this.ctx, server, request.headers.get('cf-connecting-ip') ?? '')
    this.lines.set(server, line)
    this.relay.open(line)
    setTimeout(() => this.relay.sweep(), this.signInTime + 50)
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const line = this.lines.get(ws)
    if (!line || line.took(data)) return
    const waited = line.state?.role === 'new'
    this.relay.message(line, typeof data === 'string' ? data : new Uint8Array(data))
    if (waited && line.state?.role === 'phone' && (await this.ctx.storage.getAlarm()) === null) await this.beat()
  }

  webSocketClose(ws: WebSocket) { this.left(ws) }
  webSocketError(ws: WebSocket) { this.left(ws) }

  private left(ws: WebSocket) {
    const line = this.lines.get(ws)
    this.lines.delete(ws)
    if (line) this.relay.close(line)
  }

  /** Dead connections matter only while a phone is there to be told. */
  async alarm() {
    this.relay.sweep()
    if (this.relay.hasPhones()) await this.beat()
  }

  private beat() { return this.ctx.storage.setAlarm(Date.now() + HEARTBEAT) }
}
