import { afterEach, expect, test } from 'bun:test'

import { normalizeVoice, VOICE_DEFAULTS, type VoiceSettings } from '../src/shared/voice'
import { providerError } from '../src/worker/apiTools'
import { builtinInference } from '../src/worker/opencodeApi'
import { hearWith, openSpeech, speakWith, speechVoices, transcribe, type AudioConnection, type LocalSpeech } from '../src/worker/voice'
import { openCodeAudio } from '../src/worker/voiceModels'

// @ts-expect-error plain ESM module of the desktop service
import { createSpeech, readWav, whisperEngine } from '../electron/speech.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const own: AudioConnection = { id: 'mine', name: 'Mine', kind: 'audio', baseUrl: 'https://a.example/v1', key: async () => 'k', models: ['whisper-1', 'tts-1'] }
const zen = openCodeAudio([{ url: 'https://opencode.ai/inference', token: 'zen-key', headers: { 'x-org-id': 'o' } }])
const local: LocalSpeech = { small: { state: 'ready' }, turbo: { state: 'absent' } }
const none: LocalSpeech = { small: { state: 'absent' }, turbo: { state: 'absent' } }
const set = (patch: Partial<VoiceSettings>): VoiceSettings => ({ ...VOICE_DEFAULTS, ...patch })
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

test('nothing chosen: an own connection as before, else this computer, never paid credits', () => {
  expect(speakWith(set({}), [own, ...zen])?.connection).toBe(own)
  expect(speakWith(set({}), zen)).toBe(null)
  expect(hearWith(set({}), [own, ...zen], local)).toMatchObject({ engine: 'api', picked: { connection: own, model: 'whisper-1' } })
  expect(hearWith(set({}), zen, local)).toEqual({ engine: 'computer', model: 'small' })
  expect(hearWith(set({}), [], null)).toBe(null)
})

test('the choice is followed, for speaking and listening apart', () => {
  expect(speakWith(set({ engine: 'computer' }), [own])).toBe(null)
  expect(speakWith(set({ engine: 'api' }), zen)?.model).toBe('kokoro-82m')
  expect(speakWith(set({ engine: 'api', speakModel: 'opencode/sonic-3' }), [own, ...zen])?.model).toBe('sonic-3')
  expect(hearWith(set({ hearing: 'computer', localModel: 'turbo' }), [own], local)).toEqual({ engine: 'computer', model: 'turbo' })
  expect(hearWith(set({ hearing: 'api' }), zen, local)).toMatchObject({ engine: 'api', picked: { model: 'whisper-large-v3-turbo' } })
  expect(hearWith(set({ hearing: 'api', hearModel: 'opencode/gpt-transcribe' }), [own, ...zen], local)).toMatchObject({ picked: { model: 'gpt-transcribe' } })
  // A model that is gone: the first one that can do the job.
  expect(speakWith(set({ engine: 'api', speakModel: 'gone/x' }), [own])?.model).toBe('tts-1')
  expect(hearWith(set({ hearing: 'api' }), [], none)).toBe(null)
})

test('new settings are cleaned and old ones keep working', () => {
  expect(normalizeVoice({ engine: 'computer' })).toEqual(set({ engine: 'computer' }))
  expect(normalizeVoice({ engine: 'api', hearing: 'nope', localModel: 'huge', speakModel: 'a/b', hearModel: 3 })).toEqual(set({ engine: 'api', speakModel: 'a/b' }))
  expect(normalizeVoice({ hearing: 'computer', localModel: 'turbo' })).toEqual(set({ hearing: 'computer', localModel: 'turbo' }))
})

test('the built-in key goes only to OpenCode', () => {
  expect(builtinInference({})).toBe('https://opencode.ai/inference')
  expect(builtinInference({ OPENAI_BASE_URL: 'https://api.openai.com/v1' })).toBe(null)
  expect(builtinInference({ OPENCODE_INFERENCE_URL: 'http://evil.example' })).toBe(null)
  expect(builtinInference({ OPENAI_BASE_URL: 'https://api.openai.com/v1', OPENCODE_INFERENCE_URL: 'http://127.0.0.1:1/inference/' })).toBe('http://127.0.0.1:1/inference')
})

