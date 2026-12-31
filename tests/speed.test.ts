import { afterEach, expect, test } from 'bun:test'

import { complete, type AiError, type Piece } from '../src/worker/ai'
import type { Env } from '../src/worker/env'
import { readMessages } from '../src/worker/messagesApi'
import { readResponses } from '../src/worker/responsesApi'
import { createSpeedMeter, readSpeed } from '../src/worker/speed'
import { sse } from './modelFixture'

/** A meter with a clock that only moves when told. */
function metered() {
  let at = 1_000_000
  const meter = createSpeedMeter(() => at)
  const wait = (ms: number) => void (at += ms)
  const say = (text: string, thought = false) => {
    meter.arrived(at, false)
    meter.wrote(text, thought)
  }
  /** Pieces of `size` characters, one every `every` ms; the first comes at once. */
  const write = (pieces: number, every: number, size = 16, thought = false) => {
    for (let n = 0; n < pieces; n++) {
      if (n) wait(every)
      say('x'.repeat(size), thought)
    }
  }
  return { meter, wait, write, say }
}
const spent = (completion: number, reasoning?: number) => ({ prompt: 100, completion, ...(reasoning ? { reasoning } : {}) })

test('one steady request: every number is the same, and waiting does not count', () => {
  const { meter, wait, write } = metered()
  meter.request()
  wait(2_000)
  write(101, 100)
  meter.done(spent(404))
  wait(50)
  const speed = meter.result()
  expect(speed).toMatchObject({ average: 40, highest: 40, lowest: 40, firstTokenMs: 2_000, firstTokenAverageMs: 2_000, writingMs: 10_000, waitingMs: 2_000, toolsMs: 0, totalMs: 12_050, estimated: false, requests: 1, measured: 1 })
  expect(speed.points).toHaveLength(10)
  expect(speed.points[0]).toEqual({ ms: 2_500, rate: 40, round: 0 })
})

test('two requests with a tool between: the pause is named and counts for neither speed nor waiting', () => {
  const { meter, wait, write } = metered()
  meter.request()
  wait(500)
  write(21, 100)
  meter.done(spent(105), ['read_file', 'read_file', 'run_command'])
  wait(7_000)
  meter.request()
  wait(1_500)
  write(41, 100)
  meter.done(spent(410))
  const speed = meter.result()
  expect(speed).toMatchObject({ highest: 100, lowest: 50, firstTokenMs: 500, firstTokenAverageMs: 1_000, writingMs: 6_000, waitingMs: 2_000, toolsMs: 7_000, totalMs: 15_000, requests: 2 })
  expect(speed.average).toBeCloseTo(500 / 6, 1)
  expect(speed.pauses).toEqual([{ from: 2_500, to: 9_500, tools: ['read_file', 'run_command'] }])
  expect(speed.points.map((point) => point.round)).toEqual([0, 0, 1, 1, 1, 1])
})

test('speed that changes gives the fastest and the slowest second', () => {
  const { meter, wait, write } = metered()
  meter.request()
  write(21, 100)
  wait(200)
  write(10, 200)
  wait(50)
  write(41, 50)
  meter.done(spent(710))
  const speed = meter.result()
  expect(speed.highest!).toBeGreaterThan(speed.average!)
  expect(speed.lowest!).toBeLessThan(speed.average!)
  expect(speed.highest! / speed.lowest!).toBeCloseTo(4, 0)
})

test('a slow piece was being written the whole time before it', () => {
  const { meter, wait, write, say } = metered()
  meter.request()
  write(11, 100, 4)
  wait(4_000)
  say('x'.repeat(40))
  meter.done(spent(21))
  expect(meter.result().points.map((point) => point.rate)).toEqual([10, 2.5, 2.5, 2.5, 2.5])
})

test('thinking that is sent counts as writing, from its first piece', () => {
  const { meter, wait, write } = metered()
  meter.request()
  wait(300)
  write(200, 100, 16, true)
  wait(100)
  write(101, 100)
  meter.done(spent(602, 401))
  expect(meter.result()).toMatchObject({ average: 20, firstTokenMs: 300, writingMs: 30_000, estimated: false, hidden: 0 })
})

