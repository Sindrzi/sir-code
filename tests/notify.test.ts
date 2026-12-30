import { afterEach, expect, test } from 'bun:test'

import type { Env } from '../src/worker/env'
import { noticeFor, notifyPerson, type PersonNotice } from '../src/worker/notify'
import { TEST_KEY } from './localKeyFixture'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

test('each kind says what happened, under the name of the chat', () => {
  expect(noticeFor('done', 'Fix login', 'The login works again.')).toEqual({ title: 'Fix login', body: 'Finished: The login works again.' })
  expect(noticeFor('error', 'Fix login', 'Out of credits')).toEqual({ title: 'Fix login', body: 'Stopped with an error: Out of credits' })
  expect(noticeFor('approval', 'Fix login', 'run_command').body).toBe('Needs your permission: run_command')
  expect(noticeFor('question', 'Fix login', 'Which color?').body).toBe('Asks you: Which color?')
})

test('markdown is stripped and only the first line of text is used', () => {
  const body = (detail: string) => noticeFor('done', 'x', detail).body
  expect(body('\n## **Done** with `src/a_b_c.ts`\n\nMore text')).toBe('Finished: Done with src/a_b_c.ts')
  expect(body('- see [the docs](https://a.b/c) and ![pic](x.png)')).toBe('Finished: see the docs and pic')
  expect(body('```ts\nconst a = 1\n```\nAll *good*, __really__.')).toBe('Finished: All good, really.')
  expect(body('---\n> 1. First')).toBe('Finished: First')
  expect(body('2 * 3 * 4 = 24')).toBe('Finished: 2 * 3 * 4 = 24')
  expect(body('```\nonly code\n```')).toBe('Finished: only code')
})

test('texts stay short and never empty', () => {
  const long = noticeFor('done', 't'.repeat(300), 'word '.repeat(200))
  expect(long.title.length).toBeLessThanOrEqual(80)
  expect(long.body.length).toBeLessThanOrEqual(200)
  expect(long.body.endsWith('…')).toBe(true)
  expect(noticeFor('done', ' ', '')).toEqual({ title: 'Sir Code', body: 'Finished.' })
  expect(noticeFor('approval', 'a', '').body).toBe('Needs your permission.')
})

const notice: PersonNotice = { kind: 'done', conversationId: 'c1', title: 'Chat', body: 'Finished.' }

test('the notice is posted to the desktop service', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    return new Response('{}')
  }) as unknown as typeof fetch
  await notifyPerson({ SIRCODE_LOCAL_KEY: TEST_KEY } as Env, notice)
  await notifyPerson({ SIRCODE_FILES_URL: 'http://127.0.0.1:4419/' } as Env, notice)
  expect(calls.map((call) => call.url)).toEqual(['http://127.0.0.1:4319/notify', 'http://127.0.0.1:4419/notify'])
  expect(calls[0].init.method).toBe('POST')
  expect(new Headers(calls[0].init.headers).get('x-sircode-key')).toBe(TEST_KEY)
  expect(JSON.parse(String(calls[0].init.body))).toEqual(notice)
})

test('a missing desktop app never breaks the reply', async () => {
  globalThis.fetch = (async () => {
    throw new Error('refused')
  }) as unknown as typeof fetch
  await notifyPerson({ SIRCODE_LOCAL_KEY: TEST_KEY } as Env, notice)
})
