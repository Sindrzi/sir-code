// The level as each kind of endpoint wants it, looked at on the wire.
import { expect, setSystemTime, test } from 'bun:test'

import { capabilitiesOf, complete, type ChatMessage, type ModelTarget, type Piece } from '../src/worker/ai'
import { levelsOf } from '../src/worker/modelCatalog'
import { OPENAI, asOpenAI, modelServer, sse } from './modelFixture'

type Server = ReturnType<typeof modelServer>
const builtin = (server: Server, model: string): ModelTarget => ({ id: model, model, baseUrl: server.base, apiKey: 'stand-in', kind: 'builtin', provider: 'opencode' })
const byKey = (server: Server, provider: ModelTarget['provider'], model: string): ModelTarget => ({ id: `p:c1/${model}`, model, baseUrl: server.base, apiKey: 'stand-in', kind: 'compatible', provider })

/** OpenAI at its own address, which the stand-in answers for. */
const openai = (model: string): ModelTarget => ({ id: `p:c1/${model}`, model, baseUrl: OPENAI, apiKey: 'stand-in', kind: 'compatible', provider: 'openai' })
const chatgpt = (model: string): ModelTarget => ({ ...openai(model), id: `cg:${model}`, kind: 'chatgpt', owner: 'me' })

const TOOL = { type: 'function' as const, function: { name: 'read_file', description: 'Reads', parameters: { type: 'object', properties: {} } } }
const SAY: ChatMessage[] = [
  { role: 'system', content: 'Be brief.' },
  { role: 'user', content: 'Hi' },
]

async function run(server: Server, model: ModelTarget, effort?: string, messages = SAY) {
  const pieces: Piece[] = []
  const reply = complete(server.env, { model, messages, effort, tools: [TOOL as never], session: 's1' })
  for await (const piece of reply) pieces.push(piece)
  return { pieces, text: pieces.map((piece) => (piece.kind === 'text' ? piece.text : '')).join('') }
}

async function wire(model: (server: Server) => ModelTarget, effort?: string) {
  const server = modelServer()
  const restore = asOpenAI(server)
  try {
    const { text } = await run(server, model(server), effort)
    expect(text).toBe('Hello')
    expect(server.sent).toHaveLength(1)
    const [{ path, body }] = server.sent
    return { path, thinking: { reasoning_effort: body.reasoning_effort, reasoning: body.reasoning, thinking: body.thinking }, body }
  } finally {
    restore()
    server.close()
  }
}
const said = (thinking: object) => ({ reasoning_effort: undefined, reasoning: undefined, thinking: undefined, ...thinking })

test('Default sends nothing', async () => {
  for (const effort of [undefined, '', 'default']) expect((await wire((s) => builtin(s, 'gpt-6-luna'), effort)).thinking).toEqual(said({}))
})

test('built in: a level and Off by effort', async () => {
  const high = await wire((s) => builtin(s, 'glm-5.4'), 'high')
  expect([high.path, high.thinking]).toEqual(['/v1/chat/completions', said({ reasoning_effort: 'high' })])
  expect((await wire((s) => builtin(s, 'gpt-6-luna'), 'none')).thinking).toEqual(said({ reasoning_effort: 'none' }))
})

test('built in: Off by a switch', async () => {
  const chat = await wire((s) => builtin(s, 'longcat-2.5'), 'none')
  expect([chat.path, chat.thinking]).toEqual(['/v1/chat/completions', said({ thinking: { type: 'disabled' } })])
  // Speaks the Messages API only, so it is told there, in its own words.
  const messages = await wire((s) => builtin(s, 'qwen3.7-plus'), 'none')
  expect([messages.path, messages.thinking]).toEqual(['/inference/go/anthropic/v1/messages', said({ thinking: { type: 'disabled' } })])
  // Its levels go the usual way.
  const level = await wire((s) => builtin(s, 'qwen4-max'), 'high')
  expect([level.path, level.thinking]).toEqual(['/v1/chat/completions', said({ reasoning_effort: 'high' })])
})

test('a level the model does not take is not sent', async () => {
  expect((await wire((s) => builtin(s, 'glm-5.4'), 'none')).thinking).toEqual(said({}))
  expect((await wire((s) => builtin(s, 'mimo-v2.6-pro'), 'high')).thinking).toEqual(said({}))
  expect((await wire((s) => byKey(s, 'custom', 'local-model'), 'high')).thinking).toEqual(said({}))
})

