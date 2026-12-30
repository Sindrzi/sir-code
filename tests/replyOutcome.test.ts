import { expect, test } from 'bun:test'
import { keepStoppedReply } from '../src/worker/replyOutcome'

test('a stop with nothing done leaves no empty reply behind', () => {
  expect(keepStoppedReply('', [], 0)).toBe(false)
  expect(keepStoppedReply('   ', [], 0)).toBe(false)
})
test('a stop after thinking or tool work keeps the reply', () => {
  expect(keepStoppedReply('', [{ kind: 'thought' }], 0)).toBe(true)
  expect(keepStoppedReply('', [], 1)).toBe(true)
})
test('a stop with text keeps the reply', () => {
  expect(keepStoppedReply('Hi', [], 0)).toBe(true)
})
