import { expect, test } from 'bun:test'

import { createHearing } from '../src/app/lib/hearing'

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}
const sound = [new Float32Array(320)]

/** Whatever turns speech into text, which answers when told to. */
function listener() {
  const asked: { language: string; answer(text: string, language?: string): Promise<void>; fail(): Promise<void> }[] = []
  const transcribe = (_audio: Blob, language: string, signal?: AbortSignal) =>
    new Promise<{ text: string; language?: string }>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason))
      asked.push({ language, answer: (text, found) => (resolve({ text, ...(found ? { language: found } : {}) }), settle()), fail: () => (reject(new Error('No connection')), settle()) })
    })
  return { asked, transcribe }
}

test('a dictation and a voice conversation wait for each other, and what was given up is never asked', async () => {
  const { asked, transcribe } = listener()
  const [dictation, conversation] = [createHearing(() => 'pl', transcribe), createHearing(() => 'en', transcribe)]
  const stop = new AbortController()
  const first = dictation(sound, new AbortController().signal)
  const second = conversation(sound, stop.signal).catch(() => 'given up')
  const third = conversation(sound, new AbortController().signal)
  await settle()
  expect(asked).toHaveLength(1)
  stop.abort()
  await asked[0]!.answer('Raz')
  expect(await first).toBe('Raz')
  expect(await second).toBe('given up')
  expect(asked.map((one) => one.language)).toEqual(['pl', 'en'])
  await asked[1]!.answer('Two')
  expect(await third).toBe('Two')
})

test('a request that fails lets the next one through', async () => {
  const { asked, transcribe } = listener()
  const hear = createHearing(() => '', transcribe)
  const first = hear(sound, new AbortController().signal).catch((error: Error) => error.message)
  const second = hear(sound, new AbortController().signal)
  await settle()
  await asked[0]!.fail()
  expect(await first).toBe('No connection')
  await asked[1]!.answer('Dwa')
  expect(await second).toBe('Dwa')
})

test('each part of a recording is asked for without a language when none was chosen, else with the chosen one', async () => {
  const { asked, transcribe } = listener()
  let chosen = ''
  const hear = createHearing(() => chosen, transcribe)
  const say = async (found: string) => {
    void hear(sound, new AbortController().signal)
    await settle()
    // Whoever listens may tell what it took it for; the next part can be in another language.
    await asked[asked.length - 1]!.answer('x', found)
    return asked[asked.length - 1]!.language
  }
  expect([await say('pl'), await say('pl'), await say('en')]).toEqual(['', '', ''])
  chosen = 'de'
  expect([await say('pl'), await say('pl')]).toEqual(['de', 'de'])
})