test('by key: every provider in its own words', async () => {
  const off = async (provider: ModelTarget['provider'], model: string) => {
    const { path, thinking } = await wire((s) => byKey(s, provider, model), 'none')
    return [path, thinking]
  }
  const level = async (provider: ModelTarget['provider'], model: string) => {
    const { path, thinking } = await wire((s) => byKey(s, provider, model), 'high')
    return [path, thinking]
  }
  const CHAT = '/v1/chat/completions'
  expect(await off('openrouter', 'tencent/hy4-flash')).toEqual([CHAT, said({ reasoning: { enabled: false } })])
  expect(await off('together', 'zai-org/GLM-5.2')).toEqual([CHAT, said({ reasoning: { enabled: false } })])
  expect(await level('together', 'zai-org/GLM-5.2')).toEqual([CHAT, said({ reasoning_effort: 'high' })])
  expect(await off('deepseek', 'deepseek-flash')).toEqual([CHAT, said({ thinking: { type: 'disabled' } })])
  expect(await level('deepseek', 'deepseek-flash')).toEqual([CHAT, said({ reasoning_effort: 'high', thinking: { type: 'enabled' } })])
  expect(await level('xai', 'grok-4.7')).toEqual([CHAT, said({ reasoning_effort: 'high' })])
})

test('OpenAI at its own address: the Responses API, which shows its thinking only when asked', async () => {
  const seen = async (model: string, effort?: string) => {
    const { path, thinking } = await wire(() => openai(model), effort)
    return [path, thinking]
  }
  expect(await seen('gpt-6-luna', 'none')).toEqual(['/v1/responses', said({ reasoning: { effort: 'none' } })])
  expect(await seen('gpt-6-luna', 'high')).toEqual(['/v1/responses', said({ reasoning: { effort: 'high', summary: 'auto' } })])
  // Its newer models take no tools on chat completions, whatever the level.
  expect(await seen('gpt-6.3-astra')).toEqual(['/v1/responses', said({})])
  expect(await seen('gpt-4o')).toEqual(['/v1/chat/completions', said({})])
})

test('the OpenAI preset with another address: chat completions, which is all a proxy surely has', async () => {
  const luna = (s: Server) => byKey(s, 'openai', 'gpt-6-luna')
  for (const [effort, sent] of [['none', { reasoning_effort: 'none' }], ['high', { reasoning_effort: 'high' }], [undefined, {}]] as const) {
    const { path, thinking } = await wire(luna, effort)
    expect([path, thinking]).toEqual(['/v1/chat/completions', said(sent)])
  }
})

test('the Responses API is told that the tools are not strict', async () => {
  for (const target of [openai('gpt-6-luna'), chatgpt('gpt-6-luna')])
    expect((await wire(() => target, 'high')).body.tools).toEqual([{ type: 'function', name: 'read_file', description: 'Reads', parameters: { type: 'object', properties: {} }, strict: false }])
})

/** A run with a stand-in that answers in its own way, also for OpenAI's address. */
async function answered(model: (server: Server) => ModelTarget, effort: string | undefined, answer: NonNullable<Parameters<typeof modelServer>[0]>['answer']) {
  const server = modelServer({ answer })
  const restore = asOpenAI(server)
  try {
    return { ...(await run(server, model(server), effort)), sent: server.sent }
  } finally {
    restore()
    server.close()
  }
}

test('OpenAI shows thinking in parts, and an account that may not see it still gets its level', async () => {
  const { pieces } = await answered(() => openai('gpt-6-luna'), 'high', () =>
    sse(
      { type: 'response.reasoning_summary_part.added', summary_index: 0 },
      { type: 'response.reasoning_summary_text.delta', summary_index: 0, delta: 'First' },
      { type: 'response.reasoning_summary_part.added', summary_index: 1 },
      { type: 'response.reasoning_summary_text.delta', summary_index: 1, delta: 'Second' },
      { type: 'response.output_text.delta', delta: 'Hello' },
      { type: 'response.completed', response: {} },
    ),
  )
  expect(pieces.map((piece) => (piece.kind === 'reasoning' ? piece.text : '')).join('')).toBe('First\n\nSecond')
  const { pieces: plain, text, sent } = await answered(() => openai('gpt-6-luna'), 'high', ({ body }) =>
    body.reasoning?.summary ? Response.json({ error: { message: 'Your organization must be verified to generate reasoning summaries.', param: 'reasoning.summary' } }, { status: 400 }) : undefined,
  )
  expect(text).toBe('Hello')
  expect(plain.some((piece) => piece.kind === 'notice')).toBe(false)
  expect(sent.map(({ body }) => body.reasoning)).toEqual([{ effort: 'high', summary: 'auto' }, { effort: 'high' }])
})

