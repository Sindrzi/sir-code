import { beforeAll, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { EMPTY_PROFILE, MAX_PICTURE, readProfileChanges, shortName, type ProfilePage } from '../src/shared/profile'
import type { Me } from '../src/shared/types'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { profileForModel, profileText } from '../src/worker/profile'
import { buildChatPrompt } from '../src/worker/prompt'
import { account } from '../src/worker/routes/account'
import { memoryD1 } from './d1'

const db = memoryD1()
const app = new Hono<AppContext>()
app.use('*', async (c, next) => {
  c.set('db', db)
  c.set('user', { sub: 'me', name: 'You' } as never)
  await next()
})
app.route('/', account)
const ask = (path: string, init?: RequestInit) => app.request(path, init, {} as Env)
const put = (body: unknown) => ask('/profile', { method: 'PUT', body: JSON.stringify(body) })
const me = async () => (await (await ask('/me')).json()) as Me
const PNG = 'data:image/png;base64,iVBORw0KGgo='

beforeAll(() => ensureSchema(db))

test('a last name is shown by its first letter', () => {
  expect(shortName('Jan Kowalski')).toBe('Jan K')
  expect(shortName('  Jan  Maria kowalski ')).toBe('Jan K')
  expect(shortName('Zoë Żak-Łuk')).toBe('Zoë Ż')
  expect(shortName('Jan')).toBe('Jan')
  expect(shortName(' ')).toBe('')
})

test('the questions come until they are done or skipped, and each save keeps the rest', async () => {
  expect(await me()).toMatchObject({ welcome: true, user: { name: 'You', shortName: '' } })
  // Two at once, as fast clicks send them.
  await Promise.all([put({ fullName: 'Jan  Kowalski' }), put({ hobbies: ['Music', ' music ', 'Chess'] })])
  expect((await me()).welcome).toBe(true)
  expect((await me()).user).toMatchObject({ name: 'Jan', shortName: 'Jan K' })
  await put({ nickname: 'Janek', picture: PNG })
  const page = (await (await put({ done: true })).json()) as ProfilePage
  expect(page).toEqual({ ...EMPTY_PROFILE, fullName: 'Jan Kowalski', nickname: 'Janek', hobbies: ['Music', 'Chess'], picture: PNG })
  expect(await me()).toMatchObject({ welcome: false, user: { name: 'Janek', shortName: 'Jan K', picture: PNG } })
  // An empty answer takes the old one away; the questions do not come back.
  await put({ nickname: '', picture: '' })
  expect(await me()).toMatchObject({ welcome: false, user: { name: 'Jan' } })
  expect((await me()).user.picture).toBeUndefined()
})

test('the model reads the answers, never the picture, and nothing once turned off', async () => {
  await put({ nickname: 'Janek', picture: PNG, about: 'Windows 11\nRoblox' })
  const text = await profileForModel(db, 'me')
  expect(text).toBe('- First and last name: Jan Kowalski\n- Wants to be called: Janek\n- Hobbies: Music, Chess\n- Anything else: Windows 11\n  Roblox')
  const input = { context: undefined, network: undefined, acceptLanguage: '', instructions: 'Answer in Polish.', project: null, facts: [], notes: [], maxSubagentDepth: 1, maxActiveSubagents: 1 }
  const prompt = buildChatPrompt({ ...input, profile: text })
  expect(prompt.indexOf('# About the user')).toBeGreaterThan(0)
  expect(prompt.indexOf('# About the user')).toBeLessThan(prompt.indexOf('Answer in Polish.'))
  await put({ shared: false })
  expect(await profileForModel(db, 'me')).toBe('')
  expect(buildChatPrompt({ ...input, profile: '' })).not.toContain('# About the user')
  expect(profileText(EMPTY_PROFILE)).toBe('')
})

test('what does not belong in a profile is refused', async () => {
  for (const wrong of [
    null,
    {},
    { other: 1 },
    { fullName: 5 },
    { nickname: 'x'.repeat(81) },
    { hobbies: 'Music' },
    { experience: ['Never', 'A little'] },
    { hobbies: Array.from({ length: 21 }, (_, at) => `h${at}`) },
    { picture: 'https://example.com/a.png' },
    { picture: 'data:image/svg+xml;base64,PHN2Zz4=' },
    { picture: `data:image/png;base64,${'A'.repeat(MAX_PICTURE)}` },
  ])
    expect(readProfileChanges(wrong)).toHaveProperty('error')
  expect((await put({ picture: 'x' })).status).toBe(400)
})
