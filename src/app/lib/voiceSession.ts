// One voice conversation: the microphone, the speech detector, the state
// machine and the speaker, wired together outside React.

import type { VoiceStatus } from '../../shared/voice'
import type { Message } from '../../shared/types'
import { createHearing } from './hearing'
import { createLiveDictation, type LiveDictation, type LiveText } from './liveDictation'
import { getVoiceReady, reportComputerVoices } from './voiceApi'
import { FRAME_MS, microphoneError, openMicrophone, type Microphone } from './voiceCapture'
import { initialVoice, phaseOf, stepVoice, type VoiceEvent, type VoiceState } from './voiceMachine'
import { createReplyReader, type ReadableTurn } from './voiceReply'
import { loadComputerVoices, VoiceSpeaker } from './voiceSpeaker'
import { isEcho } from './voiceText'
import { createVad } from './voiceVad'
import { rmsOf } from './voiceWav'

/** Sound kept from before the voice was noticed, so the first syllable is not lost. */
const LEAD_FRAMES = 400 / FRAME_MS

export class VoiceSession {
  state: VoiceState
  /** Answers are read without a sound. */
  quiet = false
  private microphone: Microphone | null = null
  private vad = createVad()
  private frames: Float32Array[] = []
  /** What the person is saying, as it is recognised. */
  caption: LiveText | null = null
  private live: LiveDictation | null = null
  /** Those that still have a request to wait for. */
  private open = new Set<LiveDictation>()
  private heardLevel = 0
  private overSpeech = false
  private lastTurn: string | null = null
  private speaker: VoiceSpeaker
  private reader: ReturnType<typeof createReplyReader>
  private abort = new AbortController()
  /** Utterances are transcribed one at a time, so they arrive in order. */
  private work: Promise<void> = Promise.resolve()

  constructor(
    private status: VoiceStatus,
    private on: { change(): void; say(text: string): void; reloadSettings(): Promise<unknown> },
  ) {
    const language = status.settings.language || status.settings.listen || navigator.language || 'en'
    this.state = initialVoice(status.settings.autoListen)
    this.reader = createReplyReader(language)
    this.speaker = new VoiceSpeaker(status, language, {
      playing: (on) => this.send({ type: 'playing', on }),
      problem: (message) => {
        this.state = { ...this.state, error: message }
        this.on.change()
      },
    })
  }

  get phase() {
    return phaseOf(this.state)
  }

  /** Loudness of whoever is talking, for the meter. */
  level = () => (this.phase === 'speaking' ? this.speaker.level() : this.state.muted ? 0 : this.heardLevel)

  async start() {
    void loadComputerVoices().then(reportComputerVoices)
    getVoiceReady({ hear: Boolean(this.status.transcribe), speak: Boolean(this.status.speak) })
    if (!this.status.transcribe) {
      this.send({ type: 'readOnly' })
      return
    }
    const { signal } = this.abort
    try {
      const microphone = await openMicrophone(this.onFrame, () => this.send({ type: 'problem', message: 'The microphone was disconnected.' }))
      // Ended while the permission question was open.
      if (signal.aborted) {
        microphone.stop()
        return
      }
      this.microphone = microphone
      this.send({ type: 'ready' })
    } catch (error) {
      if (!signal.aborted) this.send({ type: 'problem', message: microphoneError(error) })
    }
  }

  stop() {
    this.abort.abort()
    this.microphone?.stop()
    this.microphone = null
    for (const live of this.open) live.cancel()
    this.open.clear()
    this.send({ type: 'end' })
    this.speaker.dispose()
  }

  silence(on: boolean) {
    this.quiet = on
    this.speaker.silence(on)
    this.on.change()
  }

  configure(status: VoiceStatus) {
    this.status = status
    this.speaker.configure(status)
    if (this.state.auto !== status.settings.autoListen) this.send({ type: 'auto', on: status.settings.autoListen })
  }

  observe(turn: ReadableTurn | null, messages: Message[]) {
    // The connection from the start has been closed again by the time most replies begin.
    if (turn && turn.key !== this.lastTurn && this.status.speak) getVoiceReady({ speak: true })
    this.lastTurn = turn?.key ?? null
    const reading = this.reader.observe(turn, messages)
    if (reading.settingsChanged) this.speaker.hold(this.on.reloadSettings())
    if (reading.stopped) this.speaker.clear()
    for (const sentence of reading.say) this.speaker.say(sentence)
    this.send({ type: 'reply', on: reading.replying })
  }

  send(event: VoiceEvent) {
    const { state, effects } = stepVoice(this.state, event)
    const changed = state !== this.state
    this.state = state
    for (const effect of effects) {
      if (effect.type === 'say') {
        this.reader.interrupted()
        this.on.say(effect.text)
      } else if (effect.type === 'discard') {
        this.vad.reset()
        this.frames = []
        this.forget()
      } else this.speaker[effect.type]()
    }
    if (changed) this.on.change()
  }

  private onFrame = (samples: Float32Array, level: number) => {
    this.heardLevel = level
    if (this.state.muted) return
    this.frames.push(samples)
    const speaking = this.state.playing && !this.state.held
    const event = this.vad.push(level, FRAME_MS, speaking)
    if (event === 'start') {
      this.overSpeech = speaking
      this.listen()
      this.send({ type: 'hear' })
    } else if (event === 'end') {
      this.live?.push(samples, level)
      const live = this.live
      this.live = null
      this.frames = []
      this.send({ type: 'utterance' })
      const overSpeech = this.overSpeech
      if (live) this.work = this.work.then(() => this.transcribe(live, overSpeech))
    } else if (event === 'drop') {
      this.frames = []
      this.forget()
      this.send({ type: 'drop' })
    } else if (!this.vad.speaking() && this.frames.length > LEAD_FRAMES) {
      this.frames.splice(0, this.frames.length - LEAD_FRAMES)
    } else this.live?.push(samples, level)
  }

  /** Starts recognising what the person says from here. */
  private listen() {
    const overSpeech = this.overSpeech
    const live = createLiveDictation({
      live: this.status.settings.liveText,
      room: this.vad.room(),
      change: (text) => {
        // While the next sentence is spoken, its words are shown.
        if (this.live && this.live !== live) return
        this.caption = overSpeech && isEcho(`${text.settled} ${text.provisional}`, this.speaker.recent()) ? null : text
        this.on.change()
      },
      transcribe: createHearing(() => this.status.settings.listen),
    })
    this.live = live
    this.open.add(live)
    for (const samples of this.frames) live.push(samples, rmsOf(samples))
  }

  /** Drops what is being said. */
  private forget() {
    if (!this.live) return
    this.live.cancel()
    this.open.delete(this.live)
    this.live = null
    this.caption = null
  }

  private async transcribe(live: LiveDictation, overSpeech: boolean) {
    const spoken = this.speaker.recent()
    const result = await live.finish()
    this.open.delete(live)
    if (!result) return
    if (!this.live) this.caption = null
    if (!result.checked && result.error) {
      this.send({ type: 'failed', message: result.error instanceof Error ? result.error.message : 'That could not be transcribed.' })
      return
    }
    if (result.unheard) {
      this.send({ type: 'failed', message: 'No words were heard.' })
      return
    }
    // A stretch in which the check heard nothing has the words that were shown, beside others that were heard.
    this.send({ type: 'transcript', text: overSpeech && isEcho(result.text, spoken) ? '' : result.text })
  }
}
