import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { newKeyPair } from '../src/shared/remote/noise.ts'
import { encodeFrame } from '../src/shared/remote/frames.ts'
// @ts-expect-error plain ESM module of the desktop app
import { networkAddresses } from '../electron/remote/addresses.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { changedOptions, createStore, relayAddress, DEFAULT_OPTIONS } from '../electron/remote/devices.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createGateway } from '../electron/remote/gateway.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { localRequest } from '../electron/remote/request.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createRelayServer } from '../relay/node.mjs'
import { phone, readCode, recorder, until } from './remoteFixture.ts'

const KEY = 'a'.repeat(64)
const MB = 1024 * 1024
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }
type Handler = (seen: Seen, response: http.ServerResponse) => void

/** Stands in for the app's own server. */
async function app(handler: Handler = ({ url, body }, response) => void response.setHeader('content-type', 'application/json').end(JSON.stringify({ url, body: body.toString() }))) {
  const seen: Seen[] = []
  const server = http.createServer(async (request, response) => {
    const parts: Buffer[] = []
    for await (const part of request) parts.push(part as Buffer)
    const entry = { method: request.method!, url: request.url!, headers: request.headers, body: Buffer.concat(parts) }
    seen.push(entry)
    handler(entry, response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { seen, origin, request: localRequest({ origin, key: KEY }) }
}

const flip = (bytes: Uint8Array) => Buffer.from(bytes.map((byte) => byte ^ 0x55))
async function folder() {
  const at = await mkdtemp(path.join(os.tmpdir(), 'sircode-phone-'))
  cleanups.push(() => rm(at, { recursive: true, force: true }))
  return at
}
const storeIn = (at: string) => createStore({ folder: at, seal: async (text: string) => flip(Buffer.from(text)), open: async (sealed: Uint8Array) => flip(sealed).toString() })

type Options = { handler?: Handler; at?: string; now?: () => number; options?: object }
async function computer({ handler, at, now, options }: Options = {}) {
  const server = await app(handler)
  const store = storeIn(at ?? (await folder()))
  const { enabled } = await store.load()
  const relays: { port: number; close(): Promise<void> }[] = []
  const gateway = createGateway({
    store,
    request: server.request,
    name: 'Desk',
    now,
    addresses: () => [{ address: '127.0.0.1', name: 'Loopback' }],
    openRelay: async (own: object) => {
      const relay = await createRelayServer({ port: 0, host: '127.0.0.1', ...own })
      relays.push(relay)
      return relay
    },
  })
  cleanups.push(() => gateway.close())
  if (!enabled) await gateway.enable(options)
  await until(() => gateway.status().state === 'online')
  return { ...server, gateway, store, relays }
}
type Gateway = Awaited<ReturnType<typeof computer>>['gateway']

const codeOf = async (gateway: Gateway) => readCode((await gateway.startPairing()).pairing.text)

/** A phone that is paired and ready. */
async function paired(gateway: Gateway, more = {}) {
  const code = await codeOf(gateway)
  const device = await phone(code, more)
  await device.control('wait')
  await gateway.confirm(true)
  const { token } = (await device.control('paired')) as { token: string }
  await device.control('ready')
  return { code, device, token }
}

describe('pairing', () => {
  test('both sides show the same digits, and nothing is answered before Allow', async () => {
    const { gateway, seen, store } = await computer()
    const code = await codeOf(gateway)
    expect(code).toMatchObject({ v: 1, name: 'Desk' })
    // An own relay on Cloudflare has to be told this id.
    expect(gateway.status().computerId).toBe(code.id)
    expect(code.relay).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/)
    for (const value of [code.id, code.key, code.secret]) expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const device = await phone(code)
    await device.control('wait')
    const { pairing } = gateway.status()
    expect(pairing.phone).toEqual({ name: 'Pixel 9', digits: device.digits })
    // The code is spent, so it is no longer shown.
    expect(pairing.text).toBeNull()
    expect((await store.load()).devices).toEqual([])
    expect(device.controls).toEqual([{ wait: true }])

    await gateway.confirm(true)
    await device.control('ready')
    expect(device.controls).toEqual([
      { wait: true },
      { paired: true, token: expect.any(String), computer: 'Desk' },
      { ready: true, computer: 'Desk', options: { allowShell: false, neverAuto: false } },
    ])
    expect(gateway.status()).toMatchObject({ pairing: null, ended: 'done', devices: [{ name: 'Pixel 9', online: true }] })
    expect(await (await device.send('/me')).json()).toEqual({ url: '/api/me', body: '' })
    expect(seen).toHaveLength(1)
  })

  test('a request before Allow ends the connection and reaches nothing', async () => {
    const { gateway, seen } = await computer()
    const device = await phone(await codeOf(gateway))
    await device.control('wait')
    await expect(device.send('/me')).rejects.toThrow()
    await until(() => device.closed)
    await gateway.confirm(true)
    expect(seen).toEqual([])
    expect(gateway.status()).toMatchObject({ devices: [], ended: 'left' })
  })

  test('Refuse tells the phone and leaves nothing behind', async () => {
    const { gateway, store } = await computer()
    const code = await codeOf(gateway)
    const device = await phone(code)
    await device.control('wait')
    await gateway.confirm(false)
    await device.control('refused')
    await until(() => device.closed)
    expect((await store.load()).devices).toEqual([])
    expect(gateway.status()).toMatchObject({ pairing: null, ended: 'refused' })
    // Used once, the code is worth nothing.
    const again = await phone(code)
    await until(() => again.closed)
    expect(again.relay?.ok).toBe(false)
  })

  test('an expired code is refused, also when the relay would still take it', async () => {
    let clock = Date.now()
    const { gateway, store } = await computer({ now: () => clock })
    const code = await codeOf(gateway)
    clock += 120_000
    const device = await phone(code)
    await until(() => device.closed)
    expect(device.answered).toBe(false)
    expect((await store.load()).devices).toEqual([])
  })

  test('a wrong pairing secret shows nothing to the person', async () => {
    const { gateway } = await computer()
    const device = await phone(await codeOf(gateway), { secret: Buffer.alloc(32, 7).toString('base64url') })
    await until(() => device.closed)
    await until(() => gateway.status().pairing === null)
    expect(gateway.status()).toMatchObject({ ended: 'left', devices: [] })
  })

  test('a first encrypted message that is not a hello ends it', async () => {
    const { gateway } = await computer()
    const device = await phone(await codeOf(gateway), { hello: { something: 1 } })
    await until(() => device.closed)
    expect(gateway.status()).toMatchObject({ pairing: null, ended: 'left', devices: [] })
  })

  test('the name shown is one short line', async () => {
    const { gateway } = await computer()
    const device = await phone(await codeOf(gateway), { hello: { hello: 1, name: `Pixel\n\u202e“9”${'x'.repeat(100)}` } })
    await device.control('wait')
    expect(gateway.status().pairing.phone.name).toMatch(/^Pixel 9x{33}$/)
  })

  test('the same phone paired again is one phone', async () => {
    const { gateway } = await computer()
    const first = await paired(gateway)
    const second = await paired(gateway, { own: first.device.own })
    await until(() => first.device.closed)
    expect(gateway.status().devices).toHaveLength(1)
    expect((await second.device.send('/me')).status).toBe(200)
    const old = await phone(first.code, { own: first.device.own, token: first.token })
    await until(() => old.closed)
    expect(old.relay?.ok).toBe(false)
  })
})

describe('a paired phone', () => {
  test('comes back with its token, also after Sir Code was closed', async () => {
    const at = await folder()
    const first = await computer({ at })
    const { code, device, token } = await paired(first.gateway)
    await first.gateway.close()
    await until(() => device.closed)
    // Closing with a phone connected is not turning it off.
    expect((await first.store.load()).enabled).toBe(true)

    const second = await computer({ at })
    const back = await phone(code, { own: device.own, token, port: second.relays[0].port })
    await back.control('ready')
    expect(back.controls).toEqual([{ ready: true, computer: 'Desk', options: { allowShell: false, neverAuto: false } }])
    expect((await back.send('/me')).status).toBe(200)
    const files = await Promise.all((await readdir(at)).map((name) => readFile(path.join(at, name), 'utf8')))
    expect(files.join()).not.toContain(token)
  })

  test("somebody else's key with a stolen token gets no answer", async () => {
    const { gateway, seen } = await computer()
    const { code, token } = await paired(gateway)
    const stranger = await phone(code, { own: newKeyPair(), token })
    await until(() => stranger.closed)
    expect(stranger.relay?.ok).toBe(true)
    expect(stranger.answered).toBe(false)
    expect(seen).toEqual([])
  })

  test('is cut at once when removed, and cannot come back', async () => {
    const { gateway, store } = await computer({ handler: (_, response) => void response.write('data: 1\n\n') })
    const { code, device, token } = await paired(gateway)
    const live = await device.send('/chat/live/c1')
    const reader = live.body!.getReader()
    await reader.read()
    await gateway.remove(gateway.status().devices[0].id)
    await device.control('removed')
    await expect(reader.read()).rejects.toThrow()
    await until(() => device.closed)
    expect((await store.load()).devices).toEqual([])
    const back = await phone(code, { own: device.own, token })
    await until(() => back.closed)
    expect(back.relay?.ok).toBe(false)
  })

  test('a phone removed while it is being saved leaves no question behind', async () => {
    const { gateway, store } = await computer()
    const device = await phone(await codeOf(gateway))
    await device.control('wait')
    const save = store.save
    let go = () => {}
    store.save = (state: unknown) => new Promise<void>((resolve) => (go = resolve)).then(() => save(state))
    const allowing = gateway.confirm(true)
    await until(() => gateway.status().devices.length === 1)
    const first = go
    store.save = save
    await gateway.remove(gateway.status().devices[0].id)
    first()
    await allowing
    await device.control('refused')
    expect(gateway.status()).toMatchObject({ pairing: null, devices: [], ended: 'left' })
    expect((await store.load()).devices).toEqual([])
  })

  test('a phone that leaves while it is paired again keeps its older pairing', async () => {
    const { gateway, store } = await computer()
    const { device, token, code } = await paired(gateway)
    const again = await phone(await codeOf(gateway), { own: device.own })
    await again.control('wait')
    const save = store.save
    store.save = async (state: unknown) => {
      store.save = save
      again.close()
      await until(() => gateway.status().pairing === null)
      await save(state)
    }
    await gateway.confirm(true)
    expect(gateway.status().devices).toHaveLength(1)
    const back = await phone(code, { own: device.own, token })
    await back.control('ready')
  })

  test('removing it stops the replies and commands it started', async () => {
    const { gateway, seen } = await computer({ options: { allowShell: true } })
    const { device } = await paired(gateway)
    const startedBy = `phone:${gateway.status().devices[0].id}`
    await (await device.send('/chat', { method: 'POST', body: '{"content":"x"}' })).text()
    await (await device.send('/shell', { method: 'POST', body: '{"command":"x","startedBy":"me"}' })).text()
    expect(seen.map(({ body }) => JSON.parse(body.toString()).startedBy)).toEqual([startedBy, startedBy])
    seen.length = 0
    await gateway.remove(gateway.status().devices[0].id)
    await until(() => seen.length === 2)
    expect(seen.map(({ method, url, body }) => [method, url, body.toString()]).toSorted()).toEqual([
      ['POST', '/api/chat/stop', JSON.stringify({ startedBy })],
      ['POST', '/api/shell/stop', JSON.stringify({ startedBy })],
    ])
  })

  test('a broken message ends the connection', async () => {
    const { gateway } = await computer()
    const { code, device, token } = await paired(gateway)
    const broken = await phone(code, {
      own: device.own,
      token,
      raw: (session, send) => {
        const sealed = session.encrypt(encodeFrame({ type: 'control', id: 0, body: { hello: 1 } }))
        sealed[3] ^= 1
        send(sealed)
      },
    })
    await until(() => broken.closed)
    expect(broken.controls).toEqual([])
  })

  test('connects again after the relay went away', async () => {
    const { gateway } = await computer()
    const relay = await createRelayServer({ port: 0, host: '127.0.0.1' })
    const { port } = relay
    await gateway.setOptions({ way: 'relay', relay: `ws://127.0.0.1:${port}` })
    await until(() => gateway.status().state === 'online')
    const { code, device, token } = await paired(gateway)
    await relay.close()
    await until(() => gateway.status().state === 'connecting' && device.closed)
    await until(() => gateway.status().error)
    const again = await createRelayServer({ port, host: '127.0.0.1' })
    cleanups.push(() => again.close())
    await until(() => gateway.status().state === 'online', 15_000)
    expect(gateway.status().error).toBeNull()
    const back = await phone(code, { own: device.own, token })
    await back.control('ready')
  }, 20_000)
})

describe('requests', () => {
  test('carry the key and the origin of the app, and few of the phone’s headers', async () => {
    const { gateway, seen, origin } = await computer()
    const { device } = await paired(gateway)
    await device.send('/memory/facts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.test', host: 'evil.test', cookie: 'a=b', 'x-sircode-key': 'x', 'x-sircode-internal': 'x' },
      body: '{"content":"hi"}',
    })
    expect(seen[0].headers).toEqual({
      'content-type': 'application/json',
      'content-length': '16',
      connection: expect.any(String),
      host: new URL(origin).host,
      origin,
      'x-sircode-key': KEY,
    })
  })

  test('outside the list stop here', async () => {
    const { gateway, seen } = await computer()
    const { device } = await paired(gateway)
    for (const [method, at] of [
      ['GET', '/providers'],
      ['POST', '/shell'],
      ['DELETE', '/account/conversations'],
      ['GET', '/unknown'],
    ]) {
      expect((await device.send(at, { method })).status).toBe(403)
    }
    expect(seen).toEqual([])
    // The switch counts at once, for a phone already here.
    await gateway.setOptions({ allowShell: true })
    expect((await device.send('/shell', { method: 'POST', body: '{}' })).status).toBe(200)
  })

  test('with "never Auto" a chat asks, whatever the phone wants', async () => {
    const { gateway, seen } = await computer({ options: { neverAuto: true } })
    const { device } = await paired(gateway)
    const startedBy = `phone:${gateway.status().devices[0].id}`
    const post = (at: string, body: string) => device.send(at, { method: 'POST', body })
    await post('/chat', JSON.stringify({ content: 'hi', approvals: 'auto' }))
    await post('/plans/p1', JSON.stringify({ decision: 'auto' }))
    await post('/voice/transcribe', 'not json')
    expect((await post('/chat', 'approvals')).status).toBe(400)
    expect(seen.map(({ body }) => body.toString())).toEqual([`{"content":"hi","approvals":"ask","startedBy":"${startedBy}"}`, '{"decision":"ask"}', 'not json'])
    expect(device.controls.at(-1)).toMatchObject({ options: { neverAuto: true } })
    await gateway.setOptions({ neverAuto: false })
    // Told at once, so the phone's screens offer what the computer accepts.
    await until(() => (device.controls.at(-1)!.options as { neverAuto: boolean }).neverAuto === false)
    await post('/chat', JSON.stringify({ approvals: 'auto' }))
    expect(seen.at(-1)!.body.toString()).toBe(`{"approvals":"auto","startedBy":"${startedBy}"}`)
  })

  test('refuses to change the folder or the instructions of what is there, with every switch', async () => {
    const { gateway, seen } = await computer()
    const { device } = await paired(gateway)
    const change = async (at: string, body: string) => (await device.send(at, { method: 'PATCH', body })).status
    for (const neverAuto of [false, true]) {
      await gateway.setOptions({ neverAuto })
      expect(await change('/projects/p1', '{"path":"/"}')).toBe(403)
      expect(await change('/conversations/c1', '{"\\u0077orkdir":"/"}')).toBe(403)
      expect(await change('/projects/p1', '{"path"')).toBe(400)
    }
    expect((await device.send('/projects/p1', { method: 'DELETE' })).status).toBe(403)
    expect(seen).toEqual([])
    expect(await change('/conversations/c1', '{"title":"x"}')).toBe(200)
  })

  test('an answer arrives word by word, and stopping reaches the app', async () => {
    let next = () => {}
    let stopped = false
    const { gateway } = await computer({
      handler: (_, response) => {
        response.setHeader('content-type', 'text/event-stream')
        response.setHeader('set-cookie', 'a=b')
        response.write('data: 1\n\n')
        next = () => void response.write('data: 2\n\n')
        response.on('close', () => (stopped = true))
      },
    })
    const { device } = await paired(gateway)
    const response = await device.send('/chat/live/c1')
    expect([...response.headers]).toEqual([['content-type', 'text/event-stream']])
    const reader = response.body!.getReader()
    const read = async () => new TextDecoder().decode((await reader.read()).value)
    expect(await read()).toBe('data: 1\n\n')
    next()
    expect(await read()).toBe('data: 2\n\n')
    await reader.cancel()
    await until(() => stopped)
  })

  test('at most 32 at once, and a finished one makes room', async () => {
    const open: http.ServerResponse[] = []
    const { gateway } = await computer({ handler: (_, response) => void (response.write('x'), open.push(response)) })
    const { device } = await paired(gateway)
    const all = await Promise.all(Array.from({ length: 32 }, () => device.send('/chat/live/c1')))
    expect(all.every(({ status }) => status === 200)).toBe(true)
    expect((await device.send('/me')).status).toBe(503)
    open[0].end()
    await all[0].text()
    await all[1].body!.cancel()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect((await device.send('/me')).status).toBe(200)
    expect((await device.send('/me')).status).toBe(200)
    expect((await device.send('/me')).status).toBe(503)
    expect(device.closed).toBe(false)
  })

  test('a 20 MB upload arrives whole while a reply streams; more than 25 MB is refused and the connection stays', async () => {
    const { gateway, seen } = await computer({ handler: ({ url }, response) => void (url.includes('live') ? response.write('data: 1\n\n') : response.end('ok')) })
    const { device } = await paired(gateway)
    const live = await device.send('/chat/live/c1')
    const photo = Buffer.alloc(20 * MB, 'photo')
    expect((await device.send('/mentions/upload?name=a.png', { method: 'POST', body: new Blob([photo]) })).status).toBe(200)
    expect(seen.at(-1)!.body.equals(photo)).toBe(true)
    const count = seen.length
    // Well over it, so that much is still on its way when the answer is given.
    const refused = await device.send('/mentions/upload?name=b.png', { method: 'POST', body: new Blob([Buffer.alloc(60 * MB)]) })
    expect(refused.status).toBe(413)
    expect((await refused.json()).message).toContain('25 MB')
    expect(seen).toHaveLength(count)
    expect(await (await device.send('/me')).text()).toBe('ok')
    expect(device.closed).toBe(false)
    await live.body!.cancel()
  }, 20_000)
})

