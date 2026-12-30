import { afterEach, expect, test } from 'bun:test'

import { fetchSpeech, transcribeSpeech } from '../src/app/lib/voiceApi'

const real = globalThis.fetch
afterEach(() => void (globalThis.fetch = real))

type Asked = { path: string; id: string | null; body: unknown; keepalive?: boolean }
function serve(answer: (path: string, signal: AbortSignal | null | undefined) => Promise<Response> | Response): Asked[] {
  const asked: Asked[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(String(url), 'http://sir')
    const path = pathname.replace('/api', '')
    asked.push({ path, id: searchParams.get('id'), body: typeof init.body === 'string' ? JSON.parse(init.body) : null, ...(init.keepalive ? { keepalive: true } : {}) })
    return path === '/voice/stop' ? Response.json({ ok: true }) : answer(path, init.signal)
  }) as typeof fetch
  return asked
}
const never = (_path: string, signal: AbortSignal | null | undefined) =>
  new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
const stops = (asked: Asked[]) => asked.filter((one) => one.path === '/voice/stop')

test('giving up a recording or a sentence says so to the server, by its id', async () => {
  const asked = serve(never)
  for (const begin of [(signal: AbortSignal) => transcribeSpeech(new Blob(['x']), 'pl', signal), (signal: AbortSignal) => fetchSpeech('Hello', { signal })]) {
    asked.length = 0
    const stop = new AbortController()
    const waiting = begin(stop.signal)
    stop.abort()
    await expect(waiting).rejects.toThrow()
    expect(asked[0]!.id).toBeTruthy()
    expect(stops(asked)).toEqual([{ path: '/voice/stop', id: null, body: { id: asked[0]!.id }, keepalive: true }])
  }
})

test('what is over needs no stop; sound that still comes does', async () => {
  let to!: ReadableStreamDefaultController
  const asked = serve((path) => (path.includes('transcribe') ? Response.json({ text: 'Hi' }) : new Response(new ReadableStream({ start: (controller) => void (to = controller) }))))
  const heard = new AbortController()
  await transcribeSpeech(new Blob(['x']), '', heard.signal)
  heard.abort()
  const whole = new AbortController()
  const sound = await fetchSpeech('Hello', { signal: whole.signal })
  to.enqueue(new Uint8Array(3))
  to.close()
  await sound.all()
  whole.abort()
  expect(stops(asked)).toHaveLength(0)
  const half = new AbortController()
  await fetchSpeech('Hello', { signal: half.signal })
  half.abort()
  expect(stops(asked)).toHaveLength(1)
})

test('a page that goes away gives up what it still waits for, in a request that outlives it', async () => {
  const page = new EventTarget()
  const kept = globalThis.window
  Object.assign(globalThis, { window: page })
  try {
    const asked = serve((path, signal) => (asked.length === 1 ? Response.json({ text: 'Hi' }) : never(path, signal)))
    await transcribeSpeech(new Blob(['x']), '')
    const stop = new AbortController()
    const waiting = [transcribeSpeech(new Blob(['x']), '', stop.signal), fetchSpeech('Hello', { signal: stop.signal })]
    page.dispatchEvent(new Event('pagehide'))
    const ids = asked.slice(1, 3).map((one) => one.id)
    expect(stops(asked)).toEqual(ids.map((id) => ({ path: '/voice/stop', id: null, body: { id }, keepalive: true })))
    // Said once, whatever else gives it up.
    stop.abort()
    await Promise.allSettled(waiting)
    page.dispatchEvent(new Event('pagehide'))
    expect(stops(asked)).toHaveLength(2)
  } finally {
    Object.assign(globalThis, { window: kept })
  }
})
