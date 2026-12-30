import { expect, test } from 'bun:test'

import { createLiveDictation, type LiveText } from '../src/app/lib/liveDictation'
import { FRAME_MS } from '../src/app/lib/voiceCapture'

const VOICE = 0.1
const QUIET = 0.001
const seconds = (count: number) => (count * 1000) / FRAME_MS

type Request = { from: number; to: number; signal: AbortSignal; answer(text: string): Promise<void>; fail(message?: string): Promise<void> }

/** The frames are the clock: a frame is 20 ms, and its first sample says which one it is. */
function setup(options: { live?: boolean; room?: number } = {}) {
  const requests: Request[] = []
  const shown: LiveText[] = []
  let at = 0
  const running = new Set<Request>()
  let most = 0
  const dictation = createLiveDictation({
    ...options,
    change: (text) => shown.push(text),
    transcribe: (frames, signal) =>
      new Promise((resolve, reject) => {
        const settle = async (end: () => void) => {
          running.delete(request)
          end()
          for (let i = 0; i < 5; i++) await Promise.resolve()
        }
        const request: Request = {
          from: frames[0]![0]!,
          to: frames[frames.length - 1]![0]! + 1,
          signal,
          answer: (text) => settle(() => resolve(text)),
          fail: (message = 'No connection') => settle(() => reject(new Error(message))),
        }
        signal.addEventListener('abort', () => void settle(() => reject(new DOMException('Aborted', 'AbortError'))))
        requests.push(request)
        running.add(request)
        most = Math.max(most, running.size)
      }),
  })
  const sound = (level: number, length: number) => {
    for (let i = 0; i < seconds(length); i++) dictation.push(new Float32Array([at++]), level)
  }
  return {
    dictation,
    requests,
    shown,
    most: () => most,
    at: () => at,
    last: () => requests[requests.length - 1]!,
    // A voice dips between syllables; a steady sound would be the room.
    say: (length: number) => {
      for (let i = 0; i < seconds(length); i++) dictation.push(new Float32Array([at++]), i % 15 < 2 ? 0.004 : VOICE)
    },
    pause: (length: number) => sound(QUIET, length),
    text: () => dictation.text(),
  }
}

test('the open part is asked about again each second, and its words are provisional', async () => {
  const live = setup()
  live.pause(1)
  expect(live.requests).toHaveLength(0)
  live.say(1.2)
  expect(live.requests).toHaveLength(1)
  await live.last().answer('Zażółć')
  expect(live.text()).toEqual({ settled: '', provisional: 'Zażółć' })
  live.say(0.5)
  expect(live.requests).toHaveLength(1)
  live.say(0.6)
  expect(live.requests).toHaveLength(2)
  expect(live.requests[1]!.from).toBe(live.requests[0]!.from)
  // The first syllable is in it, from before the voice was noticed.
  expect(live.requests[0]!.from).toBeLessThanOrEqual(seconds(1))
  await live.last().answer('Zażółcić gęślą')
  expect(live.text()).toEqual({ settled: '', provisional: 'Zażółcić gęślą' })
})

test('a pause ends a part: its last answer settles it and the next words are provisional', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  await live.last().answer('Dodaj przycisk')
  live.pause(0.7)
  expect(live.requests).toHaveLength(2)
  await live.last().answer('Dodaj przycisk.')
  expect(live.text()).toEqual({ settled: 'Dodaj przycisk.', provisional: '' })
  live.pause(0.5)
  live.say(1.3)
  await live.last().answer('Potem')
  expect(live.text()).toEqual({ settled: 'Dodaj przycisk.', provisional: 'Potem' })
  expect(live.last().from).toBeGreaterThanOrEqual(live.requests[1]!.to)
})