test('OpenAI models without the Responses API still answer', async () => {
  const { text, sent } = await answered(() => openai('gpt-6.3-astra'), undefined, ({ path }) => (path.endsWith('/responses') ? Response.json({ error: { message: 'no such model' } }, { status: 404 }) : undefined))
  expect([text, ...sent.map(({ path }) => path)]).toEqual(['Hello', '/v1/responses', '/v1/chat/completions'])
})

test('Mistral thinks in parts of the content, streamed or whole', async () => {
  const mistral = (s: Server) => byKey(s, 'mistral', 'mistral-5-flash')
  const parts = [
    { type: 'thinking', thinking: [{ type: 'text', text: 'Hm' }, { type: 'text', text: 'm.' }] },
    { type: 'reference', reference_ids: [1] },
    { type: 'text', text: 'Hel' },
  ]
  const { pieces, sent } = await answered(mistral, 'high', () => sse({ choices: [{ delta: { content: parts } }] }, { choices: [{ delta: { content: 'lo' } }] }))
  expect(sent[0].body.reasoning_effort).toBe('high')
  expect(pieces).toEqual([
    { kind: 'reasoning', text: 'Hmm.' },
    { kind: 'text', text: 'Hel' },
    { kind: 'text', text: 'lo' },
  ])
  const whole = await answered((s) => builtin(s, 'no-stream'), undefined, () => Response.json({ choices: [{ message: { content: parts } }] }))
  expect(whole.pieces).toEqual([
    { kind: 'reasoning', text: 'Hmm.' },
    { kind: 'text', text: 'Hel' },
  ])
})

const thinks = () => sse({ choices: [{ delta: { reasoning_content: 'Let me ' } }] }, { choices: [{ delta: { reasoning_content: 'see.' } }] }, { choices: [{ delta: { content: 'Hello' } }] })
const counts = (reasoning_tokens: number) => () => sse({ choices: [{ delta: { content: 'Hello' } }] }, { choices: [], usage: { prompt_tokens: 5, completion_tokens: 9, completion_tokens_details: { reasoning_tokens } } })
const noticesIn = (pieces: Piece[]) => pieces.flatMap((piece) => (piece.kind === 'notice' ? [piece.text] : []))

test('a model that thinks although Off was sent is said once, and has no Off until its list is read anew', async () => {
  for (const [model, answer] of [[(s: Server) => builtin(s, 'longcat-2.5'), thinks], [(s: Server) => byKey(s, 'mistral', 'mistral-small-latest'), counts(12)]] as const) {
    const server = modelServer({ answer })
    try {
      const target = model(server)
      const stops = async () => levelsOf((await capabilitiesOf(server.env, target))?.thinking)
      expect(await stops()).toContain('none')
      const first = await run(server, target, 'none')
      expect(first.text).toBe('Hello')
      expect(noticesIn(first.pieces)).toEqual([expect.stringContaining('kept thinking although Off was chosen')])
      expect(await stops()).not.toContain('none')
      // Off is no longer sent, so thinking is no surprise.
      expect(noticesIn((await run(server, target, 'none')).pieces)).toEqual([])
      const [before, after] = server.sent.map(({ body }) => body.thinking ?? body.reasoning_effort)
      expect(before).toBeDefined()
      expect(after).toBeUndefined()
      // Another model there keeps its Off.
      expect(levelsOf((await capabilitiesOf(server.env, builtin(server, 'gpt-6-luna')))?.thinking)).toContain('none')
    } finally {
      server.close()
    }
  }
  const server = modelServer({ answer: thinks })
  try {
    const target = builtin(server, 'longcat-2.5')
    await run(server, target, 'none')
    setSystemTime(Date.now() + 11 * 60_000)
    expect(levelsOf((await capabilitiesOf(server.env, target))?.thinking)).toEqual(['none'])
    expect(noticesIn((await run(server, target, 'none')).pieces)).toHaveLength(1)
  } finally {
    setSystemTime()
    server.close()
  }
})

test('no false alarm: Off that works, blank thinking, and thinking nobody switched off', async () => {
  const blank = () => sse({ choices: [{ delta: { reasoning_content: '\n\n' } }] }, { choices: [{ delta: { content: 'Hello' } }] })
  for (const [effort, answer] of [['none', undefined], ['none', counts(0)], ['none', blank], [undefined, thinks]] as const)
    expect(noticesIn((await answered((s) => builtin(s, 'longcat-2.5'), effort, answer)).pieces)).toEqual([])
  // A refused Off is one story, told once: the thinking after it is the default.
  const refused = await answered((s) => builtin(s, 'longcat-2.5'), 'none', ({ body }) => (body.thinking ? Response.json({ error: { message: 'no' } }, { status: 400 }) : thinks()))
  expect(noticesIn(refused.pieces)).toEqual([expect.stringContaining('refused the thinking level Off')])
})

