// The one way from the Worker to the file and tool service.
import { afterEach, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { Env } from '../src/worker/env'
import { runTool } from '../src/worker/tools'
import { callService, openFolder, type ServiceRequest } from '../src/worker/service'
import { TEST_KEY } from './localKeyFixture'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const env = { SIRCODE_FILES_URL: 'http://127.0.0.1:4419/', SIRCODE_LOCAL_KEY: TEST_KEY }

function watchFetch(answer: () => Response = () => new Response('{}')) {
  const calls: { url: string; init: RequestInit; headers: Headers }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, headers: new Headers(init.headers) })
    return answer()
  }) as unknown as typeof fetch
  return calls
}

test('on the computer a call goes to the local service with the key', async () => {
  const calls = watchFetch()
  const { signal } = new AbortController()
  await callService(env, '/tool', { json: { name: 'grep' }, signal })
  await callService({}, '/speech')
  await callService(env, '/speech/download?model=fast', { method: 'POST' })
  expect(calls.map(({ url, init }) => [init.method, url, init.body])).toEqual([
    ['POST', 'http://127.0.0.1:4419/tool', '{"name":"grep"}'],
    ['GET', 'http://127.0.0.1:4319/speech', undefined],
    ['POST', 'http://127.0.0.1:4419/speech/download?model=fast', undefined],
  ])
  expect(calls[0].headers.get('content-type')).toBe('application/json')
  expect(calls[0].init.signal).toBe(signal)
  expect(calls.map(({ headers }) => headers.get('x-sircode-key'))).toEqual([TEST_KEY, '', TEST_KEY])
})

test('a body goes as it is, and no header of a caller replaces the key', async () => {
  const calls = watchFetch()
  const body = new Uint8Array([1, 2])
  await callService(env, '/speech/transcribe', { body, headers: { 'content-type': 'application/octet-stream', 'x-sircode-key': 'other' } })
  await callService(env, '/mentions/upload', { body: '' })
  expect(calls[0].init.method).toBe('POST')
  expect(calls[0].init.body).toBe(body)
  expect(calls[0].headers.get('content-type')).toBe('application/octet-stream')
  expect(calls[0].headers.get('x-sircode-key')).toBe(TEST_KEY)
  expect([calls[1].init.method, calls[1].init.body]).toEqual(['POST', ''])
})

test('bodies stream both ways', async () => {
  let release = () => {}
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const text = await request.text()
      const held = new Promise<void>((resolve) => (release = resolve))
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode(text))
            await held
            controller.enqueue(new TextEncoder().encode(' end'))
            controller.close()
          },
        }),
      )
    },
  })
  try {
    const body = new Blob(['a file']).stream()
    const response = await callService({ SIRCODE_FILES_URL: `http://127.0.0.1:${server.port}` }, '/mentions/upload', { body })
    const reader = response.body!.getReader()
    // The start is here while the service still holds the end back.
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('a file')
    release()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(' end')
  } finally {
    await server.stop(true)
  }
})

test('it throws like fetch: nothing answers, stopped before, stopped meanwhile, too late', async () => {
  expect(callService({ SIRCODE_FILES_URL: 'http://127.0.0.1:9' }, '/tool', { json: {} })).rejects.toThrow()
  let asked = 0
  const server = Bun.serve({ port: 0, fetch: () => (asked++, new Promise<Response>(() => {})) })
  const slow = { SIRCODE_FILES_URL: `http://127.0.0.1:${server.port}` }
  try {
    const name = (signal: AbortSignal) => callService(slow, '/tool', { json: {}, signal }).then(() => 'answered', (error: Error) => error.name)
    expect(await name(AbortSignal.abort())).toBe('AbortError')
    expect(asked).toBe(0)
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 20)
    expect(await name(stop.signal)).toBe('AbortError')
    expect(await name(AbortSignal.timeout(20))).toBe('TimeoutError')
  } finally {
    await server.stop(true)
  }
})

test("the cloud's own service answers instead, and nothing is fetched", async () => {
  const fetched = watchFetch()
  const asked: { path: string; request: ServiceRequest }[] = []
  const cloud = {
    ...env,
    SERVICE: async (path: string, request: ServiceRequest) => {
      asked.push({ path, request })
      return Response.json(path === '/workspace' ? { open: true } : { output: 'found' })
    },
  } as unknown as Env
  expect(await openFolder(cloud, 'work')).toBe(true)
  expect(await runTool(cloud, 'grep', { query: 'x' })).toEqual({ output: 'found' })
  await callService(cloud, '/speech')
  expect(asked.map(({ path, request }) => [request.method, path])).toEqual([['POST', '/workspace'], ['POST', '/tool'], ['GET', '/speech']])
  expect(asked[0].request.json).toEqual({ folder: 'work' })
  expect(asked[1].request.signal).toBeInstanceOf(AbortSignal)
  // The computer's key is not the cloud's business.
  expect(JSON.stringify(asked)).not.toContain(TEST_KEY)
  expect(callService(cloud, '/tool', { json: {}, signal: AbortSignal.abort() })).rejects.toThrow()
  expect(asked.length).toBe(3)
  expect(fetched).toEqual([])
})

test('no other worker file knows where the service is', () => {
  const root = path.join(import.meta.dir, '../src/worker')
  const own = (readdirSync(root, { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file) && /serviceUrl|serviceHeaders|\.SIRCODE_FILES_URL/.test(readFileSync(path.join(root, file), 'utf8')))
  expect(own).toEqual(['service.ts'])
})