test('speech without a pause is cut at 15 seconds at the latest, and no sound is lost between', async () => {
  const live = setup()
  live.pause(0.4)
  let guard = 0
  const cut = () => live.text().settled !== ''
  while (!cut() && guard++ < 40) {
    live.say(0.5)
    await live.last()?.answer('słowa')
  }
  const whole = live.last()
  expect(whole.to - whole.from).toBeLessThanOrEqual(seconds(15))
  expect(whole.to - whole.from).toBeGreaterThan(seconds(13))
  live.say(1.5)
  expect(live.last().from).toBe(whole.to)
})

test('there are never two requests at once, and parts that waited go out together', async () => {
  const live = setup()
  live.pause(0.4)
  // Answers take 5 s; the person speaks in short sentences.
  live.say(1.2)
  for (let i = 0; i < 3; i++) {
    live.pause(0.8)
    live.say(1)
  }
  live.pause(0.8)
  expect(live.requests).toHaveLength(1)
  await live.last().answer('Raz')
  expect(live.text().provisional).toBe('Raz')
  live.pause(0.1)
  expect(live.requests).toHaveLength(2)
  expect(live.last().from).toBe(live.requests[0]!.from)
  expect(live.last().to - live.last().from).toBeGreaterThan(seconds(6))
  await live.last().answer('Raz. Dwa. Trzy. Cztery.')
  expect(live.text()).toEqual({ settled: 'Raz. Dwa. Trzy. Cztery.', provisional: '' })
  live.pause(3)
  expect(live.requests).toHaveLength(2)
  expect(live.most()).toBe(1)
})

test('an answer about a part that has gone on does not settle it', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  const early = live.last()
  live.say(0.6)
  live.pause(0.8)
  await early.answer('Może')
  expect(live.text()).toEqual({ settled: '', provisional: 'Może' })
  live.pause(0.1)
  await live.last().answer('Morze jest zimne')
  expect(live.text()).toEqual({ settled: 'Morze jest zimne', provisional: '' })
})

test('long silence asks for nothing', () => {
  const live = setup()
  live.pause(60)
  expect(live.requests).toHaveLength(0)
  expect(live.shown).toHaveLength(0)
})

test('what a model writes for noise is not shown', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  await live.last().answer('Dziękuję za oglądanie.')
  expect(live.text()).toEqual({ settled: '', provisional: '' })
})

test('stop asks once more about the whole recording, and that text replaces the shown one', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  await live.last().answer('Może')
  live.pause(0.8)
  await live.last().answer('Może jest zimne')
  live.say(1.2)
  const running = live.last()
  const final = live.dictation.finish()
  expect(running.signal.aborted).toBe(true)
  await Promise.resolve()
  expect(live.last()).toMatchObject({ from: 0, to: live.at() })
  // The shown text stays while the whole is checked.
  expect(live.text().settled).toBe('Może jest zimne')
  await live.last().answer(' Morze jest zimne,\n mówię. ')
  expect(await final).toEqual({ text: 'Morze jest zimne, mówię.', checked: true })
  expect(live.most()).toBe(1)
  // Nothing after the stop counts.
  live.say(5)
  expect(live.last().to).toBeLessThan(live.at())
})

test('a very short recording is asked about once, at the end', async () => {
  const live = setup()
  live.say(0.3)
  const final = live.dictation.finish()
  expect(live.requests).toHaveLength(1)
  await live.last().answer('Tak')
  expect(await final).toEqual({ text: 'Tak', checked: true })
})

test('when the last request fails the shown text stays, and another try can still check it', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  await live.last().answer('Może jest zimne')
  const final = live.dictation.finish()
  await live.last().fail('No connection')
  expect(await final).toMatchObject({ text: 'Może jest zimne', checked: false, error: new Error('No connection') })
  const again = live.dictation.finish()
  await live.last().answer('Morze jest zimne')
  expect(await again).toEqual({ text: 'Morze jest zimne', checked: true })
})

test('shown words stay when the last answer has none', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  await live.last().answer('Tak, proszę')
  const final = live.dictation.finish()
  await live.last().answer('...')
  expect(await final).toEqual({ text: 'Tak, proszę', checked: false, unheard: true })
})

