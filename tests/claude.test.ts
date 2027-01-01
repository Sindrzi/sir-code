// One round with Claude: what is sent, what comes back as pieces, and what each
// ending says. Recorded streams come from a stand-in through the real SDK.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { DEFAULT_EFFORT } from '../src/shared/config'
import type { ToolCall } from '../src/shared/types'
import { AiError, complete, type ChatMessage, type ModelTarget, type Piece } from '../src/worker/ai'
import { claudeCapabilities, claudeDetails, claudeModels } from '../src/worker/claudeModels'
import type { Env } from '../src/worker/env'
import { createSpeedMeter } from '../src/worker/speed'
import type { ToolDef } from '../src/worker/tools'
import { answer, claudeServer, CLAUDE, CLAUDE_KEY, refused, type Part } from './claudeFixture'

let server: ReturnType<typeof claudeServer>
let details = ''
beforeEach(async () => {
  server = claudeServer()
  details ||= claudeDetails(await claudeModels(CLAUDE_KEY))
})
afterEach(() => server.close())

const target = (model = 'claude-opus-5-6', more: Partial<ModelTarget> = {}): ModelTarget => ({ id: `p:c/${model}`, baseUrl: CLAUDE, apiKey: CLAUDE_KEY, model, kind: 'anthropic', provider: 'anthropic', known: claudeCapabilities(details, model), ...more })
const tool = (name: string, properties: object = { path: { type: 'string' } }, required = Object.keys(properties)): ToolDef => ({ type: 'function', function: { name, description: `Does ${name}.`, parameters: { type: 'object', properties, required } } })
const READ = tool('read_file')
const HI: ChatMessage[] = [{ role: 'system', content: 'You are Sir Code.' }, { role: 'user', content: 'Hi' }]
type Input = Partial<Omit<Parameters<typeof complete>[1], 'model'>> & { model?: ModelTarget }

/** Asks once; the error, if any, comes with the pieces before it. */
async function ask({ model = target(), messages = HI, ...more }: Input = {}) {
  const pieces: Piece[] = []
  let calls: ToolCall[] = []
  let error: AiError | undefined
  const work = complete({} as Env, { model, messages, ...more })
  try {
    for (;;) {
      const step = await work.next()
      if (step.done) {
        calls = step.value
        break
      }
      pieces.push(step.value)
    }
  } catch (caught) {
    if (!(caught instanceof AiError)) throw caught
    error = caught
  }
  const joined = (kind: 'text' | 'reasoning') => pieces.map((piece) => (piece.kind === kind ? piece.text : '')).join('')
  return { pieces, calls, error, text: joined('text'), thought: joined('reasoning'), wire: pieces.find((piece) => piece.kind === 'wire')?.content, usage: pieces.find((piece) => piece.kind === 'usage'), sent: server.asked.at(-1)?.body }
}
const say = (text = 'Hello') => () => answer([{ text: [text] }])
const use = (input = '{"path":"a.txt"}', name = 'read_file', id = 'toolu_1'): Part => ({ tool: name, id, input: [input.slice(0, 7), input.slice(7)] })

test('text and thinking come as they are written, and the blocks once at the end', async () => {
  server.answers = [() => answer([{ thinking: ['Let ', 'me see.'], signature: 'abc' }, { text: ['Hel', 'lo'] }], { usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 40, output_tokens: 30, thinking_tokens: 12 } })]
  const { pieces } = await ask()
  expect(pieces).toEqual([
    { kind: 'reasoning', text: 'Let ' },
    { kind: 'reasoning', text: 'me see.' },
    { kind: 'text', text: 'Hel' },
    { kind: 'text', text: 'lo' },
    { kind: 'usage', usage: { prompt: 145, completion: 30, cached: 100, cacheWrite: 40, reasoning: 12 } },
    { kind: 'wire', content: [{ type: 'thinking', thinking: 'Let me see.', signature: 'abc' }, { type: 'text', text: 'Hello' }] },
  ])
})

