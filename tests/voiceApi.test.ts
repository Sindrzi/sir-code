import { afterEach, expect, test } from 'bun:test'

import { ALL_TOOLS } from '../src/worker/tools'
import { categoryOf, toolsIn } from '../src/worker/toolCatalog'
import { activeToolNames, parseToolState } from '../src/worker/toolState'
import { defaultVoice, openSpeech, pickSpeech, pickTranscriber, speechVoices, transcribe, voicesFrom, type AudioConnection } from '../src/worker/voice'
import { VOICE_PROMPT, voicePrompt, voiceToolState } from '../src/worker/voicePrompt'
import { VOICE_DEFAULTS } from '../src/shared/voice'

const connection = (models: string[], baseUrl = 'https://tts.example/v1'): AudioConnection => ({ id: crypto.randomUUID(), name: 'Mine', kind: 'audio', baseUrl, key: async () => 'SECRET-KEY', models })
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})
const answer = (handler: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  globalThis.fetch = ((url: string, init: RequestInit) => Promise.resolve(handler(String(url), init ?? {}))) as typeof fetch
}

test('each job picks a connection that can do it', () => {
  const whisper = connection(['whisper-large-v3'])
  const tts = connection(['kokoro'])
  expect(pickTranscriber([tts, whisper])?.connection).toBe(whisper)
  expect(pickSpeech([whisper, tts])).toEqual({ connection: tts, model: 'kokoro' })
  expect(pickSpeech([whisper])).toBe(null)
  expect(pickTranscriber([])).toBe(null)
  expect(pickTranscriber([connection([])])?.model).toBe('whisper-1')
  expect(pickSpeech([connection([])])?.model).toBe('tts-1')
  expect(pickTranscriber([connection(['gpt-4o-transcribe-diarize', 'gpt-4o-transcribe', 'gpt-4o-mini-tts'])])?.model).toBe('gpt-4o-transcribe')
})

test('voice lists are read in the shapes servers use', () => {
  expect(voicesFrom({ voices: ['alloy', 'bf_emma'] })).toEqual([{ id: 'alloy', name: 'Alloy' }, { id: 'bf_emma', name: 'Emma', language: 'en-GB', accent: 'British', gender: 'female' }])
  expect(voicesFrom({ data: [{ voice_id: 'x1', name: 'Rachel', labels: { accent: 'american', gender: 'female', language: 'en' } }] })).toEqual([
    { id: 'x1', name: 'Rachel', language: 'en', accent: 'american', gender: 'female' },
  ])
  expect(voicesFrom({ nope: 1 })).toEqual([])
})

test('OpenAI voices are known without asking; other servers are asked', async () => {
  answer(() => {
    throw new Error('should not be called')
  })
  const openai = await speechVoices({ connection: connection(['gpt-4o-mini-tts'], 'https://api.openai.com/v1'), model: 'gpt-4o-mini-tts' })
  expect(openai.voices.map((voice) => voice.id)).toContain('coral')
  expect(openai).toMatchObject({ engine: 'api', style: true, accent: true, listed: true })
  answer(() => Response.json({ voices: ['bf_emma'] }))
  expect(await speechVoices({ connection: connection(['kokoro']), model: 'kokoro' })).toMatchObject({ listed: true, style: false, voices: [{ id: 'bf_emma' }] })
  answer(() => new Response('no', { status: 404 }))
  expect((await speechVoices({ connection: connection(['tts-x']), model: 'tts-x' })).listed).toBe(false)
})

test('without a chosen voice, one the server has is used', () => {
  const support = { engine: 'api' as const, name: '', model: '', listed: true, style: false, accent: false, language: false }
  const voices = voicesFrom(['bf_emma', 'ff_siwis'])
  expect(defaultVoice({ ...support, voices }, '')).toBe('bf_emma')
  expect(defaultVoice({ ...support, voices }, 'fr')).toBe('ff_siwis')
  expect(defaultVoice({ ...support, voices: voicesFrom(['x', 'alloy']) }, 'pl')).toBe('alloy')
  expect(defaultVoice({ ...support, voices: [] }, '')).toBe('alloy')
})

test('transcription sends the audio and language, and never leaks the key', async () => {
  let form: FormData | undefined
  answer((url, init) => {
    expect(url).toBe('https://tts.example/v1/audio/transcriptions')
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer SECRET-KEY')
    form = init.body as FormData
    return Response.json({ text: ' Cześć ' })
  })
  const picked = { connection: connection([]), model: 'whisper-1' }
  expect(await transcribe(picked, new Uint8Array([1, 2, 3]), 'audio/wav', 'pl')).toEqual({ text: 'Cześć' })
  expect(form?.get('language')).toBe('pl')
  expect((form?.get('file') as File).name).toBe('speech.wav')
  answer(() => Response.json({ error: { message: 'bad key SECRET-KEY' } }, { status: 401 }))
  const refused = await transcribe(picked, new Uint8Array([1]), 'audio/wav', '')
  expect(JSON.stringify(refused)).not.toContain('SECRET')
  expect('error' in refused && refused.error).toContain('refused')
})

test('speech passes voice and directions only where they are understood', async () => {
  let body: Record<string, unknown> = {}
  answer((_url, init) => {
    body = JSON.parse(String(init.body))
    return new Response('mp3', { headers: { 'content-type': 'audio/mpeg' } })
  })
  const settings = { ...VOICE_DEFAULTS, accent: 'Irish', style: 'calm', voice: 'coral' }
  await openSpeech({ connection: connection([]), model: 'gpt-4o-mini-tts' }, 'Hi', settings)
  expect(body).toMatchObject({ model: 'gpt-4o-mini-tts', voice: 'coral', input: 'Hi', response_format: 'mp3' })
  expect(body.instructions).toContain('Irish')
  expect(body.instructions).toContain('calm')
  await openSpeech({ connection: connection([]), model: 'tts-1' }, 'Hi', settings)
  expect(body.instructions).toBeUndefined()
})

test('voice_settings is a catalog tool that voice turns have from the start', () => {
  expect(ALL_TOOLS.some((tool) => tool.function.name === 'voice_settings')).toBe(true)
  expect(categoryOf('voice_settings')).toBe('media')
  const state = voiceToolState(parseToolState(''))
  const names = activeToolNames(state, [])
  expect(names).toContain('voice_settings')
  for (const name of toolsIn('subagents')) expect(names).toContain(name)
  expect(voiceToolState(state)).toBe(state)
})

test('the voice prompt covers speech, delegation and changing the voice', () => {
  expect(VOICE_PROMPT).toContain('voice_settings')
  expect(VOICE_PROMPT).toMatch(/subagent/)
  expect(voicePrompt(VOICE_DEFAULTS)).toBe(VOICE_PROMPT)
  expect(voicePrompt({ ...VOICE_DEFAULTS, language: 'fr' })).toContain('French')
})
