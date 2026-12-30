import { expect, test } from 'bun:test'

import { createVad, type VadEvent } from '../src/app/lib/voiceVad'
import { downsample, encodeWav, rmsOf } from '../src/app/lib/voiceWav'

const FRAME = 20
/** Runs levels through the detector: [level, milliseconds] pairs. */
const run = (parts: [number, number][], options = {}, guard = false) => {
  const vad = createVad(options)
  const events: { event: VadEvent; at: number }[] = []
  let at = 0
  for (const [level, ms] of parts) {
    for (let t = 0; t < ms; t += FRAME) {
      at += FRAME
      const wobble = 1 + 0.2 * Math.sin(at / 37)
      const event = vad.push(level * wobble, FRAME, guard)
      if (event) events.push({ event, at })
    }
  }
  return events
}

test('speech starts quickly and ends after about a second of silence', () => {
  const events = run([[0.002, 1000], [0.08, 1500], [0.002, 2000]])
  expect(events.map((e) => e.event)).toEqual(['start', 'end'])
  expect(events[0].at - 1000).toBeLessThanOrEqual(200)
  expect(events[1].at - 2500).toBeGreaterThanOrEqual(900)
  expect(events[1].at - 2500).toBeLessThanOrEqual(1200)
})

test('a short pause inside a sentence does not end it', () => {
  expect(run([[0.002, 800], [0.08, 800], [0.002, 600], [0.08, 800], [0.002, 1500]]).map((e) => e.event)).toEqual(['start', 'end'])
})

test('a click is dropped, not sent', () => {
  expect(run([[0.002, 800], [0.2, 60], [0.002, 1500]])).toEqual([])
  expect(run([[0.002, 800], [0.2, 160], [0.002, 1500]]).map((e) => e.event)).toEqual(['start', 'drop'])
})

test('it adapts to a noisy room', () => {
  expect(run([[0.02, 5000]]).length).toBe(0)
  expect(run([[0.02, 3000], [0.15, 1200], [0.02, 1800]]).map((e) => e.event)).toEqual(['start', 'end'])
})

test('a fan switched on later does not hold the microphone forever', () => {
  const events = run([[0.002, 1000], [0.03, 12000], [0.15, 1200], [0.03, 1800]])
  expect(events.at(-1)?.event).toBe('end')
  expect(events.at(-2)?.at).toBeGreaterThan(13000)
})

test('while the app speaks, only a clearly louder and longer voice interrupts', () => {
  expect(run([[0.002, 800], [0.02, 1500]], {}, true)).toEqual([])
  expect(run([[0.002, 800], [0.02, 1500]], {}, false)[0]?.event).toBe('start')
  expect(run([[0.002, 800], [0.12, 800]], {}, true)[0]?.event).toBe('start')
})

test('a very long utterance is cut and sent', () => {
  const events = run([[0.002, 500], ...Array.from({ length: 20 }, () => [[0.1, 400], [0.002, 200]] as [number, number][]).flat()], { maxMs: 5000 })
  expect(events[1].event).toBe('end')
})

test('reset forgets the utterance in progress', () => {
  const vad = createVad()
  for (let i = 0; i < 50; i++) vad.push(0.002, FRAME)
  for (let i = 0; i < 20; i++) vad.push(0.1, FRAME)
  expect(vad.speaking()).toBe(true)
  vad.reset()
  expect(vad.speaking()).toBe(false)
})

test('audio becomes a 16 kHz mono WAV', async () => {
  const tone = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i / 20) * 0.5)
  const low = downsample(tone, 48000, 16000)
  expect(low.length).toBe(16000)
  expect(rmsOf(low)).toBeCloseTo(rmsOf(tone), 1)
  const view = new DataView(await encodeWav([tone], 48000).arrayBuffer())
  const tag = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)))
  expect([tag(0), tag(8), tag(36)]).toEqual(['RIFF', 'WAVE', 'data'])
  expect(view.getUint32(24, true)).toBe(16000)
  expect(view.byteLength).toBe(44 + 32000)
  expect(downsample(tone, 16000, 16000)).toBe(tone)
})
