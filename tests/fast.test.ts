// Fast, as each provider wants it asked for, what it costs, and the usual
// speed when it is not to be had.
import { expect, test } from 'bun:test'

import { costLimitFrom, fastPrice, fastWords, persistentParts } from '../src/app/lib/modelModes'
import type { TokenUsage } from '../src/shared/types'
import { capabilitiesOf, complete, requestCost, type ModelTarget, type Piece } from '../src/worker/ai'
import { claudeCapabilities, claudeDetails, claudeModels } from '../src/worker/claudeModels'
import type { Env } from '../src/worker/env'
import { claudeAgentFast, fastOffer } from '../src/worker/modes'
import { createSpeedMeter, readSpeed } from '../src/worker/speed'
import { chatgptServer } from './chatgptFixture'
import { answer, CLAUDE, CLAUDE_KEY, claudeServer, refused } from './claudeFixture'
import { asOpenAI, modelServer, OPENAI, sse } from './modelFixture'

const byKey = (provider: ModelTarget['provider'], model: string, baseUrl: string): ModelTarget => ({ id: `p:c1/${model}`, model, baseUrl, apiKey: 'stand-in', kind: 'compatible', provider })
async function ask(env: Env, model: ModelTarget, more: { effort?: string; fast?: boolean } = {}) {
  const pieces: Piece[] = []
  for await (const piece of complete(env, { model, messages: [{ role: 'user', content: 'Hi' }], fast: true, ...more })) pieces.push(piece)
  return { pieces, notices: pieces.flatMap((piece) => (piece.kind === 'notice' ? [piece] : [])), usage: pieces.findLast((piece) => piece.kind === 'usage')?.usage as TokenUsage }
}
const spoke = (service_tier?: string) => sse({ type: 'response.output_text.delta', delta: 'Hi' }, { type: 'response.completed', response: { ...(service_tier ? { service_tier } : {}), usage: { input_tokens: 1_000, output_tokens: 100 } } })

async function withOpenAI(run: (server: ReturnType<typeof modelServer>) => Promise<void>, options: Parameters<typeof modelServer>[0] = {}) {
  const server = modelServer(options)
  const restore = asOpenAI(server)
  try {
    await run(server)
  } finally {
    restore()
    server.close()
  }
}

test('OpenAI: a tier in the request, and the price of the tier it was served at', async () => {
  let tier = 'priority'
  await withOpenAI(
    async (server) => {
      const astra = byKey('openai', 'gpt-6.3-astra', OPENAI)
      const known = (await capabilitiesOf(server.env, astra))!
      const fast = await ask(server.env, astra, { effort: 'high' })
      expect(server.sent[0]!.body).toMatchObject({ service_tier: 'priority', reasoning: { effort: 'high' } })
      expect(fast.usage.fast).toBe(true)
      expect(requestCost(known, fast.usage)).toBeCloseTo((1_000 * 16 + 100 * 80) / 1e6, 9)
      // Too much at once: OpenAI answers at the usual speed, and for the usual price.
      tier = 'default'
      const slowed = await ask(server.env, astra)
      expect(slowed.usage.fast).toBe(false)
      expect(requestCost(known, slowed.usage)).toBeCloseTo((1_000 * 8 + 100 * 40) / 1e6, 9)
      const usual = await ask(server.env, astra, { fast: false })
      expect(server.sent[2]!.body.service_tier).toBeUndefined()
      expect(usual.usage.fast).toBeUndefined()
      // A long request costs twice as much, like a short one.
      expect(requestCost(known, { prompt: 300_000, completion: 1_000, fast: true })).toBeCloseTo((300_000 * 32 + 1_000 * 120) / 1e6, 6)
      expect(fastOffer(known.fast!, known.cost)).toEqual({ times: 2, price: { input: 16, output: 80 } })
    },
    { answer: () => spoke(tier) },
  )
})