test('the request: the key, a stream, the longest reply, readable thinking and no fallback', async () => {
  server.answers = [say()]
  const { sent } = await ask({ tools: [READ] })
  expect(server.asked[0]!.headers.get('authorization')).toBe(`Bearer ${CLAUDE_KEY}`)
  expect(sent).toEqual({
    model: 'claude-opus-5-6',
    max_tokens: 128_000,
    stream: true,
    system: [{ type: 'text', text: 'You are Sir Code.', cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi', cache_control: { type: 'ephemeral' } }] }],
    tools: [{ name: 'read_file', description: 'Does read_file.', input_schema: READ.function.parameters, eager_input_streaming: true }],
    thinking: { type: 'adaptive', display: 'summarized' },
  })
})

test('an own address gets no field that only Anthropic itself is sure to know', async () => {
  server.answers = [say()]
  const { sent, text } = await ask({ model: target('claude-opus-5-6', { baseUrl: server.origin }), tools: [READ] })
  expect(text).toBe('Hello')
  expect(sent.tools[0]).not.toHaveProperty('eager_input_streaming')
})

test('every level and Off are sent as the model takes them', async () => {
  const cases: [string, string | undefined, object][] = [
    ['claude-opus-5-6', DEFAULT_EFFORT, { thinking: { type: 'adaptive', display: 'summarized' } }],
    ['claude-opus-5-6', 'max', { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'max' } }],
    // It cannot be switched off, so nothing it refuses is sent.
    ['claude-opus-5-6', 'none', { thinking: { type: 'adaptive', display: 'summarized' } }],
    ['claude-sonnet-5-5', 'none', { thinking: { type: 'between_tools' } }],
    ['claude-sonnet-5', 'none', { thinking: { type: 'disabled' } }],
    ['claude-haiku-5-5', 'low', { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'low' } }],
    // Older ones do not know adaptive thinking.
    ['claude-opus-4-5-20251101', 'high', { output_config: { effort: 'high' } }],
    ['claude-opus-4-5-20251101', 'none', { thinking: { type: 'disabled' } }],
    ['claude-haiku-4-5-20251001', 'high', {}],
  ]
  // The SDK notes on the console that a model is old.
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  for (const [model, effort, wanted] of cases) {
    server.answers = [say()]
    const { sent } = await ask({ model: target(model), effort })
    const { thinking, output_config } = sent
    expect([model, effort, JSON.parse(JSON.stringify({ thinking, output_config }))]).toEqual([model, effort, wanted])
    for (const field of ['temperature', 'top_p', 'top_k', 'tool_choice', 'fallbacks']) expect(sent).not.toHaveProperty(field)
  }
  warn.mockRestore()
})

test('notes between tools are no sign that a model kept thinking', async () => {
  server.answers = [() => answer([{ thinking: ['Now the second file.'] }, use()], { stop: 'tool_use' })]
  const { pieces, thought } = await ask({ model: target('claude-sonnet-5-5'), effort: 'none', tools: [READ] })
  expect(thought).toBe('Now the second file.')
  expect(pieces.some((piece) => piece.kind === 'notice')).toBe(false)
})

test('thoughts and texts that stand apart stay apart', async () => {
  server.answers = [() => answer([{ thinking: ['One.'] }, { thinking: ['Two.'] }, { text: ['First.'] }, { thinking: [''] }, { text: ['Second.'] }])]
  const { thought, text } = await ask()
  expect([thought, text]).toEqual(['One.\n\nTwo.', 'First.\n\nSecond.'])
})

