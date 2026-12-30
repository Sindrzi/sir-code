import { afterEach, expect, test } from 'bun:test'

import { decodeFrame, encodeFrame, MAX_DATA, type Frame } from '../src/shared/remote/frames'
import { clientTunnel, serverTunnel, type Pipe } from '../src/shared/remote/tunnel'

const text = (value: string) => new TextEncoder().encode(value)
const frame = (type: number, id: number, payload: string | Uint8Array = '') => {
  const body = typeof payload === 'string' ? text(payload) : payload
  const out = new Uint8Array(5 + body.length)
  out[0] = type
  new DataView(out.buffer).setUint32(1, id)
  out.set(body, 5)
  return out
}

/* ---------- frames ---------- */

const frames: Frame[] = [
  { type: 'request', id: 1, method: 'POST', path: '/search?q=żółw', headers: { 'content-type': 'text/plain' }, body: true },
  { type: 'request', id: 0xffffffff, method: 'GET', path: '/me', headers: {}, body: false },
  { type: 'response', id: 2, status: 200, headers: { 'x-note': 'a b' } },
  { type: 'data', id: 3, bytes: text('ż') },
  { type: 'data', id: 3, bytes: new Uint8Array(0) },
  { type: 'data', id: 3, bytes: new Uint8Array(MAX_DATA).fill(7) },
  { type: 'end', id: 4 },
  { type: 'abort', id: 5 },
  { type: 'error', id: 6, message: 'żle' },
  { type: 'error', id: 6, message: '' },
  { type: 'control', id: 0, body: { hello: ['ż', 1, null] } },
  { type: 'control', id: 0, body: null },
  { type: 'ack', id: 7, bytes: 1 },
  { type: 'ack', id: 7, bytes: 4 * 1024 * 1024 },
  { type: 'ping', id: 0 },
  { type: 'pong', id: 0 },
]
test('every kind of frame comes back as it was', () => {
  for (const one of frames) expect(decodeFrame(encodeFrame(one))).toEqual(one)
})

test('a frame is one byte of type, four of id, then the payload', () => {
  expect(encodeFrame({ type: 'data', id: 0x01020304, bytes: text('A') })).toEqual(new Uint8Array([3, 1, 2, 3, 4, 65]))
})

test('a frame is read from the middle of a larger buffer', () => {
  const inside = new Uint8Array(20)
  inside.set(frame(3, 9, 'hi'), 6)
  expect(decodeFrame(inside.subarray(6, 13))).toEqual({ type: 'data', id: 9, bytes: text('hi') })
})

const request = (change: object) => frame(1, 1, JSON.stringify({ method: 'GET', path: '/me', headers: {}, body: false, ...change }))
const malformed: [string, Uint8Array][] = [
  ['nothing', new Uint8Array(0)],
  ['a cut header', frame(4, 1).subarray(0, 4)],
  ['type 0', frame(0, 1)],
  ['an unknown type', frame(11, 1)],
  ['an ack of nothing', frame(8, 1, new Uint8Array(4))],
  ['a cut ack', frame(8, 1, new Uint8Array([0, 0, 1]))],
  ['a long ack', frame(8, 1, new Uint8Array([0, 0, 0, 1, 0]))],
  ['an ack without an id', frame(8, 0, new Uint8Array([0, 0, 0, 1]))],
  ['a ping with an id', frame(9, 1)],
  ['a pong with a payload', frame(10, 0, 'x')],
  ['id 0 on a request', frame(4, 0)],
  ['an id on a control frame', frame(7, 1, '{}')],
  ['an end with a payload', frame(4, 1, 'x')],
  ['an abort with a payload', frame(5, 1, 'x')],
  ['too much data', frame(3, 1, new Uint8Array(MAX_DATA + 1))],
  ['a frame that does not fit a Noise message', frame(7, 0, JSON.stringify('x'.repeat(65_535)))],
  ['cut JSON', request({}).subarray(0, 20)],
  ['no payload', frame(1, 1)],
  ['broken UTF-8', frame(6, 1, new Uint8Array([0xc5]))],
  ['a list for a request', frame(1, 1, '[]')],
  ['null for a request', frame(1, 1, 'null')],
  ['a path without a slash', request({ path: 'http://evil' })],
  ['a path that names another host', request({ path: '//evil.example/x' })],
  ['a path that names another host with a backslash', request({ path: '/\\evil.example/x' })],
  ['a path with a backslash', request({ path: '/a\\..\\b' })],
  ['the same header twice', request({ headers: { Host: 'a', host: 'b' } })],
  ['a path with a line break', request({ path: '/me\r\nx: y' })],
  ['a missing path', request({ path: undefined })],
  ['a method that is not a word', request({ method: 'GET /' })],
  ['headers as a list', request({ headers: ['a'] })],
  ['a header that is a number', request({ headers: { a: 1 } })],
  ['a header with a line break', request({ headers: { a: 'b\r\nc: d' } })],
  ['a header name with a space', request({ headers: { 'a b': 'c' } })],
  ['a body that is not yes or no', request({ body: 'yes' })],
  ['a status below 200', frame(2, 1, '{"status":101,"headers":{}}')],
  ['a status above 599', frame(2, 1, '{"status":600,"headers":{}}')],
  ['a status that is text', frame(2, 1, '{"status":"200","headers":{}}')],
]
for (const [name, bytes] of malformed) test(`refused: ${name}`, () => expect(() => decodeFrame(bytes)).toThrow())

