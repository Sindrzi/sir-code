// The way out of an agent in the phone: asked there, by the app itself
// (mobile/android, Web.java), because a page may not read what most services
// answer. What comes is an ordinary Response that is read while it is written.

import { RefusedAddress, type Outbound } from '../cloud/outbound'
import { fromBase64, toBase64 } from './base64'

/** One call to the phone's own side. */
export type Tell = <T>(what: string, options?: object) => Promise<T>
type Failed = { failed?: string }

const WHY: Record<string, string> = {
  unknown: 'The address was not found. Check the internet connection and the address.',
  secure: 'The site has no valid certificate, so nothing was sent.',
  time: 'The site did not answer in time.',
  lost: 'The connection was lost.',
  wrong: 'The request is not one that can be sent.',
}
const problem = (why: string) => (why === 'private' ? new RefusedAddress('That address is on a private network or a computer of its own, which cannot be reached from here.') : new TypeError(WHY[why] ?? WHY.lost))

/** What belongs to the connection, and not to the one who asks. */
const OURS = ['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding', 'keep-alive', 'upgrade', 'te', 'trailer', 'expect']
const EMPTY = [204, 205, 304]

export function webThrough(tell: Tell): Outbound {
  let last = 0
  return async (url, init = {}) => {
    const { signal } = init
    signal?.throwIfAborted()
    const id = String(++last)
    const headers = new Headers(init.headers)
    let body: string | undefined
    if (init.body !== undefined && init.body !== null) {
      // A Response knows how each kind of body is written, and what it is called.
      const written = new Response(init.body)
      const type = written.headers.get('content-type')
      if (type && !headers.has('content-type')) headers.set('content-type', type)
      body = toBase64(new Uint8Array(await written.arrayBuffer()))
    }
    for (const name of OURS) headers.delete(name)

    const close = () => void tell('webClose', { id }).catch(() => {})
    let stop = (_: unknown) => {}
    const stopped = new Promise<never>((_, reject) => (stop = reject))
    stopped.catch(() => {})
    const abort = () => {
      close()
      stop(signal!.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    const over = () => signal?.removeEventListener('abort', abort)
    try {
      const head = await Promise.race([stopped, tell<Failed & { status: number; headers: [string, string][] }>('webOpen', { id, url: String(url), method: (init.method ?? 'GET').toUpperCase(), headers: Object.fromEntries(headers), body })])
      if (head.failed) throw problem(head.failed)
      const empty = EMPTY.includes(head.status) || init.method === 'HEAD'
      if (empty) {
        over()
        close()
      }
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const piece = await Promise.race([stopped, tell<Failed & { data?: string; done?: boolean }>('webRead', { id })])
            if (piece.failed) throw problem(piece.failed)
            if (!piece.done) return controller.enqueue(fromBase64(piece.data ?? ''))
            over()
            controller.close()
          } catch (error) {
            over()
            controller.error(error)
          }
        },
        cancel() {
          over()
          close()
        },
      })
      const response = new Response(empty ? null : stream, { status: head.status, headers: head.headers })
      return Object.defineProperty(response, 'url', { value: String(url) })
    } catch (error) {
      over()
      throw error
    }
  }
}
