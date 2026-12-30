import { expect, test } from 'bun:test'

import { raceDetach } from '../src/worker/callRunner'

const later = <T,>(value: T, ms: number) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))
const still = { detached: () => false, stopped: () => false, paused: () => false, poll: 5 }

test('work that finishes first is done', async () => {
  expect(await raceDetach(later('ok', 10), { ...still, timeoutMs: 500 })).toEqual({ kind: 'done', value: 'ok' })
})

test('a move to the background lets the work go on', async () => {
  let finished = false
  const work = later('ok', 60).then((value) => ((finished = true), value))
  expect(await raceDetach(work, { ...still, timeoutMs: 500, detached: () => true })).toEqual({ kind: 'detached' })
  expect(finished).toBe(false)
  expect(await work).toBe('ok')
})

test('time runs out', async () => {
  expect(await raceDetach(later('ok', 300), { ...still, timeoutMs: 30 })).toEqual({ kind: 'timeout' })
})

test('waiting for the person does not use up the time', async () => {
  expect(await raceDetach(later('ok', 90), { ...still, timeoutMs: 30, paused: () => true })).toEqual({ kind: 'done', value: 'ok' })
})

test('a stopped reply lets go at once', async () => {
  expect(await raceDetach(later('ok', 300), { ...still, timeoutMs: 500, stopped: () => true })).toEqual({ kind: 'stopped' })
})

test('work that fails still throws', async () => {
  expect(raceDetach(Promise.reject(new Error('no')), { ...still, timeoutMs: 100 })).rejects.toThrow('no')
})
