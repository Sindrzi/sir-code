// The phone's way to the computer: opens a link, opens the next one when it is
// lost, and is the transport the screens send their requests through.

import type { Transport } from '../../shared/transport'
import { fromBase64url } from './bytes'
import { openLink, type Link, type LinkEnd, type LINK_TIMES } from './link'
import type { Saved } from './store'

export type RemoteState = 'connecting' | 'online' | 'computer-away' | 'refused' | 'removed'

export type RemoteConnection = {
  transport: Transport
  /** `removed`: the computer said so itself, and that is final. `refused`: the
   * relay turns this phone away. It cannot be trusted with more than that, so
   * nothing is deleted and the phone goes on trying. */
  readonly state: RemoteState
  readonly computer: string
  readonly allowShell: boolean
  /** The computer turns Auto into Ask for this phone. */
  readonly neverAuto: boolean
  subscribe(listener: () => void): () => void
  /** The app is on screen again, or the network is back: look now, not at the next turn. */
  wake(): void
  close(): void
  /** Why an agent in this phone does not work, for the person. */
  readonly problem?: string
  /** Deletes what is there, chats and keys. Only for an agent in this phone. */
  forget?(): Promise<void>
}

export const TIMES = {
  /** A request made while connecting waits this long. */
  wait: 10_000,
  /** Without a connection for this long, the computer counts as away. */
  away: 5_000,
  backoff: [500, 1_000, 2_000, 4_000, 8_000, 15_000],
  /** A relay that has just started does not know this phone until its computer
   * returns, so only this many refusals in a row, over this long, count. */
  refusals: 3,
  refusedFor: 10_000,
  refusedRetry: 7_000,
  /** The relay asked for patience. */
  slow: 20_000,
}

/** The computer takes no larger body from a phone. */
export const MAX_UPLOAD = 25 * 1024 * 1024
const tooLarge = () => Response.json({ error: 'too_large', message: 'This file is too large to send from the phone. The limit is 25 MB.' }, { status: 413 })
const sizeOf = (body: string | Blob | undefined) =>
  body instanceof Blob ? body.size : body === undefined || body.length * 3 <= MAX_UPLOAD ? 0 : new Blob([body]).size

const lost = (message: string) => new TypeError(message)

