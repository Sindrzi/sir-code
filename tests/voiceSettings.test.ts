import { expect, test } from 'bun:test'

import { adjust, applyVoiceChange, describeVoice, normalizeVoice, VOICE_DEFAULTS, type VoiceSupport } from '../src/shared/voice'
import { isVoiceTurn } from '../src/worker/voicePrompt'

const api: VoiceSupport = {
  engine: 'api', name: 'My TTS', model: 'tts-1', listed: true,
  voices: [
    { id: 'alloy', name: 'Alloy' },
    { id: 'bf_emma', name: 'Emma', language: 'en', accent: 'British', gender: 'female' },
    { id: 'bm_george', name: 'George', language: 'en', accent: 'British', gender: 'male' },
    { id: 'ff_siwis', name: 'Siwis', language: 'fr', gender: 'female' },
  ],
  style: false, accent: false, language: false,
}
const rich: VoiceSupport = { ...api, model: 'gpt-4o-mini-tts', style: true, accent: true }
const computer: VoiceSupport = {
  engine: 'computer', name: 'this computer', model: '', listed: true,
  voices: [{ id: 'Zosia', name: 'Zosia', language: 'pl-PL' }, { id: 'Daniel', name: 'Daniel', language: 'en-GB', accent: 'British' }],
  style: false, accent: false, language: true,
}

test('absolute and relative values', () => {
  const volume = { min: 0, max: 150 }
  expect(adjust(40, 100, volume)).toEqual({ value: 40 })
  expect(adjust('+20', 60, volume)).toEqual({ value: 80 })
  expect(adjust('-20', 60, volume)).toEqual({ value: 40 })
  expect(adjust(-20, 60, volume)).toEqual({ value: 40 })
  expect(adjust('50%', 60, volume)).toEqual({ value: 50 })
  expect(adjust('−10', 60, volume)).toEqual({ value: 50 })
  expect(adjust('loud', 60, volume)).toEqual({ error: true })
  expect(adjust('', 60, volume)).toEqual({ error: true })
  const speed = { min: 0.5, max: 2, ratio: true }
  expect(adjust('1.5x', 1, speed)).toEqual({ value: 1.5 })
  expect(adjust('+0.25', 1, speed)).toEqual({ value: 1.25 })
  expect(adjust('-20%', 1.5, speed)).toEqual({ value: 1.2 })
  expect(adjust('120%', 1, speed)).toEqual({ value: 1.2 })
  expect(adjust('1,2', 1, speed)).toEqual({ value: 1.2 })
})

test('limits are kept and said', () => {
  expect(adjust('+80', 100, { min: 0, max: 150 })).toEqual({ value: 150, limited: true })
  expect(adjust(9, 1, { min: 0.5, max: 2, ratio: true })).toEqual({ value: 2, limited: true })
  const result = applyVoiceChange(VOICE_DEFAULTS, { volume: '-300', speed: 5 }, api)
  expect(result.settings.volume).toBe(0)
  expect(result.settings.speed).toBe(2)
  expect(result.output).toContain('0 is the quietest')
  expect(result.output).toContain('2 is the fastest')
})

test('volume and speed work with every engine', () => {
  for (const support of [api, computer]) {
    const { settings, error } = applyVoiceChange(VOICE_DEFAULTS, { volume: '-20', speed: '+0.25' }, support)
    expect(error).toBeUndefined()
    expect([settings.volume, settings.speed]).toEqual([80, 1.25])
  }
})

test('a voice is found by id, name or part of the name', () => {
  expect(applyVoiceChange(VOICE_DEFAULTS, { voice: 'EMMA' }, api).settings.voice).toBe('bf_emma')
  expect(applyVoiceChange(VOICE_DEFAULTS, { voice: 'geor' }, api).settings.voice).toBe('bm_george')
  expect(applyVoiceChange(VOICE_DEFAULTS, { voice: 'Zosia' }, computer).settings.computerVoice).toBe('Zosia')
  const wrong = applyVoiceChange(VOICE_DEFAULTS, { voice: 'Morgan' }, api)
  expect(wrong.settings.voice).toBe('')
  expect(wrong.error).toContain('no voice called "Morgan"')
  expect(wrong.error).toContain('Emma')
})

test('an unlisted voice is tried, and said to be unverified', () => {
  const result = applyVoiceChange(VOICE_DEFAULTS, { voice: 'custom-1' }, { ...api, listed: false })
  expect(result.settings.voice).toBe('custom-1')
  expect(result.output).toContain('does not list its voices')
})