test('OpenCode requests: its address, headers and the format each model has', async () => {
  const sent: { url: string; headers: Headers; body: unknown }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init.headers), body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
    return Response.json({ text: 'ok' })
  }) as unknown as typeof fetch
  const pick = (model: string) => ({ connection: zen[0], model })
  await transcribe(pick('whisper-large-v3-turbo'), new Uint8Array([1]), 'audio/wav', 'pl')
  expect(sent[0].url).toBe('https://opencode.ai/inference/openai/v1/audio/transcriptions')
  expect(sent[0].headers.get('x-org-id')).toBe('o')
  await openSpeech(pick('gemini-3.8-flash-tts'), 'Hi', set({ voice: 'Kore' }))
  expect(sent[1].body).toMatchObject({ response_format: 'wav', voice: 'Kore' })
  await openSpeech(pick('voxtral-tts-3'), 'Hi', set({}))
  expect(sent[2].body).toEqual({ model: 'voxtral-tts-3', input: 'Hi', response_format: 'mp3' })
  // It has no list of voices, so nothing is asked.
  const kokoro = await speechVoices(pick('kokoro-82m'))
  expect(kokoro).toMatchObject({ listed: true })
  expect(kokoro.voices.some((voice) => voice.id === 'bf_emma')).toBe(true)
  expect((await speechVoices(pick('sonic-3'))).voices).toEqual([])
  expect(sent).toHaveLength(3)
})

test('an empty balance is explained', async () => {
  const text = await providerError(Response.json({ error: { message: 'This model is from OpenCode API, which is billed from your balance, not your Go subscription. Your balance is empty.' } }, { status: 402 }))
  expect(text).toContain('balance')
  expect(text).toContain('Go')
  expect(text).toContain('This computer')
})

// --- This computer ----------------------------------------------------------

const wav = (samples: Int16Array, rate = 16_000) => {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const tag = (at: number, text: string) => [...text].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)))
  tag(0, 'RIFF'), tag(8, 'WAVE'), tag(12, 'fmt '), tag(36, 'data')
  view.setUint32(4, 36 + samples.length * 2, true), view.setUint32(16, 16, true)
  view.setUint16(20, 1, true), view.setUint16(22, 1, true), view.setUint32(24, rate, true), view.setUint16(34, 16, true)
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true))
  return bytes
}
const until = async (check: () => Promise<boolean>) => {
  for (let tries = 0; tries < 200 && !(await check()); tries++) await new Promise((resolve) => setTimeout(resolve, 5))
}

test('only 16 kHz mono recordings are read', () => {
  expect([...readWav(wav(new Int16Array([0, 16384, -32768])))]).toEqual([0, 0.5, -1])
  expect(readWav(wav(new Int16Array([1]), 44_100))).toBe(null)
  expect(readWav(new Uint8Array(10))).toBe(null)
})

test('a model is downloaded on request, used, and unloaded when idle', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sircode-speech-'))
  let loads = 0
  let disposed = 0
  const heard: string[] = []
  const load = async (_model: unknown, _dir: string, progress: (bytes: number) => void) => {
    loads++
    progress(1000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { transcribe: async (_samples: Float32Array, language: string) => (heard.push(language), { text: 'cześć' }), dispose: async () => void disposed++ }
  }
  const speech = createSpeech({ dir, load, idleMs: 30 })
  const loud = wav(new Int16Array(1600).fill(8000))
  expect((await speech.transcribe('small', loud, 'pl')).error).toContain('not downloaded')
  await speech.download('small')
  expect((await speech.status()).small.state).toBe('downloading')
  await until(async () => (await speech.status()).small.state === 'ready')
  expect(await speech.transcribe('small', loud, 'pl')).toEqual({ text: 'cześć' })
  expect(heard).toEqual(['pl'])
  expect(loads).toBe(1)
  // Whisper invents words for silence, so it is never asked.
  expect(await speech.transcribe('small', wav(new Int16Array(1600)), '')).toEqual({ text: '' })
  await until(async () => disposed === 1)
  expect(disposed).toBe(1)
  expect(await speech.transcribe('small', loud, '')).toEqual({ text: 'cześć' })
  expect(loads).toBe(2)
  // The files stay on disk for the next start of the app.
  expect((await createSpeech({ dir, load }).status()).small.state).toBe('ready')
  rmSync(dir, { recursive: true, force: true })
})

test('a failed download says why and can be tried again', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sircode-speech-'))
  let fail = true
  const speech = createSpeech({ dir, load: async () => { if (fail) throw new Error('no network'); return { transcribe: async () => ({ text: '' }), dispose: async () => {} } } })
  await speech.download('small')
  await until(async () => Boolean((await speech.status()).small.error))
  expect((await speech.status()).small).toMatchObject({ state: 'absent', error: expect.stringContaining('no network') })
  fail = false
  await speech.download('small')
  await until(async () => (await speech.status()).small.state === 'ready')
  expect((await speech.status()).small).toEqual({ state: 'ready' })
  rmSync(dir, { recursive: true, force: true })
})

