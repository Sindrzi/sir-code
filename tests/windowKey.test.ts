import { expect, test } from 'bun:test'

// @ts-expect-error plain ESM module of the desktop app
import { keyedHeaders } from '../electron/window-key.mjs'
import { TEST_KEY } from './localKeyFixture'

const app = 'http://localhost:5173'
const given = (url: string, initiatorOrigin: string) => keyedHeaders({ url, initiatorOrigin }, { accept: '*/*' }, TEST_KEY)['x-sircode-key']

test("only the app's own page gets the key", () => {
  expect(given(`${app}/api/me`, app)).toBe(TEST_KEY)
  expect(given('http://127.0.0.1:5173/api/me', 'http://127.0.0.1:5173')).toBe(TEST_KEY)
  expect(given(`${app}/api/me`, 'http://127.0.0.1:4319')).toBeUndefined()
  expect(given(`${app}/api/me`, 'null')).toBeUndefined()
  expect(given(`${app}/api/me`, '')).toBeUndefined()
  expect(given(`${app}/favicon.svg`, app)).toBeUndefined()
  expect(given(`${app}.evil.example/api/me`, app)).toBeUndefined()
  expect(given(`${app}.evil.example/api/me`, `${app}.evil.example`)).toBeUndefined()
  expect(keyedHeaders({ url: `${app}/api/me`, initiatorOrigin: app }, { accept: '*/*' }, TEST_KEY).accept).toBe('*/*')
})

test('a page cannot pass a key of its own', () => {
  const headers = keyedHeaders({ url: `${app}/api/me`, initiatorOrigin: app }, { 'X-SirCode-Key': 'guess' }, TEST_KEY)
  expect(Object.entries(headers)).toEqual([['x-sircode-key', TEST_KEY]])
})