test('header names arrive in lower case', () => {
  expect(decodeFrame(request({ headers: { Origin: 'x', 'X-Note': 'Yes' } }))).toMatchObject({ headers: { origin: 'x', 'x-note': 'Yes' } })
})

test('an error never repeats what was in the frame', () => {
  const loop: Record<string, unknown> = {}
  loop.TOPSECRET = loop
  const tries: (() => unknown)[] = [
    ...[1, 2, 7].map((type) => () => decodeFrame(frame(type, type === 7 ? 0 : 1, 'TOPSECRETtoken'))),
    () => decodeFrame(frame(7, 0, '{"token":"TOPSECRET')),
    () => decodeFrame(frame(6, 1, new Uint8Array([...text('TOPSECRET'), 0xc5]))),
    () => decodeFrame(request({ path: 'TOPSECRET' })),
    () => decodeFrame(request({ headers: { 'TOP SECRET': 'TOPSECRET' } })),
    () => encodeFrame({ type: 'control', id: 0, body: loop }),
  ]
  for (const attempt of tries) {
    let message = ''
    try {
      attempt()
    } catch (error) {
      message = String(error)
    }
    expect(message).toMatch(/^Error: Malformed frame: [a-zA-Z0-9 -]+$/)
    expect(message).not.toContain('SECRET')
  }
})

test('a frame that would be refused is not sent either', () => {
  for (const bad of [
    { type: 'data', id: 1, bytes: new Uint8Array(MAX_DATA + 1) },
    { type: 'end', id: 0 },
    { type: 'end', id: 2 ** 32 },
    { type: 'end', id: 1.5 },
    { type: 'control', id: 0, body: undefined },
    { type: 'control', id: 0, body: 'x'.repeat(65_535) },
    { type: 'request', id: 1, method: 'GET', path: 'me', headers: {}, body: false },
    { type: 'response', id: 1, status: 200, headers: { a: 'ż' } },
  ] as Frame[]) expect(() => encodeFrame(bad)).toThrow()
})

/* ---------- tunnel ---------- */

type TestPipe = Pipe & { sent: Uint8Array[]; closed: boolean; deliver(bytes: Uint8Array): void }

/** Two ends of a connection that delivers each message in its own turn. */
function pipes(): [TestPipe, TestPipe] {
  const make = () => {
    const messages: ((bytes: Uint8Array) => void)[] = []
    const closes: (() => void)[] = []
    const pipe = {
      sent: [] as Uint8Array[],
      closed: false,
      other: null as unknown as TestPipe,
      send(bytes: Uint8Array) {
        if (pipe.closed) throw new Error('closed')
        pipe.sent.push(bytes)
        setImmediate(() => pipe.other.deliver(bytes))
      },
      deliver: (bytes: Uint8Array) => {
        if (!pipe.closed) messages.forEach((listener) => listener(bytes))
      },
      onMessage: (listener: (bytes: Uint8Array) => void) => void messages.push(listener),
      onClose: (listener: () => void) => void closes.push(listener),
      close() {
        if (pipe.closed) return
        pipe.closed = true
        closes.forEach((listener) => listener())
        pipe.other.close()
      },
    }
    return pipe
  }
  const [a, b] = [make(), make()]
  a.other = b
  b.other = a
  return [a, b]
}

/** Left open, a connection would fall silent and fail its requests in the middle of a later test file. */
const open: { close(): void }[] = []
afterEach(() => open.splice(0).forEach((client) => client.close()))

type Handle = Parameters<typeof serverTunnel>[1]
function connect(handle: Handle, limits?: Parameters<typeof serverTunnel>[2], life?: Parameters<typeof clientTunnel>[1]) {
  const [phonePipe, computerPipe] = pipes()
  const server = serverTunnel(computerPipe, handle, limits)
  const client = clientTunnel(phonePipe, life)
  open.push(client)
  return { client, server, phonePipe, computerPipe }
}
const soon = () => new Promise((resolve) => setTimeout(resolve, 20))
const until = async (ready: () => boolean) => {
  for (let n = 0; n < 200 && !ready(); n++) await new Promise((resolve) => setTimeout(resolve, 5))
  expect(ready()).toBe(true)
}
const caught = (promise: Promise<unknown>) => promise.then(() => null, (error: Error) => error)
const idsOf = (pipe: TestPipe, type: Frame['type']) => pipe.sent.map(decodeFrame).filter((one) => one.type === type).map((one) => one.id)

