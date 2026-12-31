import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { connect as connectTcp } from 'node:net'
import path from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

// @ts-expect-error plain ESM module shared with the desktop app
import { LIMITS, hashOf } from '../relay/core.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createRelayServer } from '../relay/node.mjs'

const root = path.join(import.meta.dir, '..')
const secret = () => randomBytes(32).toString('base64url')
/** Real time to sign in is 5 seconds; the core's tests hold it to that. */
const SIGN_IN_TIME = 700
const named = secret()

type Host = { port: number; name?: string; stop(): Promise<unknown>; sleep?(): Promise<void> }

/** The way Sir Code runs it: real Node, not the test runner's own `ws`. */
async function onNode(options = {}): Promise<Host> {
  const script = `import { createRelayServer } from './relay/node.mjs'
    process.stdin.resume().on('end', () => process.exit())
    console.log((await createRelayServer(${JSON.stringify(options)})).port)`
  // Its input ends with the test runner, so a broken run leaves no relay behind.
  const child = spawn('node', ['--input-type=module', '-e', script], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] })
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout.once('data', (text) => resolve(Number(text)))
    child.once('exit', () => reject(new Error('the relay did not start')))
  })
  return { port, stop: async () => child.kill() }
}

async function here(): Promise<Host> {
  const server = await createRelayServer({ port: 0, host: '127.0.0.1', signInTime: SIGN_IN_TIME })
  return { port: server.port, stop: () => server.close() }
}

async function onWorker(): Promise<Host> {
  const built = await Bun.build({ entrypoints: [path.join(import.meta.dir, 'relayWorkerFixture.ts')], external: ['cloudflare:workers', 'node:*'] })
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: 'relay',
    modules: true,
    script: await built.outputs[0].text(),
    compatibilityDate: '2026-09-29',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { RELAY: { className: 'Relay', useSQLite: true }, NAMED: { className: 'Named', useSQLite: true }, UNNAMED: { className: 'Unnamed', useSQLite: true } },
    bindings: { ONLY: `${hashOf(named)} ` },
    port: 0,
  }))
  return { port: Number((await mf.ready).port), stop: () => mf.dispose(), sleep: () => mf.unsafeEvictDurableObject('relay', 'Relay', { name: 'relay', webSockets: 'hibernate' }) }
}

/** One side of a connection; `next` waits for its next message, `null` once it is closed. */
async function dial({ port, name = '127.0.0.1' }: Host, hello?: unknown, answerMark: (text: string) => string | null = (text) => text) {
  const ws = new WebSocket(`ws://${name}:${port}/v1/connect`)
  ws.binaryType = 'arraybuffer'
  const got: unknown[] = []
  const waiting: ((value: unknown) => void)[] = []
  const put = (value: unknown) => (waiting.length ? waiting.shift()!(value) : got.push(value))
  let closed: { code: number; reason: string } | null = null
  ws.onmessage = ({ data }) => {
    if (data === 'pong') return put(data)
    const value = typeof data === 'string' ? JSON.parse(data) : data.byteLength > 1_000 ? { bytes: data.byteLength } : [...new Uint8Array(data)]
    if (value.mark) {
      const answer = answerMark(data as string)
      return void (answer && ws.send(answer))
    }
    put(value)
  }
  ws.onclose = ({ code, reason }) => {
    closed = { code, reason }
    put(null)
  }
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('no connection'))
  })
  const say = (data: unknown) => ws.send(data instanceof Uint8Array || typeof data === 'string' ? data : JSON.stringify(data))
  if (hello) say(hello)
  return {
    say,
    next: () => (got.length ? Promise.resolve(got.shift()) : new Promise<unknown>((resolve) => waiting.push(resolve))),
    closed: () => closed,
    close: () => ws.close(),
  }
}

const hosts = {} as Record<'Node' | 'the test runner' | 'a Worker', Host>
beforeAll(async () => {
  const [node, runner, worker] = await Promise.all([onNode({ signInTime: SIGN_IN_TIME }), here(), onWorker()])
  Object.assign(hosts, { Node: node, 'the test runner': runner, 'a Worker': worker })
}, 30_000)
afterAll(() => Promise.all(Object.values(hosts).map((host) => host.stop())))