test('a tool runs when the answer stopped for it', async () => {
  server.answers = [() => answer([{ text: ['I look.'] }, use()], { stop: 'tool_use' })]
  const { calls, pieces, wire } = await ask({ tools: [READ] })
  expect(calls).toEqual([{ id: 'toolu_1', name: 'read_file', status: 'pending', input: { path: 'a.txt' } }])
  expect(pieces).toContainEqual({ kind: 'tool', tool: calls[0]! })
  expect(wire).toEqual([{ type: 'text', text: 'I look.' }, { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } }])
})

test('an input that cannot be read or does not fit its schema is an error, not a call', async () => {
  const cases: [string, string][] = [
    ['{"path":"a "quoted" name"}', 'The input was not valid JSON.'],
    ['{"path":7}', 'path has to be string, not number.'],
    ['{}', 'path is missing.'],
    ['[1]', 'The input has to be object, not array.'],
  ]
  for (const [input, why] of cases) {
    server.answers = [() => answer([use(input), use('{"path":"b.txt"}', 'read_file', 'toolu_2')], { stop: 'tool_use' })]
    const { calls, wire } = await ask({ tools: [READ] })
    expect(calls[0]).toMatchObject({ id: 'toolu_1', status: 'error' })
    expect(calls[0]!.error).toContain(why)
    expect(calls[1]).toMatchObject({ id: 'toolu_2', status: 'pending', input: { path: 'b.txt' } })
    // What goes back has to be an object, whatever was written.
    expect((wire as { input: unknown }[]).every((block) => block.input !== null && typeof block.input === 'object' && !Array.isArray(block.input))).toBe(true)
  }
})

test('a tool that was not offered yet is held against what it takes too', async () => {
  const inputOf = (name: string) => (name === 'read_file' ? READ.function.parameters : undefined)
  server.answers = [() => answer([use('{"path":7}'), use('{"path":"b.txt"}', 'read_file', 'toolu_2'), use('{"path":7}', 'nobody_knows', 'toolu_3')], { stop: 'tool_use' })]
  const { calls } = await ask({ tools: [tool('search_tools')], inputOf })
  expect(calls.map((call) => [call.status, call.error])).toEqual([['error', 'path has to be string, not number.'], ['pending', undefined], ['pending', undefined]])
})

test('no tool runs after an answer that was cut off', async () => {
  server.answers = [() => answer([use(), use('{"path":"b', 'read_file', 'toolu_2')], { stop: 'max_tokens' })]
  const { calls, error } = await ask({ tools: [READ] })
  expect(error).toBeUndefined()
  expect(calls.map((call) => [call.id, call.status])).toEqual([['toolu_1', 'error'], ['toolu_2', 'error']])
  expect(calls[0]!.error).toContain('longest')
  expect(calls[1]!.input).toBe('{"path":"b')
  // Nor after one that ended for another reason.
  for (const stop of ['end_turn', 'refusal', 'model_context_window_exceeded', 'schema_enforcement_failed']) {
    server.answers = [() => answer([use()], { stop })]
    const { calls, pieces } = await ask({ tools: [READ] })
    expect([stop, calls, pieces.some((piece) => piece.kind === 'tool')]).toEqual([stop, [], false])
  }
})

const results = (calls: { id: string; name?: string }[], wire?: unknown[]): ChatMessage[] => [
  { role: 'assistant', content: '', ...(wire ? { wire } : {}), tool_calls: calls.map(({ id, name = 'read_file' }) => ({ id, type: 'function', function: { name, arguments: '{"path":"a.txt"}' } })) },
  ...calls.map(({ id }, at): ChatMessage => ({ role: 'tool', tool_call_id: id, content: at ? 'Error: No such file.' : 'The text.', ...(at ? { failed: true } : {}) })),
]