test('a JSON request and its answer', async () => {
  const { client } = connect(async ({ method, path, headers, body }) => {
    const sent = await new Response(body).json()
    return Response.json({ method, path, type: headers['content-type'], sent }, { status: 201, headers: { 'x-extra': 'yes' } })
  })
  const answer = await client.send('/chats?x=1', { method: 'post', headers: { 'Content-Type': 'application/json' }, body: '{"name":"żaba"}' })
  expect(answer.status).toBe(201)
  expect(answer.ok).toBe(true)
  expect(answer.headers.get('X-Extra')).toBe('yes')
  expect(await answer.json()).toEqual({ method: 'POST', path: '/chats?x=1', type: 'application/json', sent: { name: 'żaba' } })
})

test('a request without a body is a GET with none', async () => {
  const { client } = connect(async ({ method, body }) => Response.json({ method, body }))
  expect(await (await client.send('/me')).json()).toEqual({ method: 'GET', body: null })
})

test('a blob keeps its type and its bytes', async () => {
  const bytes = crypto.getRandomValues(new Uint8Array(100_000))
  const { client } = connect(async ({ headers, body }) => new Response(body, { headers: { 'content-type': headers['content-type'] } }))
  const answer = await client.send('/files', { method: 'PUT', body: new Blob([bytes], { type: 'audio/wav' }) })
  expect(answer.headers.get('content-type')).toBe('audio/wav')
  expect(new Uint8Array(await answer.arrayBuffer())).toEqual(bytes)
})

/** A reply the test writes piece by piece. */
function reply() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const state = { cancelled: false }
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c), cancel: () => void (state.cancelled = true) })
  return { body, state, say: (words: string) => controller.enqueue(text(words)), end: () => controller.close(), fail: (error: Error) => controller.error(error) }
}

test('a streamed reply arrives piece by piece', async () => {
  const stream = reply()
  const { client } = connect(async () => new Response(stream.body))
  const reader = (await client.send('/chat')).body!.getReader()
  for (const piece of ['raz', 'dwa', 'trzy']) {
    stream.say(piece)
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(piece)
  }
  stream.end()
  expect((await reader.read()).done).toBe(true)
})

test('stopping before the answer reaches the handler', async () => {
  let seen: AbortSignal | undefined
  const { client } = connect(({ signal }) => {
    seen = signal
    return new Promise(() => {})
  })
  const stop = new AbortController()
  const answer = caught(client.send('/chat', { signal: stop.signal }))
  await until(() => Boolean(seen))
  expect(seen!.aborted).toBe(false)
  stop.abort()
  expect((await answer)?.name).toBe('AbortError')
  await until(() => seen!.aborted)
})

test('stopping in the middle of a reply ends it on both sides', async () => {
  const stream = reply()
  let seen: AbortSignal | undefined
  const { client, computerPipe } = connect(async ({ signal }) => {
    seen = signal
    return new Response(stream.body)
  })
  const stop = new AbortController()
  const reader = (await client.send('/chat', { signal: stop.signal })).body!.getReader()
  stream.say('raz')
  await reader.read()
  stop.abort()
  expect((await caught(reader.read()))?.name).toBe('AbortError')
  await until(() => seen!.aborted && stream.state.cancelled)
  expect(idsOf(computerPipe, 'end')).toEqual([])
})

test('a request that was already stopped is never sent', async () => {
  const { client, phonePipe } = connect(async () => new Response('hi'))
  expect((await caught(client.send('/me', { signal: AbortSignal.abort() })))?.name).toBe('AbortError')
  expect(phonePipe.sent).toEqual([])
})

test('letting go of a reply stops it on the computer', async () => {
  const stream = reply()
  const { client } = connect(async () => new Response(stream.body))
  await (await client.send('/chat')).body!.cancel()
  await until(() => stream.state.cancelled)
  expect(await (await connect(async () => new Response('next')).client.send('/me')).text()).toBe('next')
})

test('a 5 MB upload and a streamed reply share the connection', async () => {
  const size = 5 * 1024 * 1024
  const stream = reply()
  let received = 0
  const { client } = connect(async ({ path, body }) => {
    if (path === '/chat') return new Response(stream.body)
    for await (const chunk of body!) received += chunk.length
    return Response.json({ received })
  })
  const reader = (await client.send('/chat')).body!.getReader()
  const upload = client.send('/files', { method: 'POST', body: new Blob([new Uint8Array(size)]) })
  await until(() => received > 0)
  const during: number[] = []
  for (let n = 0; n < 5; n++) {
    stream.say(`word ${n}`)
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(`word ${n}`)
    during.push(received)
  }
  expect(during[4]).toBeLessThan(size)
  expect(await (await upload).json()).toEqual({ received: size })
})

