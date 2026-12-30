import { afterEach, expect, test } from 'bun:test'

import type { VoiceStatus } from '../src/shared/voice'
import { VOICE_DEFAULTS } from '../src/shared/voice'
import { VoiceSession } from '../src/app/lib/voiceSession'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const tick = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function setup(liveText = true) {
  const status = { settings: { ...VOICE_DEFAULTS, liveText }, transcribe: { engine: 'computer', name: '', model: '' }, needsModel: null, local: null, speakers: [], hearers: [], speak: null } as VoiceStatus
  const said: string[] = []
  const answers: ((response: Response) => void)[] = []
  let running = 0
  let most = 0
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    !url.includes('/voice/transcribe') ? Promise.resolve(Response.json({ ok: true })) : new Promise<Response>((resolve, reject) => {
      most = Math.max(most, ++running)
      init?.signal?.addEventListener('abort', () => (running--, reject(new DOMException('Aborted', 'AbortError'))))
      answers.push((response) => (running--, resolve(response)))
    })) as typeof fetch
  const session = new VoiceSession(status, { change: () => {}, say: (text) => said.push(text), reloadSettings: async () => {} })
  session.send({ type: 'ready' })
  const hear = (session as unknown as { onFrame(samples: Float32Array, level: number): void }).onFrame
  const sound = (seconds: number, loud: boolean) => {
    for (let i = 0; i < seconds * 50; i++) {
      const level = loud && i % 15 > 1 ? 0.1 : 0.004
      hear(new Float32Array(320).fill(level), level)
    }
  }
  return {
    session, said, answers, most: () => most,
    say: (seconds: number) => sound(seconds, true),
    pause: (seconds: number) => sound(seconds, false),
    answer: async (text: string) => {
      answers[answers.length - 1]!(Response.json({ text }))
      await tick()
    },
  }
}

test('voice mode shows what it hears while the person speaks, and sends the checked text', async () => {
  const { session, said, answers, say, pause, answer } = setup()
  pause(0.5)
  say(1.5)
  await tick()
  await answer('Może')
  expect(session.caption).toEqual({ settled: '', provisional: 'Może' })
  expect(said).toEqual([])
  pause(1.2)
  await tick()
  await answer('Morze jest zimne')
  expect(said).toEqual(['Morze jest zimne'])
  expect(session.caption).toBe(null)
  expect(answers).toHaveLength(2)
})

test('two sentences are never recognised at the same time and arrive in order', async () => {
  const { said, most, say, pause, answer } = setup()
  pause(0.5)
  say(1.5)
  pause(1.2)
  await tick()
  say(1.5)
  await tick()
  await answer('Pierwsze')
  pause(1.2)
  await tick()
  await answer('Drugie')
  expect(said).toEqual(['Pierwsze', 'Drugie'])
  expect(most()).toBe(1)
})

test('muting drops the caption, and without live text there is none', async () => {
  const on = setup()
  on.pause(0.5)
  on.say(1.5)
  await tick()
  await on.answer('Może')
  on.session.send({ type: 'mute', on: true })
  expect(on.session.caption).toBe(null)
  const off = setup(false)
  off.pause(0.5)
  off.say(3)
  await tick()
  expect(off.answers).toHaveLength(0)
  off.pause(1.2)
  await tick()
  await off.answer('Gotowe')
  expect(off.said).toEqual(['Gotowe'])
  expect(off.session.caption).toBe(null)
})

test('a long message is sent whole when the check hears nothing in one stretch of it', async () => {
  const { said, answers, say, pause, answer } = setup()
  pause(0.5)
  const shown = async (words: string) => {
    say(9)
    await tick()
    await answer(words)
    pause(0.7)
    await tick()
    await answer(words)
    pause(0.1)
    await tick()
    await answer(words)
  }
  for (const words of ['Raz.', 'Dwa.', 'Trzy.', 'Cztery.']) await shown(words)
  const before = answers.length
  pause(1.2)
  await tick()
  await answer('Raz, dwa.')
  await answer('')
  expect(answers.length).toBeGreaterThan(before)
  expect(said).toHaveLength(1)
  expect(said[0]).toStartWith('Raz, dwa.')
  expect(said[0]).toEndWith('Cztery.')
})

test('when the whole check of an utterance hears nothing, nothing is sent and that is said', async () => {
  const { session, said, say, pause, answer } = setup()
  pause(0.5)
  say(1.5)
  await tick()
  await answer('Dziękuję za uwagę')
  pause(1.2)
  await tick()
  await answer('')
  expect(said).toEqual([])
  expect(session.state.error).toBe('No words were heard.')
  expect(session.caption).toBe(null)
  expect(session.phase).toBe('listening')
  // The next one is heard as ever.
  say(1.5)
  pause(1.2)
  await tick()
  await answer('Jestem')
  await answer('Jestem')
  expect(said).toEqual(['Jestem'])
  expect(session.state.error).toBe(null)
})
