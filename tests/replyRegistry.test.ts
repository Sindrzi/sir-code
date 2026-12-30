import { expect, test } from 'bun:test'

import type { ChatEvent } from '../src/shared/types'
import { createRegistry } from '../src/worker/replyRegistry'

const delta = (text: string): ChatEvent => ({ type: 'delta', text })

test('a late reader gets the buffer then live events', () => {
  const replies = createRegistry()
  const entry = replies.begin('c1', 'r1')
  replies.push('r1', delta('a'))
  replies.push('r1', delta('b'))
  expect(entry.events.slice(0)).toEqual([delta('a'), delta('b')])
  replies.push('r1', delta('c'))
  expect(entry.events.slice(2)).toEqual([delta('c')])
})

test('stop asks the running reply to end', () => {
  const replies = createRegistry()
  const entry = replies.begin('c1', 'r1')
  expect(replies.stop('c1')).toBe(true)
  expect(entry.stopRequested).toBe(true)
  expect(replies.stop('c2')).toBe(false)
})

test('one reply per conversation', () => {
  const replies = createRegistry()
  replies.begin('c1', 'r1')
  expect(() => replies.begin('c1', 'r2')).toThrow()
  replies.begin('c2', 'r3')
  expect(replies.running().map((entry) => entry.conversationId)).toEqual(['c1', 'c2'])
})

test('end clears the entry and tells its readers', () => {
  const replies = createRegistry()
  const entry = replies.begin('c1', 'r1')
  replies.end('r1')
  expect(replies.current('c1')).toBeNull()
  expect(entry.ended).toBe(true)
  // What was said stays readable for whoever is still catching up.
  replies.push('r1', delta('late'))
  expect(entry.events).toEqual([])
  replies.begin('c1', 'r2')
  replies.end('r1')
  expect(replies.current('c1')?.replyId).toBe('r2')
})

test('a call can be sent to the background once it runs', () => {
  const replies = createRegistry()
  const entry = replies.begin('c1', 'r1')
  expect(replies.detach('r1', 'call')).toBe(false)
  entry.detachable.add('call')
  expect(replies.detach('r1', 'call')).toBe(true)
  expect(entry.detached.has('call')).toBe(true)
  expect(replies.detach('r9', 'call')).toBe(false)
})