test('an upload waits while the connection is full, and goes on after', async () => {
  const [phonePipe, computerPipe] = pipes()
  let buffered = 0
  phonePipe.buffered = () => buffered
  serverTunnel(computerPipe, async ({ body }) => new Response(String((await new Response(body).arrayBuffer()).byteLength)))
  const client = clientTunnel(phonePipe)
  buffered = 10_000_000
  const answer = client.send('/files', { method: 'POST', body: 'x'.repeat(100_000) })
  await soon()
  expect(idsOf(phonePipe, 'data')).toEqual([])
  buffered = 0
  expect(await (await answer).text()).toBe('100000')
})

test('a closed connection fails everything pending like a failed fetch', async () => {
  const stream = reply()
  const signals: AbortSignal[] = []
  const { client, computerPipe } = connect(({ path, signal }) => {
    signals.push(signal)
    return path === '/chat' ? Promise.resolve(new Response(stream.body)) : new Promise(() => {})
  })
  const reader = (await client.send('/chat')).body!.getReader()
  const reading = caught(reader.read())
  const waiting = caught(client.send('/slow'))
  await until(() => signals.length === 2)
  computerPipe.close()
  expect(await reading).toBeInstanceOf(TypeError)
  expect(await waiting).toBeInstanceOf(TypeError)
  expect(await caught(client.send('/later'))).toBeInstanceOf(TypeError)
  expect(signals.every((signal) => signal.aborted)).toBe(true)
  await until(() => stream.state.cancelled)
})

test('closing the tunnel closes the connection', async () => {
  const { client, phonePipe, computerPipe } = connect(() => new Promise(() => {}))
  const waiting = caught(client.send('/slow'))
  client.close()
  expect(await waiting).toBeInstanceOf(TypeError)
  expect(phonePipe.closed && computerPipe.closed).toBe(true)
  client.control('ignored')
})

test('a connection that drops while a frame is sent fails the request', async () => {
  const [phonePipe] = pipes()
  phonePipe.send = () => {
    throw new Error('socket is gone')
  }
  expect(await caught(clientTunnel(phonePipe).send('/me'))).toBeInstanceOf(TypeError)
})

test('a connection that drops as the answer begins lets go of the reply', async () => {
  const stream = reply()
  const { client, computerPipe } = connect(async () => new Response(stream.body))
  computerPipe.send = () => {
    throw new Error('socket is gone')
  }
  expect(await caught(client.send('/chat'))).toBeInstanceOf(TypeError)
  await until(() => stream.state.cancelled)
})

test('status 204 has no body', async () => {
  const { client } = connect(async () => new Response(null, { status: 204 }))
  const answer = await client.send('/chats/1', { method: 'DELETE' })
  expect(answer.status).toBe(204)
  expect(answer.body).toBeNull()
})

test('an empty answer is empty, not missing', async () => {
  const { client } = connect(async () => new Response(null, { status: 200 }))
  expect(await (await client.send('/x')).text()).toBe('')
})

test('a handler that throws gives 502 and keeps its message to itself', async () => {
  for (const handle of [
    async () => Promise.reject(new Error('secret path')),
    (() => {
      throw new Error('secret path')
    }) as unknown as Handle,
    async () => Response.error(),
  ]) {
    const { client, computerPipe } = connect(handle)
    const answer = await client.send('/me')
    expect(answer.status).toBe(502)
    expect(await answer.text()).not.toContain('secret')
    expect(new TextDecoder().decode(Buffer.concat(computerPipe.sent))).not.toContain('secret')
  }
})

test('a reply that breaks in the middle fails without its message', async () => {
  const stream = reply()
  const { client, computerPipe } = connect(async () => new Response(stream.body))
  const reader = (await client.send('/chat')).body!.getReader()
  stream.say('raz')
  await reader.read()
  stream.fail(new Error('secret path'))
  expect(await caught(reader.read())).toBeInstanceOf(TypeError)
  expect(new TextDecoder().decode(Buffer.concat(computerPipe.sent))).not.toContain('secret')
})

test('an answer sent before the upload is over stops the upload', async () => {
  const { client, phonePipe } = connect(async () => new Response('too big', { status: 413 }))
  const answer = await client.send('/files', { method: 'POST', body: new Blob([new Uint8Array(20 * 1024 * 1024)]) })
  expect(answer.status).toBe(413)
  expect(await answer.text()).toBe('too big')
  await soon()
  const sent = idsOf(phonePipe, 'data').length
  expect(sent).toBeLessThan(640)
  await soon()
  expect(idsOf(phonePipe, 'data').length).toBe(sent)
  expect((await client.send('/again')).status).toBe(413)
})

test('ids are never used twice', async () => {
  const { client, phonePipe } = connect(async ({ path }) => (path === '/hang' ? new Promise(() => {}) : new Response('hi')))
  for (let n = 0; n < 5; n++) {
    await (await client.send('/me')).text()
    const stop = new AbortController()
    const hanging = caught(client.send('/hang', { signal: stop.signal }))
    stop.abort()
    await hanging
  }
  const ids = idsOf(phonePipe, 'request')
  expect(ids).toHaveLength(10)
  expect(new Set(ids).size).toBe(10)
})