test('sign-in with ChatGPT: through the Responses API', async () => {
  const { path, thinking } = await wire(() => chatgpt('gpt-6-luna'), 'none')
  expect([path, thinking]).toEqual(['/v1/responses', said({ reasoning: { effort: 'none' } })])
})

test('streamed Responses give text, tool calls and what they cost', async () => {
  const server = modelServer()
  const restore = asOpenAI(server)
  try {
    const { pieces } = await run(server, openai('gpt-6-luna'), 'high')
    expect(pieces).toEqual([
      { kind: 'text', text: 'Hello' },
      { kind: 'tool', tool: { id: 'call_9', name: 'read_file', status: 'pending', input: { path: 'a.txt' } } },
      { kind: 'usage', usage: { prompt: 15, completion: 7, cached: 5 } },
    ])
    // Nothing is kept at the provider that chat completions would not keep.
    expect(server.sent[0].body.store).toBe(false)
  } finally {
    restore()
    server.close()
  }
})

test('the Messages API gets the whole conversation, and its reply is read', async () => {
  const server = modelServer()
  try {
    const picture = 'data:image/png;base64,AAAA'
    const { pieces } = await run(server, builtin(server, 'claude-haiku-5-5'), 'none', [
      ...SAY,
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"b"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: 'contents' },
      { role: 'user', content: [{ type: 'text', text: 'And this?' }, { type: 'image_url', image_url: { url: picture } }] },
      { role: 'system', content: 'A late note.' },
    ])
    expect(pieces).toEqual([
      { kind: 'text', text: 'Hello' },
      { kind: 'tool', tool: { id: 'call_9', name: 'read_file', status: 'pending', input: { path: 'a.txt' } } },
      { kind: 'usage', usage: { prompt: 15, completion: 7, cached: 5 } },
    ])
    const { body, headers } = server.sent[0]
    expect(headers.get('authorization')).toBe('Bearer stand-in')
    expect(headers.get('anthropic-version')).toBe('2023-06-01')
    expect(headers.get('x-opencode-session')).toBe('s1')
    expect(body.max_tokens).toBeGreaterThan(1000)
    expect(body.system).toMatchObject([{ type: 'text', text: 'Be brief.' }])
    expect(body.tools).toMatchObject([{ name: 'read_file', description: 'Reads', input_schema: { type: 'object' } }])
    expect(body.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant', 'user'])
    expect(body.messages[1].content).toEqual([{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'b' } }])
    expect(body.messages[2].content).toMatchObject([
      { type: 'tool_result', tool_use_id: 'call_1', content: 'contents' },
      { type: 'text', text: 'And this?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'text', text: 'A late note.' },
    ])
  } finally {
    server.close()
  }
})

test('a refused level is left out once, and the reply says so', async () => {
  const says = (sent: { body: Record<string, any> }) => sent.body.reasoning_effort || sent.body.reasoning || sent.body.thinking
  for (const [status, model, effort] of [
    [400, 'glm-5.4', 'high'],
    [422, 'glm-5.4', 'high'],
    [400, 'longcat-2.5', 'none'],
    [404, 'qwen3.7-plus', 'none'],
  ] as const) {
    const server = modelServer({ answer: (sent) => (says(sent) ? Response.json({ error: { message: 'unsupported level' } }, { status }) : undefined) })
    try {
      const { pieces, text } = await run(server, builtin(server, model), effort)
      expect(text).toBe('Hello')
      expect(server.sent).toHaveLength(2)
      expect(says(server.sent[1])).toBeUndefined()
      expect(pieces[0]).toMatchObject({ kind: 'notice' })
      expect((pieces[0] as { text: string }).text).toContain(effort === 'none' ? 'Off' : 'High')
    } finally {
      server.close()
    }
  }
})

test('a request refused for another reason is tried once more at most, and its error is shown', async () => {
  const server = modelServer({ answer: () => Response.json({ error: { message: 'too long' } }, { status: 400 }) })
  try {
    await expect(run(server, builtin(server, 'glm-5.4'), 'high')).rejects.toThrow('too long')
    expect(server.sent).toHaveLength(2)
    await expect(run(server, builtin(server, 'glm-5.4'))).rejects.toThrow('too long')
    expect(server.sent).toHaveLength(3)
  } finally {
    server.close()
  }
})