test('OpenAI at its limit: the same request at the usual speed, said once', async () => {
  await withOpenAI(
    async (server) => {
      const { notices, usage } = await ask(server.env, byKey('openai', 'gpt-6.3-astra', OPENAI), { effort: 'high' })
      expect(notices).toEqual([{ kind: 'notice', about: 'fast', text: 'Fast is at its limit right now, so the rest of this reply is written at the usual speed and price.' }])
      expect(server.sent.at(-1)!.body).toMatchObject({ reasoning: { effort: 'high' } })
      expect(server.sent.at(-1)!.body.service_tier).toBeUndefined()
      expect(usage.fast).toBeUndefined()
    },
    { answer: ({ body }) => (body.service_tier ? Response.json({ error: { code: 'rate_limit_exceeded', message: 'Slow down.' } }, { status: 429 }) : spoke()) },
  )
})

test('a server in place of OpenAI, and a model without it, are not asked for Fast', async () => {
  await withOpenAI(async (server) => {
    for (const target of [byKey('openai', 'gpt-6.3-astra', server.base), byKey('openai', 'gpt-6-luna', OPENAI), byKey('groq', 'openai/gpt-oss-120b', server.base)]) {
      const { usage } = await ask(server.env, target)
      expect(server.sent.at(-1)!.body.service_tier).toBeUndefined()
      expect(usage?.fast).toBeUndefined()
    }
  })
})

test('OpenRouter passes it on to the makers, at their prices', async () => {
  await withOpenAI(async (server) => {
    const fastOf = async (model: string) => (await capabilitiesOf(server.env, byKey('openrouter', model, server.base)))?.fast
    expect(await fastOf('openai/gpt-6.3-astra')).toMatchObject({ body: { service_tier: 'priority' }, price: { input: 16, output: 80 } })
    expect(await fastOf('anthropic/claude-opus-5.5')).toMatchObject({ body: { service_tier: 'priority' }, price: { input: 8, output: 40 }, upTo: 2.5 })
    for (const none of ['openai/gpt-4.1', 'openai/gpt-6.3-astra:free', 'anthropic/claude-opus-5.6', 'tencent/hy4-flash']) expect(await fastOf(none)).toBeUndefined()
  })
})

test('Claude: a speed in the request, without another try when it is at its limit', async () => {
  const server = claudeServer()
  try {
    const details = claudeDetails(await claudeModels(CLAUDE_KEY))
    const claude = (model: string, baseUrl = CLAUDE): ModelTarget => ({ id: `p:c/${model}`, baseUrl, apiKey: CLAUDE_KEY, model, kind: 'anthropic', provider: 'anthropic', known: claudeCapabilities(details, model) })
    const env = {} as Env
    const say = () => answer([{ text: ['Hi'] }], { usage: { input_tokens: 1_000, output_tokens: 100, speed: 'fast' } as never })
    server.answers = [say]
    const { usage } = await ask(env, claude('claude-opus-5-5'))
    expect(server.asked[0]!.body.speed).toBe('fast')
    expect(server.asked[0]!.headers.get('anthropic-beta')).toBeNull()
    expect(usage.fast).toBe(true)
    expect(requestCost((await capabilitiesOf(env, claude('claude-opus-5-5')))!, usage)).toBeCloseTo((1_000 * 8 + 100 * 40) / 1e6, 9)
    // The older one is a preview, which a header lets in.
    server.answers = [say]
    await ask(env, claude('claude-opus-5'))
    expect(server.asked[1]!.headers.get('anthropic-beta')).toBe('fast-mode-2026-02-01')
    server.answers = [() => refused(429, 'rate_limit_error', 'Fast is full.', { headers: { 'retry-after': '1' } }), say]
    const before = performance.now()
    const full = await ask(env, claude('claude-opus-5-5'))
    expect(performance.now() - before).toBeLessThan(900)
    expect(full.notices.map(({ about }) => about)).toEqual(['fast'])
    expect(server.asked.map(({ body }) => body.speed)).toEqual(['fast', 'fast', 'fast', undefined])
    // The newest Opus does not have it.
    expect((await capabilitiesOf(env, claude('claude-opus-5-6')))?.fast).toBeUndefined()
    expect((await capabilitiesOf(env, claude('claude-opus-5-5', 'https://proxy.example')))?.fast).toBeUndefined()
  } finally {
    server.close()
  }
})