export function connectRemote(saved: Saved, options: { link?: Link; times?: Partial<typeof TIMES & typeof LINK_TIMES> } = {}): RemoteConnection {
  const time = { ...TIMES, ...options.times }
  const listeners = new Set<() => void>()
  let state: RemoteState = saved.refused ? 'refused' : 'connecting'
  let computer = saved.computer
  let allowShell = false
  let neverAuto = false
  let link: Link | null = null
  let attempt = 0
  let refusals = 0
  let refusedSince = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let away: ReturnType<typeof setTimeout> | undefined
  let closed = false
  /** The computer is known to be away, not only out of reach so far. */
  let gone = false
  let hushed = false

  const set = (next: RemoteState) => {
    hushed = false
    clearTimeout(away)
    if (next === 'connecting') away = setTimeout(() => set('computer-away'), time.away)
    if (next === state) return
    state = next
    for (const listener of [...listeners]) listener()
  }
  const isRemoved = () => state === 'removed'

  /** Once away, it stays away on screen until the computer really answers. */
  const missing = () => {
    if (state !== 'online') return
    gone = false
    set('connecting')
  }

  function leave() {
    if (state === 'refused') return
    gone = true
    set('computer-away')
    for (const listener of [...listeners]) listener()
  }

  /** The computer answered, if only with a no: it is not called away until something else goes wrong. */
  function hush() {
    set('connecting')
    clearTimeout(away)
    hushed = true
  }

  function remove() {
    clearTimeout(retry)
    set('removed')
    const last = link
    link = null
    last?.close()
  }

  function arrived(words: Record<string, unknown>) {
    attempt = 0
    refusals = 0
    gone = false
    if (typeof words.computer === 'string' && words.computer) computer = words.computer
    const options = words.options as { allowShell?: unknown; neverAuto?: unknown } | undefined
    allowShell = options?.allowShell === true
    neverAuto = options?.neverAuto === true
    if (state !== 'online') return set('online')
    // Only what it allows has changed.
    for (const listener of [...listeners]) listener()
  }

  function hold(next: Link) {
    link = next
    next.events = {
      control: (words) => {
        if (words.removed === true) remove()
        else if (words.ready === true) arrived(words)
      },
      computer: leave,
      closed: (reason) => link === next && again(reason),
    }
    if (!next.open) again('lost')
    else if (next.ready) arrived(next.ready)
  }

  function again(reason: LinkEnd) {
    link = null
    if (closed || isRemoved()) return
    if (reason === 'offline') leave()
    else missing()
    if (reason === 'refused') {
      if (!refusals++) refusedSince = Date.now()
      if (refusals >= time.refusals && Date.now() - refusedSince >= time.refusedFor) set('refused')
      // Whatever it is, the computer is not off.
      else if (state !== 'refused') hush()
    } else {
      if (reason === 'offline') refusals = 0
      // Starts the time until "away" again.
      if (hushed) set('connecting')
    }
    const step = time.backoff[Math.min(attempt++, time.backoff.length - 1)]
    const delay = reason === 'slow down' || reason === 'busy' ? time.slow : reason === 'refused' ? time.refusedRetry : step
    retry = setTimeout(open, delay * (0.75 + Math.random() / 2))
  }

  function open() {
    clearTimeout(retry)
    if (closed || link || isRemoved()) return
    try {
      hold(
        openLink(
          {
            relay: saved.relay,
            computerId: saved.id,
            computerKey: fromBase64url(saved.key, 32),
            own: { publicKey: fromBase64url(saved.publicKey, 32), secretKey: fromBase64url(saved.secretKey, 32) },
            credential: { token: saved.token },
          },
          {},
          options.times,
        ),
      )
    } catch {
      // The web view can refuse to open an address at all.
      again('unreachable')
    }
  }

  function wake() {
    if (closed || isRemoved()) return
    if (link) return link.probe()
    attempt = 0
    open()
  }

  /** Resolves with true once online; false when `stop` says so, or never will be. */
  function online(signal: AbortSignal | undefined, stop: () => boolean): Promise<boolean> {
    return new Promise((resolve) => {
      const look = () => {
        const there = state === 'online'
        if (!there && !closed && !isRemoved() && !signal?.aborted && !stop()) return
        listeners.delete(look)
        signal?.removeEventListener('abort', look)
        resolve(there && !signal?.aborted)
      }
      listeners.add(look)
      signal?.addEventListener('abort', look)
      look()
    })
  }

  const transport: Transport = {
    kind: 'relay',
    async send(path, request) {
      const { signal } = request ?? {}
      if (sizeOf(request?.body) > MAX_UPLOAD) return tooLarge()
      if (state === 'connecting') {
        const limit = AbortSignal.timeout(time.wait)
        await online(signal ? AbortSignal.any([signal, limit]) : limit, () => gone)
      }
      signal?.throwIfAborted()
      if (state === 'removed') throw lost('This phone was removed from the computer.')
      if (state === 'refused') throw lost('This computer does not accept this phone any more.')
      if (!link?.tunnel) throw lost(state === 'computer-away' ? 'Your computer is off or Sir Code is closed.' : 'The connection to your computer was lost.')
      return link.tunnel.send(path, request)
    },
    ready: (signal) => online(signal, () => false),
  }

  set(state)
  if (options.link) hold(options.link)
  else open()

  return {
    transport,
    get state() {
      return state
    },
    get computer() {
      return computer
    },
    get allowShell() {
      return allowShell
    },
    get neverAuto() {
      return neverAuto
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    wake,
    close() {
      closed = true
      clearTimeout(retry)
      clearTimeout(away)
      const last = link
      link = null
      last?.close()
      for (const listener of [...listeners]) listener()
    },
  }
}
