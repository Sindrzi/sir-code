import { afterEach, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'

import { toBase64url } from '../src/app/remote/bytes'
import { connectRemote, MAX_UPLOAD, type RemoteConnection } from '../src/app/remote/connection'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { platform, setPlatform } from '../src/app/lib/platform'
import { attach } from '../src/app/remote/session'
import { pair, parsePairingLink } from '../src/app/remote/pairing'
import { CHATS_KEPT, keepCopies, loadCopies, readComputer, writeComputer, type Copy, type Saved, type Shelf } from '../src/app/remote/store'
import { fakeComputer, until } from './phoneFixture'

const open: { close?(): void; stop?(): void }[] = []
afterEach(() => open.splice(0).forEach((item) => (item.close?.(), item.stop?.())))
const computer = (...args: Parameters<typeof fakeComputer>) => {
  const fake = fakeComputer(...args)
  open.push(fake)
  return fake
}
const FAST = { backoff: [20, 40], tick: 10, wait: 400, away: 200 }
const connect = (saved: Saved, times: object = {}, link?: Parameters<typeof connectRemote>[1]) => {
  const connection = connectRemote(saved, { ...link, times: { ...FAST, ...times } })
  open.push(connection)
  return connection
}
const reaches = (connection: RemoteConnection, state: string) => until(() => connection.state === state)

const code = (change: object = {}) => {
  const some = toBase64url(new Uint8Array(32).fill(7))
  return `sircode://pair#${toBase64url(new TextEncoder().encode(JSON.stringify({ v: 1, relay: 'ws://10.0.0.2:4320', id: some, key: some, secret: some, name: 'Desk', ...change })))}`
}

test('a pairing link is read, and a wrong one is refused with the reason', () => {
  expect(parsePairingLink(`  ${code()}\n`)).toMatchObject({ relay: 'ws://10.0.0.2:4320', name: 'Desk', secret: new Uint8Array(32).fill(7) })
  expect(() => parsePairingLink('https://example.com')).toThrow('not a Sir Code pairing link')
  expect(() => parsePairingLink(code().slice(0, -9))).toThrow('damaged')
  expect(() => parsePairingLink('sircode://pair#')).toThrow('damaged')
  expect(() => parsePairingLink(code({ v: 2 }))).toThrow('another version')
  for (const gap of [{ relay: undefined }, { id: undefined }, { key: 'short' }, { secret: undefined }, { name: ' ' }]) expect(() => parsePairingLink(code(gap))).toThrow('missing')
  for (const relay of ['http://10.0.0.2', 'javascript:alert(1)', 'nowhere', 'ws://me:secret@10.0.0.2', 'ws://10.0.0.2/?to=x']) expect(() => parsePairingLink(code({ relay }))).toThrow('address')
})

test('pairing shows the same digits on both sides and carries on over the same connection', async () => {
  const fake = computer(({ path }) => Response.json({ path }))
  let digits = ''
  const pairing = pair(parsePairingLink(fake.link), { name: 'Pixel 9', onDigits: (shown) => void (digits = shown) })
  await until(() => fake.asked)
  await until(() => digits)
  expect(digits).toMatch(/^\d{3} \d{3}$/)
  expect(fake.asked).toMatchObject({ name: 'Pixel 9', digits })
  fake.asked!.allow()
  const { saved, link } = await pairing
  const connection = connect(saved, {}, { link })
  expect(await (await connection.transport.send('/me')).json()).toEqual({ path: '/me' })
  expect(fake.connections).toBe(1)
  // What was saved is enough for the next connection.
  fake.drop()
  await until(() => fake.connections === 2)
  await reaches(connection, 'online')
  expect([connection.computer, connection.allowShell]).toEqual(['Desk', true])
})

test('a refused phone, a used code and a wrong secret end pairing in words', async () => {
  const fake = computer()
  const run = (link: string) => pair(parsePairingLink(link), { name: 'Pixel 9', onDigits: () => {} }).then(() => 'paired', (error: Error) => error.message)
  const denied = run(fake.link)
  await until(() => fake.asked)
  fake.asked!.deny()
  expect(await denied).toContain('refused this phone')
  fake.refuse = 'refused'
  expect(await run(fake.link)).toContain('already used')
  fake.stop()
  expect(await run(fake.link)).toContain('Could not reach')
})

test('requests made while connecting wait for the connection', async () => {
  const fake = computer(() => Response.json({ ok: 1 }))
  const connection = connect(fake.saved())
  expect(connection.state).toBe('connecting')
  expect((await connection.transport.send('/me')).status).toBe(200)
})

test('requests made while connecting fail like a lost network after the wait', async () => {
  const connection = connect({ ...fakeSaved(), relay: 'ws://127.0.0.1:9' }, { away: 100 })
  const began = Date.now()
  const error = await connection.transport.send('/me').catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(TypeError)
  expect(Date.now() - began).toBeGreaterThan(350)
  // By now it is plain that the computer is not there: no more waiting.
  expect(connection.state).toBe('computer-away')
  const again = Date.now()
  await connection.transport.send('/me').catch(() => {})
  expect(Date.now() - again).toBeLessThan(100)
})
const fakeSaved = () => {
  const fake = computer()
  return fake.saved()
}

test('it reconnects, waiting longer after each failure', async () => {
  const fake = computer()
  const connection = connect(fake.saved(), { backoff: [60, 120, 240] })
  await reaches(connection, 'online')
  const seen: string[] = []
  connection.subscribe(() => seen.push(connection.state))
  fake.drop()
  await until(() => seen.length === 2)
  expect(seen).toEqual(['connecting', 'online'])
  // Now nobody lets it in: count the tries.
  fake.refuse = 'offline'
  fake.connections = 0
  fake.drop()
  await Bun.sleep(700)
  expect(fake.connections).toBeGreaterThanOrEqual(2)
  expect(fake.connections).toBeLessThanOrEqual(5)
  fake.refuse = null
  connection.wake()
  await reaches(connection, 'online')
})

test('it says when the computer leaves, and comes back by itself', async () => {
  const fake = computer(() => new Response(new ReadableStream()))
  const connection = connect(fake.saved())
  await reaches(connection, 'online')
  const reading = (await connection.transport.send('/chat')).text().catch((error: unknown) => error)
  fake.setHere(false)
  await reaches(connection, 'computer-away')
  expect(await reading).toBeInstanceOf(TypeError)
  await expect(connection.transport.send('/me')).rejects.toThrow('Your computer is off')
  const back = connection.transport.ready!()
  fake.setHere(true)
  expect(await back).toBe(true)
  expect(connection.state).toBe('online')
  expect(fake.connections).toBe(1)
})

test('a computer that fell asleep is noticed although the relay still believes in it', async () => {
  const fake = computer()
  const connection = connect(fake.saved(), { answer: 60, meet: 80 })
  await reaches(connection, 'online')
  connection.wake()
  await Bun.sleep(150)
  expect(connection.state).toBe('online')
  fake.asleep = true
  // Back on screen, the app looks whether the computer is still there.
  connection.wake()
  await reaches(connection, 'computer-away')
  await Bun.sleep(250)
  expect(connection.state).toBe('computer-away')
  fake.asleep = false
  await reaches(connection, 'online')
})

test('the relay gets its pings and its marks back', async () => {
  const fake = computer()
  const connection = connect(fake.saved(), { ping: 30 })
  await reaches(connection, 'online')
  fake.fromRelay({ mark: 7 })
  await until(() => fake.toRelay.includes('{"mark":7}') && fake.toRelay.filter((text) => text === 'ping').length > 1)
  expect(connection.state).toBe('online')
})

test('a removed phone stops for good', async () => {
  const fake = computer()
  const connection = connect(fake.saved())
  await reaches(connection, 'online')
  fake.control({ removed: true })
  await reaches(connection, 'removed')
  await expect(connection.transport.send('/me')).rejects.toThrow('removed')
  expect(await connection.transport.ready!()).toBe(false)
  await Bun.sleep(100)
  expect(fake.connections).toBe(1)
})

test('three refusals in a row mean that the phone is not accepted, until it is again', async () => {
  const fake = computer()
  fake.refuse = 'refused'
  const connection = connect(fake.saved(), { refusedRetry: 30, refusedFor: 50 })
  const seen: string[] = []
  connection.subscribe(() => seen.push(connection.state))
  await reaches(connection, 'refused')
  // Nobody was told meanwhile that the computer is off.
  expect(seen).toEqual(['refused'])
  await expect(connection.transport.send('/me')).rejects.toThrow('does not accept this phone')
  // Out of reach is no pardon.
  fake.refuse = 'offline'
  await Bun.sleep(100)
  expect(connection.state).toBe('refused')
  fake.refuse = null
  await reaches(connection, 'online')
  // One refusal, as after a restart of the relay, changes nothing.
  fake.refuse = 'refused'
  fake.drop()
  await until(() => connection.state === 'connecting')
  fake.refuse = null
  await reaches(connection, 'online')
  expect(seen).toEqual(['refused', 'online', 'connecting', 'online'])
})

test('after a refusal and then no network it says that the computer is away', async () => {
  const fake = computer()
  fake.refuse = 'refused'
  const connection = connect(fake.saved(), { refusedRetry: 30, away: 60 })
  await until(() => fake.connections === 1)
  fake.stop()
  await reaches(connection, 'computer-away')
})

test('a refusal is remembered with the computer and forgotten when it accepts again', async () => {
  const kept = new Map<string, string>()
  const before = platform()
  setPlatform({ ...before, keys: { get: async (name) => kept.get(name) ?? null, set: async (name, value) => void kept.set(name, value), remove: async (name) => void kept.delete(name) } })
  try {
    const fake = computer()
    await writeComputer(fake.saved())
    fake.refuse = 'refused'
    const saved = (await readComputer())!
    const first = connect(saved, { refusedRetry: 30, refusedFor: 50 })
    attach(offline(), first, saved, mapShelf().shelf)
    await reaches(first, 'refused')
    await Bun.sleep(5)
    first.close()
    // The next start, before a word from anybody.
    const again = (await readComputer())!
    expect(again.refused).toBe(true)
    const second = connect(again, { refusedRetry: 30, refusedFor: 50 })
    expect(second.state).toBe('refused')
    attach(offline(), second, again, mapShelf().shelf)
    fake.refuse = null
    await reaches(second, 'online')
    await Bun.sleep(5)
    expect((await readComputer())!.refused).toBeUndefined()
  } finally {
    setPlatform(before)
    setTransport(localTransport())
  }
})

test('chats deleted on the computer leave the phone too', async () => {
  const { items, shelf } = mapShelf()
  const client = offline()
  const stop = keepCopies(client, shelf, 0)
  client.setQueryData(['conversation', 'a'], { at: 1 })
  client.setQueryData(['conversation', 'b'], { at: 1 })
  await until(() => items.size === 2)
  client.setQueryData(['conversations'], { items: [{ id: 'a' }] })
  await until(() => !items.has('chat b'))
  expect(items.has('chat a')).toBe(true)
  await stop()
})

test('a file the computer would refuse is not sent at all', async () => {
  const fake = computer()
  const connection = connect(fake.saved())
  await reaches(connection, 'online')
  const answer = await connection.transport.send('/voice/transcribe', { method: 'POST', body: new Blob([new Uint8Array(MAX_UPLOAD + 1)]) })
  expect(answer.status).toBe(413)
  expect(((await answer.json()) as { message: string }).message).toContain('25 MB')
  expect(fake.paths).not.toContain('/voice/transcribe')
})

// --- The copies ---

const mapShelf = () => {
  const items = new Map<string, Copy>()
  const shelf: Shelf = {
    all: async () => [...items],
    put: async (name, copy) => void items.set(name, structuredClone(copy)),
    remove: async (name) => void items.delete(name),
    clear: async () => items.clear(),
  }
  return { items, shelf }
}
const offline = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

test('the last opened chats and the list are kept, and shown again as old answers', async () => {
  const { items, shelf } = mapShelf()
  const client = offline()
  const stop = keepCopies(client, shelf, 0)
  client.setQueryData(['conversations'], { items: ['list'] })
  client.setQueryData(['voice'], { not: 'kept' })
  for (let at = 0; at < CHATS_KEPT + 5; at++) {
    client.setQueryData(['conversation', `c${at}`], { at })
    await Bun.sleep(3)
  }
  await until(() => items.size === CHATS_KEPT + 1)
  await stop()
  expect(items.has('chat c0')).toBe(false)
  const next = offline()
  await loadCopies(next, shelf)
  expect(next.getQueryData<unknown>(['conversations'])).toEqual({ items: ['list'] })
  expect(next.getQueryData<unknown>(['conversation', 'c24'])).toEqual({ at: 24 })
  expect(next.getQueryState(['conversation', 'c24'])!.dataUpdatedAt).toBeLessThan(10)
  expect(next.getQueryData(['conversation', 'c1'])).toBeUndefined()
})
