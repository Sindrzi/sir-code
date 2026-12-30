// Requests and answers over one connection. The phone's end sends, this
// computer's end answers; both work on frames that are already decrypted.

import type { TransportRequest } from '../transport.ts'
import { decodeFrame, encodeFrame, MAX_DATA, MAX_ID, type Frame } from './frames.ts'

export type Pipe = {
  send(bytes: Uint8Array): void
  onMessage(listener: (bytes: Uint8Array) => void): void
  onClose(listener: () => void): void
  close(): void
  /** Bytes accepted by `send` that have not left yet. */
  buffered?(): number
}

/** A body waits while this much is still queued, so a word of a reply or a
 * tap on "stop" is never far behind a large upload. */
const QUEUE = 256 * 1024
const PIECE = 256
const NO_BODY = [204, 205, 304]

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const lost = () => new TypeError('The connection to the computer was lost')

/** What may be on its way or unread at the other end: of one body, and of all
 * together. The relay between them holds only 8 MB, and a word of a reply waits
 * there behind whatever a download has sent: 256 KB is 2 seconds at 1 Mbit/s. */
const WINDOW = 256 * 1024
/** This much every body may always send. Above it they share half of the total,
 * each at most as much as it leaves free, so unread ones never take it all. */
const OWN_SHARE = 64 * 1024
const SHARED = 2 * 1024 * 1024
/** Must stay at least MAX_REQUESTS * OWN_SHARE + SHARED, which is 4 MB. With less,
 * answers nobody reads could take all of it and block every other for good. */
const ALL_WINDOWS = 4 * 1024 * 1024
/** Read bytes are confirmed in portions. OWN_SHARE must hold one and a frame. */
const ACK_EVERY = 32 * 1024
/** An honest peer never passes its window; one that sends twice as much is cut off. */
const EXCESS = 2
/** Answers to pings and confirmations do not wait, so a peer that takes nothing
 * would pile them up here. */
const MAX_QUEUE = 16 * 1024 * 1024

export type LifeSigns = { pingMs?: number; deadMs?: number }

type StreamFrame = Exclude<Frame, { type: 'control' | 'ack' | 'ping' | 'pong' }>

/** Does not keep Node running. A browser's timers are plain numbers. */
const background = (timer: unknown) => void (timer as { unref?(): void }).unref?.()

/** What this end has sent and the other has not confirmed yet. */
function sendWindow() {
  const held = new Map<number, number>()
  let total = 0
  let shared = 0
  const above = (bytes: number) => Math.max(0, bytes - OWN_SHARE)
  const set = (id: number, bytes: number) => {
    const before = held.get(id) ?? 0
    total += bytes - before
    shared += above(bytes) - above(before)
    if (bytes) held.set(id, bytes)
    else held.delete(id)
  }
  return {
    fits(id: number, size: number) {
      const before = held.get(id) ?? 0
      const after = before + size
      if (total + size > ALL_WINDOWS || after > WINDOW) return false
      return after <= OWN_SHARE || 2 * above(after) <= SHARED - (shared - above(before))
    },
    add: (id: number, size: number) => set(id, (held.get(id) ?? 0) + size),
    /** False when more is confirmed than was sent. */
    confirm(id: number, size: number) {
      const before = held.get(id) ?? 0
      if (size > before) return false
      set(id, before - size)
      return true
    },
  }
}