test('the relay carries nothing readable', async () => {
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1' })
  const tap = await recorder(relay.port)
  cleanups.push(() => relay.close(), tap.close)
  const { gateway } = await computer({ options: { way: 'relay', relay: `ws://127.0.0.1:${tap.port}` } })
  const { device, token } = await paired(gateway)
  const answer = await device.send('/chat', { method: 'POST', body: JSON.stringify({ content: 'a-secret-plan-for-tuesday' }) })
  expect(await answer.text()).toContain('a-secret-plan-for-tuesday')
  const traffic = tap.seen().toString('latin1')
  // The tap does see both sides: the relay's own words are there.
  expect(traffic).toContain('{"ok":true')
  expect(traffic).toContain('"via":"ticket"')
  for (const word of ['a-secret-plan', 'Pixel 9', 'Desk', '/chat', token]) expect(traffic).not.toContain(word)
})

test('turned off it opens nothing, and turning it off closes everything', async () => {
  let opened = 0
  const relay = { port: 1, close: async () => void opened-- }
  const store = storeIn(await folder())
  const gateway = createGateway({ store, request: async () => new Response(), openRelay: async () => (opened++, relay) })
  cleanups.push(() => gateway.close())
  await gateway.loaded
  expect(gateway.status()).toMatchObject({ enabled: false, state: 'off', devices: [], pairing: null })
  await expect(gateway.startPairing()).rejects.toThrow()
  expect(opened).toBe(0)
  await gateway.enable()
  await until(() => opened === 1)
  await gateway.disable()
  expect(opened).toBe(0)
  expect((await store.load()).enabled).toBe(false)
})