test('control messages go both ways', async () => {
  const { client, server } = connect(async () => new Response())
  const got: unknown[] = []
  client.onControl((body) => got.push(['phone', body]))
  server.onControl((body) => got.push(['computer', body]))
  client.control({ type: 'ping' })
  server.control({ type: 'żyję' })
  await until(() => got.length === 2)
  expect(got).toContainEqual(['computer', { type: 'ping' }])
  expect(got).toContainEqual(['phone', { type: 'żyję' }])
})

const start = (id: number, body = false) => encodeFrame({ type: 'request', id, method: 'GET', path: '/hang', headers: {}, body })
const wrongForComputer: [string, Uint8Array[]][] = [
  ['bytes that are no frame', [new Uint8Array([99, 0, 0, 0, 1])]],
  ['a response', [encodeFrame({ type: 'response', id: 1, status: 200, headers: {} })]],
  ['an id used again', [start(1), start(1)]],
  ['an id lower than the last', [start(2), start(1)]],
  ['data for a request never made', [encodeFrame({ type: 'data', id: 1, bytes: text('x') })]],
  ['data for a request without a body', [start(1), encodeFrame({ type: 'data', id: 1, bytes: text('x') })]],
  ['data after the end', [start(1, true), encodeFrame({ type: 'end', id: 1 }), encodeFrame({ type: 'data', id: 1, bytes: text('x') })]],
]
for (const [name, bytes] of wrongForComputer) {
  test(`the computer hangs up on ${name}`, async () => {
    const signals: AbortSignal[] = []
    const { computerPipe } = connect(({ signal }) => {
      signals.push(signal)
      return new Promise(() => {})
    })
    bytes.forEach((one) => computerPipe.deliver(one))
    expect(computerPipe.closed).toBe(true)
    expect(signals.every((signal) => signal.aborted)).toBe(true)
  })
}

const wrongForPhone: [string, Uint8Array[]][] = [
  ['bytes that are no frame', [new Uint8Array(3)]],
  ['a request', [start(1)]],
  ['an answer to nothing', [encodeFrame({ type: 'response', id: 7, status: 200, headers: {} })]],
  ['data before the answer', [encodeFrame({ type: 'data', id: 1, bytes: text('x') })]],
  ['two answers', [1, 2].map(() => encodeFrame({ type: 'response', id: 1, status: 200, headers: {} }))],
]
for (const [name, bytes] of wrongForPhone) {
  test(`the phone hangs up on ${name}`, async () => {
    const { client, phonePipe } = connect(() => new Promise(() => {}))
    const answer = caught(client.send('/hang').then((response) => response.text()))
    bytes.forEach((one) => phonePipe.deliver(one))
    expect(phonePipe.closed).toBe(true)
    expect(await answer).toBeInstanceOf(TypeError)
  })
}

test('frames still on their way after a stop do no harm', async () => {
  const { client, phonePipe } = connect(async ({ path }) => (path === '/hang' ? new Promise(() => {}) : new Response('fine')))
  const stop = new AbortController()
  const answer = caught(client.send('/hang', { signal: stop.signal }))
  stop.abort()
  await answer
  phonePipe.deliver(encodeFrame({ type: 'response', id: 1, status: 200, headers: {} }))
  phonePipe.deliver(encodeFrame({ type: 'end', id: 1 }))
  expect(await (await client.send('/me')).text()).toBe('fine')
})

test('a handler that lets go of an upload does not end the connection', async () => {
  const { client } = connect(async ({ body }) => {
    await body!.cancel()
    await soon()
    return new Response('enough')
  })
  expect(await (await client.send('/files', { method: 'POST', body: 'x'.repeat(200_000) })).text()).toBe('enough')
  expect(await (await client.send('/files', { method: 'POST', body: 'x' })).text()).toBe('enough')
})

/* ---------- limits ---------- */

const data = (id: number, size: number) => encodeFrame({ type: 'data', id, bytes: new Uint8Array(size) })

test('a request too many gets 503 and never reaches the handler, until one is over', async () => {
  const finish: (() => void)[] = []
  const { client } = connect(() => new Promise((resolve) => finish.push(() => resolve(new Response('done')))))
  const running = Array.from({ length: 32 }, () => client.send('/slow'))
  await until(() => finish.length === 32)
  const refused = await client.send('/slow', { method: 'POST', body: 'x'.repeat(100_000) })
  expect(refused.status).toBe(503)
  expect(await refused.json()).toHaveProperty('message')
  expect(finish).toHaveLength(32)
  finish[0]()
  expect(await (await running[0]).text()).toBe('done')
  const next = client.send('/slow')
  await until(() => finish.length === 33)
  finish.forEach((one) => one())
  expect((await next).status).toBe(200)
})

