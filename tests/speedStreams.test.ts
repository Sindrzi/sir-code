// The speed of real streams over a real connection, read by someone who is slower than the model.
import { afterEach, expect, test } from 'bun:test'

import { AiError, complete, type ModelTarget, type Piece } from '../src/worker/ai'
import { createSpeedMeter } from '../src/worker/speed'
import { asOpenAI, modelServer, OPENAI } from './modelFixture'
import { APIS, steady, writing, type Api, type Script } from './speedFixture'

let close = () => {}
afterEach(() => close())

/** Reads a reply and waits after every piece; `stopAfter` pieces the person stops it. */
async function measure(api: Api, script: Script, { slow = 0, stopAfter = Infinity } = {}) {
  const server = modelServer({ answer: () => writing(api, script) })
  const restore = asOpenAI(server)
  close = () => (restore(), server.close())
  const model = {
    chat: { id: 'glm-5.4', model: 'glm-5.4', baseUrl: server.base, apiKey: 'stand-in', kind: 'builtin', provider: 'opencode' },
    messages: { id: 'qwen3.7-plus', model: 'qwen3.7-plus', baseUrl: server.base, apiKey: 'stand-in', kind: 'builtin', provider: 'opencode' },
    responses: { id: 'p:c1/gpt-6-luna', model: 'gpt-6-luna', baseUrl: OPENAI, apiKey: 'stand-in', kind: 'compatible', provider: 'openai' },
  }[api] as ModelTarget
  const speed = createSpeedMeter()
  const stop = new AbortController()
  const pieces: Piece[] = []
  let [text, code] = ['', '']
  try {
    for await (const piece of complete(server.env, { model, messages: [{ role: 'user', content: 'Hi' }], effort: { chat: undefined, messages: 'none', responses: 'high' }[api], signal: stop.signal, speed })) {
      pieces.push(piece)
      if (piece.kind === 'text') text += piece.text
      if (slow) await Bun.sleep(slow)
      if (pieces.length === stopAfter) stop.abort()
    }
  } catch (error) {
    if (!(error instanceof AiError)) throw error
    code = error.code
  }
  const [{ path }] = server.sent as [{ path: string }]
  expect(path).toEndWith({ chat: '/chat/completions', messages: '/messages', responses: '/responses' }[api])
  close()
  return { ...speed.result(), text, code, spent: speed.spent() }
}
const near = (value: number | null, wanted: number, off = 0.1) => {
  expect(value).toBeGreaterThan(wanted * (1 - off))
  expect(value).toBeLessThan(wanted * (1 + off))
}

for (const api of APIS) {
  test(`${api}: a steady reply has its speed, whoever reads it slowly too`, async () => {
    // 40 a second, and a reader who needs twice the time.
    const result = await measure(api, { beats: steady(81, 25), completion: 81 }, { slow: 50 })
    near(result.average, 40)
    near(result.highest, 40)
    near(result.lowest, 40)
    expect(result.text).toBe('word'.repeat(81))
  }, 15_000)

  test(`${api}: a reply that comes at once has none`, async () => {
    const result = await measure(api, { beats: [{ wait: 300, burst: Array.from({ length: 400 }, () => 'word') }], completion: 400 }, { slow: 1 })
    expect(result).toMatchObject({ average: null, highest: null, lowest: null, measured: 0, text: 'word'.repeat(400) })
  }, 15_000)

  test(`${api}: bursts are written over the time between them`, async () => {
    const beats = Array.from({ length: 9 }, () => ({ wait: 500, burst: Array.from({ length: 20 }, () => 'word') }))
    const result = await measure(api, { beats, completion: 180 }, { slow: 5 })
    near(result.average, 40)
    near(result.highest, 40, 0.15)
    near(result.lowest, 40, 0.15)
  }, 15_000)

  test(`${api}: a reply that is stopped or cut off has times and no speed`, async () => {
    const cut = await measure(api, { beats: steady(60, 15), completion: 60, cut: true })
    // Chat completions have no last event that every server sends.
    expect(cut).toMatchObject({ average: null, measured: 0, text: 'word'.repeat(60), code: api === 'chat' ? '' : 'interrupted' })
    near(cut.writingMs, 885, 0.2)
    const stopped = await measure(api, { beats: steady(400, 15), completion: 400 }, { stopAfter: 40 })
    expect(stopped).toMatchObject({ average: null, measured: 0, code: '' })
    // What the API did count is still paid for.
    if (api === 'messages') expect(stopped.spent).toMatchObject({ prompt: 50 })
  }, 15_000)

  test(`${api}: thinking that is counted, not sent and not named gives no speed`, async () => {
    expect(await measure(api, { beats: steady(60, 15), completion: 660 })).toMatchObject({ average: null, overcounted: true })
  }, 15_000)
}
