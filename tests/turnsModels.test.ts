// What the app makes of a model's API: a missing key, a reply that is cut
// off, the order of a list and the hours of a price.
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { DEFAULT_MODEL } from '../src/shared/config'
import type { Env } from '../src/worker/env'
import { AiError, complete, multiplierAt, type Piece } from '../src/worker/ai'
import { readChatgptModels } from '../src/worker/chatgpt'
import { readMessages } from '../src/worker/messagesApi'
import { readResponses } from '../src/worker/responsesApi'
import { sse } from './modelFixture'

const read = async (pieces: AsyncIterable<Piece>) => {
  const got: Piece[] = []
  const error = await (async () => {
    for await (const piece of pieces) got.push(piece)
  })().catch((failure: AiError) => failure)
  return { text: got.map((piece) => (piece.kind === 'text' ? piece.text : '')).join(''), kinds: got.map((piece) => piece.kind), code: error?.code }
}
const signals = { timeout: new AbortController().signal, name: 'M' }

let server: ReturnType<typeof Bun.serve>
let posts = 0
beforeEach(() => {
  posts = 0
  server = Bun.serve({ port: 0, fetch: (request) => (posts += Number(request.method === 'POST'), new Response('', { status: 500 })) })
})
afterEach(() => server.stop(true))

test('a missing key is said at once and is no lost connection', async () => {
  const from = Date.now()
  const env = { OPENAI_BASE_URL: `http://127.0.0.1:${server.port}/v1` } as Env
  expect((await read(complete(env, { model: DEFAULT_MODEL, messages: [{ role: 'user', content: 'hi' }] }))).code).toBe('not_configured')
  expect(Date.now() - from).toBeLessThan(390)
  expect(posts).toBe(0)
})

const call = { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c', name: 'read_file', arguments: '{}' } }
const words = { type: 'response.output_text.delta', delta: 'Half' }
const usage = { input_tokens: 3, output_tokens: 2 }

test('a Responses reply counts only once it is completed', async () => {
  expect(await read(readResponses(sse(words, call), signals))).toEqual({ text: 'Half', kinds: ['text'], code: 'interrupted' })
  const filtered = { type: 'response.incomplete', response: { usage, incomplete_details: { reason: 'content_filter' } } }
  expect(await read(readResponses(sse(words, filtered), signals))).toEqual({ text: 'Half', kinds: ['text', 'usage'], code: 'interrupted' })
  expect((await read(readResponses(sse(words, { type: 'response.incomplete', response: { usage, incomplete_details: { reason: 'max_output_tokens' } } }), signals))).code).toBe('cut_off')
  expect(await read(readResponses(sse(words, call, { type: 'response.completed', response: { usage } }), signals))).toEqual({ text: 'Half', kinds: ['text', 'tool', 'usage'], code: undefined })
})

test('a stop is no interruption', async () => {
  const client = AbortSignal.abort()
  expect((await read(readResponses(sse(words), { ...signals, client }))).code).toBeUndefined()
  expect((await read(readMessages(sse({ type: 'message_start' }), { ...signals, client }))).code).toBeUndefined()
})

const said = { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } }

test('a Messages reply needs its reason to stop or its last event', async () => {
  expect(await read(readMessages(sse(said), signals))).toMatchObject({ text: 'Half', code: 'interrupted' })
  expect((await read(readMessages(sse(said, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }), signals))).code).toBeUndefined()
  expect((await read(readMessages(sse(said, { type: 'message_stop' }), signals))).code).toBeUndefined()
})

test('a last event without the blank line after it still counts, half of one does not', async () => {
  const body = (end: string) => new Response(`data: ${JSON.stringify(words)}\n\ndata: ${end}`)
  const whole = JSON.stringify({ type: 'response.completed', response: { usage } })
  expect((await read(readResponses(body(whole), signals))).code).toBeUndefined()
  expect((await read(readResponses(body(whole.slice(0, -5)), signals))).code).toBe('interrupted')
})

test('chat completions keep working for servers that send no last event', async () => {
  const chat = Bun.serve({ port: 0, fetch: () => sse({ choices: [{ delta: { content: 'Hello' } }] }) })
  const target = { id: 'p:1/m', baseUrl: `http://127.0.0.1:${chat.port}/v1`, apiKey: '', model: 'm', kind: 'compatible' as const, known: { streaming: true, images: false, tools: true, cost: { input: 0, cached: 0, output: 0 }, context: 0, multipliers: [] } as never }
  expect(await read(complete({} as Env, { model: target, messages: [{ role: 'user', content: 'hi' }] }))).toMatchObject({ text: 'Hello', code: undefined })
  chat.stop(true)
})

test('a model that is listed twice stays where it is first', () => {
  const models = [['m', 'A'], ['x', 'X'], ['m', 'B'], ['y', 'Y'], ['x', 'Z']].map(([slug, display_name]) => ({ slug, display_name, visibility: 'list' }))
  expect(readChatgptModels({ models })).toEqual([{ id: 'm', name: 'A' }, { id: 'x', name: 'X' }, { id: 'y', name: 'Y' }])
})

test('the hours of a price may go past midnight', () => {
  const at = (hours: object, time: string) => multiplierAt([{ factor: 2, when: { utc_hours: hours } }], new Date(`2026-12-30T${time}:00Z`))
  const night = { gte: '22:00', lt: '06:00' }
  expect(['21:59', '22:00', '23:00', '00:00', '03:00', '05:59', '06:00', '12:00'].map((time) => at(night, time))).toEqual([1, 2, 2, 2, 2, 2, 1, 1])
  expect(['08:59', '09:00', '16:59', '17:00'].map((time) => at({ gte: '09:00', lt: '17:00' }, time))).toEqual([1, 2, 2, 1])
  expect(['21:00', '22:00'].map((time) => at({ gte: '22:00' }, time))).toEqual([1, 2])
  expect(['05:00', '06:00'].map((time) => at({ lt: '06:00' }, time))).toEqual([2, 1])
})
