import { afterEach, beforeEach, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { downloadMarkdown } from '../src/app/lib/exportChat'
import { backStep, offerFiles, onOfferedFiles, replyNotices } from '../src/app/lib/phone'
import { browserPlatform, isPhone, mayApprove, mayUseMode, platform, setPlatform } from '../src/app/lib/platform'

const saved = { localStorage: globalThis.localStorage, location: globalThis.location, confirm: globalThis.confirm, dev: process.env.DEV }
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })

beforeEach(() => {
  const items = new Map<string, string>()
  put('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  })
  put('location', { search: '' })
  setPlatform(browserPlatform())
})
afterEach(() => {
  put('localStorage', saved.localStorage)
  put('location', saved.location)
  put('confirm', saved.confirm)
  if (saved.dev === undefined) delete process.env.DEV
  else process.env.DEV = saved.dev
  setPlatform(browserPlatform())
})

test('a browser keeps keys until they are removed', async () => {
  const { keys } = platform()
  expect(await keys.get('phone')).toBeNull()
  await keys.set('phone', 'secret')
  expect(await keys.get('phone')).toBe('secret')
  expect(await keys.get('other')).toBeNull()
  await keys.remove('phone')
  expect(await keys.get('phone')).toBeNull()
})

test('a browser has no scanner, asks in plain words and is no phone', async () => {
  const asked: string[] = []
  put('confirm', (reason: string) => (asked.push(reason), false))
  expect(platform().scanCode).toBeNull()
  expect(await platform().confirmPerson('Allow run_command?')).toBe(false)
  expect(asked).toEqual(['Allow run_command?'])
  expect(isPhone()).toBe(false)
})

test('?phone counts in development only', () => {
  put('location', { search: '?phone' })
  delete process.env.DEV
  expect(isPhone()).toBe(false)
  process.env.DEV = 'true'
  expect(isPhone()).toBe(true)
})

test('the computer never asks who approves; the phone does, for a yes', async () => {
  let asked = 0
  const answer = (value: boolean) => ({ ...browserPlatform(), confirmPerson: async () => (asked++, value) })
  setPlatform(answer(false))
  expect(await mayApprove('approve', 'run_command')).toBe(true)
  expect(asked).toBe(0)
  setPlatform({ ...answer(false), phone: true })
  expect(await mayApprove('approve', 'run_command')).toBe(false)
  expect(await mayApprove('deny', 'run_command')).toBe(true)
  expect(asked).toBe(1)
  setPlatform({ ...answer(true), phone: true })
  expect(await mayApprove('approve', 'run_command')).toBe(true)
})

test('turning auto mode on asks on the phone; every other mode, and the computer, do not', async () => {
  const asked: string[] = []
  const answer = (value: boolean) => ({ ...browserPlatform(), confirmPerson: async (reason: string) => (asked.push(reason), value) })
  setPlatform(answer(false))
  expect(await mayUseMode('auto')).toBe(true)
  setPlatform({ ...answer(false), phone: true })
  for (const mode of ['ask', 'plan', 'keep'] as const) expect(await mayUseMode(mode)).toBe(true)
  expect(asked).toEqual([])
  expect(await mayUseMode('auto')).toBe(false)
  expect(asked).toHaveLength(1)
  setPlatform({ ...answer(true), phone: true })
  expect(await mayUseMode('auto')).toBe(true)
})

test('an exported chat goes where the phone lets it be saved', async () => {
  const saved: string[][] = []
  setPlatform({ ...browserPlatform(), phone: true, saveFile: async (name, content) => (saved.push([name, await content.text()]), true) })
  expect(await downloadMarkdown('A/B', '# hi')).toBe('A-B.md')
  expect(saved).toEqual([['A-B.md', '# hi']])
  // Closing the save page is not an export.
  setPlatform({ ...browserPlatform(), phone: true, saveFile: async () => false })
  expect(await downloadMarkdown('A', '# hi')).toBeNull()
})

test('the back button closes what is open, then goes back, then leaves', () => {
  expect(backStep({ covered: true, path: '/', depth: 0 })).toBe('close')
  expect(backStep({ covered: false, path: '/c/1', depth: 2 })).toBe('back')
  // Opened straight from a notification: there is no page to go back to.
  expect(backStep({ covered: false, path: '/c/1', depth: 0 })).toBe('home')
  expect(backStep({ covered: false, path: '/', depth: 0 })).toBe('leave')
})

test('a reply that ends or starts waiting gives one notice', () => {
  const reply = (id: string, waiting = false) => ({ conversationId: id, replyId: `r-${id}`, waiting })
  const title = (id: string) => (id === 'a' ? 'Shop' : undefined)
  expect(replyNotices([reply('a')], [reply('a')], title)).toEqual([])
  expect(replyNotices([reply('a')], [reply('a', true)], title)).toEqual([{ title: 'Shop', body: 'Waiting for your answer.', conversationId: 'a' }])
  expect(replyNotices([reply('a', true)], [reply('a', true)], title)).toEqual([])
  expect(replyNotices([reply('a', true)], [reply('a')], title)).toEqual([])
  expect(replyNotices([reply('a'), reply('b')], [], title)).toEqual([
    { title: 'Shop', body: 'The reply is ready.', conversationId: 'a' },
    { title: 'Your chat', body: 'The reply is ready.', conversationId: 'b' },
  ])
  // It started and stopped to ask between two looks.
  expect(replyNotices([], [reply('a', true)], title)).toHaveLength(1)
})

test('the screens never import the native side', () => {
  const root = path.join(import.meta.dir, '../src')
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file))
  expect(files.length).toBeGreaterThan(50)
  expect(files.filter((file) => /from ['"](@capacitor|.*mobile\/)/.test(readFileSync(path.join(root, file), 'utf8')))).toEqual([])
})

test('shared photos wait for a message to go into', () => {
  const got: string[] = []
  const names = (files: File[]) => files.map((file) => file.name).join()
  offerFiles([new File(['1'], 'a.png')])
  offerFiles([new File(['2'], 'b.png')])
  const off = onOfferedFiles((files) => got.push(names(files)))
  expect(got).toEqual(['a.png,b.png'])
  offerFiles([new File(['3'], 'c.png')])
  off()
  offerFiles([new File(['4'], 'd.png')])
  expect(got).toEqual(['a.png,b.png', 'c.png'])
  onOfferedFiles((files) => got.push(names(files)))()
  expect(got.at(-1)).toBe('d.png')
})