test('returns every mark, so a relay in the cloud knows how much arrived', async () => {
  const sent: string[] = []
  const ws = { bufferedAmount: 0, send: (data: string) => void sent.push(data), close() {}, onopen() {}, onmessage(_: { data: string }) {} }
  const gateway = createGateway({ store: storeIn(await folder()), request: async () => new Response(), connect: () => ws })
  cleanups.push(() => gateway.close())
  await gateway.enable({ way: 'relay', relay: 'relay.test' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  ws.onopen()
  ws.onmessage({ data: '{"ok":true,"online":true}' })
  ws.onmessage({ data: '{"mark":1048576}' })
  expect(sent.at(-1)).toBe('{"mark":1048576}')
})

describe('small pieces', () => {
  test('the local request goes to the app and nowhere else', async () => {
    const { request, seen } = await app()
    const outside = await app()
    const host = new URL(outside.origin).host
    for (const at of [`//${host}/x`, `/\\${host}/x`, `@${host}/x`, `.${host}/x`, '/../x', '/%2e%2e/x', '']) {
      await request(at).then(
        (response: Response) => response.text(),
        () => {},
      )
    }
    expect(outside.seen).toEqual([])
    expect(seen.every(({ url }) => url.startsWith('/api/'))).toBe(true)
  })

  test('the address of a relay', () => {
    expect(relayAddress(' relay.example.com ')).toBe('wss://relay.example.com')
    expect(relayAddress('https://relay.example.com/')).toBe('wss://relay.example.com')
    expect(relayAddress('ws://10.0.0.2:4320/v1/connect')).toBe('ws://10.0.0.2:4320')
    for (const wrong of ['', 'ftp://x', 'wss://me:pass@x', 'wss://x/other', 'wss://x?key=1', 'a b']) expect(relayAddress(wrong)).toBeNull()
    expect(() => changedOptions(DEFAULT_OPTIONS, { relay: 'a b' })).toThrow('address of a relay')
  })

  test('addresses: home network first, then Tailscale, then virtual ones', () => {
    const entry = (address: string, more = {}) => ({ address, family: 'IPv4', internal: false, ...more })
    expect(
      networkAddresses({
        lo: [entry('127.0.0.1', { internal: true })],
        'vEthernet (WSL)': [entry('172.20.0.1')],
        tun0: [entry('100.101.2.3')],
        'Wi-Fi': [entry('fe80::1', { family: 'IPv6' }), entry('192.168.1.5'), entry('169.254.3.3')],
      }),
    ).toEqual([
      { address: '192.168.1.5', name: 'Wi-Fi' },
      { address: '100.101.2.3', name: 'Tailscale' },
      { address: '172.20.0.1', name: 'vEthernet (WSL)' },
    ])
  })
})
