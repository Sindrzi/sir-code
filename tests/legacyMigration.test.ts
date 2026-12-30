import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { migrateLegacyStorage } from '../src/app/lib/legacyMigration'
// @ts-expect-error plain ESM module from the Electron side
import { migrateLegacyDir } from '../electron/legacy.mjs'

function memoryStorage(initial: Record<string, string>) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  }
}

test('saved settings move from quill keys to sircode keys', () => {
  const s = memoryStorage({ 'quill.theme': 'dark', 'quill:queues:v1': '[]', model: 'x' })
  expect(migrateLegacyStorage(s)).toBe(2)
  expect(Object.fromEntries(s.map)).toEqual({ 'sircode.theme': 'dark', 'sircode:queues:v1': '[]', model: 'x' })
})

test('a value already saved under the new name wins over the old one', () => {
  const s = memoryStorage({ 'quill.theme': 'dark', 'sircode.theme': 'light' })
  expect(migrateLegacyStorage(s)).toBe(0)
  expect(Object.fromEntries(s.map)).toEqual({ 'sircode.theme': 'light' })
})

const exists = (p: string) => stat(p).then(() => true, () => false)

test('the .quill folder is renamed to .sircode', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-'))
  await mkdir(path.join(root, '.quill/artifacts'), { recursive: true })
  await writeFile(path.join(root, '.quill/artifacts/a.html'), 'hi')
  expect(await migrateLegacyDir(root)).toBe('moved')
  expect(await readFile(path.join(root, '.sircode/artifacts/a.html'), 'utf8')).toBe('hi')
  expect(await exists(path.join(root, '.quill'))).toBe(false)
})

test('when both folders exist neither is touched', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-'))
  await mkdir(path.join(root, '.quill'), { recursive: true })
  await mkdir(path.join(root, '.sircode'), { recursive: true })
  expect(await migrateLegacyDir(root)).toBe('kept')
  expect(await exists(path.join(root, '.quill'))).toBe(true)
})

test('nothing to migrate', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-'))
  expect(await migrateLegacyDir(root)).toBe('none')
})