test('a stopped request counts until its handler is really over', async () => {
  const finish: (() => void)[] = []
  const { client } = connect(() => new Promise((resolve) => finish.push(() => resolve(new Response('done')))), { requests: 1 })
  const stop = new AbortController()
  const first = caught(client.send('/slow', { signal: stop.signal }))
  await until(() => finish.length === 1)
  stop.abort()
  await first
  expect((await client.send('/slow')).status).toBe(503)
  finish[0]()
  await soon()
  const next = client.send('/slow')
  await until(() => finish.length === 2)
  finish[1]()
  expect((await next).status).toBe(200)
})

test('a phone that keeps asking while everything is busy is cut off', () => {
  let running = 0
  const { computerPipe } = connect(() => {
    running++
    return new Promise(() => {})
  })
  let id = 0
  while (!computerPipe.closed && id < 1_000) computerPipe.deliver(start(++id))
  expect(running).toBe(32)
  expect(id).toBeGreaterThan(64)
  expect(id).toBeLessThan(200)
})

test('tiny pieces cost memory too, so they cannot get around the limit', () => {
  const { computerPipe } = connect(() => new Promise(() => {}), { unreadBytes: 100_000 })
  computerPipe.deliver(start(1, true))
  let sent = 0
  while (!computerPipe.closed && sent < 5_000) computerPipe.deliver(data(1, sent++ % 2))
  expect(sent).toBeLessThan(1_000)
})

test('bytes that were read, or let go of, no longer count', async () => {
  const { client } = connect(async ({ path, body }) => {
    if (path === '/drop') await body!.cancel()
    else for await (const _ of body!) await new Promise((resolve) => setImmediate(resolve))
    return new Response('ok')
  }, { unreadBytes: 1024 * 1024 })
  for (const path of ['/read', '/drop', '/read']) {
    for (let part = 0; part < 4; part++) {
      const answer = await client.send(path, { method: 'POST', body: new Blob([new Uint8Array(900_000)]) })
      expect(await answer.text()).toBe('ok')
    }
  }
})

test('a control listener that throws ends the connection, not the program', async () => {
  for (const side of ['client', 'server'] as const) {
    const ends = connect(() => new Promise(() => {}))
    ends[side].onControl((body) => void (body as { type: string }).type.length)
    const pipe = side === 'client' ? ends.phonePipe : ends.computerPipe
    expect(() => pipe.deliver(encodeFrame({ type: 'control', id: 0, body: null }))).not.toThrow()
    expect(pipe.closed).toBe(true)
  }
})

/* ---------- flow control ---------- */

const MB = 1024 * 1024
const WINDOW = 256 * 1024
const bytesOf = (pipe: TestPipe, id?: number) =>
  pipe.sent.map(decodeFrame).reduce((sum, one) => sum + (one.type === 'data' && (!id || one.id === id) ? one.bytes.length : 0), 0)
