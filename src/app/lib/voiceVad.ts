// Voice activity detection from loudness alone: a level that follows the
// room's noise, and a voice that stands out from it. No model and no
// dependency; the recogniser downstream forgives a second of silence.

export type VadEvent = 'start' | 'end' | 'drop'

export type VadOptions = {
  /** Silence that ends an utterance. */
  silenceMs?: number
  /** Speech shorter than this is a click or a cough. */
  minSpeechMs?: number
  /** An utterance is cut here, so a long one still arrives. */
  maxMs?: number
  /** Starts in the middle of speech, in a room this loud. */
  room?: number
}

/** How long a loud sound must last before it counts as speech. */
const ONSET_MS = 120
const ONSET_GUARDED_MS = 240
/** Quieter than this is never speech, however silent the room. */
const QUIETEST = 0.008
/** A steady sound this long is the room, not a person. */
const STEADY_MS = 4_000
/** The first moments only measure the room; a louder start than this is a voice. */
const WARM_UP_MS = 300
const WARM_UP_CAP = 0.03

export function createVad({ silenceMs = 1_000, minSpeechMs = 250, maxMs = 60_000, room }: VadOptions = {}) {
  let floor = room ?? 0.004
  let warm = room === undefined ? 0 : WARM_UP_MS
  let loud = 0
  let quiet = 0
  let voiced = 0
  let length = 0
  let speaking = room !== undefined
  /** Recent levels while speaking: a voice dips between syllables, a fan does not. */
  let steady: { level: number; ms: number }[] = []
  let steadyMs = 0

  const reset = () => {
    speaking = false
    loud = quiet = voiced = length = 0
    steady = []
    steadyMs = 0
  }

  return {
    speaking: () => speaking,
    /** How long the voice has been silent, in milliseconds. */
    quiet: () => quiet,
    /** How loud the room is without a voice. */
    room: () => floor,
    reset,
    /**
     * One frame's loudness (RMS, 0 to 1). `guard` is set while the app itself
     * is speaking: only a clearly louder and longer voice interrupts it then.
     */
    push(level: number, ms: number, guard = false): VadEvent | null {
      if (warm < WARM_UP_MS) {
        floor = warm ? Math.min(WARM_UP_CAP, floor * 0.7 + level * 0.3) : Math.min(WARM_UP_CAP, Math.max(0.001, level))
        warm += ms
        return null
      }
      const threshold = Math.max(QUIETEST, floor * 3) * (guard && !speaking ? 3 : 1)
      if (!speaking) {
        if (level > threshold) {
          loud += ms
          if (loud >= (guard ? ONSET_GUARDED_MS : ONSET_MS)) {
            speaking = true
            voiced = length = loud
            quiet = 0
            steady = []
            steadyMs = 0
            return 'start'
          }
        } else {
          loud = Math.max(0, loud - ms * 2)
        }
        // The floor falls at once and rises slowly, so speech does not lift it.
        floor += (level - floor) * (level < floor ? 0.2 : Math.min(1, ms / (level > threshold ? 6_000 : 1_000)))
        return null
      }

      length += ms
      steady.push({ level, ms })
      steadyMs += ms
      while (steady.length && steadyMs - steady[0].ms >= STEADY_MS) steadyMs -= steady.shift()!.ms
      if (steadyMs >= STEADY_MS) floor = Math.max(floor, Math.min(...steady.map((frame) => frame.level)))
      // Ending needs a lower level than starting, so a fading word still counts.
      if (level > threshold * 0.6) {
        voiced += ms
        quiet = 0
      } else {
        quiet += ms
      }
      if (quiet < silenceMs && length < maxMs) return null
      const event = voiced >= minSpeechMs ? 'end' : 'drop'
      reset()
      return event
    },
  }
}
