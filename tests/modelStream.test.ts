// How the body of a model's reply is read: ahead of whoever takes the events, but never without end.
import { expect, test } from 'bun:test'

import { jsonEvents, type Signals } from '../src/worker/modelStream'

const encoder = new TextEncoder()
const line = (n: number | string) => encoder.encode(`data: ${JSON.stringify({ n })}\n\n`)
const body = (source: UnderlyingDefaultSource<Uint8Array>) => new Response(new ReadableStream(source, { highWaterMark: 0 }))
const signals = (more: Partial<Signals> = {}): Signals => ({ timeout: new AbortController().signal, ...more })

/** Everything that arrives, taken with a wait after each event; an error is the last entry. */
async function take(response: Response, using: Signals, wait = 0) {
  const seen: unknown[] = []
  try {
    for await (const { n } of jsonEvents<{ n: unknown }>(response, using)) {
      seen.push(n)
      if (wait) await Bun.sleep(wait)
    }
  } catch (error) {
    seen.push((error as { code?: string }).code)
  }
  return seen
}

test('the time of an event is that of its arrival, however slow the one who takes it', async () => {
  const at: number[] = []
  let n = 0
  const response = body({
    async pull(controller) {
      if (n === 12) return controller.close()
      await Bun.sleep(25)
      controller.enqueue(line(n++))
    },
  })
  const started = Date.now()
  const seen = await take(response, signals({ arrived: (time) => void at.push(time) }), 80)
  expect(seen).toEqual(Array.from({ length: 12 }, (_, index) => index))
  expect(Date.now() - started).toBeGreaterThan(900)
  expect(at.at(-1)! - at[0]!).toBeLessThan(500)
  expect(at.at(-1)! - at[0]!).toBeGreaterThan(240)
})

test('events of one arrival have one time', async () => {
  const at: number[] = []
  await take(new Response(Array.from({ length: 6 }, (_, n) => `data: {"n":${n}}\n\n`).join('')), signals({ arrived: (time) => void at.push(time) }), 15)
  expect(at).toHaveLength(6)
  expect(new Set(at).size).toBe(1)
})

test('a very long reply waits when nobody takes it, and then comes whole and in order', async () => {
  const long = 'x'.repeat(10_000)
  const total = 600
  let sent = 0
  const response = body({
    pull(controller) {
      if (sent === total) return controller.close()
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ n: sent++, long })}\n\n`))
    },
  })
  const held: boolean[] = []
  const events = jsonEvents<{ n: number }>(response, signals({ arrived: (_, late) => void held.push(late) }))
  const seen = [(await events.next()).value!.n]
  await Bun.sleep(100)
  // About a million characters, of six.
  expect(sent).toBeLessThan(110)
  for await (const { n } of events) seen.push(n)
  expect(seen).toEqual(Array.from({ length: total }, (_, n) => n))
  // What was sent into the full buffer has no true time, and says so.
  expect(held[0]).toBe(false)
  expect(held).toContain(true)
})

test('an error in the middle comes after everything that arrived before it', async () => {
  let n = 0
  const response = body({
    pull(controller) {
      if (n === 5) return controller.error(new Error('gone'))
      controller.enqueue(line(n++))
    },
  })
  expect(await take(response, signals(), 10)).toEqual([0, 1, 2, 3, 4, 'interrupted'])
  expect(await take(new Response('data: {"n":1}\n\ndata: {"n":\n\ndata: {"n":3}\n\n'), signals(), 5)).toEqual([1, 'malformed'])
})

test('stopping ends it at once and quietly, also with much still to take', async () => {
  const stop = new AbortController()
  let n = 0
  const response = body({
    pull(controller) {
      if (n < 50) return controller.enqueue(line(n++))
      return new Promise(() => {})
    },
  })
  const seen: number[] = []
  for await (const event of jsonEvents<{ n: number }>(response, signals({ client: stop.signal }))) {
    seen.push(event.n)
    await Bun.sleep(5)
    if (event.n === 3) stop.abort()
  }
  expect(seen).toEqual([0, 1, 2, 3])
})

test('a reply that takes too long says so, also with much still to take', async () => {
  const late = new AbortController()
  let n = 0
  const response = body({ pull: (controller) => controller.enqueue(line(n++)) })
  setTimeout(() => late.abort(), 30)
  const seen = await take(response, signals({ timeout: late.signal }), 5)
  expect(seen.at(-1)).toBe('timeout')
  expect(seen.length).toBeLessThan(15)
})

test('whoever stops taking ends the reading, waiting for more or for room', async () => {
  for (const size of [1, 200_000]) {
    let cancelled = false
    let sent = 0
    const response = body({
      pull(controller) {
        if (size === 1 && sent) return new Promise(() => {})
        sent++
        controller.enqueue(line('y'.repeat(size)))
      },
      cancel: () => void (cancelled = true),
    })
    for await (const event of jsonEvents(response, signals())) {
      expect(event).toBeDefined()
      await Bun.sleep(20)
      break
    }
    await Bun.sleep(20)
    expect(cancelled).toBe(true)
    const then = sent
    await Bun.sleep(20)
    expect(sent).toBe(then)
  }
})

test('a letter cut in two by the network is one letter', async () => {
  const bytes = encoder.encode('data: {"n":"zażółć 🙂"}\n\n')
  let n = 0
  const response = body({
    pull: (controller) => (n < bytes.length ? controller.enqueue(bytes.slice(n, ++n)) : controller.close()),
  })
  expect(await take(response, signals())).toEqual(['zażółć 🙂'])
})