test('the next round gets the blocks as they came, and all results in one message with the pictures', async () => {
  const PARTS: Part[] = [{ thinking: [''], signature: 'empty' }, { text: [] }, { redacted: 'xyz' }, { text: ['\n'] }, { text: ['I look.'] }, use(), use('{"path":"b.txt"}', 'read_file', 'toolu_2')]
  server.answers = [() => answer(PARTS, { stop: 'tool_use' }), say('Done')]
  const first = await ask({ tools: [READ] })
  const before = JSON.stringify(first.wire)
  const picture: ChatMessage = { role: 'user', content: [{ type: 'text', text: 'These pictures are the result.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }] }
  const { sent } = await ask({ tools: [READ], messages: [...HI, ...results(first.calls, first.wire), picture] })
  expect(sent.messages).toEqual([
    { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '', signature: 'empty' },
        { type: 'redacted_thinking', data: 'xyz' },
        { type: 'text', text: 'I look.' },
        { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } },
        { type: 'tool_use', id: 'toolu_2', name: 'read_file', input: { path: 'b.txt' } },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'The text.' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: 'Error: No such file.', is_error: true },
        { type: 'text', text: 'These pictures are the result.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' }, cache_control: { type: 'ephemeral' } },
      ],
    },
  ])
  // Sending them changes nothing of what is kept.
  expect(JSON.stringify(first.wire)).toBe(before)
})

test('thoughts go back only while the text and the tools before them are the same', async () => {
  const thinking = (signature: string, id: string) => () => answer([{ thinking: ['Hm.'], signature }, use(undefined, 'read_file', id)], { stop: 'tool_use' })
  const signatures = (sent: any) => sent.messages.flatMap((message: any) => message.content).flatMap((block: any) => (block.type === 'thinking' ? [block.signature] : []))
  const WRITE = tool('write_file')
  const messages = [...HI]
  const round = async (tools: ToolDef[], signature: string, id: string) => {
    server.answers = [thinking(signature, id)]
    const { calls, wire, sent } = await ask({ tools, messages })
    messages.push(...results(calls, wire))
    return signatures(sent)
  }
  expect(await round([READ], 'a', 'toolu_1')).toEqual([])
  expect(await round([READ], 'b', 'toolu_2')).toEqual(['a'])
  // A tool joined: Claude refuses the whole request over a thought from before.
  expect(await round([READ, WRITE], 'c', 'toolu_3')).toEqual([])
  // Their order is not a change.
  expect(await round([WRITE, READ], 'd', 'toolu_4')).toEqual(['c'])
  // Going back does not make the thoughts before the change fit again.
  expect(await round([READ], 'e', 'toolu_5')).toEqual([])
  expect(await round([READ], 'f', 'toolu_6')).toEqual(['e'])
  messages.splice(1, 0, { role: 'system', content: 'Plan mode.' })
  expect(await round([READ], 'g', 'toolu_7')).toEqual([])
})