const ackedBy = (pipe: TestPipe) => pipe.sent.map(decodeFrame).reduce((sum, one) => sum + (one.type === 'ack' ? one.bytes : 0), 0)
/** Waits until nothing more is sent. */
const settled = async (pipe: TestPipe) => {
  for (let before = -1; before !== pipe.sent.length; ) {
    before = pipe.sent.length
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
}
/** The last piece may not fit, so a full window can be a little short of 256 KB. */
const fullWindow = (bytes: number) => {
  expect(bytes).toBeGreaterThan(WINDOW - MAX_DATA)
  expect(bytes).toBeLessThanOrEqual(WINDOW)
}
const big = (size: number) => new Response(new Blob([new Uint8Array(size)]))

test('a 20 MB answer waits for its reader and still arrives whole', async () => {
  const { client, phonePipe, computerPipe } = connect(async () => big(20 * MB))
  const reader = (await client.send('/file')).body!.getReader()
  await settled(computerPipe)
  fullWindow(bytesOf(computerPipe))
  expect(ackedBy(phonePipe)).toBe(0)
  let read = 0
  let most = 0
  for (let piece = await reader.read(); !piece.done; piece = await reader.read()) {
    read += piece.value.length
    if (read % (2 * MB) === 0) most = Math.max(most, bytesOf(computerPipe) - ackedBy(phonePipe))
  }
  expect(read).toBe(20 * MB)
  expect(most).toBeGreaterThan(0)
  expect(most).toBeLessThanOrEqual(WINDOW)
  await settled(phonePipe)
  expect(ackedBy(phonePipe)).toBe(20 * MB)
})

test('a 20 MB upload waits for its handler and still arrives whole', async () => {
  let read!: () => void
  const start = new Promise<void>((resolve) => (read = resolve))
  const { client, phonePipe } = connect(async ({ body }) => {
    await start
    return Response.json((await new Response(body).arrayBuffer()).byteLength)
  })
  const answer = client.send('/files', { method: 'POST', body: new Blob([new Uint8Array(20 * MB)]) })
  await settled(phonePipe)
  fullWindow(bytesOf(phonePipe))
  read()
  expect(await (await answer).json()).toBe(20 * MB)
})

test('a small answer does not wait for the phone to confirm anything', async () => {
  const [, computerPipe] = pipes()
  serverTunnel(computerPipe, async () => big(60_000))
  computerPipe.deliver(start(1))
  await settled(computerPipe)
  expect(bytesOf(computerPipe)).toBe(60_000)
  expect(idsOf(computerPipe, 'end')).toEqual([1])
})

test('answers nobody reads leave room for the others, within 4 MB', async () => {
  const { client, phonePipe, computerPipe } = connect(async ({ path }) => (path === '/idle' ? big(5 * MB) : big(3 * MB)))
  const idle = await Promise.all(Array.from({ length: 31 }, () => client.send('/idle')))
  await settled(computerPipe)
  const held = bytesOf(computerPipe) - ackedBy(phonePipe)
  expect(held).toBeGreaterThan(2 * MB)
  expect(held).toBeLessThanOrEqual(4 * MB)
  expect((await (await client.send('/read')).arrayBuffer()).byteLength).toBe(3 * MB)
  for (const one of idle) await one.body!.cancel()
  // Nothing stays on the books after a stop, also what was on its way.
  const even = () => ackedBy(phonePipe) === bytesOf(computerPipe)
  await until(even)
  await settled(computerPipe)
  expect(even()).toBe(true)
  const next = await client.send('/idle')
  const last = idsOf(phonePipe, 'request').at(-1)!
  await settled(computerPipe)
  fullWindow(bytesOf(computerPipe, last))
  await next.body!.cancel()
})

test('room that opens is not given out twice, so a new answer still gets through', async () => {
  for (const count of [28, 31]) {
    const { client, phonePipe, computerPipe } = connect(async ({ path }) => big(path === '/idle' ? 5 * MB : 300_000))
    // What the computer has booked: everything sent and not confirmed when it is sent.
    let held = 0
    let most = 0
    const { send, deliver } = computerPipe
    computerPipe.send = (bytes) => {
      const one = decodeFrame(bytes)
      if (one.type === 'data') most = Math.max(most, (held += one.bytes.length))
      send(bytes)
    }
    computerPipe.deliver = (bytes) => {
      const one = decodeFrame(bytes)
      if (one.type === 'ack') held -= one.bytes
      deliver(bytes)
    }
    const idle = await Promise.all(Array.from({ length: count }, () => client.send('/idle')))
    await settled(computerPipe)
    await idle[0].body!.cancel()
    await settled(phonePipe)
    const answer = client.send('/read').then((response) => response.arrayBuffer())
    const got = await Promise.race([answer, new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000))])
    expect(got?.byteLength).toBe(300_000)
    expect(most).toBeLessThanOrEqual(4 * MB)
    client.close()
  }
})

test('answers that are over free their room although nobody read them', async () => {
  const { client } = connect(async () => big(200_000))
  for (let n = 0; n < 12; n++) expect((await client.send('/ignored')).status).toBe(200)
  await soon()
  expect((await (await client.send('/read')).arrayBuffer()).byteLength).toBe(200_000)
})

test('a broken answer frees its room', async () => {
  const { client, phonePipe, computerPipe } = connect(async () => {
    let sent = 0
    return new Response(new ReadableStream({ pull: (c) => (sent++ < 10 ? c.enqueue(new Uint8Array(20_000)) : c.error(new Error('no'))) }))
  })
  await client.send('/file')
  await until(() => idsOf(computerPipe, 'error').length === 1)
  await settled(phonePipe)
  expect(ackedBy(phonePipe)).toBe(200_000)
})

const ack = (id: number, bytes: number) => encodeFrame({ type: 'ack', id, bytes })
test('confirming more than was sent ends the connection', async () => {
  for (const bad of [ack(1, 60_001), ack(2, 1)]) {
    const [, computerPipe] = pipes()
    serverTunnel(computerPipe, async () => big(60_000))
    computerPipe.deliver(start(1))
    await settled(computerPipe)
    computerPipe.deliver(ack(1, 1))
    expect(computerPipe.closed).toBe(false)
    computerPipe.deliver(bad)
    // One byte was confirmed already, so confirming all 60,000 is too much as well.
    expect(computerPipe.closed).toBe(true)
  }
})

test('sending far past the window ends the connection, on both sides', async () => {
  const { computerPipe } = connect(() => new Promise(() => {}))
  computerPipe.deliver(start(1, true))
  let sent = 0
  while (!computerPipe.closed && sent < 5 * MB) computerPipe.deliver(data(1, MAX_DATA)), (sent += MAX_DATA)
  expect(sent).toBeGreaterThan(WINDOW)
  expect(sent).toBeLessThan(3 * WINDOW)

  const phone = connect(() => new Promise(() => {}))
  const answer = phone.client.send('/hang')
  phone.phonePipe.deliver(encodeFrame({ type: 'response', id: 1, status: 200, headers: {} }))
  const reading = caught((await answer).body!.getReader().closed)
  for (sent = 0; !phone.phonePipe.closed && sent < 5 * MB; sent += MAX_DATA) phone.phonePipe.deliver(data(1, MAX_DATA))
  expect(sent).toBeLessThan(3 * WINDOW)
  expect(await reading).toBeInstanceOf(TypeError)
})