test('thinking that is counted but not sent is left out and the average is an estimate', () => {
  const { meter, wait, write } = metered()
  meter.request()
  wait(8_000)
  write(101, 100)
  meter.done(spent(5_404, 5_000))
  expect(meter.result()).toMatchObject({ average: 40, highest: 40, estimated: true, hidden: 5_000, waitingMs: 8_000 })
})

test('of thinking sent as a summary only the summary counts', () => {
  const { meter, wait, write } = metered()
  meter.request()
  write(51, 100, 16, true)
  wait(100)
  write(50, 100)
  // 800 characters of answer were 50 tokens, so the summary was about 51.
  meter.done(spent(2_050, 2_000))
  const speed = meter.result()
  expect(speed.estimated).toBe(true)
  expect(speed.hidden).toBe(1_949)
  expect(speed.average).toBeCloseTo(100 / 10, 1)
})

test('without streaming there is no speed, and nothing is made up', () => {
  const { meter, wait } = metered()
  meter.request()
  wait(9_000)
  meter.done(spent(900))
  expect(meter.result()).toMatchObject({ average: null, highest: null, lowest: null, firstTokenMs: null, firstTokenAverageMs: null, writingMs: 0, waitingMs: 9_000, totalMs: 9_000, points: [], measured: 0 })
})

test('tokens that were not reported: the times are known, the speed is not', () => {
  const { meter, wait, write } = metered()
  meter.request()
  wait(700)
  write(51, 100)
  meter.done(null)
  expect(meter.result()).toMatchObject({ average: null, highest: null, points: [], firstTokenMs: 700, writingMs: 5_000, measured: 0 })
})

test('a stopped reply keeps what its finished requests measured', () => {
  const { meter, wait, write } = metered()
  meter.request()
  write(31, 100)
  meter.done(spent(93), ['read_file'])
  wait(1_000)
  meter.request()
  wait(200)
  write(11, 100)
  // Saved while its last request is still open, and again after it.
  const stopped = meter.result()
  expect(stopped).toMatchObject({ average: 30, writingMs: 4_000, waitingMs: 200, toolsMs: 1_000, requests: 2, measured: 1 })
  meter.done(null)
  expect(meter.result()).toEqual(stopped)
})

test('stopped while it waits for the first piece, the wait still counts', () => {
  const { meter, wait } = metered()
  meter.request()
  wait(3_000)
  expect(meter.result()).toMatchObject({ average: null, firstTokenMs: null, waitingMs: 3_000, requests: 1 })
})

test('a very short reply has an average but no highest or lowest', () => {
  const short = metered()
  short.meter.request()
  short.write(9, 100)
  short.meter.done(spent(45))
  expect(short.meter.result()).toMatchObject({ average: 50, highest: null, lowest: null, points: [] })
  const few = metered()
  few.meter.request()
  few.write(9, 500)
  few.meter.done(spent(19))
  expect(few.meter.result()).toMatchObject({ highest: null, lowest: null, points: [] })
  const burst = metered()
  burst.meter.request()
  burst.write(3, 5)
  burst.meter.done(spent(300))
  expect(burst.meter.result().average).toBeNull()
})

test('10,000 pieces become at most 120 points with the highest and lowest among them', () => {
  const { meter, wait, say } = metered()
  meter.request()
  for (let n = 0; n < 10_000; n++) {
    // One slow and one fast second somewhere in the middle.
    wait(n >= 4_321 && n < 4_331 ? 200 : 50)
    say('x'.repeat(n >= 6_000 && n < 6_020 ? 40 : 4 + (n % 3)))
  }
  meter.done(spent(20_000))
  const speed = meter.result()
  const rates = speed.points.map((point) => point.rate)
  expect(speed.points.length).toBeLessThanOrEqual(120)
  expect(speed.points.length).toBeGreaterThan(80)
  expect(Math.max(...rates)).toBe(speed.highest!)
  expect(Math.min(...rates)).toBe(speed.lowest!)
  expect(speed.points.map((point) => point.ms)).toEqual(speed.points.map((point) => point.ms).sort((a, b) => a - b))
})