test('a conversation from another model, and one that starts or ends with an answer, is taken', async () => {
  server.answers = [say()]
  const { sent } = await ask({ messages: [{ role: 'assistant', content: 'Welcome.' }, { role: 'user', content: 'Go' }, ...results([{ id: 'call_1' }]), { role: 'system', content: 'A note.' }, { role: 'assistant', content: 'So far.' }] })
  expect(sent.messages.map((message: any) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user'])
  expect(sent.messages[3].content).toEqual([{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } }])
  expect(sent).not.toHaveProperty('system')
})

test('a refusal is named, leaves nothing half said to use, and no other model is asked', async () => {
  const cases: [object | undefined, string][] = [
    [{ type: 'refusal', category: 'cyber', explanation: null }, 'Claude Opus 5.6 declined this request: its safety checks took it for possible cyber harm. That can happen with harmless work too. Edit your message, or choose another model.'],
    [{ type: 'refusal', category: null, explanation: null }, 'Claude Opus 5.6 declined this request. Edit your message, or choose another model.'],
    [undefined, 'Claude Opus 5.6 declined this request. Edit your message, or choose another model.'],
    [{ type: 'refusal', category: 'something_new', explanation: null }, 'Claude Opus 5.6 declined this request. Edit your message, or choose another model.'],
  ]
  for (const [stopDetails, sentence] of cases) {
    server.asked.length = 0
    server.answers = [() => answer([{ text: ['First you'] }], { stop: 'refusal', details: stopDetails, usage: { input_tokens: 9, output_tokens: 4 } })]
    // Also with a level: it is not the level that is refused.
    const { error, usage, wire } = await ask({ effort: 'high' })
    expect([error?.code, error?.message]).toEqual(['declined', sentence])
    // It is paid for, so it is counted.
    expect(usage).toEqual({ kind: 'usage', usage: { prompt: 9, completion: 4 } })
    expect(wire).toBeUndefined()
    expect(server.asked).toHaveLength(1)
  }
})

test('an answer cut at its length and a full context each say so', async () => {
  server.answers = [() => answer([{ text: ['Half'] }], { stop: 'max_tokens' }), () => answer([{ text: ['Half'] }], { stop: 'model_context_window_exceeded' })]
  const long = await ask()
  expect([long.text, long.error?.code, long.error?.message]).toEqual(['Half', 'cut_off', 'Claude Opus 5.6 stopped at its longest answer, 128,000 tokens. Write "continue" to go on from there.'])
  // With thinking alone there is nothing to go on from.
  server.answers.unshift(() => answer([{ thinking: ['Hm'] }], { stop: 'max_tokens' }))
  expect((await ask()).error?.message).toBe('Claude Opus 5.6 reached its longest answer, 128,000 tokens, before it wrote anything. Choose a lower thinking level, or ask for less at once.')
  const full = await ask()
  expect([full.error?.code, full.error?.message]).toEqual(['context_full', 'This chat has filled what Claude Opus 5.6 can read at once, 1,000,000 tokens. Use /compact, or start a new chat.'])
})

test('only what is read again is marked for the cache', async () => {
  const marks = async (more: Input) => {
    server.answers = [say()]
    const { sent } = await ask({ ...more, messages: HI })
    return [sent.system[0], sent.messages[0].content[0]].map((block) => 'cache_control' in block)
  }
  expect(await marks({})).toEqual([true, true])
  expect(await marks({ cache: 'start' })).toEqual([true, false])
  expect(await marks({ cache: 'none' })).toEqual([false, false])
  expect(await marks({ apart: true })).toEqual([false, false])
})

test('a request beside the chat has a deadline, a reply has none', async () => {
  const passed = new AbortController()
  const deadline = spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === 240_000 ? passed.signal : new AbortController().signal))
  try {
    const wait = new Promise<void>((resolve) => setTimeout(resolve, 1_000))
    server.answers = [() => answer([{ text: ['Half', 'whole'] }], { wait, usage: { input_tokens: 700 } }), () => answer([{ text: ['Half', 'whole'] }], { wait, usage: { input_tokens: 700 } })]
    const both = Promise.all([ask({ apart: true }), ask()])
    await Bun.sleep(100)
    passed.abort()
    const [apart, reply] = await both
    expect([apart.text, apart.error?.code, apart.usage]).toEqual(['Half', 'timeout', { kind: 'usage', usage: { prompt: 700, completion: 1 }, partial: true }])
    expect([reply.text, reply.error]).toEqual(['Halfwhole', undefined])
  } finally {
    deadline.mockRestore()
  }
})

