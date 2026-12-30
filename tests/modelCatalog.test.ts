// Which models there are and how each can be told to think, from the lists as
// OpenCode and models.dev served them on 23 December 2026.
import { afterEach, expect, setSystemTime, test } from 'bun:test'

import type { Env } from '../src/worker/env'
import { modelsAt } from '../src/worker/ai'
import { catalogOf, levelsOf, looksLikeChat, readCatalog, readModelList } from '../src/worker/modelCatalog'
import { GO, ZEN, modelServer } from './modelFixture'

afterEach(() => setSystemTime())

const go = readModelList(GO)
const zen = readModelList(ZEN)
const stops = (id: string, from = go) => levelsOf(from.get(id)?.thinking)

test('OpenCode Go has 33 models for conversation, with their names', () => {
  expect(go.size).toBe(33)
  expect(go.get('glm-5.4')?.name).toBe('GLM-5.4')
  expect(go.get('deepseek-v4.1-flash')?.name).toBe('DeepSeek V4.1 Flash 1214')
  expect(go.get('kimi-k3.2-flash')?.released).toMatch(/^2026-/)
  expect([...go.keys()].filter((id) => /decision|embed|jev/.test(id))).toEqual([])
})

test('pictures, sound, video, embeddings and decisions are left out', () => {
  for (const id of ['gpt-image-2.5-sunburst', 'gpt-live-1', 'veo-3.1', 'sonic-3', 'whisper-large-v3', 'jev-1.16', 'bge-m3']) expect(zen.has(id)).toBe(false)
  for (const id of ['big-pickle', 'claude-haiku-5-5', 'gpt-6.3-astra']) expect(zen.has(id)).toBe(true)
  for (const id of ['text-embedding-3-small', 'gpt-image-2', 'dall-e-3', 'whisper-1', 'tts-1', 'gpt-4o-mini-tts', 'omni-moderation-latest', 'gpt-realtime', 'mistral-embed', 'voxtral-mini-tts-latest', 'grok-imagine-image', 'BAAI/bge-m3'])
    expect([id, looksLikeChat(id)]).toEqual([id, false])
  for (const id of ['gpt-6-luna', 'qwen/qwen3.8-27b', 'zai-org/GLM-5.2', 'mistral-small-latest', 'gpt-4o', 'moonshotai/kimi-k3'])
    expect([id, looksLikeChat(id)]).toEqual([id, true])
})

test('a type nobody knows removes nothing; name and what it makes still decide', () => {
  const ids = (entries: object[]) => [...readModelList({ data: entries }).keys()]
  const odd = [null, 'model', 'llm', 'text', 'language', 'vlm', undefined, 7]
  expect(ids(odd.map((type, at) => ({ id: `m${at}`, type })))).toHaveLength(odd.length)
  expect(ids([{ id: 'text-embedding-3-small', type: 'model' }, { id: 'painter', type: 'model', architecture: { output_modalities: ['image'] } }])).toEqual([])
  for (const type of ['embedding', 'embeddings', 'image', 'audio', 'video', 'moderation', 'rerank', 'transcribe', 'transcription', 'speech', 'realtime', 'decision', 'Embedding']) expect([type, ids([{ id: 'm', type }])]).toEqual([type, []])
})

test('names are short and on one line, since the agent reads them too', () => {
  const name = `Best\n\nmodel ${'x'.repeat(500)}`
  const listed = readModelList({ data: [{ id: 'm', name }] }).get('m')?.name
  const catalog = readCatalog({ openai: { models: { m: { name } } } }).get('openai')?.get('m')?.name
  for (const kept of [listed, catalog]) {
    expect(kept).toStartWith('Best model x')
    expect(kept!.length).toBeLessThanOrEqual(80)
  }
})

test('each kind of thinking has its own stops', () => {
  // The effort `none`.
  expect(stops('gpt-6-luna')).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  expect(go.get('gpt-6-luna')?.thinking?.off).toBe('effort')
  expect(stops('hy4')).toEqual(['none', 'high'])
  // A switch, with levels and without.
  expect(stops('deepseek-v4.1-flash-fast')).toEqual(['none', 'low', 'high', 'max'])
  expect(go.get('deepseek-v4.1-flash-fast')?.thinking?.off).toBe('toggle')
  expect(stops('longcat-2.5')).toEqual(['none'])
  // A budget is not a level: Off and Default only.
  expect(stops('qwen3.7-plus')).toEqual(['none'])
  expect(go.get('qwen3.7-plus')?.thinking?.budgetMax).toBe(262144)
  // It thinks, and nothing about it can be chosen.
  expect(stops('mimo-v2.6-pro')).toEqual([])
})

test('models that always think have no Off', () => {
  for (const id of ['glm-5.3', 'glm-5.4', 'kimi-k3.1-pro', 'deepseek-v4.1-flash']) {
    expect(go.get(id)?.thinking?.off).toBeNull()
    expect(stops(id)).toEqual(['low', 'high', 'max'])
  }
  expect(zen.get('gpt-6.3-astra')?.thinking?.off).toBeNull()
})

