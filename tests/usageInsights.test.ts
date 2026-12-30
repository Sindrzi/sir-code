import { expect, test } from 'bun:test'

import { helperGroup, usageInsights, type InsightInput, type ReplySpend, type SideSpend } from '../src/worker/usageInsights'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 21, 12)
let n = 0
const reply = (over: Partial<ReplySpend> = {}): ReplySpend => ({
  id: `r${++n}`, chat: 'c1', chatTitle: 'Login page', at: NOW - HOUR, ms: 0, model: 'glm', effort: '', source: '', replaced: false,
  prompt: 10_000, completion: 0, cached: 0, reasoning: 0, cost: 0, requests: 1, firstPrompt: 10_000, firstCached: 0, peakPrompt: 10_000, ordinal: 1, previousAt: null, ...over,
})
const helper = (over: Partial<SideSpend> = {}): SideSpend => ({
  id: `s${++n}`, chat: 'c1', kind: 'helper', title: 'General', at: NOW - HOUR, model: 'glm', effort: '', prompt: 10_000, completion: 0, cached: 0, reasoning: 0, cost: 0, ...over,
})
const run = (over: Partial<InsightInput>) =>
  usageInsights({ replies: [], sides: [], tools: [], categories: [], models: [], compactTokens: 200_000, pinned: [], currentChat: null, partial: false, ...over })
const find = (result: ReturnType<typeof run>, id: string) => result.contributors.find((item) => item.id === id)

test('nothing spent gives nothing to show', () => {
  expect(run({})).toEqual({ basis: 'tokens', contributors: [], partial: false })
  expect(run({ replies: [reply({ prompt: 0 })] }).contributors).toEqual([])
})

test('a subagent is named with its share of the period', () => {
  const result = run({ replies: [reply({ prompt: 31_000 })], sides: [helper({ prompt: 40_000 }), helper({ prompt: 29_000 })] })
  const general = find(result, 'helper:general')!
  expect(general.label).toBe('Subagent “General”')
  expect(general.percent).toBeCloseTo(69)
  expect(general.detail).toContain('2 runs')
  expect(general.detail).toContain('35k')
})

test('numbered subagents and history researchers are one group', () => {
  expect(helperGroup('Worker 1')).toBe('Worker')
  expect(helperGroup('Worker #2')).toBe('Worker')
  expect(helperGroup('History research: what did we say')).toBe('History research')
  expect(helperGroup('42')).toBe('42')
})

test('many small subagents are shown together', () => {
  const sides = Array.from({ length: 12 }, (_, i) => helper({ title: `Task ${'abcdefghijkl'[i]}`, prompt: 5_000 }))
  const result = run({ replies: [reply({ prompt: 40_000 })], sides })
  expect(result.contributors.filter((item) => item.id.startsWith('helper:'))).toEqual([])
  expect(find(result, 'helpers')!.percent).toBeCloseTo(60)
  expect(find(result, 'helpers')!.detail).toContain('12 runs')
})

test('cost is the measure when the prices are known, and tokens with cached at a tenth otherwise', () => {
  const priced = run({ replies: [reply({ cost: 0.01 })], sides: [helper({ cost: 0.03, prompt: 10 })] })
  expect(priced.basis).toBe('cost')
  expect(find(priced, 'helper:general')!.percent).toBeCloseTo(75)
  // 10k fresh against 100k cached: the same weight.
  const tokens = run({ replies: [reply()], sides: [helper({ prompt: 100_000, cached: 100_000 })] })
  expect(tokens.basis).toBe('tokens')
  expect(find(tokens, 'helper:general')!.percent).toBeCloseTo(50)
})

test('a small unpriced part does not throw the prices away; a large one does', () => {
  expect(run({ replies: [reply({ prompt: 99_000, cost: 1 }), reply({ prompt: 1_000 })] }).basis).toBe('cost')
  expect(run({ replies: [reply({ cost: 1 }), reply()] }).basis).toBe('tokens')
})

test('long contexts say how many, how large, and what autocompact would have cut', () => {
  const long = [reply({ prompt: 200_000, firstPrompt: 200_000, peakPrompt: 200_000 }), reply({ prompt: 300_000, firstPrompt: 150_000, peakPrompt: 150_000, requests: 2 })]
  const result = run({ replies: [...long, reply({ prompt: 500_000, firstPrompt: 50_000, peakPrompt: 50_000, requests: 10 })] })
  const item = find(result, 'long-context')!
  expect(item.percent).toBeCloseTo(50)
  expect(item.detail).toBe('2 replies carried more than 100k tokens of context, the largest 200k.')
  expect(item.action).toEqual({ kind: 'autocompact', tokens: 100_000 })
  // (200k - 100k) x 1 request + (150k - 100k) x 2 requests = 200k of 1M.
  expect(item.estimate!.percent).toBeCloseTo(20)
  expect(item.tip).toContain('/autocompact 100k')
  expect(item.tip).toContain('200k')
})