const NO = { 'x-should-retry': 'false' }
test('each error has a true sentence', async () => {
  const cases: [() => Response, string, string][] = [
    [() => refused(529, 'overloaded_error', 'Overloaded', { headers: NO }), 'busy', 'Claude is overloaded right now. Try again in a moment.'],
    [() => refused(429, 'rate_limit_error', 'Too many', { headers: { ...NO, 'retry-after': '42' } }), 'busy', 'This key has reached its rate limit at Anthropic. Try again in 42 seconds.'],
    [() => refused(429, 'rate_limit_error', 'Too many', { headers: { ...NO, 'retry-after': '180' } }), 'busy', 'This key has reached its rate limit at Anthropic. Try again in 3 minutes.'],
    [() => refused(429, 'rate_limit_error', 'Too many', { headers: { ...NO, 'anthropic-ratelimit-requests-remaining': '7', 'anthropic-ratelimit-requests-reset': new Date(Date.now() + 9e6).toISOString(), 'anthropic-ratelimit-output-tokens-remaining': '0', 'anthropic-ratelimit-output-tokens-reset': new Date(Date.now() + 119_500).toISOString() } }), 'busy', 'This key has reached its rate limit at Anthropic. Try again in 2 minutes.'],
    [() => refused(429, 'rate_limit_error', 'Too many', { headers: NO }), 'busy', 'This key has reached its rate limit at Anthropic. Try again in a moment.'],
    [() => refused(429, 'rate_limit_error', 'Limit', { headers: { ...NO, 'retry-after': '400000' }, details: { error_code: 'enforced_spend_limit_reached' } }), 'plan_limit', 'The monthly spend limit of this Anthropic account is reached. Raise it in the Claude Console, or choose another model.'],
    [() => refused(402, 'billing_error', 'Low', { headers: NO }), 'no_credits', 'The Anthropic account of this key has no credit left. Add some in the Claude Console, or choose another model.'],
    [() => refused(401, 'authentication_error', 'invalid'), 'invalid_key', 'Anthropic refused this API key. Connect it again in Settings → AI providers.'],
    [() => refused(403, 'permission_error', 'Not in this workspace.'), 'forbidden', 'Anthropic refused this request: Not in this workspace.'],
    [() => refused(404, 'not_found_error', 'model: x'), 'model_unavailable', 'Claude Opus 5.6 is not available to this key. Choose another model.'],
    [() => refused(413, 'request_too_large', 'Too large'), 'too_large', 'This request is too large for Claude. Send fewer or smaller pictures, or start a new chat.'],
    [() => refused(400, 'invalid_request_error', 'prompt is too long: 1000500 tokens > 1000000 maximum'), 'context_full', 'This chat has filled what Claude Opus 5.6 can read at once. Use /compact, or start a new chat. (prompt is too long: 1000500 tokens > 1000000 maximum)'],
    [() => refused(500, 'api_error', 'Oops', { headers: NO }), 'unavailable', 'The model is unavailable right now. Try again shortly.'],
    [() => refused(504, 'timeout_error', 'Slow', { headers: NO }), 'timeout', 'The model took too long to answer.'],
    // An error can also come in the middle, with HTTP 200.
    [() => answer([{ text: ['Half'] }], { error: { type: 'overloaded_error', message: 'Overloaded' } }), 'busy', 'Claude is overloaded right now. Try again in a moment.'],
    [() => answer([{ text: ['Half'] }], { drop: true }), 'interrupted', 'The reply was interrupted.'],
    [() => answer([{ text: ['Half'] }], { cut: true }), 'interrupted', 'The reply was interrupted.'],
    // Lost after the answer began and before any of its text: the service was reached.
    [() => answer([], { drop: true }), 'interrupted', 'The reply was interrupted.'],
  ]
  for (const [respond, code, sentence] of cases) {
    server.asked.length = 0
    server.answers = [respond]
    const { error } = await ask({ once: true })
    expect([error?.code, error?.message, server.asked.length]).toEqual([code, sentence, 1])
  }
})

test('the key stands in no error', async () => {
  server.answers = [() => refused(400, 'invalid_request_error', `Bad header Bearer ${CLAUDE_KEY} here`)]
  const { error } = await ask()
  expect(error?.message).toContain('Bad header')
  expect(error?.message).not.toContain(CLAUDE_KEY)
})

