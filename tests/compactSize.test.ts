import { expect, test } from 'bun:test'

import { compactLabel, MAX_COMPACT_TOKENS, parseCompactSize } from '../src/shared/config'

test('sizes people type', () => {
  expect(parseCompactSize('400k')).toBe(400_000)
  expect(parseCompactSize('100K')).toBe(100_000)
  expect(parseCompactSize('1m')).toBe(1_000_000)
  expect(parseCompactSize('1,5m')).toBe(1_500_000)
  expect(parseCompactSize('250000')).toBe(250_000)
  expect(parseCompactSize('250 000')).toBe(250_000)
  expect(parseCompactSize('100,000')).toBe(100_000)
  expect(parseCompactSize('64k tokens')).toBe(64_000)
  expect(parseCompactSize('off')).toBe(MAX_COMPACT_TOKENS)
})
test('sizes that make no sense are refused', () => {
  for (const text of ['', 'abc', '-5k', '0', '5', '4k', '99m', '1k2']) expect(parseCompactSize(text)).toBeNull()
})
test('labels keep the size that was set', () => {
  expect(compactLabel(400_000)).toBe('400k')
  expect(compactLabel(1_500_000)).toBe('1.5M')
  expect(compactLabel(1_000_000)).toBe('1M')
})