test('a context that grew inside one reply is not promised a saving from autocompact', () => {
  const grown = reply({ prompt: 400_000, firstPrompt: 40_000, peakPrompt: 180_000, requests: 4 })
  const already = find(run({ replies: [grown], compactTokens: 64_000 }), 'long-context')!
  expect(already.action).toBeUndefined()
  expect(already.estimate).toBeUndefined()
  expect(already.tip).toContain('inside a single reply')
  expect(find(run({ replies: [grown] }), 'long-context')!.estimate).toBeUndefined()
})

test('the sum of a reply’s requests is not mistaken for its context', () => {
  // An older row: several requests, sizes not recorded.
  expect(find(run({ replies: [reply({ prompt: 900_000, requests: 0, firstPrompt: 0, peakPrompt: 0 })] }), 'long-context')).toBeUndefined()
})

test('long chats offer /clear here, and a way there from another chat', () => {
  const replies = [reply({ ordinal: 45, firstPrompt: 60_000, prompt: 60_000, cached: 0 }), reply({ chat: 'c2', prompt: 20_000, firstPrompt: 20_000 })]
  const here = find(run({ replies, currentChat: 'c1' }), 'long-chat')!
  expect(here.percent).toBeCloseTo(75)
  expect(here.detail).toContain('“Login page”')
  expect(here.detail).toContain('45')
  expect(here.action).toEqual({ kind: 'clear' })
  expect(find(run({ replies, currentChat: 'c2' }), 'long-chat')!.action).toEqual({ kind: 'open-chat', id: 'c1', title: 'Login page' })
  // Long, but nothing much is carried along.
  expect(find(run({ replies: [reply({ ordinal: 80 })] }), 'long-chat')).toBeUndefined()
})

test('a cold cache after a break counts only what was read again', () => {
  const warm = reply({ at: NOW - 3 * HOUR, prompt: 50_000, firstPrompt: 50_000, cached: 45_000, firstCached: 45_000 })
  const cold = reply({ at: NOW - HOUR, previousAt: NOW - 3 * HOUR, ordinal: 2, prompt: 60_000, firstPrompt: 60_000, cached: 0, firstCached: 0 })
  const item = find(run({ replies: [warm, cold] }), 'cold-cache')!
  // 60k fresh of 5k + 4.5k + 60k.
  expect(item.percent).toBeCloseTo((60 / 69.5) * 100)
  expect(item.detail).toContain('1 reply')
  expect(item.detail).toContain('60k')
  // Without a break, or on a model that never reports a cache, nothing is claimed.
  expect(find(run({ replies: [warm, { ...cold, previousAt: cold.at - 60_000 }] }), 'cold-cache')).toBeUndefined()
  expect(find(run({ replies: [cold] }), 'cold-cache')).toBeUndefined()
  // The time a long reply took is not a break.
  expect(find(run({ replies: [warm, { ...cold, ms: 2 * HOUR }] }), 'cold-cache')).toBeUndefined()
})

test('tool results are counted once, never above the fresh input', () => {
  const a = reply({ prompt: 100_000, cached: 0 })
  const item = find(run({ replies: [a], tools: [{ reply: a.id, name: 'read_file', calls: 4, tokens: 30_000, largest: 18_000 }] }), 'tool-results')!
  expect(item.percent).toBeCloseTo(30)
  expect(item.label).toBe('Results of read_file')
  expect(item.detail).toContain('4 results')
  expect(item.detail).toContain('18k')
  expect(find(run({ replies: [a], tools: [{ reply: a.id, name: 'read_file', calls: 1, tokens: 900_000, largest: 900_000 }] }), 'tool-results')!.percent).toBeCloseTo(100)
})

