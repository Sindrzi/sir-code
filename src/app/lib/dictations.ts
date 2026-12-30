// Every dictation, and the one place that knows where its words stand: in
// which chat's draft, and where in it. A dictation belongs to the chat it was
// spoken in and goes on when another chat is opened.
//
// Until the words are final they are not in the draft at all; SpokenText draws
// them over the message box. So the draft, its undo history, an open on-screen
// keyboard and a screen reader only meet the result. Its place is followed
// through every change of the draft, never looked for again by its text.

import { useSyncExternalStore } from 'react'

import { compactMentions, fullOffset, shownOffset } from '../../shared/mentions'
import type { VoiceSettings } from '../../shared/voice'
import { createHearing } from './hearing'
import { createLiveDictation, SILENT, type LiveDictation, type LiveText } from './liveDictation'
import { changeWords, onWords, onWordsForgotten, wordsFor } from './returnedWords'
import { getVoiceReady, transcribeSpeech } from './voiceApi'
import { FRAME_MS, microphoneError, openMicrophone, type Microphone } from './voiceCapture'
import { editBetween, shiftPlace, spokenPieces, type Edit, type Place } from './voiceText'

/** The transcription service takes about this much at once. */
const MAX_FRAMES = (10 * 60_000) / FRAME_MS
const HEARD_NOTHING = 'The check heard no words.'
/** A phone keyboard may hold its last word open for as long as nobody types. */
const IDLE_COMPOSITION_MS = 1_500
const LONGEST_COMPOSITION_MS = 10_000

export type Dictation = {
  id: number
  chat: string
  /** `unchecked`: its words are in the draft, but the last check did not work. */
  step: 'starting' | 'recording' | 'checking' | 'failed' | 'unchecked'
  /** What is drawn, not yet in the draft. */
  live: LiveText
  /** Where it is drawn, or the words that are in the draft; counted in the full text, with addresses. */
  place: Place
  /** The draft that `place` counts in. */
  draft: string
  /** The words in the draft, once they are. */
  words: string
  error: string | null
  seconds: number
  /** Send the message when the words are in it. */
  send: boolean
  /** A check that was asked for again is running. */
  trying: boolean
}
type Recording = { level: number; loudest: number; frames: number; microphone: Microphone | null; text: LiveDictation | null; selected: boolean }
/** The message box on screen. */
type Box = { chat: string; field: HTMLTextAreaElement; type: (start: number, end: number, text: string) => void; send: () => void; composing: boolean; composedAt: number }

