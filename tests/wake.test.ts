import { expect, test } from 'bun:test'

import { isInternal, wakeRequest } from '../src/worker/wake'

test('a wake request carries the internal token and its own origin', async () => {
  const request = wakeRequest('c1', 'm1')
  expect(new URL(request.url).pathname).toBe('/api/chat')
  expect(request.headers.get('origin')).toBe(new URL(request.url).origin)
  expect(isInternal(request.headers)).toBe(true)
  expect(await request.json()).toEqual({ conversationId: 'c1', notice: 'm1' })
})

test('a notice from outside is refused', () => {
  expect(isInternal(new Headers())).toBe(false)
  expect(isInternal(new Headers({ 'x-sircode-internal': 'guess' }))).toBe(false)
})