/** What both ends share: frames in and out, bodies, control messages, signs of life, closing once. */
function line(pipe: Pipe, { pingMs = 10_000, deadMs = 25_000 }: LifeSigns, receive: (frame: StreamFrame) => void, closed: () => void) {
  const listeners: ((body: unknown) => void)[] = []
  const window = sendWindow()
  const waiting = new Set<() => void>()
  let unconfirmed = 0
  let lastSeen = performance.now()
  let open = true

  const wake = () => {
    for (const go of waiting) go()
    waiting.clear()
  }
  const shut = () => {
    if (!open) return
    open = false
    clearInterval(pinging)
    clearTimeout(dying)
    closed()
    wake()
    pipe.close()
  }
  const post = (frame: Frame) => {
    if (!open) return
    const bytes = encodeFrame(frame)
    if ((pipe.buffered?.() ?? 0) > MAX_QUEUE) return shut()
    try {
      pipe.send(bytes)
    } catch {
      shut()
    }
  }
  /** Sends data without asking whether it fits. */
  const push = (id: number, bytes: Uint8Array) => {
    window.add(id, bytes.length)
    post({ type: 'data', id, bytes })
  }
  /** Every byte that arrives is confirmed exactly once, whatever becomes of its request. */
  const confirm = (id: number, bytes: number) => {
    if (bytes) post({ type: 'ack', id, bytes })
  }

  const pinging = setInterval(() => post({ type: 'ping', id: 0 }), pingMs)
  background(pinging)
  let dying: ReturnType<typeof setTimeout>
  const watch = (ms: number) => {
    dying = setTimeout(() => {
      const left = lastSeen + deadMs - performance.now()
      if (left <= 0) shut()
      else watch(left)
    }, ms)
    background(dying)
  }
  watch(deadMs)

  pipe.onClose(shut)
  pipe.onMessage((bytes) => {
    if (!open) return
    lastSeen = performance.now()
    let frame: Frame
    try {
      frame = decodeFrame(bytes)
    } catch {
      return shut()
    }
    if (frame.type === 'pong') return
    if (frame.type === 'ping') return post({ type: 'pong', id: 0 })
    if (frame.type === 'ack') return window.confirm(frame.id, frame.bytes) ? wake() : shut()
    if (frame.type !== 'control') return receive(frame)
    try {
      for (const listener of listeners) listener(frame.body)
    } catch {
      shut()
    }
  })

  /** A body on its way in. It confirms bytes as they are read, and the rest when it is over. */
  function inbox(id: number, cancelled: () => void) {
    let queue: Uint8Array[] = []
    let unread = 0
    let owed = 0
    let over = false
    let arrived: (() => void) | null = null
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const pay = (bytes: number) => {
      owed -= bytes
      unconfirmed -= bytes
      confirm(id, bytes)
    }
    const finish = () => {
      over = true
      pay(owed)
      arrived?.()
    }
    const drop = () => {
      queue = []
      unread = 0
      finish()
    }
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (own) => void (controller = own),
        async pull() {
          if (!queue.length) await new Promise<void>((resolve) => (arrived = resolve))
          arrived = null
          const next = queue.shift()
          if (!next) return
          unread -= next.length
          controller.enqueue(next)
          if (over && !queue.length) controller.close()
          if (!over && owed - unread >= ACK_EVERY) pay(owed - unread)
        },
        cancel() {
          const early = !over
          drop()
          if (early) cancelled()
        },
      },
      // Nothing is taken from the queue before somebody reads.
      { highWaterMark: 0 },
    )
    return {
      stream,
      /** The memory it takes: keeping a piece costs something however small it is. */
      size: () => unread + queue.length * PIECE,
      add(bytes: Uint8Array) {
        if (over) return confirm(id, bytes.length)
        owed += bytes.length
        unconfirmed += bytes.length
        if (owed > EXCESS * WINDOW || unconfirmed > EXCESS * ALL_WINDOWS) return shut()
        unread += bytes.length
        queue.push(bytes)
        arrived?.()
      },
      end() {
        // The reader may have let go of it already.
        if (over) return
        finish()
        if (!queue.length) controller.close()
      },
      fail(error: unknown) {
        drop()
        controller.error(error)
      },
    }
  }

  /** Sends in the same step as it finds room: several bodies wake at once, and
   * after a pause in between they would all take the same room. */
  async function pushWhenRoom(id: number, bytes: Uint8Array, signal: AbortSignal) {
    while (open && !signal.aborted) {
      if (!window.fits(id, bytes.length)) await new Promise<void>((resolve) => waiting.add(resolve))
      else if ((pipe.buffered?.() ?? 0) > QUEUE) await pause(10)
      else return push(id, bytes)
    }
  }

  /** Sends a body and its end, or lets go of it when stopped. */
  async function pump(body: ReadableStream<Uint8Array>, id: number, signal: AbortSignal): Promise<void> {
    const reader = body.getReader()
    const cancel = () => {
      void reader.cancel().catch(() => {})
      wake()
    }
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel, { once: true })
    let sinceBreak = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (signal.aborted) return
        if (done) break
        for (let at = 0; at < value.length; at += MAX_DATA) {
          // A body already in memory would otherwise keep everything else waiting.
          if (sinceBreak >= QUEUE) {
            sinceBreak = 0
            await pause(0)
          }
          const bytes = value.subarray(at, at + MAX_DATA)
          await pushWhenRoom(id, bytes, signal)
          if (signal.aborted) return
          sinceBreak += bytes.length
        }
      }
      post({ type: 'end', id })
    } finally {
      signal.removeEventListener('abort', cancel)
      cancel()
    }
  }

  return {
    post,
    push,
    confirm,
    inbox,
    pump,
    shut,
    isOpen: () => open,
    control: (body: unknown) => post({ type: 'control', id: 0, body }),
    onControl: (listener: (body: unknown) => void) => void listeners.push(listener),
  }
}

