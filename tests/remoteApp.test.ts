import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop app
import { createStore } from '../electron/remote/devices.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createGateway } from '../electron/remote/gateway.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createRelayServer } from '../relay/node.mjs'
import { connectRemote } from '../src/app/remote/connection'
import { pair, parsePairingLink } from '../src/app/remote/pairing'
import { until } from './phoneFixture'

// The phone's own client against the computer's real gateway and relay.

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

type Asked = { method?: string; body?: Uint8Array }

async function computer(at: string, port = 0) {
  let relay = { port: 0 }
  const gateway = createGateway({
    store: createStore({ folder: at, seal: async (text: string) => Buffer.from(text), open: async (bytes: Uint8Array) => Buffer.from(bytes).toString() }),
    name: 'Desk',
    addresses: () => [{ address: '127.0.0.1', name: 'Loopback' }],
    openRelay: async (own: object) => (relay = await createRelayServer({ port, host: '127.0.0.1', ...own })),
    request: async (route: string, asked: Asked) => {
      if (route !== '/chat') return Response.json({ route })
      let count = 0
      const words = Buffer.from(asked.body!).toString()
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (count++ === 4) return controller.close()
          await Bun.sleep(30)
          controller.enqueue(new TextEncoder().encode(`${words}${count};`))
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  await gateway.loaded
  cleanups.push(() => gateway.close())
  return { gateway, port: () => relay.port }
}

test('pairs, streams, survives a restart of the computer and learns that it was removed', async () => {
  const at = await mkdtemp(path.join(os.tmpdir(), 'sircode-app-'))
  cleanups.push(() => rm(at, { recursive: true, force: true }))
  const first = await computer(at)
  await first.gateway.enable()
  await until(() => first.gateway.status().state === 'online')
  await first.gateway.startPairing()

  let digits = ''
  const pairing = pair(parsePairingLink(first.gateway.status().pairing.text), { name: 'Pixel 9', onDigits: (shown) => (digits = shown) })
  await until(() => digits && first.gateway.status().pairing.phone)
  expect(digits).toMatch(/^\d{3} \d{3}$/)
  expect(first.gateway.status().pairing.phone).toEqual({ name: 'Pixel 9', digits })
  await first.gateway.confirm(true)
  const { saved, link } = await pairing

  const connection = connectRemote(saved, { link })
  cleanups.push(() => connection.close())
  await until(() => connection.state === 'online')
  expect(connection.computer).toBe('Desk')
  const reply = await connection.transport.send('/chat', { method: 'POST', body: '"a"', headers: { 'content-type': 'application/json' } })
  const pieces: string[] = []
  for await (const piece of reply.body!.pipeThrough(new TextDecoderStream() as never) as unknown as AsyncIterable<string>) pieces.push(piece)
  expect(pieces.join('')).toBe('"a"1;"a"2;"a"3;"a"4;')
  expect(pieces.length).toBeGreaterThan(1)
  expect((await connection.transport.send('/providers')).status).toBe(403)

  const port = first.port()
  await first.gateway.close()
  await until(() => connection.state !== 'online')
  const second = await computer(at, port)
  await until(() => connection.state === 'online', 15_000)
  expect(await (await connection.transport.send('/me')).json()).toEqual({ route: '/me' })

  await second.gateway.remove(second.gateway.status().devices[0].id)
  await until(() => connection.state === 'removed')
}, 30_000)
