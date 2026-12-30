import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { serviceHeaders, serviceUrl } from '../src/worker/service'
// @ts-expect-error plain ESM modules of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM modules of the desktop service
import { ensureLocalKey, KEY_HEADER, sameKey } from '../electron/local-key.mjs'

const dirs: string[] = []
const fresh = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sircode-key-'))
  dirs.push(dir)
  return dir
}
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const HEX = /^[0-9a-f]{64}$/

test('the key is made once and kept', async () => {
  const home = fresh()
  const key = await ensureLocalKey(home)
  expect(key).toMatch(HEX)
  expect(await ensureLocalKey(home)).toBe(key)
  if (process.platform !== 'win32') expect(statSync(path.join(home, '.sircode', 'local-key')).mode & 0o777).toBe(0o600)
  expect(readdirSync(path.join(home, '.sircode'))).toEqual(['local-key'])
})

test('two starts at once agree on one key', async () => {
  const home = fresh()
  const keys = await Promise.all(Array.from({ length: 10 }, () => ensureLocalKey(home)))
  expect(new Set(keys).size).toBe(1)
})

test('an empty or broken file is replaced', async () => {
  for (const bad of ['', 'abc']) {
    const home = fresh()
    const file = path.join(home, '.sircode', 'local-key')
    mkdirSync(path.dirname(file))
    writeFileSync(file, bad)
    const key = await ensureLocalKey(home)
    expect(key).toMatch(HEX)
    expect(readFileSync(file, 'utf8').trim()).toBe(key)
  }
})

test('sameKey refuses anything but the key', () => {
  const key = 'a'.repeat(64)
  expect(sameKey(key, key)).toBe(true)
  for (const wrong of [undefined, '', key.slice(1), 'b'.repeat(64), [key], 'ż'.repeat(64)]) expect(sameKey(wrong, key)).toBe(false)
  expect(sameKey('', '')).toBe(false)
})

test('the file service answers only with the key, and keeps the key file to itself', async () => {
  const dir = fresh()
  const root = path.join(dir, 'work')
  const key = await ensureLocalKey(dir)
  expect(startAgentService({ root, port: 0, home: dir })).rejects.toThrow('key')
  const service = await startAgentService({ root, port: 0, home: dir, key })
  try {
    const ask = (route: string, headers: Record<string, string>, init: RequestInit = {}) => fetch(`http://127.0.0.1:${service.port}${route}`, { ...init, headers })
    const outsiders: Record<string, string>[] = [{}, { 'x-sircode-desktop': '1' }, { [KEY_HEADER]: 'b'.repeat(64) }]
    for (const headers of outsiders) {
      expect((await ask('/tool', headers, { method: 'POST', body: '{}' })).status).toBe(403)
      expect((await ask('/yield', headers, { method: 'POST' })).status).toBe(403)
      expect((await ask('/speech', headers)).status).toBe(403)
      expect((await ask('/health', headers)).status).toBe(403)
    }
    const mine = { [KEY_HEADER]: key, 'content-type': 'application/json' }
    expect((await ask('/health', mine)).status).toBe(200)
    // Not even with the whole computer allowed, by its path or in a search.
    const tool = async (name: string, input: unknown) => JSON.stringify(await (await ask('/tool', mine, { method: 'POST', body: JSON.stringify({ name, input, root: dir, allowOutside: true }) })).json())
    writeFileSync(path.join(dir, 'other.txt'), `see ${key}`)
    const read = await tool('read_file', { path: path.join(dir, '.sircode', 'local-key') })
    expect(read).toContain('private')
    expect(read).not.toContain(key)
    const found = await tool('grep', { query: key })
    expect(found).toContain('other.txt')
    expect(found).not.toContain('local-key')
  } finally {
    await service.close()
  }
})

test('no worker file builds the service address itself', () => {
  expect(serviceUrl({})).toBe('http://127.0.0.1:4319')
  expect(serviceUrl({ SIRCODE_FILES_URL: 'http://127.0.0.1:1/' })).toBe('http://127.0.0.1:1')
  expect(serviceHeaders({ SIRCODE_LOCAL_KEY: 'k' })).toEqual({ 'x-sircode-key': 'k' })
  const root = path.join(import.meta.dir, '../src/worker')
  const own = (readdirSync(root, { recursive: true }) as string[]).filter((file) => file.endsWith('.ts') && /127\.0\.0\.1:4319|x-sircode-desktop/.test(readFileSync(path.join(root, file), 'utf8')))
  expect(own).toEqual(['service.ts'])
})