test('ChatGPT: paid from the plan, and left out when the account does not take it', async () => {
  const server = chatgptServer()
  try {
    const target = (model: string): ModelTarget => ({ id: `cg:${model}`, model, baseUrl: OPENAI, apiKey: 'made-up-token', kind: 'chatgpt', provider: 'openai' })
    const env = { MODELS_CATALOG_URL: `${server.origin}/api.json` } as Env
    const known = (await capabilitiesOf(env, target('gpt-6.3-astra')))!
    expect(fastOffer(known.fast!, known.cost)).toEqual({ times: 2, from: 'plan' })
    expect((await capabilitiesOf(env, target('gpt-6-luna')))!.fast?.planTimes).toBe(2.5)
    expect((await capabilitiesOf(env, target('gpt-5.4')))?.fast).toBeUndefined()
    expect(known.persistent).toBeUndefined()
    // The stand-in keeps to the documented list of fields, which does not name this one.
    server.state.answer = ({ body }) => (body.service_tier ? undefined : spoke())
    const { notices, usage } = await ask(env, target('gpt-6-luna'))
    expect(server.sent[0]!.body.service_tier).toBe('priority')
    expect(server.sent.at(-1)!.body.service_tier).toBeUndefined()
    expect(notices.map(({ about }) => about)).toEqual(['fast'])
    expect(usage.fast).toBeUndefined()
  } finally {
    server.close()
  }
})

test('Claude Agent pays for it with credits, at the prices of the model behind the name', () => {
  const usual = { input: 0, cached: 0, output: 0 }
  expect(fastOffer(claudeAgentFast('claude-opus-5-5[1m]')!, usual)).toEqual({ price: { input: 8, output: 40 }, from: 'credits', upTo: 2.5 })
  expect(fastOffer(claudeAgentFast('opus')!, usual)).toEqual({ from: 'credits', upTo: 2.5 })
})

test('what Fast did and cost stays with a reply, and a broken count does not', async () => {
  const meter = createSpeedMeter()
  const saved = { ...meter.result(), fast: { asked: 2, served: 1, extra: 0.01 } }
  expect(readSpeed(JSON.stringify(saved))).toEqual(saved)
  expect(readSpeed(JSON.stringify({ ...saved, fast: { asked: 'x', served: 1 } }))).toBeUndefined()
})

test('the picker says what Fast costs and brings', () => {
  const usual = { input: 8, output: 40 }
  expect(fastWords({ times: 2, price: { input: 16, output: 80 }, measured: { usual: 41.2, fast: 92 } }, usual)).toEqual({
    cost: '2× the price: $16 in and $80 out per million tokens, instead of $8 and $40.',
    gain: 'Answers sooner. OpenAI gives no number for how much.',
    own: 'In your replies: 92 tok/s with Fast, 41 tok/s without (2.2×).',
  })
  expect(fastWords({ times: 2.5, from: 'plan' }).cost).toBe('Uses 2.5× as much of your ChatGPT plan.')
  expect(fastWords({ from: 'credits', upTo: 2.5 })).toMatchObject({ cost: 'Paid from your Claude usage credits, also while your plan has some left.', gain: 'Up to 2.5× as many tokens a second, says Anthropic.' })
  expect([fastPrice({ times: 2 }), fastPrice({ times: 2.5, from: 'plan' }), fastPrice({ from: 'credits' })]).toEqual(['2× price', '2.5× plan use', 'usage credits'])
})

test('a highest cost as people type it', () => {
  expect(['', ' 5 ', '$2.50', '2,5 $', '0', '-1', 'five', '1e9', '20000'].map(costLimitFrom)).toEqual([0, 5, 2.5, 2.5, null, null, null, null, null])
})

test('the line of a persistent reply', () => {
  const state = { since: 0, deadline: 24 * 3_600_000, tokens: 12_345, cost: 1.234 }
  expect(persistentParts({ ...state, costLimit: 5 }, 20 * 60_000)).toEqual(['20 min so far', '23 h 40 min left', '12,345 tokens', '$1.23 of $5'])
  expect(persistentParts({ ...state, deadline: 0, tokens: 0, cost: 0 }, 0)).toEqual(['0 min so far', '0 tokens', '$0'])
})
