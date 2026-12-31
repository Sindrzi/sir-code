import { expect, test } from 'bun:test'

import { costLabel, tokenCount, tokenLabel } from '../src/app/lib/format'
import { contextShare, meterLabel, meterTitle, usageSections } from '../src/app/lib/usageMeter'
import type { ConversationUsage } from '../src/shared/types'
import { compactPoint } from '../src/worker/compact'
import { contextTokens, summarizeUsage, type ReplyUsageRow } from '../src/worker/usage'

const row = (over: Partial<ReplyUsageRow> = {}): ReplyUsageRow => ({
  model: 'a',
  prompt_tokens: 1_000,
  completion_tokens: 200,
  cached_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
  tool_calls: 0,
  cost: 0.01,
  ...over,
})
const none = { tokens: 0, cost: 0 }
const context = { used: 16_000, limit: 64_000 }
const usage = (rows: ReplyUsageRow[], spent = none): ConversationUsage => ({ ...summarizeUsage(rows, spent), context })
const labels = (value: ConversationUsage) => usageSections(value, (id) => id).flatMap((section) => section.rows.map((item) => item.label))
const valueOf = (value: ConversationUsage, label: string) =>
  usageSections(value, (id) => id).flatMap((section) => section.rows).find((item) => item.label === label)?.value

test('token counts are compact and never round up to "1000k"', () => {
  expect(tokenCount(0)).toBe('0')
  expect(tokenCount(812)).toBe('812')
  expect(tokenCount(1_000)).toBe('1k')
  expect(tokenCount(9_960)).toBe('10k')
  expect(tokenCount(12_400)).toBe('12k')
  expect(tokenCount(128_300)).toBe('128k')
  expect(tokenCount(999_700)).toBe('1M')
  expect(tokenCount(1_240_000)).toBe('1.2M')
  expect(tokenLabel(1)).toBe('1 token')
  expect(tokenLabel(1_250)).toBe('1.3k tokens')
})

test('replies are added up, with the last reply on its own', () => {
  const total = summarizeUsage([row({ cached_tokens: 400, tool_calls: 2 }), row({ prompt_tokens: 3_000, reasoning_tokens: 50, cost: 0.02 })], none)
  expect(total).toMatchObject({ replies: 2, toolCalls: 2, input: 4_000, output: 400, cached: 400, cacheWrite: 0, reasoning: 50, tokens: 4_400 })
  expect(total.cost).toBeCloseTo(0.03)
  expect(total.last).toEqual({ tokens: 3_200, cost: 0.02 })
  expect(total.models).toHaveLength(1)
})

test('models are listed separately, the most used first', () => {
  const total = summarizeUsage([row(), row({ model: 'b', prompt_tokens: 9_000 }), row()], none)
  expect(total.models.map((item) => [item.model, item.replies, item.tokens])).toEqual([
    ['b', 1, 9_200],
    ['a', 2, 2_400],
  ])
})

test('a reply without reported usage counts as a reply and nothing more', () => {
  const total = summarizeUsage([row(), row({ prompt_tokens: null, completion_tokens: null, cost: null, tool_calls: 3 })], none)
  expect(total.replies).toBe(2)
  expect(total.toolCalls).toBe(3)
  expect(total.tokens).toBe(1_200)
  expect(total.last).toBeNull()
  expect(total.models[0].replies).toBe(1)
})

test('what replaced replies spent stays in the total', () => {
  const total = summarizeUsage([row()], { tokens: 3_000, cost: 0.05 })
  expect(total.tokens).toBe(3_000)
  expect(total.cost).toBeCloseTo(0.05)
  expect(total.replaced?.tokens).toBe(1_800)
  expect(total.replaced?.cost).toBeCloseTo(0.04)
  // Adding fractions of a cent must not invent a replaced reply.
  expect(summarizeUsage([row({ cost: 0.1 }), row({ cost: 0.2 })], { tokens: 2_400, cost: 0.30000000000000004 }).replaced).toBeNull()
  // Older replies can hold more than the chat's own counter, which began later.
  expect(summarizeUsage([row()], none)).toMatchObject({ tokens: 1_200, cost: 0.01, replaced: null })
})

test('the context counts the summary and the messages, and its limit respects the model', () => {
  expect(contextTokens('', [])).toBe(0)
  expect(contextTokens('x'.repeat(400), [40, 0])).toBe(100 + 14 + 4)
  expect(compactPoint(64_000, 0)).toBe(64_000)
  expect(compactPoint(64_000, 200_000)).toBe(64_000)
  expect(compactPoint(200_000, 128_000)).toBe(128_000 - 25_600)
  expect(contextShare({ used: 16_000, limit: 64_000 })).toBe(25)
  expect(contextShare({ used: 90_000, limit: 64_000 })).toBe(100)
  expect(contextShare({ used: 5, limit: 0 })).toBe(0)
})

test('the meter shows only what is known', () => {
  expect(meterLabel(usage([row({ prompt_tokens: 127_800, cost: 0.42 })]))).toEqual({ tokens: '128k', cost: '$0.42' })
  expect(meterLabel(usage([row({ cost: 0 })]))).toEqual({ tokens: '1.2k', cost: null })
  expect(meterLabel(usage([row({ prompt_tokens: null, completion_tokens: null, cost: null })]))).toEqual({ tokens: 'Usage', cost: null })
  expect(meterLabel(usage([]))).toBeNull()
  expect(meterTitle(usage([row({ cost: 0.42 })]))).toBe('Chat usage: 1.2k tokens, $0.42 estimated')
  expect(meterTitle(usage([row({ prompt_tokens: null, completion_tokens: null })]))).toBe('Chat usage')
})

test('unknown figures are left out of the popover, not shown as zero', () => {
  const plain = labels(usage([row({ cost: 0 })]))
  expect(plain).toEqual(['Input', 'Output', 'Total', 'Replies'])
  const full = usage([row({ cached_tokens: 10, cache_write_tokens: 20, reasoning_tokens: 30, tool_calls: 4 }), row({ model: 'b' })], { tokens: 9_000, cost: 1 })
  expect(labels(full)).toEqual([
    'Input', 'Cached', 'Cache write', 'Output', 'Reasoning', 'Replaced replies', 'Total',
    'This chat', 'Last reply', 'Replies', 'Tool calls', 'a', 'b',
  ])
  expect(valueOf(full, 'This chat')).toBe(costLabel(1))
  expect(valueOf(full, 'Cached')).toBe('10')
})