test('the level a provider uses by itself is named', () => {
  expect(go.get('kimi-k3.1-pro')?.thinking?.default).toBe('max')
  expect(go.get('claude-haiku-5-5')?.thinking?.default).toBe('medium')
  expect(go.get('glm-5.3')?.thinking?.default).toBeUndefined()
})

test('models reached by key are known from models.dev', async () => {
  const server = modelServer()
  try {
    const luna = await catalogOf(server.env, 'openai', 'gpt-6-luna')
    expect(levelsOf(luna?.thinking)).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(luna?.name).toBe('GPT-6 Luna')
    expect(luna?.context).toBeGreaterThan(100_000)
    expect(luna?.cost.input).toBeGreaterThan(0)
    expect((await catalogOf(server.env, 'openai', 'gpt-6.3-astra'))?.thinking?.off).toBeNull()
    // The provider's list names dated copies too.
    expect((await catalogOf(server.env, 'openai', 'gpt-6-luna-2026-11-02'))?.name).toBe('GPT-6 Luna')
    expect(levelsOf((await catalogOf(server.env, 'openai', 'gpt-4o'))?.thinking)).toEqual([])
    expect((await catalogOf(server.env, 'openai', 'gpt-image-2'))?.chat).toBe(false)
    expect((await catalogOf(server.env, 'together', 'zai-org/GLM-5.2'))?.thinking?.off).toBe('toggle')
    expect(await catalogOf(server.env, 'openai', 'nobody-knows-this')).toBeNull()
    expect(await catalogOf(server.env, 'custom', 'gpt-6-luna')).toBeNull()
    expect(server.lists.catalog).toBe(1)
  } finally {
    server.close()
  }
})

test('a catalog nobody can reach says so, and is asked again a minute later', async () => {
  let up = false
  const server = modelServer({ catalog: () => (up ? Response.json({ openai: { models: { m: { name: 'M' } } } }) : new Response('no', { status: 500 })) })
  try {
    expect(await catalogOf(server.env, 'openai', 'm')).toBeUndefined()
    up = true
    expect(await catalogOf(server.env, 'openai', 'm')).toBeUndefined()
    setSystemTime(Date.now() + 61_000)
    expect((await catalogOf(server.env, 'openai', 'm'))?.name).toBe('M')
  } finally {
    server.close()
  }
})

test('the list is asked for again after ten minutes, and the last good one stays', async () => {
  let answer = () => Response.json({ data: [{ id: 'a', type: 'chat' }] })
  const server = modelServer({ list: () => answer() })
  const ids = async () => [...((await modelsAt(server.base)) ?? []).keys()]
  try {
    expect(await ids()).toEqual(['a'])
    answer = () => Response.json({ data: [{ id: 'b', type: 'chat' }] })
    expect(await ids()).toEqual(['a'])
    setSystemTime(Date.now() + 11 * 60_000)
    expect(await ids()).toEqual(['b'])
    // Empty, then unreachable: what was known is better than nothing.
    answer = () => Response.json({ data: [] })
    setSystemTime(Date.now() + 11 * 60_000)
    expect(await ids()).toEqual(['b'])
    answer = () => new Response('no', { status: 503 })
    setSystemTime(Date.now() + 11 * 60_000)
    expect(await ids()).toEqual(['b'])
    answer = () => Response.json({ data: [{ id: 'c', type: 'chat' }] })
    setSystemTime(Date.now() + 61_000)
    expect(await ids()).toEqual(['c'])
  } finally {
    server.close()
  }
})

test('without any list the answer is null, not an empty one', async () => {
  for (const list of [() => new Response('no', { status: 500 }), () => Response.json({ data: [] }), () => new Response('<html>')]) {
    const server = modelServer({ list })
    expect(await modelsAt(server.base)).toBeNull()
    server.close()
  }
  expect(await modelsAt('http://127.0.0.1:1/v1')).toBeNull()
})

test('the built-in list is all of what is served, not a few names', async () => {
  const server = modelServer()
  try {
    const { availableModels, resolveModel } = await import('../src/worker/ai')
    expect((await availableModels(server.env))?.size).toBe(33)
    expect((await resolveModel(server.env, 'me', 'glm-5.4'))?.model).toBe('glm-5.4')
    expect(await resolveModel(server.env, 'me', 'gone-model')).toBeNull()
    expect(await resolveModel(server.env, 'me', 'text-embedding-3-small')).toBeNull()
    const offline = { OPENAI_API_KEY: 'stand-in', OPENAI_BASE_URL: 'http://127.0.0.1:1/v1' } as Env
    expect((await resolveModel(offline, 'me', 'glm-5.4'))?.model).toBe('glm-5.4')
  } finally {
    server.close()
  }
})