test('over 30 seconds the parts are checked one after another, cut at pauses, with no sound left out', async () => {
  const live = setup()
  live.pause(0.4)
  for (let i = 0; i < 5; i++) {
    live.say(9)
    await live.last().answer(`żywe ${i}`)
    live.pause(1)
    await live.last().answer(`żywe ${i}`)
    // The one about the finished part.
    live.pause(0.02)
    await live.last().answer(`żywe ${i}`)
  }
  const before = live.requests.length
  const final = live.dictation.finish()
  let count = 0
  while (live.requests.length > before + count) {
    count++
    await live.last().answer(`sprawdzone ${count}`)
    for (let i = 0; i < 5; i++) await Promise.resolve()
    if (count === 1) expect(live.text()).toEqual({ settled: 'sprawdzone 1 żywe 2 żywe 3 żywe 4', provisional: '' })
  }
  const checks = live.requests.slice(before)
  expect(checks[0]!.from).toBe(0)
  // Only the silence after the last pause is not asked about.
  expect(live.at() - checks[checks.length - 1]!.to).toBeLessThan(seconds(0.5))
  for (const [i, check] of checks.entries()) {
    expect(check.to - check.from).toBeLessThanOrEqual(seconds(30))
    if (i) expect(check.from).toBe(checks[i - 1]!.to)
  }
  expect(await final).toEqual({ text: 'sprawdzone 1 sprawdzone 2', checked: true })
  expect(live.most()).toBe(1)
})

test('a failure in a long recording keeps what was checked and the shown rest', async () => {
  const live = setup()
  live.pause(0.4)
  for (let i = 0; i < 5; i++) {
    live.say(9)
    await live.last().answer(`żywe ${i}`)
    live.pause(1)
    await live.last().answer(`żywe ${i}`)
    // The one about the finished part.
    live.pause(0.02)
    await live.last().answer(`żywe ${i}`)
  }
  const final = live.dictation.finish()
  await live.last().answer('sprawdzone')
  await live.last().fail()
  expect(await final).toMatchObject({ text: 'sprawdzone żywe 2 żywe 3 żywe 4', checked: false })
  const count = live.requests.length
  const again = live.dictation.finish()
  // Only what is still open is asked about again.
  expect(live.requests).toHaveLength(count + 1)
  expect(live.last().from).toBeGreaterThan(0)
  await live.last().answer('reszta')
  expect(await again).toEqual({ text: 'sprawdzone reszta', checked: true })
})

test('long stretches without any sound are not checked', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(2)
  live.pause(100)
  const before = live.requests.length
  await live.last().answer('Koniec')
  const final = live.dictation.finish()
  await live.last().answer('Koniec.')
  expect(await final).toEqual({ text: 'Koniec.', checked: true })
  expect(live.requests).toHaveLength(before + 1)
})

test('cancel while a request runs: it is given up and nothing changes any more', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  const running = live.last()
  live.dictation.cancel()
  expect(running.signal.aborted).toBe(true)
  await running.answer('Za późno')
  live.say(3)
  expect(live.requests).toHaveLength(1)
  expect(live.shown).toHaveLength(0)
})

test('cancel while the whole recording is checked gives no text', async () => {
  const live = setup()
  live.say(2)
  const final = live.dictation.finish()
  live.dictation.cancel()
  expect(await final).toBe(null)
})

test('a failed live request keeps the text and waits longer each time', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  await live.last().answer('Dzień dobry')
  live.say(1)
  await live.last().fail()
  expect(live.text().provisional).toBe('Dzień dobry')
  const failedAt = live.at()
  let guard = 0
  while (live.requests.length === 2 && guard++ < 500) live.say(0.02)
  const first = live.at() - failedAt
  await live.last().fail()
  const next = live.at()
  while (live.requests.length === 3 && guard++ < 1000) live.say(0.02)
  expect(first).toBeGreaterThanOrEqual(seconds(2))
  expect(live.at() - next).toBeGreaterThan(first)
})