test('sending far past the window of the whole connection ends it', () => {
  const { computerPipe } = connect(() => new Promise(() => {}))
  let sent = 0
  for (let id = 1; id <= 30 && !computerPipe.closed; id++) {
    computerPipe.deliver(start(id, true))
    for (let n = 0; n < 12 && !computerPipe.closed; n++) computerPipe.deliver(data(id, MAX_DATA)), (sent += MAX_DATA)
  }
  expect(sent).toBeGreaterThan(4 * MB)
  expect(sent).toBeLessThan(9 * MB)
})

test('data still on its way after a stop is confirmed, not refused', async () => {
  const { client, phonePipe, computerPipe } = connect(async () => big(3 * MB))
  const answer = await client.send('/file')
  await until(() => bytesOf(computerPipe) > 0)
  await answer.body!.cancel()
  await until(() => idsOf(phonePipe, 'abort').length === 1 && ackedBy(phonePipe) === bytesOf(computerPipe))
  expect(phonePipe.closed).toBe(false)
})

test('stopping an upload that waits for room ends the wait', async () => {
  const { client, phonePipe, computerPipe } = connect(() => new Promise(() => {}))
  const stop = new AbortController()
  const answer = caught(client.send('/files', { method: 'POST', body: new Blob([new Uint8Array(3 * MB)]), signal: stop.signal }))
  await settled(phonePipe)
  stop.abort()
  expect((await answer)?.name).toBe('AbortError')
  await settled(computerPipe)
  fullWindow(ackedBy(computerPipe))
  fullWindow(bytesOf(phonePipe))
})

/* ---------- signs of life ---------- */

test('a quiet connection stays open, and app messages never see the pings', async () => {
  const { client, server, phonePipe, computerPipe } = connect(async () => new Response('hi'), { pingMs: 10, deadMs: 60 }, { pingMs: 10, deadMs: 60 })
  const got: unknown[] = []
  client.onControl((body) => got.push(body))
  server.onControl((body) => got.push(body))
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(phonePipe.closed || computerPipe.closed).toBe(false)
  expect(idsOf(phonePipe, 'ping').length).toBeGreaterThan(3)
  expect(idsOf(phonePipe, 'pong').length).toBeGreaterThan(3)
  expect(got).toEqual([])
  client.close()
  const count = phonePipe.sent.length + computerPipe.sent.length
  await soon()
  expect(phonePipe.sent.length + computerPipe.sent.length).toBe(count)
})

test('each side answers a ping by itself', () => {
  const { phonePipe, computerPipe } = connect(async () => new Response())
  for (const pipe of [phonePipe, computerPipe]) {
    pipe.deliver(encodeFrame({ type: 'ping', id: 0 }))
    expect(idsOf(pipe, 'pong')).toEqual([0])
  }
})

test('a connection that says nothing at all is closed, on both sides', async () => {
  const seen: AbortSignal[] = []
  const [phonePipe] = pipes()
  const answer = caught(clientTunnel(phonePipe, { pingMs: 10, deadMs: 50 }).send('/me'))
  const [, computerPipe] = pipes()
  serverTunnel(computerPipe, ({ signal }) => (seen.push(signal), new Promise(() => {})), { pingMs: 10, deadMs: 50 })
  computerPipe.deliver(start(1))
  expect(phonePipe.closed || computerPipe.closed).toBe(false)
  expect(await answer).toBeInstanceOf(TypeError)
  await until(() => phonePipe.closed && computerPipe.closed)
  expect(seen[0].aborted).toBe(true)
})

test('the timers do not keep a program running', async () => {
  const code = `
    const { clientTunnel, serverTunnel } = await import(${JSON.stringify(new URL('../src/shared/remote/tunnel.ts', import.meta.url).href)})
    const pipe = { send() {}, onMessage() {}, onClose() {}, close() {} }
    clientTunnel(pipe); serverTunnel(pipe, async () => new Response())`
  const program = Bun.spawn([process.execPath, '-e', code])
  const late = setTimeout(() => program.kill(), 3_000)
  expect(await program.exited).toBe(0)
  clearTimeout(late)
})

test('a peer that makes this side answer but never takes the answers is cut off', () => {
  const [, computerPipe] = pipes()
  let buffered = 0
  computerPipe.buffered = () => buffered
  computerPipe.send = (bytes) => void (buffered += bytes.length * 1_000)
  serverTunnel(computerPipe, async () => new Response())
  for (let n = 0; n < 10_000 && !computerPipe.closed; n++) computerPipe.deliver(encodeFrame({ type: 'ping', id: 0 }))
  expect(computerPipe.closed).toBe(true)
})
