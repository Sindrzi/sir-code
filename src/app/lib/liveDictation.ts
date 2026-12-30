// Text while the person speaks. The recording is cut at pauses; the part still
// being spoken is transcribed again and again, and the whole once more at the
// end. No timer: a frame is 20 ms, so the frames are the clock.

import { FRAME_MS } from './voiceCapture'
import { isNoiseTranscript } from './voiceText'
import { createVad } from './voiceVad'

/** `settled` words will not change before the last check; `provisional` ones still may. */
export type LiveText = { settled: string; provisional: string }
export type FinalText = (
  | { text: string; checked: true }
  /** The shown text, because the last check failed, or (without an error) heard no words. */
  | { text: string; checked: false; error?: unknown }
) & {
  /** The check worked, but heard no word in the whole recording. */
  unheard?: true
}
export type Transcribe = (frames: Float32Array[], signal: AbortSignal) => Promise<string>

const frames = (ms: number) => Math.round(ms / FRAME_MS)
const ASK_EVERY = frames(1_000)
const LONGEST_WAIT = frames(10_000)
const PAUSE_MS = 600
/** This much silence is probably the pause: the part is asked about when it ends. */
const HUSH_MS = 200
const LONGEST_PART = frames(15_000)
/** Speech models hear 30 seconds at a time. */
const LONGEST_CHECK = frames(30_000)
/** Kept from before a voice was noticed, so the first syllable is not lost. */
const LEAD = frames(400)
/** Below this the microphone gave nothing at all. */
export const SILENT = 0.002

type Part = { from: number; /** Null while it is being spoken. */ to: number | null; text: string; settled: boolean; /** The answer that settled it had no words. */ silent?: boolean }
type Check = { from: number; to: number; shown: LiveText; checked: string | null }

const join = (texts: string[]) => texts.filter(Boolean).join(' ')
const shownOf = (parts: Part[]): LiveText => ({ settled: join(parts.map((part) => (part.settled ? part.text : ''))), provisional: join(parts.map((part) => (part.settled ? '' : part.text))) })
const wordsOf = (check: Check) => check.checked ?? join([check.shown.settled, check.shown.provisional])

