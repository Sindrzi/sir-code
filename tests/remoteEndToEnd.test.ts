import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop app
import { createStore } from '../electron/remote/devices.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createGateway } from '../electron/remote/gateway.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createRelayServer } from '../relay/node.mjs'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { connectRemote } from '../src/app/remote/connection'
import { pair, parsePairingLink } from '../src/app/remote/pairing'
import { ensureSchema } from '../src/worker/db'
import { chatFixture, eventsOf, textOf } from './chatFixture'
import { until } from './phoneFixture'

// Everything between a phone and the answer of a model, in one process: the
// phone's client, the relay, the computer's gateway, the server and its data.

const app = chatFixture()
let folder = ''
let relay: { port: number; close(): unknown } | null = null
let gateway: any
beforeAll(async () => {
  await ensureSchema(app.db)
  folder = await mkdtemp(path.join(os.tmpdir(), 'sircode-end-'))
})
afterAll(async () => {
  await gateway?.close()
  app.close()
  setTransport(localTransport())
  await rm(folder, { recursive: true, force: true })
})

/** Between the phone and the relay, so that the network can break. */
function network(to: () => number) {
  const open = new Set<{ end(): void }>()
  const server = Bun.listen<{ far: any; early: Uint8Array[] }>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      async open(near) {
        near.data = { far: null, early: [] }
        open.add(near)
        near.data.far = await Bun.connect({ hostname: '127.0.0.1', port: to(), socket: { data: (_, bytes) => void near.write(bytes), close: () => void near.end() } })
        for (const bytes of near.data.early) near.data.far.write(bytes)
      },
      data: (near, bytes) => (near.data.far ? void near.data.far.write(bytes) : void near.data.early.push(new Uint8Array(bytes))),
      close: (near) => {
        open.delete(near)
        near.data.far?.end()
      },
    },
  })
  return { port: server.port, cut: () => [...open].forEach((socket) => (socket as any).terminate()), close: () => server.stop(true) }
}

test('a phone pairs, asks, loses the network in the middle of the reply, gets all of it, and is removed', async () => {
  gateway = createGateway({
    store: createStore({ folder, seal: async (text: string) => Buffer.from(text), open: async (bytes: Uint8Array) => Buffer.from(bytes).toString() }),
    name: 'Desk',
    addresses: () => [{ address: '127.0.0.1', name: 'Loopback' }],
    openRelay: async (own: object) => (relay = await createRelayServer({ port: 0, host: '127.0.0.1', ...own })),
    request: async (route: string, { method, headers, body }: RequestInit) => app.request(route, { method, headers, body }),
  })
  await gateway.loaded
  await gateway.enable()
  await gateway.setOptions({ neverAuto: true })
  await until(() => gateway.status().state === 'online')
  await gateway.startPairing()
  const pairing = pair(parsePairingLink(gateway.status().pairing.text), { name: 'Pixel 9', onDigits: () => {} })
  await until(() => gateway.status().pairing.phone)
  await gateway.confirm(true)
  const { saved, link } = await pairing
  link.close()

  const net = network(() => relay!.port)
  const connection = connectRemote({ ...saved, relay: `ws://127.0.0.1:${net.port}` })
  await until(() => connection.state === 'online')
  expect(connection.neverAuto).toBe(true)
  const post = (at: string, body: object) => connection.transport.send(at, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

  const goOn = app.hold()
  const clientId = crypto.randomUUID()
  const first = await post('/chat', { content: 'hello', approvals: 'auto', clientId })
  const broken = first.text().then(
    () => 'whole',
    () => 'broken',
  )
  const { conversationId } = await app.speaking()
  net.cut()
  expect(await broken).toBe('broken')
  await until(() => connection.state === 'online', 10_000)
  // The answer was lost, so the phone says it again under the same name.
  const again = await post('/chat', { content: 'hello', approvals: 'auto', clientId })
  expect(again.status).toBe(200)
  goOn()
  expect(textOf(eventsOf(await again.text()))).toBe('one two')
  const { messages } = (await (await connection.transport.send(`/conversations/${conversationId}`)).json()) as { messages: { role: string; content: string }[] }
  expect(messages.map(({ role, content }) => [role, content])).toEqual([
    ['user', 'hello'],
    ['assistant', 'one two'],
  ])
  // The computer says that this phone never works in Auto, whatever the phone asks for.
  expect((await app.db.prepare(`SELECT approvals FROM conversations WHERE id = ?`).bind(conversationId).first<{ approvals: string }>())?.approvals).toBe('ask')

  let told = 0
  connection.subscribe(() => told++)
  await gateway.setOptions({ neverAuto: false })
  await until(() => told && !connection.neverAuto)

  await gateway.remove(gateway.status().devices[0].id)
  await until(() => connection.state === 'removed')
  await expect(connection.transport.send('/conversations')).rejects.toThrow('removed')
  connection.close()
  net.close()
}, 30_000)
