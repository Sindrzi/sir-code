// The sync as the window uses it: choosing a place, its key, and what is kept on disk.
import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop app
import { findHost } from '../electron/sync/lan.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createSync } from '../electron/sync/sync.mjs'
import { computer, type Computer } from './syncFixture'

const dir = mkdtempSync(path.join(tmpdir(), 'sync-manager-'))
const closers: (() => Promise<unknown>)[] = []
afterAll(async () => {
  for (const close of closers) await close()
  rmSync(dir, { recursive: true, force: true })
})
const fresh = () => mkdtempSync(path.join(dir, 'd-'))

/** The system's encryption, as a stand-in that only turns the letters. */
const system = (there = true) => ({
  available: async () => there,
  seal: async (text: string) => Buffer.from(`sealed:${[...text].reverse().join('')}`),
  open: async (bytes: Buffer) => [...bytes.toString().slice('sealed:'.length)].reverse().join(''),
})
function app(who: Computer, more: object = {}) {
  const folder = (more as { folder?: string }).folder ?? fresh()
  const told: any[] = []
  const sync = createSync({ folder, seal: system(), request: who.request, device: 'Desk', every: 3_600_000, port: 0, hostAddress: '127.0.0.1', onChange: (status: unknown) => told.push(status), ...more })
  closers.push(() => sync.close())
  return { sync, folder, told, act: sync.act as (name: string, value?: unknown) => Promise<any> }
}

test('a folder with a password: two computers, the same chats, and a restart', async () => {
  const shared = fresh()
  const [a, b] = [await computer(), await computer()]
  const [one, two] = [app(a), app(b, { device: 'Laptop' })]
  await a.chat('c1')
  await a.say('c1', 'm1', 'hello')
  expect(await one.act('status')).toMatchObject({ start: null, place: null, state: 'off', account: null, service: false })
  await expect(one.act('connect', { kind: 'folder', folder: shared, password: 'short' })).rejects.toThrow('longer password')
  expect(await one.act('connect', { kind: 'folder', folder: shared, password: 'correct horse' })).toMatchObject({ place: { kind: 'folder', label: shared } })
  expect(await one.act('now')).toMatchObject({ state: 'ok', problems: [] })
  expect(one.told.length).toBeGreaterThan(1)

  await expect(two.act('connect', { kind: 'folder', folder: shared, password: 'wrong horse' })).rejects.toThrow('not the password')
  expect((await two.act('status')).place).toBeNull()
  await two.act('connect', { kind: 'folder', folder: shared, password: 'correct horse' })
  expect(await two.act('now')).toMatchObject({ state: 'ok', changes: 1 })
  expect(await b.said('c1')).toEqual(['hello'])

  // Neither password nor key is in a file as it is.
  const kept = readdirSync(one.folder).map((file) => readFileSync(path.join(one.folder, file), 'utf8')).join('\n')
  expect(kept).not.toContain('correct horse')
  expect(JSON.parse(readFileSync(path.join(one.folder, 'sync-secret'), 'utf8')).sealed).toBe(true)
  await one.sync.close()
  const later = app(a, { folder: one.folder })
  await b.say('c1', 'm2', 'and back', { created_at: Date.parse('2026-12-02T10:00:00Z') })
  await two.act('now')
  expect(await later.act('now')).toMatchObject({ state: 'ok', place: { kind: 'folder' } })
  expect(await a.said('c1')).toEqual(['hello', 'and back'])
})

test('after disconnecting, chats deleted here come back when it is connected again, and are not deleted there', async () => {
  const shared = fresh()
  const a = await computer()
  const one = app(a)
  await a.chat('c1')
  await a.say('c1', 'm1', 'hello')
  const connect = () => one.act('connect', { kind: 'folder', folder: shared, password: 'correct horse' })
  await connect()
  await one.act('now')
  expect(await one.act('disconnect')).toMatchObject({ place: null, state: 'off' })
  expect(await a.titles()).toEqual(['c1'])
  await a.chats.remove('c1')
  await connect()
  await one.act('now')
  expect(await a.titles()).toEqual(['c1'])
})