test('many rounds with tools keep a bounded number of pauses', () => {
  const { meter, wait, write } = metered()
  for (let n = 0; n < 400; n++) {
    meter.request()
    write(21, 100)
    meter.done(spent(100), [`tool_${n}`])
    wait(n + 1)
  }
  const speed = meter.result()
  expect(speed.points.length).toBeLessThanOrEqual(120)
  expect(speed.pauses.length).toBeLessThanOrEqual(120)
  expect(speed.toolsMs).toBe((400 * 401) / 2)
})

test('what is stored is read back, and anything else is left out', () => {
  const { meter, write } = metered()
  meter.request()
  write(31, 100)
  meter.done(spent(90))
  const speed = meter.result()
  expect(readSpeed(JSON.stringify(speed))).toEqual(speed)
  for (const bad of ['', '{', 'null', '[]', '{"average":"fast"}', '{"average":1,"points":3}', null, undefined, 7]) expect(readSpeed(bad)).toBeUndefined()
  expect(readSpeed(JSON.stringify({ ...speed, points: [{ ms: 1, rate: 'x', round: 0 }] }))).toBeUndefined()
})

// What the clock and the counts cannot tell is not told.
test('a first arrival with much in it starts the clock, and its tokens do not count', () => {
  const { meter, wait, write, say } = metered()
  meter.request()
  wait(1_000)
  say('x'.repeat(400))
  wait(100)
  write(100, 100, 4)
  meter.done(spent(200))
  expect(meter.result()).toMatchObject({ average: 10, highest: 10, lowest: 10, writingMs: 10_000 })
})

test('a reply that comes at once has no speed, also in a few large parts or with a small piece ahead', () => {
  for (const sizes of [[1_600], [800, 800], [500, 500, 600], [4, 4, 4, 4, 1_600, 4]]) {
    const { meter, wait, say } = metered()
    meter.request()
    for (const size of sizes) {
      wait(300)
      say('x'.repeat(size))
    }
    meter.done(spent(400))
    expect(meter.result()).toMatchObject({ average: null, highest: null, lowest: null, points: [], measured: 0, firstTokenMs: 300 })
  }
})

test('a long reply that was ready and only takes a while to come has no speed', () => {
  const { meter, wait, write } = metered()
  meter.request()
  wait(5_000)
  write(300, 5, 256)
  meter.done(spent(19_200))
  expect(meter.result()).toMatchObject({ average: null, highest: null, lowest: null, points: [], measured: 0 })
})

test('pieces a few milliseconds apart are one arrival, and all of it was written since the one before', () => {
  for (const [every, size] of [[1_000, 40], [1_013, 40], [987, 40], [500, 20], [250, 10]] as const) {
    const { meter, wait, write } = metered()
    meter.request()
    wait(800)
    for (let burst = 0; burst < 20; burst++) {
      if (burst) wait(every - (size - 1))
      write(size, 1)
    }
    meter.done(spent(20 * size))
    const { average, highest, lowest } = meter.result()
    const wanted = (size / every) * 1_000
    for (const rate of [average, highest, lowest]) expect(Math.abs(rate! / wanted - 1)).toBeLessThan(0.05)
  }
})

test('a fast steady stream is not taken for one arrival', () => {
  const { meter, wait, write } = metered()
  meter.request()
  wait(2_000)
  write(1_001, 4)
  meter.done(spent(1_001))
  const { average, highest, lowest } = meter.result()
  for (const rate of [average, highest, lowest]) expect(Math.abs(rate! / 250 - 1)).toBeLessThan(0.02)
})

test('a part whose time is not known leaves its request without a speed', () => {
  const { meter, write } = metered()
  meter.request()
  write(50, 100)
  meter.arrived(1_010_000, true)
  meter.wrote('late')
  meter.done(spent(50))
  expect(meter.result()).toMatchObject({ average: null, measured: 0 })
})

