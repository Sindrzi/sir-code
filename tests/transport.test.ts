import { afterEach, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { api } from '../src/app/lib/api'
import { streamChat, streamLive } from '../src/app/lib/stream'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { localKey, takeKeyFromAddress } from '../src/app/lib/localKey'
import { fetchSpeech } from '../src/app/lib/voiceApi'
import type { TransportRequest } from '../src/shared/transport'
import { TEST_KEY } from './localKeyFixture'

afterEach(() => setTransport(localTransport()))

const record = (answer: (path: string, request?: TransportRequest) => Response | Promise<Response>) => {
  const sent: string[] = []
  setTransport({
    kind: 'relay',
    send: async (path, request) => {
      sent.push(path)
      return answer(path, request)
    },
  })
  return sent
}
const quiet = () => ({ signal: new AbortController().signal, onEvent: () => {} })

test('api, streamChat, streamLive and fetchSpeech go through the transport', async () => {
  const sent = record(() => Response.json({}))
  await api('/me')
  await streamChat({ content: 'hi' }, quiet())
  await streamLive('c1', quiet())
  await fetchSpeech('hi')
  expect(sent.map((path) => path.split('?')[0]!)).toEqual(['/me', '/chat', '/chat/live/c1', '/voice/speak'])
})

test('an aborted signal reaches the transport', async () => {
  record((_path, request) => {
    request?.signal?.throwIfAborted()
    return Response.json({})
  })
  const stop = new AbortController()
  stop.abort()
  expect(streamChat({ content: 'hi' }, { signal: stop.signal, onEvent: () => {} })).rejects.toMatchObject({ name: 'AbortError' })
})

test('events split across chunks arrive whole', async () => {
  const bytes = new TextEncoder().encode('data: {"type":"delta","text":"żółw"}\n\n')
  const cut = bytes.indexOf(0xc5) + 1 // inside the ż
  record(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, cut))
            controller.enqueue(bytes.slice(cut))
            controller.close()
          },
        }),
      ),
  )
  const events: unknown[] = []
  await streamChat({ content: 'hi' }, { signal: new AbortController().signal, onEvent: (event) => events.push(event) })
  expect(events).toEqual([{ type: 'delta', text: 'żółw' }])
})

test('no screen calls the server on its own', () => {
  const root = path.join(import.meta.dir, '../src/app')
  const callers = (readdirSync(root, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file) && /fetch\(\s*['"`]\/api/.test(readFileSync(path.join(root, file), 'utf8')))
    .map((file) => file.replaceAll('\\', '/'))
  expect(callers).toEqual(['lib/transport.ts'])
})

const page = (hash: string) => {
  const saved = new Map<string, string>()
  const place = { hash, pathname: '/c/1', search: '?a=b' }
  const shown: string[] = []
  Object.assign(globalThis, {
    location: place,
    sessionStorage: { getItem: (name: string) => saved.get(name) ?? null, setItem: (name: string, value: string) => void saved.set(name, value) },
    history: { state: null, replaceState: (_state: unknown, _title: string, url: string) => void shown.push(url) },
  })
  return shown
}
const leave = () => ['location', 'sessionStorage', 'history'].forEach((name) => Reflect.deleteProperty(globalThis, name))

test('the key is taken from the address and hidden', () => {
  try {
    const shown = page(`#key=${TEST_KEY}`)
    expect(localKey()).toBe('')
    expect(takeKeyFromAddress()).toBe(true)
    expect(localKey()).toBe(TEST_KEY)
    expect(shown).toEqual(['/c/1?a=b'])
    page('#key=guess')
    expect(takeKeyFromAddress()).toBe(false)
    expect(localKey()).toBe('')
  } finally {
    leave()
  }
})

test('the local transport sends the key it has', async () => {
  const real = globalThis.fetch
  const sent: (Record<string, string> | undefined)[] = []
  globalThis.fetch = (async (_url: string, init: RequestInit) => (sent.push(init.headers as Record<string, string>), new Response())) as unknown as typeof fetch
  try {
    page(`#key=${TEST_KEY}`)
    await localTransport().send('/me', { headers: { accept: 'x' } })
    takeKeyFromAddress()
    await localTransport().send('/me', { headers: { accept: 'x' } })
    expect(sent).toEqual([{ accept: 'x' }, { accept: 'x', 'x-sircode-key': TEST_KEY }])
  } finally {
    globalThis.fetch = real
    leave()
  }
})
