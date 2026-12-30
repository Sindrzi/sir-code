import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { SOUND_END, VOICE_DEFAULTS, type VoiceSettings } from '../src/shared/voice'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { voice } from '../src/worker/routes/voice'
import { saveVoice } from '../src/worker/voice'
import { memoryD1 } from './d1'

type Asked = { method: string; path: string; key: string | null; given: boolean }
const asked: Asked[] = []
const at = (path: string) => asked.filter((one) => one.path === path)
/** Stands in for the desktop service and for the speech API; it answers a recording or a text only when told to. */
let answer = () => {}
let sound: (() => ReadableStream) | null = null
const start = () =>
  Bun.serve({
    port: 0,
    error: () => new Response(),
    fetch: async (request) => {
      const url = new URL(request.url)
      const one: Asked = { method: request.method, path: url.pathname + url.search, key: request.headers.get('authorization'), given: false }
      asked.push(one)
      request.signal.addEventListener('abort', () => (one.given = true))
      if (url.pathname === '/speech') return Response.json({ models: { small: { state: 'ready' }, turbo: { state: 'absent' } } })
      if (sound && url.pathname.endsWith('/audio/speech')) return new Response(sound(), { headers: { 'content-type': 'audio/mpeg' } })
      if (!/transcri|audio\/speech/.test(url.pathname)) return Response.json({ ok: true })
      await request.arrayBuffer()
      await new Promise<void>((resolve) => (answer = resolve))
      return Response.json({ text: 'Dzień dobry' })
    },
  })
let server: ReturnType<typeof start>
const db = memoryD1()
const app = new Hono<AppContext>()
app.use('*', async (c, next) => {
  c.set('db', db)
  c.set('user', { sub: 'me' } as never)
  await next()
})
app.route('/voice', voice)
let env: Env
beforeAll(async () => {
  await ensureSchema(db)
  server = start()
  env = { OPENAI_API_KEY: 'k', SIRCODE_FILES_URL: `http://127.0.0.1:${server.port}`, OPENCODE_INFERENCE_URL: `http://127.0.0.1:${server.port}/inference` } as Env
})
afterAll(() => server.stop(true))
afterEach(() => {
  sound = null
  answer()
  asked.length = 0
})
const choose = (settings: Partial<VoiceSettings>) => saveVoice(db, 'me', { settings: { ...VOICE_DEFAULTS, ...settings }, computerVoices: [] })
const post = (path: string, init: RequestInit) => app.request(path, { method: 'POST', ...init }, env)
const hear = (id = '') => post(`/voice/transcribe?id=${encodeURIComponent(id)}`, { headers: { 'content-type': 'audio/wav' }, body: new Uint8Array(100) })
/** The page's own disconnecting does not reach the Worker, so it says so in another request. */
const stop = (id: string) => post('/voice/stop', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })
const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 200 && !check(); tries++) await Bun.sleep(5)
  expect(check()).toBe(true)
}
const SPEECH = '/inference/openai/v1/audio/speech'
const TEXT = '/inference/openai/v1/audio/transcriptions'
const LOCAL = '/speech/transcribe?model=small&language='

test('a recording that is given up is given up at whatever listens', async () => {
  for (const [settings, path] of [[{ hearing: 'computer' }, LOCAL], [{ hearing: 'api' }, TEXT]] as const) {
    await choose(settings)
    void Promise.resolve(hear(`a ${path}`)).catch(() => {})
    await until(() => at(path).length === 1)
    await stop('another')
    await Bun.sleep(250)
    expect(at(path)[0]!.given).toBe(false)
    await stop(`a ${path}`)
    await until(() => at(path)[0]!.given)
  }
})

test('a sentence that is no longer wanted is given up at the API', async () => {
  await choose({ engine: 'api' })
  const speak = (id: string) => Promise.resolve(post(`/voice/speak?id=${id}`, { body: JSON.stringify({ text: 'Hello' }) }))
  void speak('b').catch(() => {})
  await until(() => at(SPEECH).length === 1)
  await stop('b')
  await until(() => at(SPEECH)[0]!.given)
  // Also when its sound is on the way already.
  let left = false
  sound = () => new ReadableStream({ start: (to) => to.enqueue(new Uint8Array(10)), cancel: () => void (left = true) })
  const reader = (await speak('c')).body!.getReader()
  await reader.read()
  await stop('c')
  await reader.read().catch(() => {})
  await until(() => left)
})

test('getting ready opens the local model and the connection, without the key', async () => {
  const ready = (what: object) => post('/voice/ready', { headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) })
  await choose({ hearing: 'computer', engine: 'api' })
  expect((await ready({ hear: true })).status).toBe(200)
  expect(asked.map((one) => one.path)).toEqual(['/speech', '/speech/open?model=small'])
  asked.length = 0
  await ready({ speak: true })
  expect(asked.filter((one) => one.path !== '/speech')).toEqual([{ method: 'HEAD', path: '/inference/openai/v1/models', key: null, given: false }])
  asked.length = 0
  // The computer's own voices, and a model that still has to be downloaded: nothing to open.
  await choose({ hearing: 'computer', localModel: 'turbo', engine: 'computer' })
  await ready({ hear: true, speak: true })
  expect(asked.map((one) => one.path)).toEqual(['/speech'])
})

test('only a sound that came whole has the mark at its end', async () => {
  await choose({ engine: 'api' })
  const speak = async (breaks: boolean) => {
    sound = () =>
      new ReadableStream({
        async start(to) {
          to.enqueue(new TextEncoder().encode('sound'))
          await Bun.sleep(20)
          if (breaks) to.error(new Error('gone'))
          else to.close()
        },
      })
    const response = await post('/voice/speak', { body: JSON.stringify({ text: 'Hello' }) })
    expect(response.headers.get('content-type')).toBe(`audio/mpeg; end="${SOUND_END}"`)
    let text = ''
    try {
      for await (const part of response.body!) text += new TextDecoder().decode(part)
    } catch {
      /* this server says it by itself; the one people use does not */
    }
    return text
  }
  expect(await speak(false)).toBe(`sound${SOUND_END}`)
  expect(await speak(true)).toBe('sound')
})