test('more tokens than bytes were not all sent: no speed, and it says why', () => {
  const { meter, wait, write } = metered()
  meter.request()
  write(101, 100)
  meter.done(spent(4_444))
  expect(meter.result()).toMatchObject({ average: null, points: [], measured: 0, overcounted: true })
  wait(100)
  meter.request()
  write(101, 100)
  meter.done(spent(101))
  expect(meter.result()).toMatchObject({ average: 10, measured: 1, overcounted: true })
  expect(readSpeed(JSON.stringify(meter.result()))).toEqual(meter.result())
  // Many letters of other scripts are more than one token, and never more than their bytes.
  const other = metered()
  other.meter.request()
  for (let n = 0; n < 41; n++) {
    if (n) other.wait(100)
    other.say('語🙂')
  }
  other.meter.done(spent(41 * 6))
  expect(other.meter.result()).toMatchObject({ average: 60 })
  expect(other.meter.result().overcounted).toBeUndefined()
})

test('no highest and lowest where the whole seconds hold too little, or the average is outside of them', () => {
  const tail = metered()
  tail.meter.request()
  tail.write(4, 500, 4)
  tail.wait(550)
  tail.write(9, 50, 100)
  tail.meter.done(spent(250))
  expect(tail.meter.result().average).toBeGreaterThan(50)
  expect(tail.meter.result()).toMatchObject({ highest: null, lowest: null, points: [] })
  const faster = metered()
  faster.meter.request()
  faster.write(11, 100, 40)
  faster.wait(100)
  faster.write(9, 100, 44)
  faster.meter.done(spent(200))
  expect(faster.meter.result().average).toBeGreaterThan(100)
  expect(faster.meter.result()).toMatchObject({ highest: null, lowest: null, points: [] })
})

test('a steady reply keeps its highest and lowest when the last part of a second was a trace faster', () => {
  const { meter, wait, write } = metered()
  meter.request()
  write(31, 100)
  wait(99)
  write(9, 99)
  meter.done(spent(400))
  const { average, highest, lowest } = meter.result()
  expect(highest).toBe(average!)
  expect(lowest! / average!).toBeGreaterThan(0.99)
})

test('one late piece in a burst does not cut the burst in two', () => {
  const { meter, wait, write } = metered()
  meter.request()
  wait(800)
  for (let burst = 0; burst < 8; burst++) {
    if (burst) wait(1_000 - 15)
    write(30, 0)
    wait(15)
    write(10, 0)
  }
  meter.done(spent(320))
  expect(meter.result()).toMatchObject({ average: 40, highest: 40, lowest: 40 })
})

test('a count that was not the last gives no speed, and is still spent', () => {
  const { meter, write } = metered()
  meter.request()
  write(101, 100)
  meter.done(spent(1), [], true)
  expect(meter.result()).toMatchObject({ average: null, measured: 0, writingMs: 10_000 })
  expect(meter.spent()).toEqual({ prompt: 100, completion: 1 })
})