const NOTHING: LiveText = { settled: '', provisional: '' }
const all = new Map<number, Dictation>()
const recordings = new Map<number, Recording>()
/** What is said to a chat about a dictation that is over. */
const notes = new Map<string, string>()
let box: Box | null = null
let ids = 0
let version = 0
const listeners = new Set<() => void>()
const emit = () => {
  version++
  listeners.forEach((listener) => listener())
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const readVersion = () => version

const change = (id: number, patch: Partial<Dictation>) => {
  const now = all.get(id)
  if (!now) return
  all.set(id, { ...now, ...patch })
  emit()
}
const remove = (id: number) => {
  const recording = recordings.get(id)
  recording?.microphone?.stop()
  recording?.text?.cancel()
  recordings.delete(id)
  if (all.delete(id)) emit()
}
const inChat = (chat: string) => [...all.values()].filter((one) => one.chat === chat)

/** The one being spoken or checked in this chat. */
export const dictationIn = (chat: string): Dictation | undefined => inChat(chat).find((one) => one.step !== 'unchecked')
export const uncheckedIn = (chat: string): Dictation[] => inChat(chat).filter((one) => one.step === 'unchecked')
export function useDictations(chat: string) {
  useSyncExternalStore(subscribe, readVersion, readVersion)
  return { active: dictationIn(chat), unchecked: uncheckedIn(chat), note: noteIn(chat) }
}
type Step = Dictation['step']
const SPEAKING: Step[] = ['recording', 'checking']
const OPENING: Step[] = ['starting']
/** The chats somebody is speaking in, or whose words are being checked, on screen or not. */
export const spokenIn = (steps = SPEAKING): string[] => [...all.values()].filter((one) => steps.includes(one.step)).map((one) => one.chat)
/** The same as texts, so that a page draws again only when they change. */
export const useSpokenIn = () => {
  const read = (steps?: Step[]) => () => spokenIn(steps).join(' ')
  return { spoken: useSyncExternalStore(subscribe, read(), read()), opening: useSyncExternalStore(subscribe, read(OPENING), read(OPENING)) }
}
export const levelOf = (id: number): number => recordings.get(id)?.level ?? 0
export const noteIn = (chat: string): string | null => notes.get(chat) ?? null
export const dropNote = (chat: string): void => void (notes.delete(chat) && emit())

// ---- where the words stand ----

/** The change this file makes to a draft right now; it need not be guessed. */
let landing: { chat: string; edit: Edit; next: string } | null = null
onWords(() => {
  let moved = false
  for (const one of [...all.values()]) {
    const draft = wordsFor(one.chat)
    if (draft === one.draft) continue
    const mine = landing?.chat === one.chat ? landing : null
    if (mine && draft !== mine.next) continue
    moved = true
    // Nothing is left that a check could be about.
    if (!draft && one.step === 'unchecked') {
      remove(one.id)
      continue
    }
    const field = box?.chat === one.chat && box.field.value === compactMentions(draft) ? box.field : null
    const edit = mine?.edit ?? editBetween(one.draft, draft, field ? fullOffset(draft, field.selectionEnd) : undefined)
    all.set(one.id, { ...one, draft, place: shiftPlace(one.place, edit) })
  }
  if (moved) emit()
})
onWordsForgotten((gone) => {
  for (const one of [...all.values()]) if (gone(one.chat)) remove(one.id)
  for (const chat of [...waiting, ...notes.keys()]) {
    if (!gone(chat)) continue
    waiting.delete(chat)
    notes.delete(chat)
  }
})

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** An input method that is not done with a word would write over what is put beside it. */
async function composed(chat: string) {
  const since = Date.now()
  while (box?.chat === chat && box.composing) {
    const open = box
    if (Date.now() - open.composedAt >= IDLE_COMPOSITION_MS || Date.now() - since >= LONGEST_COMPOSITION_MS) {
      // Leaving the box makes it keep the word as it is.
      open.field.blur()
      await wait(0)
      open.composing = false
      if (box === open) open.field.focus()
    } else await wait(50)
  }
}

/** Puts words at the place of a dictation, as one step that undo takes back where the box is on screen. */
function land(one: Dictation, text: string, spaced: boolean) {
  const { chat, draft, place } = one
  const { before, lead, tail, after } = spokenPieces(draft, place, text)
  const words = spaced ? lead + text + tail : text
  const next = before + words + after
  landing = { chat, next, edit: { from: place.start, to: place.end, length: words.length } }
  try {
    const open = box?.chat === chat && box.field.value === compactMentions(draft) ? box : null
    if (open) {
      const { field } = open
      const [start, end] = [shownOffset(draft, place.start), shownOffset(draft, place.end)]
      // The caret stays where the person has it.
      const kept = (caret: number) => (caret < start ? caret : caret > end ? caret + words.length - (end - start) : start + words.length - (spaced ? tail.length : 0))
      const [from, to] = [kept(field.selectionStart), kept(field.selectionEnd)]
      open.type(start, end, words)
      const select = () => field.setSelectionRange(from, to)
      if (field.value === compactMentions(next)) select()
      else requestAnimationFrame(select)
    }
    if (wordsFor(chat) !== next) changeWords(chat, () => next)
  } finally {
    landing = null
  }
  const start = place.start + (spaced ? lead.length : 0)
  change(one.id, { draft: next, place: { start, end: start + text.length }, words: text, live: NOTHING })
}

/** Chats whose dictated message goes out as soon as a file in it is saved. */
const waiting = new Set<string>()
export const sendWaits = (chat: string, on: boolean): void => void (on ? waiting.add(chat) : waiting.delete(chat))

/** The message box of `chat` is on screen. Returns how to say that it is gone. */
export function openBox(chat: string, field: HTMLTextAreaElement, type: Box['type'], send: Box['send']): () => void {
  const mine: Box = { chat, field, type, send, composing: false, composedAt: 0 }
  const compose = (event: Event) => {
    mine.composing = event.type !== 'compositionend'
    mine.composedAt = Date.now()
  }
  const events = ['compositionstart', 'compositionupdate', 'compositionend']
  for (const name of events) field.addEventListener(name, compose)
  box = mine
  return () => {
    for (const name of events) field.removeEventListener(name, compose)
    if (box === mine) box = null
    if (waiting.delete(chat)) say(chat, 'Not sent, because you opened another chat before the file was saved.')
    leave(chat)
  }
}

/** Another chat is opened: what was said so far is checked and stays here. */
function leave(chat: string) {
  const one = dictationIn(chat)
  if (!one || one.step === 'checking') return
  if ((recordings.get(one.id)?.loudest ?? 0) < SILENT) remove(one.id)
  else if (one.step === 'recording' || one.live.settled || one.live.provisional) void finish(one.id, false)
}

// ---- speaking ----

/** Starts one at the caret of the message box, or over the words selected there. */
export function dictate(chat: string): void {
  if (dictationIn(chat)) return
  const draft = wordsFor(chat)
  const field = box?.chat === chat && box.field.value === compactMentions(draft) ? box.field : null
  const place = field ? { start: fullOffset(draft, field.selectionStart), end: fullOffset(draft, field.selectionEnd) } : { start: draft.length, end: draft.length }
  const id = ++ids
  notes.delete(chat)
  all.set(id, { id, chat, step: 'starting', live: NOTHING, place, draft, words: '', error: null, seconds: 0, send: false, trying: false })
  recordings.set(id, { level: 0, loudest: 0, frames: 0, microphone: null, text: null, selected: place.start < place.end })
  emit()
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : 'That could not be transcribed.')

/** Opens the microphone, once there is something that can listen. */
export async function record(id: number, settings: () => Pick<VoiceSettings, 'listen' | 'liveText'>, { open = openMicrophone, transcribe = transcribeSpeech, ready = getVoiceReady } = {}): Promise<void> {
  const recording = recordings.get(id)
  if (!recording || recording.text) return
  const text = createLiveDictation({
    live: settings().liveText,
    change: (live) => {
      const one = all.get(id)
      // Words that are in the draft already are not drawn again.
      if (!one || one.step === 'unchecked') return
      if (recording.selected && (live.settled || live.provisional)) {
        // The selected words are drawn as replaced from now on, unless the person went on elsewhere.
        recording.selected = false
        const field = box?.chat === one.chat ? box.field : null
        const [start, end] = [shownOffset(one.draft, one.place.start), shownOffset(one.draft, one.place.end)]
        if (field && start < end && field.selectionStart === start && field.selectionEnd === end) field.setSelectionRange(end, end)
      }
      change(id, { live })
    },
    transcribe: createHearing(() => settings().listen, transcribe),
  })
  recording.text = text
  const onFrame = (samples: Float32Array, level: number) => {
    if (recording.frames >= MAX_FRAMES) return
    recording.frames++
    recording.level = level
    recording.loudest = Math.max(recording.loudest, level)
    text.push(samples, level)
    const seconds = Math.floor((recording.frames * FRAME_MS) / 1000)
    if (seconds !== all.get(id)?.seconds) change(id, { seconds })
    if (recording.frames >= MAX_FRAMES) void finish(id, false)
  }
  const onLost = () => {
    recording.level = 0
    recording.microphone = null
    change(id, { step: 'failed', error: 'The microphone was disconnected.' })
  }
  ready({ hear: true })
  try {
    const microphone = await open(onFrame, onLost)
    if (!all.has(id)) return microphone.stop()
    recording.microphone = microphone
    change(id, { step: 'recording' })
  } catch (error) {
    change(id, { step: 'failed', error: microphoneError(error) })
  }
}

/** Whether there is a recording that could be turned into text. */
export const canFinish = (one: Dictation): boolean => one.step === 'recording' || (one.step === 'failed' && (recordings.get(one.id)?.loudest ?? 0) >= SILENT)

/** Stops, checks the whole recording and puts its text into the draft. While that runs, it can still be told to send. */
export async function finish(id: number, send: boolean): Promise<void> {
  const one = all.get(id)
  const recording = recordings.get(id)
  if (!one || !recording) return
  if (one.step === 'checking') {
    if (send) change(id, { send })
    return
  }
  if (one.step !== 'recording' && one.step !== 'failed') return
  recording.microphone?.stop()
  recording.microphone = null
  recording.level = 0
  if (!recording.text || recording.loudest < SILENT) return change(id, { step: 'failed', error: 'No sound came from the microphone.' })
  change(id, { step: 'checking', error: null, send })
  const result = await recording.text.finish()
  if (!result || !all.has(id)) return
  // The recording is kept: another try can still turn it into text.
  if (!result.text) return change(id, { step: 'failed', error: !result.checked && result.error ? reasonOf(result.error) : 'No words were heard.' })
  await composed(one.chat)
  const now = all.get(id)
  if (!now) return
  land(now, result.text, true)
  if (!result.checked) {
    change(id, { step: 'unchecked', error: result.error ? reasonOf(result.error) : HEARD_NOTHING })
    return
  }
  remove(id)
  if (!now.send) return
  if (box?.chat === now.chat) box.send()
  else say(now.chat, 'Not sent, because you opened another chat before the text was ready.')
}

const say = (chat: string, note: string) => {
  notes.set(chat, note)
  emit()
}
const CHANGED = 'You changed the dictated text, so it was left as it is.'
const standing = (one: Dictation) => one.draft.slice(one.place.start, one.place.end) === one.words

/** Checks words that are in the draft once more. They are only replaced while they stand there as they were. */
export async function checkAgain(id: number): Promise<void> {
  const one = all.get(id)
  const text = recordings.get(id)?.text
  if (!one || !text || one.step !== 'unchecked' || one.trying) return
  const changed = () => {
    remove(id)
    say(one.chat, CHANGED)
  }
  if (!standing(one)) return changed()
  change(id, { trying: true })
  const result = await text.finish()
  if (!result || !all.has(id)) return
  if (!result.checked || !result.text) return change(id, { trying: false, error: !result.checked && result.error ? reasonOf(result.error) : HEARD_NOTHING })
  await composed(one.chat)
  const now = all.get(id)
  if (!now) return
  if (!standing(now)) return changed()
  if (result.text !== now.words) land(now, result.text, false)
  remove(id)
}

/** Takes out everything that was spoken. */
export const cancel = remove

/** The message went out as it was: nothing more is said about its words. */
export function sentFrom(chat: string): void {
  for (const one of uncheckedIn(chat)) remove(one.id)
  dropNote(chat)
}
