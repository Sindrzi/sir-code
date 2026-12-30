import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { appOrigin, currentUser, requireUser } from '../src/worker/auth'
import type { AppContext, Env } from '../src/worker/env'
import { wakeRequest } from '../src/worker/wake'
import { TEST_KEY } from './localKeyFixture'

const env = { SIRCODE_LOCAL_KEY: TEST_KEY } as Env
const app = new Hono<AppContext>()
app.use('*', requireUser)
app.all('*', (c) => c.json({ user: c.get('user').sub }))
const ask = (headers: Record<string, string>, method = 'GET', on: Env = env) => app.request('http://localhost:5173/api/private', { method, headers }, on)
const key = { 'x-sircode-key': TEST_KEY }
const origin = { origin: 'http://localhost:5173' }

test('the app always answers as its local user, with no sign-in', () => {
  expect(currentUser()).toMatchObject({ sub: 'dev-user', name: 'You' })
  expect(currentUser()).toBe(currentUser())
})

test('the app origin follows the request and does not need auth configuration', () => {
  expect(appOrigin(new Request('https://app.example.test/path'))).toBe('https://app.example.test')
  expect(appOrigin(new Request('http://localhost:5173/'))).toBe('http://localhost:5173')
})

test('/api refuses a caller without the key', async () => {
  for (const headers of [{}, { 'x-sircode-key': 'b'.repeat(64) }, { 'x-sircode-key': '' }, { 'x-sircode-key': TEST_KEY.slice(1) }] as Record<string, string>[]) {
    for (const method of ['GET', 'POST']) {
      const refused = await ask({ ...origin, ...headers }, method)
      expect(refused.status).toBe(401)
      expect(await refused.json()).toMatchObject({ error: 'locked' })
    }
  }
  const mine = await ask(key)
  expect(mine.status).toBe(200)
  expect(await mine.json()).toEqual({ user: 'dev-user' })
  expect(mine.headers.get('Cache-Control')).toBe('private, no-store')
})

test('a Worker without a key stays closed', async () => {
  for (const headers of [{}, { 'x-sircode-key': '' }] as Record<string, string>[]) {
    const closed = await ask(headers, 'GET', {} as Env)
    expect(closed.status).toBe(503)
    expect(await closed.json()).toMatchObject({ error: 'no-key' })
  }
})

test('the key does not replace the origin check', async () => {
  for (const foreign of ['https://foreign.example', '']) expect((await ask({ ...key, origin: foreign }, 'POST')).status).toBe(403)
  expect((await ask({ ...key, ...origin }, 'POST')).status).toBe(200)
})

test('a chat woken from inside needs no key', async () => {
  const wake = wakeRequest('c', 'n')
  expect((await app.request(wake, {}, env)).status).toBe(200)
  expect((await ask({ ...origin, 'x-sircode-internal': 'guess' }, 'POST')).status).toBe(401)
})