describe.each(['Node', 'the test runner', 'a Worker'] as const)('the relay on %s', (name) => {
  let host: Host
  beforeAll(() => void (host = hosts[name]))

  test('the whole way: sign in, pair, talk, wait, come back, be removed', async () => {
    const own = secret()
    const [token, ticket] = [secret(), secret()]
    const id = hashOf(own)
    const refused = { ok: false, reason: 'refused' }

    const thief = await dial(host, { role: 'computer', id, secret: secret() })
    expect(await thief.next()).toEqual(refused)
    expect(await thief.next()).toBeNull()
    expect(thief.closed()).toEqual({ code: 4001, reason: 'refused' })

    const desk = await dial(host, { role: 'computer', id, secret: own })
    expect(await desk.next()).toEqual({ ok: true, online: true })
    desk.say({ allow: [hashOf(token)] })
    desk.say({ ticket: { hash: hashOf(ticket), expires: Date.now() + 60_000 } })
    desk.say('ping')
    expect(await desk.next()).toBe('pong')

    const guest = await dial(host, { role: 'phone', id, ticket })
    expect(await guest.next()).toEqual({ ok: true, online: true })
    expect(await desk.next()).toEqual({ open: 1, via: 'ticket' })
    expect(await (await dial(host, { role: 'phone', id, ticket })).next()).toEqual(refused)
    desk.say({ close: 1 })
    expect(await guest.next()).toBeNull()
    expect(await desk.next()).toEqual({ closed: 1 })

    const phone = await dial(host, { role: 'phone', id, token })
    expect(await phone.next()).toEqual({ ok: true, online: true })
    expect(await desk.next()).toEqual({ open: 2, via: 'token', token: hashOf(token) })
    phone.say(new Uint8Array([1, 2, 255]))
    expect(await desk.next()).toEqual([0, 0, 0, 2, 1, 2, 255])
    desk.say(new Uint8Array([0, 0, 0, 2, 9, 8]))
    expect(await phone.next()).toEqual([9, 8])

    desk.close()
    expect(await phone.next()).toEqual({ online: false })
    const back = await dial(host, { role: 'computer', id, secret: own })
    expect(await phone.next()).toEqual({ online: true })
    expect(await back.next()).toEqual({ ok: true, online: true })
    expect(await back.next()).toEqual({ open: 2, via: 'token', token: hashOf(token) })

    back.say({ allow: [] })
    expect(await phone.next()).toBeNull()
    expect(phone.closed()).toEqual({ code: 4004, reason: 'removed' })
    expect(await (await dial(host, { role: 'phone', id, token })).next()).toEqual(refused)
    back.close()
  })

  test('12 MB pass when the phone keeps up', async () => {
    const [own, token] = [secret(), secret()]
    const desk = await dial(host, { role: 'computer', id: hashOf(own), secret: own })
    await desk.next()
    desk.say({ allow: [hashOf(token)] })
    const phone = await dial(host, { role: 'phone', id: hashOf(own), token })
    await phone.next()
    await desk.next()
    const chunk = new Uint8Array(512 * 1024 + 4).fill(7)
    chunk.set([0, 0, 0, 1])
    for (let n = 0; n < 24; n++) {
      desk.say(chunk)
      expect(await phone.next()).toEqual({ bytes: 512 * 1024 })
    }
    phone.say(new Uint8Array(1024 * 1024 + 1))
    expect(await phone.next()).toBeNull()
    expect(await desk.next()).toEqual({ closed: 1 })
    desk.close()
  }, 20_000)

  test('only one path answers', async () => {
    const at = `http://127.0.0.1:${host.port}`
    expect((await fetch(`${at}/`)).status).toBe(404)
    expect((await fetch(`${at}/v1/connect`)).status).toBe(426)
    expect((await fetch(`${at}/v1/connect?token=x`, { method: 'POST' })).status).toBe(404)
    await expect(new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${host.port}/other`)
      ws.onopen = resolve
      ws.onerror = () => reject(new Error('refused'))
    })).rejects.toThrow('refused')
  })
})

test('a connection that does not sign in in time is closed, on every host', async () => {
  expect(LIMITS.signInTime).toBe(5_000)
  await Promise.all(Object.values(hosts).map(async (host) => {
    const started = Date.now()
    const silent = await dial(host, 'ping')
    expect(await silent.next()).toBe('pong')
    expect(await silent.next()).toBeNull()
    expect(silent.closed()).toEqual({ code: 4002, reason: 'no sign-in' })
    expect(Date.now() - started).toBeGreaterThan(SIGN_IN_TIME - 100)
  }))
}, 10_000)

/** A phone that signs in over a bare socket and then stops reading. */
async function frozenPhone(port: number, hello: unknown) {
  const socket = connectTcp(port, '127.0.0.1')
  socket.on('error', () => {})
  socket.write(`GET /v1/connect HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`)
  await new Promise((resolve) => socket.once('data', resolve))
  const text = Buffer.from(JSON.stringify(hello))
  // A masked text frame; a mask of zeros leaves the bytes as they are.
  socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | 126, text.length >> 8, text.length & 255, 0, 0, 0, 0]), text]))
  await new Promise((resolve) => socket.once('data', resolve))
  socket.pause()
  return socket
}

test('Node: a phone that stops reading is cut, the computer stays', async () => {
  const host = hosts.Node
  const [own, token] = [secret(), secret()]
  const desk = await dial(host, { role: 'computer', id: hashOf(own), secret: own })
  await desk.next()
  desk.say({ allow: [hashOf(token)] })
  const phone = await frozenPhone(host.port, { role: 'phone', id: hashOf(own), token })
  await desk.next()
  const chunk = new Uint8Array(1024 * 1024)
  chunk.set([0, 0, 0, 1])
  for (let n = 0; n < 40; n++) desk.say(chunk)
  expect(await desk.next()).toEqual({ closed: 1 })
  desk.say('ping')
  expect(await desk.next()).toBe('pong')
  phone.destroy()
}, 15_000)

test('Node: a computer that stops answering counts as gone', async () => {
  const host = await onNode({ heartbeat: 500 })
  const [own, token] = [secret(), secret()]
  const before = await dial(host, { role: 'computer', id: hashOf(own), secret: own })
  await before.next()
  before.say({ allow: [hashOf(token)] })
  before.say('ping')
  await before.next()
  const desk = await frozenPhone(host.port, { role: 'computer', id: hashOf(own), secret: own })
  const phone = await dial(host, { role: 'phone', id: hashOf(own), token })
  expect(await phone.next()).toEqual({ ok: true, online: true })
  expect(await phone.next()).toEqual({ online: false })
  desk.destroy()
  await host.stop()
}, 60_000)

test('Node: a stranger cannot send much before signing in', async () => {
  const host = hosts.Node
  const socket = connectTcp(host.port, '127.0.0.1')
  const ended = new Promise((resolve) => socket.once('close', resolve))
  socket.on('error', () => {})
  socket.write(`GET /v1/connect HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`)
  await new Promise((resolve) => socket.once('data', resolve))
  const started = Date.now()
  // The head of a message of 1,000,000 bytes, and the first few thousand of them.
  socket.write(Buffer.concat([Buffer.from([0x82, 0xff, 0, 0, 0, 0, 0, 0x0f, 0x42, 0x40, 0, 0, 0, 0]), Buffer.alloc(4_000)]))
  await ended
  expect(Date.now() - started).toBeLessThan(2_000)
})

test.each([
  ['never says it has the bytes', () => null],
  ['makes up a mark', () => '{"mark":999999999999999}'],
  ['adds to the mark it got', (text: string) => JSON.stringify({ mark: JSON.parse(text).mark + 1024 * 1024 })],
])('a Worker: a phone that %s is cut at 8 MB', async (_what, answer) => {
  const host = hosts['a Worker']
  const [own, token] = [secret(), secret()]
  const desk = await dial(host, { role: 'computer', id: hashOf(own), secret: own })
  await desk.next()
  desk.say({ allow: [hashOf(token)] })
  const phone = await dial(host, { role: 'phone', id: hashOf(own), token }, answer)
  await phone.next()
  await desk.next()
  const chunk = new Uint8Array(1024 * 1024)
  chunk.set([0, 0, 0, 1])
  let sent = 0
  let answered: unknown
  // One at a time: the phone's word on each mark arrives before the next MB.
  do {
    desk.say(chunk)
    desk.say(new Uint8Array([0, 0, 0, 1, 1]))
    sent++
    void phone.next().then(() => phone.next()).then((value) => value && phone.say(new Uint8Array([2])))
    answered = await desk.next()
  } while (Array.isArray(answered) && sent < 12)
  expect(answered).toEqual({ closed: 1 })
  expect(sent).toBeLessThan(10)
  while (!phone.closed()) await Bun.sleep(10)
  expect(phone.closed()).toEqual({ code: 4005, reason: 'too slow' })
}, 30_000)

test('a Worker: everything goes on after the object slept', async () => {
  const host = hosts['a Worker']
  const [own, a, b] = [secret(), secret(), secret()]
  const id = hashOf(own)
  const born = async () => (await fetch(`http://127.0.0.1:${host.port}/born`)).text()
  const desk = await dial(host, { role: 'computer', id, secret: own })
  await desk.next()
  desk.say({ allow: [hashOf(a), hashOf(b)] })
  const phone = await dial(host, { role: 'phone', id, token: a })
  await phone.next()
  await desk.next()
  const before = await born()
  await host.sleep!()
  phone.say(new Uint8Array([5]))
  expect(await desk.next()).toEqual([0, 0, 0, 1, 5])
  expect(await born()).not.toBe(before)
  desk.say(new Uint8Array([0, 0, 0, 1, 6]))
  expect(await phone.next()).toEqual([6])
  const second = await dial(host, { role: 'phone', id, token: b })
  expect(await second.next()).toEqual({ ok: true, online: true })
  expect(await desk.next()).toEqual({ open: 2, via: 'token', token: hashOf(b) })
  desk.say({ allow: [hashOf(b)] })
  expect(await phone.next()).toBeNull()
}, 40_000)

test('a Worker: serves only the computers it names', async () => {
  const other = secret()
  const host = { ...hosts['a Worker'], name: 'localhost' }
  expect(await (await dial(host, { role: 'computer', id: hashOf(named), secret: named })).next()).toEqual({ ok: true, online: true })
  expect(await (await dial(host, { role: 'computer', id: hashOf(other), secret: other })).next()).toEqual({ ok: false, reason: 'refused' })
}, 30_000)

/** This computer's own address on its network, so a connection does not come from loopback. */
const outside = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address

/** A bare connection that never closes its own side; `ended` once the relay lets go of it. */
async function hold(port: number, address: string, text = '') {
  const socket = connectTcp({ port, host: address, allowHalfOpen: true })
  const state = { ended: false, socket }
  for (const event of ['end', 'close', 'error']) socket.on(event, () => void (state.ended = true))
  await new Promise<void>((resolve) => socket.once('connect', resolve).once('error', () => resolve()))
  if (text) socket.write(text)
  return state
}
const within = async (ms: number, ready: () => boolean | Promise<boolean>) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) if (await ready()) return true
  return false
}
const reaches = (port: number, address: string) =>
  fetch(`http://${address}:${port}/`, { signal: AbortSignal.timeout(500) }).then((answer) => answer.status === 404, () => false)

test('Node: refused upgrades are let go of, and closing waits for nobody', async () => {
  const script = `import { createRelayServer } from './relay/node.mjs'
    import { connect } from 'node:net'
    const relay = await createRelayServer({})
    const count = () => process.getActiveResourcesInfo().filter((name) => name === 'TCPSocketWrap').length
    const open = (text) => new Promise((resolve) => {
      const socket = connect({ port: relay.port, host: '127.0.0.1', allowHalfOpen: true }, () => { socket.write(text); resolve(socket) })
      socket.on('error', () => {}).resume()
    })
    const upgrade = (path) => 'GET ' + path + ' HTTP/1.1\\r\\nHost: x\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n\\r\\n'
    for (let n = 0; n < 20; n++) await open(upgrade('/x'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    console.log('left', count() - 20)
    await open('GET ')
    const started = Date.now()
    await relay.close()
    console.log('closed', Date.now() - started < 500)
    process.exit()`
  const child = spawn('node', ['--input-type=module', '-e', script], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], timeout: 4_000 })
  let printed = ''
  child.stdout.on('data', (text) => void (printed += text))
  await new Promise((resolve) => child.once('exit', resolve))
  expect(printed).toBe('left 0\nclosed true\n')
})