test('accent: said plainly when unsupported, naming the closest voices', () => {
  const none = applyVoiceChange(VOICE_DEFAULTS, { accent: 'British' }, api)
  expect(none.settings.accent).toBe('')
  expect(none.changed).toBe(false)
  expect(none.error).toContain('cannot change the accent')
  expect(none.error).toContain('Emma')
  expect(none.error).toContain('George')
  expect(applyVoiceChange(VOICE_DEFAULTS, { accent: 'Irish' }, api).error).toContain('No listed voice has that accent')
  expect(applyVoiceChange(VOICE_DEFAULTS, { accent: 'British' }, rich).settings.accent).toBe('British')
})

test('style and tone only where the model takes directions', () => {
  expect(applyVoiceChange(VOICE_DEFAULTS, { style: 'calm, low' }, rich).settings.style).toBe('calm, low')
  const none = applyVoiceChange(VOICE_DEFAULTS, { style: 'calm, low' }, api)
  expect(none.settings.style).toBe('')
  expect(none.error).toContain('cannot change the tone')
})

test('language: the API follows the text, a computer voice is switched', () => {
  const spoken = applyVoiceChange(VOICE_DEFAULTS, { language: 'French' }, api)
  expect(spoken.settings.language).toBe('fr')
  expect(spoken.output).toContain('follows the language of the text')
  expect(applyVoiceChange(VOICE_DEFAULTS, { language: 'pl' }, computer).settings.language).toBe('pl')
  const missing = applyVoiceChange(VOICE_DEFAULTS, { language: 'ja' }, computer)
  expect(missing.settings.language).toBe('')
  expect(missing.error).toContain('no voice for Japanese')
  expect(applyVoiceChange({ ...VOICE_DEFAULTS, language: 'fr' }, { language: 'auto' }, api).settings.language).toBe('')
  expect(applyVoiceChange(VOICE_DEFAULTS, { language: 'blorp' }, api).error).toContain('language')
})

test('what works is applied even when something else does not', () => {
  const result = applyVoiceChange(VOICE_DEFAULTS, { volume: 50, accent: 'British' }, api)
  expect(result.settings.volume).toBe(50)
  expect(result.changed).toBe(true)
  expect(result.output).toContain('cannot change the accent')
  expect(result.error).toBeUndefined()
})

test('reset restores the speaking defaults and leaves listening alone', () => {
  const changed = { ...VOICE_DEFAULTS, volume: 20, voice: 'x', style: 'low', listen: 'pl', autoListen: false, liveText: false }
  const { settings } = applyVoiceChange(changed, { reset: true }, api)
  expect(settings).toEqual({ ...VOICE_DEFAULTS, listen: 'pl', autoListen: false, liveText: false })
})

test('no fields: the current settings and what is supported', () => {
  const result = applyVoiceChange(VOICE_DEFAULTS, {}, api)
  expect(result.changed).toBe(false)
  expect(result.output).toBe(describeVoice(VOICE_DEFAULTS, api))
  expect(result.output).toContain('bf_emma')
  expect(result.output).toContain('British')
  expect(result.output).toContain('female')
  expect(result.output).toMatch(/Style: not supported/)
})

test('saved settings are cleaned', () => {
  expect(normalizeVoice(null)).toEqual(VOICE_DEFAULTS)
  expect(normalizeVoice({ volume: 999, speed: 'x', voice: 'a\u0000b', listen: 'pl', autoListen: false, engine: 'nope', language: 'zz9' })).toEqual({
    ...VOICE_DEFAULTS, volume: 150, voice: 'ab', listen: 'pl', autoListen: false,
  })
})

test('live text is on until it is turned off', () => {
  expect(normalizeVoice({}).liveText).toBe(true)
  expect(normalizeVoice({ liveText: false }).liveText).toBe(false)
})

test('a reply the server starts by itself is spoken when the last message was', () => {
  expect(isVoiceTurn('chat-a', undefined, true)).toBe(false)
  expect(isVoiceTurn('chat-a', true, false)).toBe(true)
  expect(isVoiceTurn('chat-a', undefined, true)).toBe(true)
  expect(isVoiceTurn('chat-b', undefined, true)).toBe(false)
  // The next typed message ends it.
  expect(isVoiceTurn('chat-a', undefined, false)).toBe(false)
  expect(isVoiceTurn('chat-a', undefined, true)).toBe(false)
})