export function createLiveDictation({
  transcribe,
  change,
  live = true,
  room,
}: {
  transcribe: Transcribe
  change: (text: LiveText) => void
  /** Off: only the whole recording is transcribed, at the end. */
  live?: boolean
  /** The recording is one utterance: it starts in the middle of speech, in a room this loud, and ends after a pause. */
  room?: number
}) {
  const vad = createVad({ silenceMs: PAUSE_MS, maxMs: (LONGEST_PART - LEAD) * FRAME_MS, room })
  const recording: Float32Array[] = []
  const levels: number[] = []
  const parts: Part[] = room === undefined ? [] : [{ from: 0, to: null, text: '', settled: false }]
  let checks: Check[] | null = null
  let request: AbortController | null = null
  let stopped = false
  let cancelled = false
  /** The live request that runs, and up to where it hears. */
  let asking: { to: number; done: Promise<void> } | null = null
  let askedAt = -Infinity
  let waitUntil = 0
  let failures = 0

  const ask = async (from: number, to: number) => {
    const controller = new AbortController()
    request = controller
    try {
      const text = (await transcribe(recording.slice(from, to), controller.signal)).replace(/\s+/g, ' ').trim()
      // Given up in the meantime: whatever came is older than what is shown.
      if (controller.signal.aborted) throw new DOMException('Given up', 'AbortError')
      return isNoiseTranscript(text) ? '' : text
    } finally {
      if (request === controller) request = null
    }
  }

  /** Every part, or after the stop every checked stretch, that is settled comes before the first that is not. */
  const text = (): LiveText =>
    checks
      ? { settled: join(checks.map((check) => check.checked ?? check.shown.settled)), provisional: join(checks.map((check) => (check.checked === null ? check.shown.provisional : ''))) }
      : shownOf(parts)

  /** The next part to ask about. Finished ones that had to wait go together, so a slow answer does not leave more and more behind. */
  const nextPart = (): Part | null => {
    const first = parts.findIndex((part) => !part.settled)
    const part = parts[first]
    if (!part) return null
    if (part.to === null) return vad.quiet() < HUSH_MS && recording.length - Math.max(part.from, askedAt) >= ASK_EVERY ? part : null
    let last = first
    while (parts[last + 1]?.to && parts[last + 1]!.to! - part.from <= LONGEST_PART) last++
    if (last > first) {
      const together = parts.slice(first, last + 1)
      parts.splice(first, together.length, { ...part, to: parts[last]!.to, text: join(together.map((one) => one.text)) })
    }
    return parts[first]!
  }

  const askNext = () => {
    if (!live || request || recording.length < waitUntil) return
    const part = nextPart()
    if (!part) return
    askedAt = recording.length
    const to = part.to ?? recording.length
    asking = { to, done: askAbout(part, to) }
  }
  const askAbout = async (part: Part, to: number) => {
    try {
      const heard = await ask(part.from, to)
      failures = 0
      // It ended while this ran: its last words are still to come.
      part.settled = part.to === to
      part.silent = part.settled && !heard
      // An answer without words does not take back the ones that were heard before.
      if ((!heard || heard === part.text) && !part.settled) return
      if (heard) part.text = heard
      change(text())
    } catch {
      // The end checks everything anyway; until then ask less and less often.
      failures++
      waitUntil = recording.length + Math.min(LONGEST_WAIT, ASK_EVERY * 2 ** failures)
    }
  }

  /** Where the recording is cut for the last check: at pauses, with nothing left out. */
  const cut = (): Check[] => {
    const end = recording.length
    const found: Check[] = []
    for (let from = 0; from < end; ) {
      const limit = from + LONGEST_CHECK
      const pauses = parts.flatMap((part) => [part.from, part.to ?? end]).filter((at) => at > from && at <= limit)
      const to = end <= limit ? end : pauses.length ? Math.max(...pauses) : limit
      const shown = shownOf(parts.filter((part) => part.from >= from && part.from < to))
      if (shown.settled || shown.provisional || levels.slice(from, to).some((level) => level >= SILENT)) found.push({ from, to, shown, checked: null })
      from = to
    }
    return found
  }

  return {
    text,
    push(samples: Float32Array, level: number) {
      if (stopped) return
      recording.push(samples)
      levels.push(level)
      const event = vad.push(level, FRAME_MS)
      const open = parts[parts.length - 1]
      if (event === 'start') parts.push({ from: Math.max(open?.to ?? 0, recording.length - LEAD), to: null, text: '', settled: false })
      // Too short for speech, but words were heard in it: they stay.
      else if ((event === 'end' || (event === 'drop' && open?.text)) && open) open.to = recording.length
      else if (event === 'drop') parts.pop()
      askNext()
    },
    /** Stops and checks the whole recording. After a failure it can be called again. Null when cancelled. */
    async finish(): Promise<FinalText | null> {
      stopped = true
      // An utterance without a pause in it is heard whole by the request about its only part.
      const only = room !== undefined && parts.length === 1 ? parts[0]! : null
      if (!checks && only?.to) {
        if (request && asking?.to === only.to) await asking.done
        if (cancelled) return null
        if (only.settled && !only.silent) return { text: only.text, checked: true }
        if (only.settled) {
          checks = cut()
          return { text: only.text, checked: false, unheard: true }
        }
      }
      request?.abort()
      checks ??= cut()
      let silent = false
      try {
        for (const check of checks) {
          if (check.checked !== null) continue
          const heard = await ask(check.from, check.to)
          // Without words it stays open: another try asks about it again.
          if (heard) check.checked = heard
          else silent ||= Boolean(wordsOf(check))
          change(text())
        }
      } catch (error) {
        return cancelled ? null : { text: join(checks.map(wordsOf)), checked: false, error }
      }
      const words = join(checks.map(wordsOf))
      const unheard = checks.every((check) => check.checked === null) ? { unheard: true as const } : {}
      return { text: words, checked: !silent, ...unheard }
    },
    cancel() {
      stopped = cancelled = true
      request?.abort()
    },
  }
}

export type LiveDictation = ReturnType<typeof createLiveDictation>
