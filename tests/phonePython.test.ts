import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'

import { besideIt } from '../src/app/lib/cloudPage'
import { loadPackage } from '../src/app/remote/python'
import packages from '../mobile/frames/python-packages.json'

// Python on the phone: its packages are only the ones this version names, and
// the page an agent made gets only the files of its own chat.

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  delete (globalThis as any).caches
})

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const lock = { version: '1', from: 'https://cdn.example.com/full/', urls: { 'extra-1.whl': 'https://files.example.com/extra-1.whl' }, lock: { packages: { numpy: { file_name: 'numpy-2.whl', sha256: sha('numpy') }, extra: { file_name: 'extra-1.whl', sha256: sha('extra') } } } }
const text = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes)

/** The phone's store of packages, and what the net answers. */
function phone(net: Record<string, string>) {
  const kept = new Map<string, string>()
  const asked: string[] = []
  ;(globalThis as any).caches = { open: async () => ({ match: async (url: string) => (kept.has(url) ? new Response(kept.get(url)) : undefined), put: async (url: string, response: Response) => void kept.set(url, await response.text()) }) }
  globalThis.fetch = (async (url: string) => {
    asked.push(url)
    return url in net ? new Response(net[url]) : new Response('', { status: 404 })
  }) as unknown as typeof fetch
  return { kept, asked }
}

test('a package is loaded once, from where its maker keeps it', async () => {
  const { asked } = phone({ 'https://cdn.example.com/full/numpy-2.whl': 'numpy', 'https://files.example.com/extra-1.whl': 'extra' })
  expect(text(await loadPackage(lock, 'numpy-2.whl'))).toBe('numpy')
  expect(text(await loadPackage(lock, 'numpy-2.whl'))).toBe('numpy')
  expect(text(await loadPackage(lock, 'extra-1.whl'))).toBe('extra')
  expect(asked).toEqual(['https://cdn.example.com/full/numpy-2.whl', 'https://files.example.com/extra-1.whl'])
})

test('another package under its name is not used and not kept', async () => {
  const { kept } = phone({ 'https://cdn.example.com/full/numpy-2.whl': 'something else' })
  await expect(loadPackage(lock, 'numpy-2.whl')).rejects.toThrow('not the one this app expects')
  expect(kept.size).toBe(0)
  await expect(loadPackage(lock, 'evil.whl')).rejects.toThrow('not among the packages')
  await expect(loadPackage(lock, 'extra-1.whl')).rejects.toThrow('could not be downloaded')
})

test('a kept package that changed is loaded again', async () => {
  const { kept, asked } = phone({ 'https://cdn.example.com/full/numpy-2.whl': 'numpy' })
  kept.set('https://cdn.example.com/full/numpy-2.whl', 'changed')
  expect(text(await loadPackage(lock, 'numpy-2.whl'))).toBe('numpy')
  expect(asked).toHaveLength(1)
})

test('every extra package is one fixed file', () => {
  for (const [name, { version, url, sha256 }] of Object.entries(packages as Record<string, { version: string; url: string; sha256: string }>)) {
    expect(url, name).toStartWith('https://files.pythonhosted.org/packages/')
    expect(url, name).toEndWith('-none-any.whl')
    expect(url, name).toContain(`-${version}-`)
    expect(sha256, name).toMatch(/^[0-9a-f]{64}$/)
  }
})

test('a page takes the files beside it, of its own chat alone', () => {
  const page = '/files/chat~abc/site/index.html?v=3'
  expect(besideIt(page, 'style.css')).toBe('/files/chat~abc/site/style.css')
  expect(besideIt(page, '../img/a b.png')).toBe('/files/chat~abc/img/a%20b.png')
  expect(besideIt(page, '/app.js')).toBe('/files/chat~abc/app.js')
  for (const other of ['../../chat~xyz/secret.txt', '../../../etc', 'https://example.com/x.js', '//example.com/x.js', 'data:text/css,x', 'javascript:alert(1)', '#top', '']) expect(besideIt(page, other), other).toBeNull()
})