test('two computers in one network, by a code', async () => {
  const [a, b] = [await computer(), await computer()]
  const host = app(a)
  await a.chat('c1')
  await a.say('c1', 'm1', 'over the air')
  const { place } = await host.act('connect', { kind: 'host' })
  expect(place.kind).toBe('host')
  expect(place.code).toMatch(/^\w{4}-\w{4}-\w{4}$/)
  await host.act('now')
  const find = (more: object) => findHost({ ...more, port: place.port, targets: ['127.0.0.1'], wait: 400 })
  const other = app(b, { find })
  await expect(other.act('connect', { kind: 'join', code: 'ABCD' })).rejects.toThrow('12 letters')
  await expect(other.act('connect', { kind: 'join', code: place.code === 'ABCD-EFGH-2345' ? 'ABCD-EFGH-2346' : 'ABCD-EFGH-2345' })).rejects.toThrow('was not found')
  expect((await other.act('connect', { kind: 'join', code: place.code.toLowerCase().replaceAll('-', ' ') })).place).toMatchObject({ kind: 'join', label: 'Desk' })
  expect(await other.act('now')).toMatchObject({ state: 'ok', changes: 1 })
  expect(await b.titles()).toEqual(['c1'])
  // Only the computer that keeps them shows the code.
  expect((await other.act('status')).place.code).toBeUndefined()

  // It is turned off for a while: said once, and it goes on by itself later.
  await host.sync.close()
  expect(await other.act('now')).toMatchObject({ state: 'problem', message: expect.stringContaining('was not found') })
  expect(await b.titles()).toEqual(['c1'])
  const again = app(a, { folder: host.folder, port: place.port })
  await again.act('now')
  expect((await again.act('status')).place.code).toBe(place.code)
  expect(await other.act('now')).toMatchObject({ state: 'ok', message: '' })
  await again.act('disconnect')
  expect(existsSync(path.join(host.folder, 'wifi'))).toBe(false)
  expect(await a.titles()).toEqual(['c1'])
})

test('a pause stops the rounds, and a system without safe storage still keeps the place', async () => {
  const a = await computer()
  const one = app(a, { seal: system(false) })
  const shared = fresh()
  await one.act('connect', { kind: 'folder', folder: shared, password: 'correct horse' })
  await one.act('now')
  expect(await one.act('pause', true)).toMatchObject({ paused: true, state: 'off' })
  await a.chat('c1')
  await a.say('c1', 'm1', 'later')
  await one.act('now')
  expect(readdirSync(path.join(shared, 'sir-code-sync')).filter((file) => file.endsWith('.chat'))).toEqual([])
  await one.sync.close()
  const later = app(a, { folder: one.folder, seal: system(false) })
  expect(await later.act('status')).toMatchObject({ paused: true })
  await later.act('pause', false)
  expect(await later.act('now')).toMatchObject({ state: 'ok', paused: false })
  expect(readdirSync(path.join(shared, 'sir-code-sync')).filter((file) => file.endsWith('.chat'))).toHaveLength(1)
})

test('a key store that no longer opens asks to connect again and deletes nothing', async () => {
  const a = await computer()
  const one = app(a)
  await a.chat('c1')
  await a.say('c1', 'm1', 'x')
  await one.act('connect', { kind: 'folder', folder: fresh(), password: 'correct horse' })
  await one.act('now')
  await one.sync.close()
  const later = app(a, { folder: one.folder, seal: { ...system(), open: async () => Promise.reject(new Error('no')) } })
  expect(await later.act('status')).toMatchObject({ state: 'problem', message: expect.stringContaining('Connect the place again') })
  await later.act('now')
  expect(await a.titles()).toEqual(['c1'])
})

test('without a service there are no accounts, and a guest is remembered', async () => {
  const one = app(await computer())
  expect(await one.act('options')).toMatchObject({ ready: false, google: false })
  await expect(one.act('signIn', 'google')).rejects.toThrow('not open yet')
  await expect(one.act('mailCode', 'a@b.cd')).rejects.toThrow('not open yet')
  await expect(one.act('connect', { kind: 'constructor' })).rejects.toThrow('Unknown place')
  await expect(one.act('toString')).rejects.toThrow('Unknown action')
  expect(await one.act('guest')).toMatchObject({ start: 'guest' })
  expect(JSON.parse(readFileSync(path.join(one.folder, 'sync.json'), 'utf8')).start).toBe('guest')
})
