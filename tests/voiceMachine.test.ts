import { expect, test } from 'bun:test'

import { initialVoice, isTalking, phaseOf, stepVoice, type VoiceEvent } from '../src/app/lib/voiceMachine'

const play = (events: VoiceEvent[], auto = true) => {
  let state = initialVoice(auto)
  const effects: string[] = []
  const phases: string[] = []
  for (const event of events) {
    const next = stepVoice(state, event)
    state = next.state
    effects.push(...next.effects.map((effect) => (effect.type === 'say' ? `say:${effect.text}` : effect.type)))
    phases.push(phaseOf(state))
  }
  return { state, effects, phases }
}

test('the hands-free loop goes round', () => {
  const { effects, phases } = play([
    { type: 'ready' }, { type: 'hear' }, { type: 'utterance' }, { type: 'transcript', text: 'hi' },
    { type: 'playing', on: true }, { type: 'reply', on: false }, { type: 'playing', on: false },
  ])
  expect(phases).toEqual(['listening', 'listening', 'transcribing', 'thinking', 'speaking', 'speaking', 'listening'])
  expect(effects).toEqual(['say:hi'])
})

test('talking over the reply stops it at once and the words go out', () => {
  const { effects } = play([
    { type: 'ready' }, { type: 'reply', on: true }, { type: 'playing', on: true },
    { type: 'hear' }, { type: 'utterance' }, { type: 'transcript', text: 'no, wait' },
  ])
  expect(effects).toEqual(['pause', 'clear', 'say:no, wait'])
})

test('a cough only pauses the reply', () => {
  const start: VoiceEvent[] = [{ type: 'ready' }, { type: 'playing', on: true }, { type: 'hear' }]
  expect(play([...start, { type: 'drop' }]).effects).toEqual(['pause', 'resume'])
  expect(play([...start, { type: 'utterance' }, { type: 'transcript', text: ' ' }]).effects).toEqual(['pause', 'resume'])
  const failed = play([...start, { type: 'utterance' }, { type: 'failed', message: 'busy' }])
  expect(failed.effects).toEqual(['pause', 'resume'])
  expect(failed.state.error).toBe('busy')
})

test('mute drops what was being said', () => {
  const { effects, phases, state } = play([{ type: 'ready' }, { type: 'hear' }, { type: 'mute', on: true }, { type: 'hear' }])
  expect(effects).toEqual(['discard', 'discard'])
  expect(phases.at(-1)).toBe('muted')
  expect(phaseOf(stepVoice(state, { type: 'mute', on: false }).state)).toBe('listening')
})

test('without auto-listen each turn waits for Talk', () => {
  const { effects, phases } = play([
    { type: 'ready' }, { type: 'hear' }, { type: 'utterance' }, { type: 'transcript', text: 'hi' }, { type: 'playing', on: true },
    { type: 'hear' }, { type: 'talk' }, { type: 'reply', on: false }, { type: 'playing', on: false },
  ], false)
  expect(effects).toEqual(['say:hi', 'discard', 'pause'])
  expect(phases.slice(-3)).toEqual(['listening', 'listening', 'listening'])
  expect(phaseOf(play([{ type: 'ready' }, { type: 'hear' }, { type: 'utterance' }, { type: 'transcript', text: 'hi' }, { type: 'reply', on: false }], false).state)).toBe('waiting')
})

test('two utterances in a row are both transcribed', () => {
  const { phases, effects } = play([{ type: 'ready' }, { type: 'hear' }, { type: 'utterance' }, { type: 'hear' }, { type: 'utterance' }, { type: 'transcript', text: 'a' }, { type: 'transcript', text: 'b' }])
  expect(phases[5]).toBe('transcribing')
  expect(effects.filter((e) => e.startsWith('say'))).toEqual(['say:a', 'say:b'])
})

test('ending or losing the microphone is final until restarted', () => {
  expect(play([{ type: 'ready' }, { type: 'end' }, { type: 'transcript', text: 'late' }, { type: 'hear' }]).effects).toEqual(['clear', 'discard'])
  expect(play([{ type: 'problem', message: 'No microphone' }]).phases).toEqual(['error'])
})

test('without speech recognition it still reads replies', () => {
  const { phases } = play([{ type: 'readOnly' }, { type: 'reply', on: true }, { type: 'playing', on: true }, { type: 'playing', on: false }, { type: 'reply', on: false }])
  expect(phases).toEqual(['reading', 'thinking', 'speaking', 'thinking', 'reading'])
})

test('a goal waits while the person talks or is written down, not while voice mode is silent', () => {
  const talking = (...events: VoiceEvent[]) => isTalking(play([{ type: 'ready' }, ...events]).state)
  const hear: VoiceEvent = { type: 'hear' }
  const utterance: VoiceEvent = { type: 'utterance' }
  expect(isTalking(initialVoice(true))).toBe(false)
  expect(talking()).toBe(false)
  expect(talking(hear)).toBe(true)
  expect(talking(hear, { type: 'drop' })).toBe(false)
  expect(talking(hear, { type: 'mute', on: true })).toBe(false)
  expect(talking(hear, utterance)).toBe(true)
  expect(talking(hear, utterance, { type: 'transcript', text: '' })).toBe(false)
  expect(talking(hear, utterance, { type: 'failed', message: 'x' })).toBe(false)
  expect(talking(hear, utterance, hear, { type: 'transcript', text: 'one' })).toBe(true)
  expect(talking({ type: 'reply', on: true }, { type: 'playing', on: true })).toBe(false)
  expect(talking(hear, { type: 'end' })).toBe(false)
})
