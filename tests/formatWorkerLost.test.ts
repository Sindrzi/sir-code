// The worker can be missing: a window that stays open over an update asks for a file that is gone.
import { afterAll, beforeAll, expect, test } from 'bun:test'

import type { Outcome } from '../src/app/lib/formatPool'

// A copy of its own: the other tests have a worker running already.
const own = '../src/app/lib/formatPool?lost'
const { ask, PAUSES } = (await import(own)) as typeof import('../src/app/lib/formatPool')

const RealWorker = globalThis.Worker
const pauses = [...PAUSES]
let started = 0
let mode: 'error' | 'throw' | 'works' = 'error'

class LostWorker {
  onerror: ((event: { preventDefault: () => void }) => void) | null = null
  onmessage = null
  constructor(url: URL, options: WorkerOptions) {
    started++
    if (mode === 'works') return new RealWorker(url, options) as unknown as LostWorker
    if (mode === 'throw') throw new Error('worker-src')
    setTimeout(() => this.onerror?.({ preventDefault() {} }), 1)
  }
  postMessage() {}
  terminate() {}
}
beforeAll(() => {
  globalThis.Worker = LostWorker as unknown as typeof Worker
  PAUSES.splice(0, 9, 10, 20, 40, 300)
})
afterAll(() => {
  globalThis.Worker = RealWorker
  PAUSES.splice(0, 9, ...pauses)
})

const how = { breaks: false, colours: true }
const long = (name: string) => `**${name}** ${'word '.repeat(2_000)}`
const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('a worker that cannot be loaded is tried a few times, then texts are shown plain, and formatted when it loads later', async () => {
  const told: Outcome[] = []
  ask(long('one'), how, (outcome) => told.push(outcome))
  await rest(200)
  expect(started).toBe(4)
  // Plain for now, told once.
  expect(told).toEqual([null])
  // Another text does not start it again, and need not wait to be shown.
  const other: Outcome[] = []
  mode = 'throw'
  ask(long('two'), how, (outcome) => other.push(outcome))
  await rest(20)
  expect(other).toEqual([null])
  expect(started).toBe(4)
  // A short text that was sent here is formatted without the worker.
  const short = await new Promise<Outcome>((resolve) => void ask('**short**', how, (outcome) => outcome && resolve(outcome)))
  expect(short!.children).toHaveLength(1)
  await rest(300)
  expect(started).toBe(5)
  mode = 'works'
  await rest(1_500)
  expect(started).toBeLessThan(9)
  expect(told).toHaveLength(2)
  expect(told[1]!.children).toHaveLength(1)
  expect(other[1]!.children).toHaveLength(1)
}, 20_000)