test('pinned tools nobody called can be unpinned', () => {
  const replies = Array.from({ length: 10 }, () => reply({ prompt: 20_000, requests: 2 }))
  const categories = [
    { id: 'browser', name: 'Browser panel', tokens: 2_000, tools: ['web_open'] },
    { id: 'memory', name: 'Memory', tokens: 3_000, tools: ['read_note'] },
  ]
  const tools = [{ reply: replies[0].id, name: 'read_note', calls: 1, tokens: 0, largest: 0 }]
  const item = find(run({ replies, categories, tools, pinned: ['browser', 'memory'] }), 'unused-tools')!
  // 2k tokens in each of 20 requests, of 200k.
  expect(item.percent).toBeCloseTo(20)
  expect(item.action).toEqual({ kind: 'unpin', categories: ['browser'], names: ['Browser panel'] })
  expect(item.estimate!.percent).toBeCloseTo(20)
  // Too few replies to call it unused.
  expect(find(run({ replies: replies.slice(0, 3), categories, pinned: ['browser'] }), 'unused-tools')).toBeUndefined()
})

test('thinking at a high effort is the thinking, not the whole reply', () => {
  const item = find(run({ replies: [reply({ effort: 'max', prompt: 50_000, completion: 50_000, reasoning: 40_000 }), reply({ effort: 'low', prompt: 0, completion: 0, reasoning: 0 })] }), 'thinking')!
  expect(item.percent).toBeCloseTo(40)
  expect(item.detail).toContain('40k')
  expect(item.action).toEqual({ kind: 'effort', effort: 'medium' })
})

test('a cheaper model is offered with the same tokens at its price', () => {
  const models = [
    { id: 'glm', name: 'GLM', price: { input: 1, cached: 0.1, output: 4 } },
    { id: 'flash', name: 'Flash', price: { input: 0.25, cached: 0.025, output: 1 } },
    { id: 'free', name: 'Free', price: { input: 0, cached: 0, output: 0 } },
  ]
  const item = find(run({ models, replies: [reply({ prompt: 1_000_000, cost: 1 })] }), 'model')!
  expect(item.label).toBe('GLM')
  expect(item.percent).toBeCloseTo(100)
  expect(item.estimate!.percent).toBeCloseTo(75)
  expect(item.action).toEqual({ kind: 'model', model: 'flash', name: 'Flash' })
  expect(find(run({ models, replies: [reply({ model: 'flash', cost: 1 })] }), 'model')).toBeUndefined()
})

test('wake-ups, chats the agent started and regenerated replies are counted apart', () => {
  const result = run({ replies: [reply({ source: 'task' }), reply({ source: 'launch', chat: 'c3' }), reply({ replaced: true }), reply()] })
  expect(find(result, 'wake')!.percent).toBeCloseTo(25)
  expect(find(result, 'launch')!.percent).toBeCloseTo(25)
  expect(find(result, 'replaced')!.percent).toBeCloseTo(25)
})

test('at most five, the largest first, and nothing under five percent', () => {
  const result = run({
    replies: [
      reply({ prompt: 300_000, firstPrompt: 300_000, peakPrompt: 300_000, ordinal: 60, source: 'task', effort: 'max' }),
      reply({ replaced: true, prompt: 100_000, firstPrompt: 100_000, peakPrompt: 100_000 }), reply({ source: 'launch', prompt: 90_000 }), reply({ prompt: 9_000 }),
    ],
    sides: [helper({ prompt: 80_000 }), helper({ title: 'Tiny', prompt: 500 })],
  })
  expect(result.contributors).toHaveLength(5)
  const shares = result.contributors.map((item) => item.percent)
  expect(shares).toEqual([...shares].sort((a, b) => b - a))
  expect(shares.reduce((sum, share) => sum + share, 0)).toBeGreaterThan(100)
  expect(find(result, 'helper:tiny')).toBeUndefined()
})

test('tools a chat opened count from then on, unless it used them', () => {
  const early = reply({ at: NOW - 3 * HOUR })
  const replies = [early, reply({ prompt: 20_000, requests: 2 }), reply({ chat: 'c2' })]
  const categories = [{ id: 'browser/act', name: 'Browser: act', tokens: 4_000, tools: ['web_click'] }]
  const opened = [{ chat: 'c1', category: 'browser/act', at: early.at }]
  // 4k in each of 2 requests, of 40k.
  expect(find(run({ replies, categories, opened }), 'opened-tools')!.percent).toBeCloseTo(20)
  const tools = [{ reply: early.id, name: 'web_click', calls: 1, tokens: 10, largest: 10 }]
  expect(find(run({ replies, categories, opened, tools }), 'opened-tools')).toBeUndefined()
})

test('goals: the replies they start and the judge are one line', () => {
  const result = run({ replies: [reply({ source: 'goal' }), reply({ source: 'goal' }), reply()], sides: [helper({ kind: 'goal', title: '' })] })
  expect(find(result, 'goal')!.percent).toBeCloseTo(75)
  expect(find(result, 'goal')!.detail).toContain('2 replies')
})