type Inbox = ReturnType<ReturnType<typeof line>['inbox']>

type Call = {
  answer(response: Response): void
  /** Ends the request, whether or not its answer has begun. */
  fail(error: unknown): void
  finish(): void
  body: Inbox | null
  answered: boolean
}

export function clientTunnel(pipe: Pipe, life: LifeSigns = {}): {
  send(path: string, request?: TransportRequest): Promise<Response>
  control(body: unknown): void
  onControl(listener: (body: unknown) => void): void
  close(): void
} {
  const calls = new Map<number, Call>()
  let lastId = 0

  const { post, confirm, inbox, pump, shut, isOpen, control, onControl } = line(pipe, life, receive, () => {
    for (const call of [...calls.values()]) call.fail(lost())
  })

  function receive(frame: StreamFrame) {
    const call = calls.get(frame.id)
    // After a stop, frames already on their way still arrive.
    if (!call) {
      if (frame.id > lastId || frame.type === 'request') return shut()
      return frame.type === 'data' ? confirm(frame.id, frame.bytes.length) : undefined
    }
    if (frame.type === 'error') return call.fail(new TypeError(frame.message))
    if (frame.type === 'response' && !call.answered) {
      call.answered = true
      const { status, headers } = frame
      if (!NO_BODY.includes(status)) {
        call.body = inbox(frame.id, () => {
          call.finish()
          post({ type: 'abort', id: frame.id })
        })
      }
      return call.answer(new Response(call.body?.stream ?? null, { status, headers }))
    }
    if (frame.type === 'data' && call.body) return call.body.add(frame.bytes)
    if (frame.type === 'end' && call.answered) {
      call.body?.end()
      return call.finish()
    }
    shut()
  }

  async function send(path: string, request: TransportRequest = {}): Promise<Response> {
    const { signal } = request
    signal?.throwIfAborted()
    if (!isOpen()) throw lost()
    if (lastId >= MAX_ID) {
      shut()
      throw lost()
    }
    const headers = new Headers(request.headers)
    // Response reads a body and names its type the way fetch does.
    const carrier = request.body === undefined ? null : new Response(request.body)
    const type = carrier?.headers.get('content-type')
    if (type && !headers.has('content-type')) headers.set('content-type', type)
    const upload = carrier?.body ?? null
    const id = ++lastId

    return new Promise<Response>((resolve, reject) => {
      const over = new AbortController()
      const stopped = () => {
        call.fail(signal!.reason)
        post({ type: 'abort', id })
      }
      const call: Call = {
        answered: false,
        body: null,
        answer: resolve,
        finish() {
          calls.delete(id)
          signal?.removeEventListener('abort', stopped)
          over.abort()
        },
        fail(error) {
          call.finish()
          reject(error)
          call.body?.fail(error)
        },
      }
      calls.set(id, call)
      signal?.addEventListener('abort', stopped, { once: true })
      try {
        post({ type: 'request', id, method: (request.method ?? 'GET').toUpperCase(), path, headers: Object.fromEntries(headers), body: upload !== null })
      } catch {
        return call.fail(new TypeError('The request could not be sent'))
      }
      if (!upload) return
      pump(upload, id, over.signal).catch(() => {
        if (!calls.has(id)) return
        call.fail(new TypeError('The body could not be read'))
        post({ type: 'abort', id })
      })
    })
  }

  return { send, control, onControl, close: shut }
}