// The readers: what counts as written, per API.
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})
const watched = async (target: object, events: object[]) => {
  globalThis.fetch = (async () => sse(...events)) as unknown as typeof fetch
  const seen: unknown[] = []
  const pieces: Piece[] = []
  const speed = {
    request: () => void seen.push('request'),
    arrived: () => {},
    wrote: (text: string, thought = false) => void (text && seen.push(thought ? { thought: text.length } : text.length)),
    done: (usage: unknown, tools?: string[], partial?: boolean) => void seen.push({ usage: Boolean(usage), tools, ...(partial ? { partial } : {}) }),
  }
  for await (const piece of complete({} as Env, { model: target as never, messages: [{ role: 'user', content: 'hi' }], speed })) pieces.push(piece)
  return { seen, pieces }
}
const own = { id: 'm', baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm', kind: 'compatible' }

test('chat completions: thinking, text and the input of a tool call are writing', async () => {
  const { seen, pieces } = await watched(own, [
    { choices: [{ delta: { role: 'assistant', content: '' } }] },
    { choices: [{ delta: { reasoning_content: 'hmm' } }] },
    { choices: [{ delta: { content: 'Hello' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'read_file', arguments: '' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a"}' } }] } }] },
    { choices: [], usage: { prompt_tokens: 5, completion_tokens: 9 } },
  ])
  expect(seen).toEqual(['request', { thought: 3 }, 5, 9, 8, 4, { usage: true, tools: ['read_file'] }])
  expect(pieces.map((piece) => piece.kind)).toEqual(['reasoning', 'text', 'usage', 'tool'])
})

test('a tool call sent as a growing snapshot counts what is new', async () => {
  const { seen } = await watched(own, [
    { choices: [{ delta: { tool_call: { id: 'a', function: { name: 'read_file', arguments: '{"pa' } } } }] },
    { choices: [{ delta: { tool_call: { id: 'a', function: { name: 'read_file', arguments: '{"path":"a"}' } } } }] },
  ])
  expect(seen).toEqual(['request', 13, 8, { usage: false, tools: ['read_file'] }])
})

const read = async (reader: typeof readMessages | typeof readResponses, events: object[]) => {
  const seen: unknown[] = []
  const signals = { timeout: new AbortController().signal, wrote: (text: string, thought = false) => void (text && seen.push(thought ? { thought: text.length } : text.length)) }
  for await (const piece of reader(sse(...events), signals)) void piece
  return seen
}

test('the messages API: the same', async () => {
  expect(
    await read(readMessages, [
      { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'xxxxxxxxxxxx' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'a', name: 'read_file' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
      { type: 'message_stop' },
    ]),
  ).toEqual([{ thought: 3 }, 5, 9, 8])
})

test('the Responses API: the same, and the finished call is not counted twice', async () => {
  expect(
    await read(readResponses, [
      { type: 'response.reasoning_summary_text.delta', summary_index: 0, delta: 'hmm' },
      { type: 'response.output_text.delta', delta: 'Hello' },
      { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'a', name: 'read_file', arguments: '' } },
      { type: 'response.function_call_arguments.delta', delta: '{"path":' },
      { type: 'response.function_call_arguments.delta', delta: '"a"}' },
      { type: 'response.function_call_arguments.done', arguments: '{"path":"a"}' },
      { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'a', name: 'read_file', arguments: '{"path":"a"}' } },
      { type: 'response.completed' },
    ]),
  ).toEqual([{ thought: 3 }, 5, 9, 8, 4])
})

test('counts that came before the text ended are not the counts of the reply', async () => {
  const deltas = [1, 2, 3].map((n) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `word${n}` } }))
  const start = { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } }
  const usage = async (events: object[]) => {
    const pieces: Piece[] = []
    const error = await (async () => {
      for await (const piece of readMessages(sse(...events), { timeout: new AbortController().signal })) pieces.push(piece)
    })().catch((failure: AiError) => failure)
    return { last: pieces.at(-1), code: error?.code }
  }
  // Without its end the reply is interrupted, and what it used by then still counts.
  expect(await usage([start, ...deltas])).toEqual({ last: { kind: 'usage', usage: { prompt: 5, completion: 1 }, partial: true }, code: 'interrupted' })
  expect(await usage([start, ...deltas, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }])).toEqual({ last: { kind: 'usage', usage: { prompt: 5, completion: 9 } }, code: undefined })
  // Chat completions: a running count belongs to the text it came with.
  const chunk = (completion?: number) => ({ choices: [{ delta: { content: 'word' } }], ...(completion ? { usage: { prompt_tokens: 5, completion_tokens: completion } } : {}) })
  expect((await watched(own, [chunk(1), chunk(2), chunk(3)])).seen.at(-1)).toEqual({ usage: true, tools: [] })
  expect((await watched(own, [chunk(1), chunk(), chunk()])).seen.at(-1)).toEqual({ usage: true, tools: [], partial: true })
})