/** A speech service whose one model is there, with an engine that answers when told to. */
async function service() {
  const dir = mkdtempSync(path.join(tmpdir(), 'sircode-speech-'))
  let loads = 0
  const runs: { samples: number; signal: AbortSignal; answer(text: string): void }[] = []
  const load = async () => (loads++, {
    transcribe: (samples: Float32Array, _language: string, signal: AbortSignal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
        runs.push({ samples: samples.length, signal, answer: (text) => resolve({ text }) })
      }),
    dispose: async () => {},
  })
  const speech = createSpeech({ dir, load })
  await speech.download('small')
  await until(async () => (await speech.status()).small.state === 'ready')
  return { speech, runs, loads: () => loads, dir, again: () => createSpeech({ dir, load }), end: () => rmSync(dir, { recursive: true, force: true }) }
}
const loud = (length: number) => wav(new Int16Array(length).fill(8000))

test('a recording that was given up while it waits is never heard, and one that runs is stopped', async () => {
  const { speech, runs, end } = await service()
  const [first, second] = [new AbortController(), new AbortController()]
  const one = speech.transcribe('small', loud(100), 'pl', first.signal)
  const two = speech.transcribe('small', loud(200), 'pl', second.signal)
  const three = speech.transcribe('small', loud(300), 'pl', new AbortController().signal)
  await until(async () => runs.length > 0)
  second.abort()
  expect(runs.map((run) => run.samples)).toEqual([100])
  first.abort()
  await until(async () => runs.length > 1)
  expect(runs.map((run) => run.samples)).toEqual([100, 300])
  runs[1].answer('trzy')
  expect(await three).toEqual({ text: 'trzy' })
  expect((await one).error).toBeString()
  expect((await two).error).toBeString()
  end()
})

test('the model is opened before the first words come, once, and only when it is there', async () => {
  const { runs, loads, again, end } = await service()
  const speech = again()
  await speech.open('turbo')
  expect(loads()).toBe(1)
  await speech.open('small')
  await until(async () => loads() === 2)
  void speech.transcribe('small', loud(100), 'pl', new AbortController().signal)
  await until(async () => runs.length > 0)
  expect(loads()).toBe(2)
  end()
})

/** Whisper as the library offers it, with a counter for the slow part. */
function whisper(scores: Record<string, number>) {
  const did: string[] = []
  const lang_to_id: Record<string, number> = { '<|en|>': 1, '<|pl|>': 2, '<|de|>': 3 }
  class Tensor {
    constructor(public type: string, public data: unknown, public dims: number[]) {}
  }
  const model = Object.assign(async () => (did.push('language'), { logits: { data: [0, scores.en ?? 0, scores.pl ?? 0, scores.de ?? 0] } }), {
    generation_config: { lang_to_id, decoder_start_token_id: 0 },
    forward_params: ['input_features'],
    _prepare_encoder_decoder_kwargs_for_generation: async () => (did.push('hear'), { encoder_outputs: 'sound' }),
    generate: async ({ language, encoder_outputs, streamer }: { language: string; encoder_outputs: string; streamer: { put(): void } }) => {
      for (const letter of 'abc') {
        did.push(`${encoder_outputs} ${language} ${letter}`)
        await new Promise((resolve) => setTimeout(resolve, 15))
        streamer.put()
      }
      return [{ tolist: () => [1n] }]
    },
  })
  const asr = Object.assign(async () => ({ text: '' }), { model, processor: async () => ({ input_features: 'mel' }), tokenizer: { decode: () => ' Dzień dobry. ' }, dispose: async () => {} })
  return { engine: whisperEngine(asr, Tensor), did }
}

test('the sound is worked through once, also when its language has to be found', async () => {
  const { engine, did } = whisper({ pl: 9 })
  expect(await engine.transcribe(new Float32Array(3 * 16_000), '')).toEqual({ text: 'Dzień dobry.' })
  expect(did).toEqual(['hear', 'language', 'sound pl a', 'sound pl b', 'sound pl c'])
  did.length = 0
  expect(await engine.transcribe(new Float32Array(3 * 16_000), 'de')).toEqual({ text: 'Dzień dobry.' })
  expect(did).not.toContain('language')
})

test('Whisper stops at the next word when nobody waits for the text any more', async () => {
  const { engine, did } = whisper({ pl: 9 })
  const stop = new AbortController()
  const text = engine.transcribe(new Float32Array(16_000), 'pl', stop.signal)
  await until(async () => did.includes('sound pl a'))
  stop.abort()
  await expect(text).rejects.toThrow()
  expect(did).not.toContain('sound pl c')
})
