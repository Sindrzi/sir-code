import { afterEach, expect, test } from 'bun:test'

import { complete, type Piece } from '../src/worker/ai'
import type { Env } from '../src/worker/env'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const chunk = (text: string, completion: number) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: text } }], usage: { prompt_tokens: 100, completion_tokens: completion } })}\n\n`

test('a running token count in every chunk is counted once, at its last value', async () => {
  globalThis.fetch = (async () => new Response(`${chunk('a', 1)}${chunk('b', 2)}${chunk('c', 3)}data: [DONE]\n\n`)) as unknown as typeof fetch
  const pieces: Piece[] = []
  const target = { baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm', kind: 'compatible' as const }
  for await (const piece of complete({} as Env, { model: target, messages: [{ role: 'user', content: 'hi' }] })) pieces.push(piece)
  expect(pieces.filter((piece) => piece.kind === 'usage')).toEqual([{ kind: 'usage', usage: { prompt: 100, completion: 3 } }])
  expect(pieces.map((piece) => (piece.kind === 'text' ? piece.text : '')).join('')).toBe('abc')
})
