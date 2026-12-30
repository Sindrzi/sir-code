// The voice conversation as a state machine: what happened goes in, what to do
// comes out. It keeps facts (someone is talking, a reply is running, sound is
// playing) and the one word shown to the person is derived from them.

export type VoiceState = {
  mode: 'starting' | 'on' | 'reading' | 'off'
  /** Listen again after each answer; otherwise the person presses Talk. */
  auto: boolean
  /** The microphone is open for the next utterance (always, with auto). */
  armed: boolean
  muted: boolean
  hearing: boolean
  transcribing: number
  replying: boolean
  playing: boolean
  /** Speech paused because the person started to talk. */
  held: boolean
  error: string | null
}

export type VoiceEvent =
  | { type: 'ready' }
  /** No speech recognition: replies are still read aloud. */
  | { type: 'readOnly' }
  | { type: 'problem'; message: string }
  | { type: 'hear' }
  | { type: 'drop' }
  | { type: 'utterance' }
  | { type: 'transcript'; text: string }
  | { type: 'failed'; message: string }
  | { type: 'reply'; on: boolean }
  | { type: 'playing'; on: boolean }
  | { type: 'mute'; on: boolean }
  | { type: 'auto'; on: boolean }
  | { type: 'talk' }
  | { type: 'end' }

export type VoiceEffect =
  /** Hold, continue or throw away the speech in progress. */
  | { type: 'pause' | 'resume' | 'clear' }
  /** Forget the sound being recorded. */
  | { type: 'discard' }
  | { type: 'say'; text: string }

export type VoicePhase = 'off' | 'starting' | 'error' | 'listening' | 'waiting' | 'muted' | 'transcribing' | 'thinking' | 'speaking' | 'reading'

export const initialVoice = (auto: boolean): VoiceState => ({
  mode: 'starting',
  auto,
  armed: true,
  muted: false,
  hearing: false,
  transcribing: 0,
  replying: false,
  playing: false,
  held: false,
  error: null,
})

/** Whether the person talks, or what they said is being written down. */
export const isTalking = (state: VoiceState): boolean => state.mode === 'on' && (state.hearing || state.transcribing > 0)

export function phaseOf(state: VoiceState): VoicePhase {
  if (state.mode === 'off') return state.error ? 'error' : 'off'
  if (state.mode === 'starting') return 'starting'
  if (state.hearing) return 'listening'
  if (state.playing && !state.held) return 'speaking'
  if (state.transcribing) return 'transcribing'
  if (state.held) return 'listening'
  if (state.replying) return 'thinking'
  if (state.mode === 'reading') return 'reading'
  if (state.muted) return 'muted'
  return state.auto || state.armed ? 'listening' : 'waiting'
}

export function stepVoice(state: VoiceState, event: VoiceEvent): { state: VoiceState; effects: VoiceEffect[] } {
  const same = { state, effects: [] as VoiceEffect[] }
  const to = (change: Partial<VoiceState>, ...effects: VoiceEffect[]) => ({ state: { ...state, ...change }, effects })
  /** The interruption came to nothing: go on speaking. */
  const letGo = (change: Partial<VoiceState>) => (state.held ? to({ ...change, held: false }, { type: 'resume' }) : to(change))

  switch (event.type) {
    case 'ready':
      return to({ mode: 'on', error: null })
    case 'readOnly':
      return to({ mode: 'reading', error: null })
    case 'problem':
      return to({ ...initialVoice(state.auto), mode: 'off', error: event.message })
    case 'end':
      return to({ ...initialVoice(state.auto), mode: 'off' }, { type: 'clear' })
    case 'hear':
      if (state.mode !== 'on' || state.muted || !(state.auto || state.armed)) return to({}, { type: 'discard' })
      return state.playing && !state.held ? to({ hearing: true, held: true, error: null }, { type: 'pause' }) : to({ hearing: true, error: null })
    case 'drop':
      return state.hearing ? letGo({ hearing: false }) : same
    case 'utterance':
      return state.hearing ? to({ hearing: false, armed: false, transcribing: state.transcribing + 1 }) : same
    case 'transcript': {
      if (state.mode !== 'on') return same
      const transcribing = Math.max(0, state.transcribing - 1)
      const text = event.text.trim()
      // Nothing was said after all: the microphone stays open for a real try.
      if (!text) return letGo({ transcribing, armed: true })
      const said: VoiceEffect = { type: 'say', text }
      const change = { transcribing, held: false, playing: false, replying: true, error: null }
      return state.playing || state.held ? to(change, { type: 'clear' }, said) : to(change, said)
    }
    case 'failed':
      return state.mode === 'on' ? letGo({ transcribing: Math.max(0, state.transcribing - 1), armed: true, error: event.message }) : same
    case 'reply':
      return state.replying === event.on ? same : to({ replying: event.on })
    case 'playing':
      return state.playing === event.on ? same : to({ playing: event.on, held: event.on && state.held })
    case 'mute':
      if (!event.on) return to({ muted: false })
      return state.hearing ? { state: { ...state, muted: true, hearing: false, held: false }, effects: [{ type: 'discard' }, ...(state.held ? [{ type: 'resume' as const }] : [])] } : to({ muted: true })
    case 'auto':
      return to({ auto: event.on, armed: event.on || state.armed })
    case 'talk':
      // The answer waits for what the person has to say, and goes on if it was nothing.
      return state.playing && !state.held ? to({ armed: true, muted: false, held: true }, { type: 'pause' }) : to({ armed: true, muted: false })
  }
}