type Job = {
  stop: AbortController
  body: Inbox | null
  uploading: boolean
}

/** What one connection may make this computer hold in memory. */
const MAX_REQUESTS = 32
const MAX_UNREAD = 32 * 1024 * 1024

export function serverTunnel(
  pipe: Pipe,
  handle: (request: { method: string; path: string; headers: Record<string, string>; body: ReadableStream<Uint8Array> | null; signal: AbortSignal }) => Promise<Response>,
  { requests = MAX_REQUESTS, unreadBytes = MAX_UNREAD, ...life }: { requests?: number; unreadBytes?: number } & LifeSigns = {},
): { control(body: unknown): void; onControl(listener: (body: unknown) => void): void; close(): void } {
  const jobs = new Map<number, Job>()
  let lastId = 0
  // Handlers not over yet, also those whose request was stopped.
  let running = 0
  let refused = 0

  const { post, push, confirm, inbox, pump, shut, control, onControl } = line(pipe, life, receive, () => {
    for (const id of [...jobs.keys()]) stop(id)
  })

  function stop(id: number) {
    const job = jobs.get(id)
    if (!job) return
    jobs.delete(id)
    job.stop.abort()
    job.body?.fail(job.stop.signal.reason)
  }

  function receive(frame: StreamFrame) {
    if (frame.type === 'request') {
      if (frame.id <= lastId) return shut()
      lastId = frame.id
      if (running < requests) {
        refused = 0
        return void answer(frame)
      }
      if (++refused > requests * 4) return shut()
      return refuse(frame.id, 503, '{"error":"too_many_requests","message":"Sir Code is busy with other requests. Try again in a moment."}')
    }
    if (frame.type === 'response' || frame.type === 'error' || frame.id > lastId) return shut()
    if (frame.type === 'abort') return stop(frame.id)
    const job = jobs.get(frame.id)
    // The answer can be complete before the rest of an upload arrives.
    if (!job) return frame.type === 'data' ? confirm(frame.id, frame.bytes.length) : undefined
    if (!job.uploading) return shut()
    if (frame.type === 'data') {
      job.body?.add(frame.bytes)
      if (unread() > unreadBytes) shut()
      return
    }
    job.uploading = false
    job.body?.end()
  }

  function unread() {
    let total = 0
    for (const { body } of jobs.values()) total += body?.size() ?? 0
    return total
  }

  function refuse(id: number, status: number, json: string) {
    post({ type: 'response', id, status, headers: { 'content-type': 'application/json' } })
    push(id, new TextEncoder().encode(json))
    post({ type: 'end', id })
  }

  async function answer({ id, method, path, headers, body: hasBody }: Extract<Frame, { type: 'request' }>) {
    const job: Job = { stop: new AbortController(), body: hasBody ? inbox(id, () => {}) : null, uploading: hasBody }
    const { signal } = job.stop
    jobs.set(id, job)
    running++
    let response: Response | null = null
    let begun = false
    try {
      response = await handle({ method, path, headers, body: job.body?.stream ?? null, signal })
      if (signal.aborted) return void response.body?.cancel().catch(() => {})
      post({ type: 'response', id, status: response.status, headers: Object.fromEntries(response.headers) })
      begun = true
      if (response.body) await pump(response.body, id, signal)
      else post({ type: 'end', id })
    } catch {
      // What went wrong stays on this computer.
      if (signal.aborted) return
      if (begun) return post({ type: 'error', id, message: 'The reply was cut short' })
      void response?.body?.cancel().catch(() => {})
      refuse(id, 502, '{"error":"bad_gateway","message":"Sir Code could not answer."}')
    } finally {
      running--
      jobs.delete(id)
      job.body?.fail(new TypeError('The request is over'))
    }
  }

  return { control, onControl, close: shut }
}