test.skipIf(!outside)('Node: one address cannot take the relay from the others', async () => {
  // Longer than elsewhere, so that the first silent ones still hold their places while all are counted.
  const host = await onNode({ host: '0.0.0.0', signInTime: 2_000 })
  const held = await Promise.all(Array.from({ length: 40 }, () => hold(host.port, outside!)))
  expect(await within(1_500, () => held.filter((one) => one.ended).length === 24)).toBe(true)
  expect(await reaches(host.port, outside!)).toBe(false)
  // Sir Code's own computer connects over loopback, however many there are.
  const own = await Promise.all(Array.from({ length: 40 }, () => hold(host.port, '127.0.0.1')))
  expect(own.some((one) => one.ended)).toBe(false)
  expect(await reaches(host.port, '127.0.0.1')).toBe(true)
  // Silent ones do not keep their places.
  // Waited for, not timed: a busy machine ends them later than its patience says.
  expect(await within(12_000, () => reaches(host.port, outside!))).toBe(true)
  for (const { socket } of [...held, ...own]) socket.destroy()
  await host.stop()
}, 30_000)

test('a Worker without a list serves nobody', async () => {
  const own = secret()
  const host = { ...hosts['a Worker'], name: 'nobody.localhost' }
  expect(await (await dial(host, { role: 'computer', id: hashOf(own), secret: own })).next()).toEqual({ ok: false, reason: 'refused' })
})