test('with live text off only the end is asked about', async () => {
  const live = setup({ live: false })
  live.pause(0.4)
  live.say(5)
  live.pause(1)
  expect(live.requests).toHaveLength(0)
  const final = live.dictation.finish()
  await live.last().answer('Gotowe')
  expect(await final).toEqual({ text: 'Gotowe', checked: true })
})

test('given the level of the room it starts in the middle of speech', () => {
  const live = setup({ room: 0.004 })
  live.say(1)
  expect(live.requests).toHaveLength(1)
  expect(live.last().from).toBe(0)
})

test('one utterance without a pause in it is not asked about twice when it ends', async () => {
  const live = setup({ room: 0.004 })
  live.say(1.2)
  await live.last().answer('Może')
  live.pause(1)
  expect(live.requests).toHaveLength(2)
  const final = live.dictation.finish()
  expect(live.last().signal.aborted).toBe(false)
  await live.last().answer('Morze')
  expect(await final).toEqual({ text: 'Morze', checked: true })
  expect(live.requests).toHaveLength(2)
})

test('an utterance whose last live request failed is asked about once more', async () => {
  const live = setup({ room: 0.004 })
  live.say(1.2)
  await live.last().answer('Może')
  live.pause(1)
  const final = live.dictation.finish()
  await live.last().fail()
  expect(live.requests).toHaveLength(3)
  await live.last().answer('Morze')
  expect(await final).toEqual({ text: 'Morze', checked: true })
})

test('an answer without words is not the last one: the next try asks again', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  await live.last().answer('Kot')
  const first = live.dictation.finish()
  await live.last().answer('')
  expect(await first).toEqual({ text: 'Kot', checked: false, unheard: true })
  const count = live.requests.length
  const again = live.dictation.finish()
  expect(live.requests).toHaveLength(count + 1)
  await live.last().answer('Kod')
  expect(await again).toEqual({ text: 'Kod', checked: true })
})

test('after no words at all another try asks again too', async () => {
  const live = setup()
  live.say(0.5)
  const first = live.dictation.finish()
  await live.last().answer('')
  expect(await first).toEqual({ text: '', checked: true, unheard: true })
  const again = live.dictation.finish()
  expect(live.requests).toHaveLength(2)
  await live.last().answer('Tak')
  expect(await again).toEqual({ text: 'Tak', checked: true })
})

test('a live answer without words does not take back the shown ones', async () => {
  const live = setup()
  live.pause(0.4)
  live.say(1.2)
  await live.last().answer('Dzień dobry')
  live.say(1)
  await live.last().answer('')
  expect(live.text()).toEqual({ settled: '', provisional: 'Dzień dobry' })
  live.pause(0.7)
  await live.last().answer('')
  expect(live.text()).toEqual({ settled: 'Dzień dobry', provisional: '' })
})

test('an utterance whose last answer has no words was not heard, and another try asks again', async () => {
  const live = setup({ room: 0.004 })
  live.say(1.2)
  await live.last().answer('Dziękuję za uwagę')
  live.pause(1.1)
  const final = live.dictation.finish()
  await live.last().answer('')
  expect(await final).toMatchObject({ checked: false, unheard: true })
  const asked = live.requests.length
  const again = live.dictation.finish()
  expect(live.requests).toHaveLength(asked + 1)
  await live.last().answer('Dzień dobry')
  expect(await again).toEqual({ text: 'Dzień dobry', checked: true })
})

test('only when every stretch has no words was nothing heard', async () => {
  for (const [first, second, unheard] of [['', '', true], ['Raz', '', undefined], ['', 'Dwa', undefined]] as const) {
    const live = setup({ live: false })
    live.pause(0.5)
    live.say(20)
    live.pause(1)
    live.say(20)
    const final = live.dictation.finish()
    await live.last().answer(first)
    await live.last().answer(second)
    expect(live.requests).toHaveLength(2)
    expect((await final as { unheard?: true }).unheard).toBe(unheard)
  }
})