test('a short trouble is tried again, a long wait is told at once', async () => {
  server.answers = [() => refused(529, 'overloaded_error', 'Overloaded', { headers: { 'retry-after-ms': '5' } }), say('Hello')]
  expect((await ask()).text).toBe('Hello')
  expect(server.asked).toHaveLength(2)
  server.answers = [() => refused(429, 'rate_limit_error', 'Too many', { headers: { 'retry-after': '3000' } })]
  const started = Date.now()
  expect((await ask()).error?.message).toBe('This key has reached its rate limit at Anthropic. Try again in 50 minutes.')
  expect(Date.now() - started).toBeLessThan(2_000)
})

test('no connection says so, and naming a chat asks once', async () => {
  const { fetch } = globalThis
  let tries = 0
  globalThis.fetch = (() => (tries++, Promise.reject(new TypeError(`fetch failed ${CLAUDE_KEY}`)))) as never
  const { error } = await ask({ once: true })
  globalThis.fetch = fetch
  expect([error?.code, error?.message, tries]).toEqual(['network', 'Could not reach Anthropic. Check the internet connection and try again.', 1])
})

test('Stop ends the request and is no error', async () => {
  let release = () => {}
  server.answers = [() => answer([{ text: ['One ', 'two'] }], { wait: new Promise<void>((resolve) => (release = resolve)) })]
  const stop = new AbortController()
  let sent = 0
  const work = complete({} as Env, { model: target(), messages: HI, signal: stop.signal, onSent: () => void sent++ })
  expect((await work.next()).value).toEqual({ kind: 'text', text: 'One ' })
  expect(sent).toBe(1)
  stop.abort()
  const rest: unknown[] = []
  for (let step = await work.next(); !step.done; step = await work.next()) rest.push(step.value)
  // What was counted so far is known, and that it is not the end.
  expect(rest).toEqual([{ kind: 'usage', usage: { prompt: 10, completion: 1 }, partial: true }])
  for (let at = 0; at < 100 && !server.asked[0]!.signal.aborted; at++) await Bun.sleep(10)
  expect(server.asked[0]!.signal.aborted).toBe(true)
  release()
})

test('a level that is refused is left out once, and said', async () => {
  server.answers = [() => refused(400, 'invalid_request_error', 'effort is not supported'), say()]
  const { pieces, text } = await ask({ effort: 'max' })
  expect(text).toBe('Hello')
  expect(pieces[0]).toEqual({ kind: 'notice', about: 'level', text: 'Claude Opus 5.6 refused the thinking level Max, so this reply uses its default.' })
  expect(server.asked[1]!.body).not.toHaveProperty('output_config')
})

test('the speed is that of the writing, and hidden thinking is not in it', async () => {
  const words = Array.from({ length: 40 }, () => 'quickly ')
  // 40 pieces of 2 tokens every 25 ms, after 1,000 tokens of thinking of which a short summary came.
  server.answers = [() => answer([{ thinking: ['In short.'] }, { text: words }], { every: 25, usage: { output_tokens: 1_082, thinking_tokens: 1_000 } })]
  const speed = createSpeedMeter()
  await ask({ speed })
  const { average, hidden, overcounted, measured } = speed.result()
  expect([measured, overcounted]).toEqual([1, undefined])
  expect(hidden).toBeGreaterThan(990)
  expect(average).toBeGreaterThan(55)
  expect(average).toBeLessThan(100)
})

test('headers, keys and an address of this computer have no effect', async () => {
  process.env.ANTHROPIC_CUSTOM_HEADERS = 'x-theirs: yes\nauthorization: Bearer not-ours'
  process.env.ANTHROPIC_API_KEY = 'not-ours'
  process.env.ANTHROPIC_BASE_URL = 'https://elsewhere.invalid'
  server.answers = [say()]
  expect((await ask()).text).toBe('Hello')
  expect([server.asked[0]!.headers.get('x-theirs'), server.asked[0]!.headers.get('authorization')]).toEqual([null, `Bearer ${CLAUDE_KEY}`])
})
