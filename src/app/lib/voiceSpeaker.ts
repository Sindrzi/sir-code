// Reads sentences aloud, one after another: through the connected speech API,
// or with the computer's own voices when there is none or it fails. A sentence
// is heard as soon as its sound begins to come, and the next two are fetched
// meanwhile, so the pauses stay natural.

import { baseLanguage, type VoiceStatus } from '../../shared/voice'
import { fetchSpeech } from './voiceApi'
import { canPlayParts, playableParts, type IncomingSound } from './voiceSound'
import { guessLanguage, type Piece } from './voiceText'

/** Its pieces are read by one voice, also when the computer's has to take over in the middle. */
type Sentence = {
  pieces: Item[]
  ended: boolean
  /** Something was added, or nothing more will come. */
  changed: () => void
  /** The computer reads it, in this voice once that was chosen. */
  computer?: { voice?: SpeechSynthesisVoice; language: string }
  byComputer: boolean
}

type Item = {
  text: string
  sentence: Sentence
  /** Heard to its end, through the API. */
  heard?: boolean
  sound?: { result: Promise<IncomingSound | Error>; abort: AbortController; /** Fetched before its turn. */ ahead: boolean }
  /** Its sound broke off once: asked for again, and played when all of it is there. */
  again?: boolean
}

const AHEAD = 2
/** Letters after which the language of a sentence shows, though its end has not come. */
const TELLING = 100
/** Seconds of sound that are there before a sentence begins, so a late packet is not heard. */
const HEAD_START = 0.4
/** Speech models whose sound comes slower than it is spoken, or in a form that cannot be played in parts. */
const inOnePiece = new Set<string>()

/** After the API failed, the computer's voice takes over for this long. */
const RETRY_MS = 60_000

export const computerVoices = (): SpeechSynthesisVoice[] => (typeof speechSynthesis === 'undefined' ? [] : speechSynthesis.getVoices())

/** The voices can arrive a moment after the page does. */
export function loadComputerVoices(): Promise<SpeechSynthesisVoice[]> {
  const ready = computerVoices()
  if (ready.length || typeof speechSynthesis === 'undefined') return Promise.resolve(ready)
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer)
      speechSynthesis.removeEventListener('voiceschanged', done)
      resolve(computerVoices())
    }
    const timer = window.setTimeout(done, 1_000)
    speechSynthesis.addEventListener('voiceschanged', done)
  })
}

export class VoiceSpeaker {
  private queue: Item[] = []
  private current: Item | null = null
  /** The next piece belongs to it. */
  private open: Sentence | null = null
  private running = false
  private paused = false
  private quiet = false
  private round = 0
  private brokenUntil = 0
  private held: Promise<unknown> = Promise.resolve()
  private holds = 0
  private wake: (() => void) | null = null
  /** Ends the sentence being played; `true` when it was heard to its end. */
  private finish: ((played: boolean) => void) | null = null
  /** The sound being played has to wait for more of itself. */
  private short = false
  private audio: HTMLAudioElement | null = null
  private context: AudioContext | null = null
  private gain: GainNode | null = null
  private limiter: DynamicsCompressorNode | null = null
  private analyser: AnalyserNode | null = null
  private samples = new Float32Array(512)
  private last: string[] = []

  constructor(
    private status: VoiceStatus,
    private language: string,
    private on: { playing(on: boolean): void; problem(message: string): void },
  ) {}

  private get usesApi() {
    return Boolean(this.status.speak) && this.status.settings.engine !== 'computer' && Date.now() > this.brokenUntil
  }

  private get api() {
    return `${this.status.speak?.name} ${this.status.speak?.model}`
  }

  /** What was said lately, to tell the app's own voice from the person's. */
  recent = () => [...this.last, ...(this.current ? [this.current.text] : [])]

  /** New settings: volume and speed at once, the voice from the next sentence. */
  configure(status: VoiceStatus) {
    const voice = ({ settings, speak }: VoiceStatus) => JSON.stringify([settings.engine, settings.speakModel, settings.voice, settings.computerVoice, settings.language, settings.accent, settings.style, speak?.model])
    if (voice(status) !== voice(this.status)) {
      this.brokenUntil = 0
      for (const item of this.queue) this.forget(item)
    }
    this.status = status
    this.tune()
  }

  /** Nothing new is spoken until this settles. */
  hold(until: Promise<unknown>) {
    this.holds++
    this.held = Promise.all([this.held, until.catch(() => undefined).then(() => this.holds--)])
    void this.held.then(() => this.fetchAhead())
  }

  say(piece: Piece) {
    const { text, end } = typeof piece === 'string' ? { text: piece, end: true } : piece
    // A whole sentence never goes on with another one.
    if (typeof piece === 'string') this.endSentence()
    if (!text) return this.endSentence()
    const sentence = (this.open ??= { pieces: [], ended: false, changed: () => {}, byComputer: false })
    const item = { text, sentence }
    sentence.pieces.push(item)
    this.queue.push(item)
    if (end) this.endSentence()
    else sentence.changed()
    this.fetchAhead()
    void this.run()
  }

  private endSentence() {
    if (!this.open) return
    this.open.ended = true
    this.open.changed()
    this.open = null
  }

  /** Reads on without a sound, so it can be heard again at any moment. */
  silence(on: boolean) {
    if (this.quiet === on) return
    this.quiet = on
    this.tune()
    // The system's speech keeps the volume it began with; the sentence begins again.
    if (this.current && !this.current.sound && this.finish && !this.paused) {
      this.pause()
      this.resume()
    }
  }

  pause() {
    if (this.paused) return
    this.paused = true
    if (this.audio && this.current?.sound) this.audio.pause()
    // Pausing the system's speech is unreliable; stop it and repeat the sentence.
    // One that has not begun yet waits in `run`.
    else if (this.current && this.finish) {
      this.queue.unshift(this.current)
      this.finish(false)
      speechSynthesis.cancel()
    }
  }

  resume() {
    if (!this.paused) return
    this.paused = false
    if (this.audio && this.current?.sound && this.finish) this.play()
    this.wake?.()
  }

  clear() {
    this.round++
    for (const item of this.queue) this.forget(item)
    if (this.current) this.forget(this.current)
    this.queue = []
    this.paused = false
    this.endSentence()
    this.audio?.pause()
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
    this.finish?.(false)
    this.wake?.()
  }

  dispose() {
    this.clear()
    this.audio?.removeAttribute('src')
    if (this.context && this.context.state !== 'closed') void this.context.close()
    this.context = null
    this.audio = null
  }

  /** How loud it is right now, for the meter. */
  level(): number {
    if (!this.finish || this.paused) return 0
    if (this.analyser && this.current?.sound) {
      this.analyser.getFloatTimeDomainData(this.samples as Float32Array<ArrayBuffer>)
      return Math.sqrt(this.samples.reduce((sum, sample) => sum + sample * sample, 0) / this.samples.length)
    }
    // The system's speech cannot be measured; a gentle movement stands in.
    return 0.05 + 0.04 * Math.abs(Math.sin(performance.now() / 140))
  }

  private forget(item: Item) {
    item.sound?.abort.abort()
    item.sound = undefined
  }

  /** Two behind the one being spoken; none while the voice may be changing. */
  private fetchAhead() {
    if (!this.current || this.holds) return
    for (const item of this.queue.slice(0, AHEAD)) this.load(item, true)
  }

  private load(item: Item, ahead = false) {
    if (item.sound || item.sentence.byComputer || !this.usesApi) return
    const abort = new AbortController()
    item.sound = { abort, ahead, result: fetchSpeech(item.text, { signal: abort.signal }).catch((error: unknown) => (error instanceof Error ? error : new Error('Could not speak.'))) }
  }

  private tune() {
    const { volume, speed } = this.status.settings
    if (this.audio) this.audio.playbackRate = speed
    if (this.gain && this.context && this.limiter) {
      this.gain.gain.value = this.quiet ? 0 : volume / 100
      // Louder than normal goes through a limiter instead of distorting.
      this.gain.disconnect()
      if (volume > 100) this.gain.connect(this.limiter)
      else this.gain.connect(this.context.destination)
      if (this.analyser) this.gain.connect(this.analyser)
    }
  }

  private async run() {
    if (this.running) return
    this.running = true
    let spoke = false
    let spokeRound = 0
    const settle = () => {
      if (spoke) this.on.playing((spoke = false))
    }
    while (this.queue.length) {
      const round = this.round
      if (spokeRound !== round) settle()
      let held: Promise<unknown>
      do {
        held = this.held
        await held
      } while (held !== this.held)
      if (this.paused) await new Promise<void>((resolve) => (this.wake = resolve))
      this.wake = null
      const item = this.queue.shift()
      if (!item) continue
      this.current = item
      // From here, not from the first sound: loading it is part of speaking.
      spokeRound = round
      if (!spoke) this.on.playing((spoke = true))
      this.load(item)
      this.fetchAhead()
      const sound = await item.sound?.result
      // Interrupted, or given another voice, while it was loading.
      if (round !== this.round) continue
      if (this.paused) {
        this.queue.unshift(item)
        continue
      }
      const failure = sound && (sound instanceof Error ? { error: sound, again: item.sound!.ahead } : await this.playSound(sound, item, round))
      if (round !== this.round) continue
      if (failure?.again && !item.again) {
        // Once more in the same voice, from the beginning: better a word twice than one too few.
        this.forget(item)
        this.queue.unshift(Object.assign(item, { again: true }))
        continue
      }
      if (failure) {
        // The computer's voice goes on from here, also with what the API had sent already.
        this.brokenUntil = Date.now() + RETRY_MS
        for (const one of [item, ...this.queue]) this.forget(one)
        this.on.problem(`${failure.error.message} Reading with this computer’s voice instead.`)
      }
      const { sentence } = item
      if (!item.sound && !sentence.byComputer) {
        // From its beginning, with what the API's voice had read of it.
        sentence.byComputer = true
        const again = sentence.pieces.filter((one) => one.heard)
        if (again.length) {
          for (const one of again) this.forget(one)
          this.queue.unshift(...again, item)
          continue
        }
      }
      this.last = [...this.last, item.text].slice(-4)
      if (item.sound) item.heard = true
      else await this.playComputer(item, round)
      if (this.current === item) this.current = null
    }
    this.current = null
    this.running = false
    settle()
  }

  private openAudio(): HTMLAudioElement {
    if (this.audio) return this.audio
    const context = new AudioContext()
    const audio = new Audio()
    const gain = context.createGain()
    const limiter = context.createDynamicsCompressor()
    limiter.threshold.value = -4
    limiter.knee.value = 0
    limiter.ratio.value = 20
    limiter.attack.value = 0.002
    limiter.connect(context.destination)
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    context.createMediaElementSource(audio).connect(gain)
    Object.assign(this, { context, audio, gain, limiter, analyser })
    return audio
  }

  private play() {
    if (this.paused || this.short) return
    const { finish } = this
    this.audio?.play().catch((error: unknown) => {
      // Paused before it began: it goes on later. And an old sound must not end the next one.
      if ((error as Error | null)?.name !== 'AbortError' && this.finish === finish) finish?.(false)
    })
  }

  /** Null when it was heard, or is no longer wanted; else why not, and whether another request can help. */
  private async playSound(sound: IncomingSound, item: Item, round: number): Promise<{ error: Error; again: boolean } | null> {
    this.openAudio()
    if (this.context?.state === 'suspended') await this.context.resume().catch(() => undefined)
    if (round !== this.round) return null
    const { api } = this
    const inParts = !item.again && !sound.whole() && !inOnePiece.has(api) && canPlayParts(sound.type)
    if (inParts && (await this.playParts(sound, api))) return null
    if (round !== this.round) return null
    const all = await sound.all().catch((error: unknown) => (error instanceof Error ? error : new Error('Could not speak.')))
    if (round !== this.round) return null
    if (all instanceof Error) return { error: all, again: true }
    // Nothing broke off, so it is a kind the page cannot take in parts.
    if (inParts) inOnePiece.add(api)
    if (await this.playAddress(URL.createObjectURL(all))) return null
    return { error: new Error('The speech API sent sound that cannot be played.'), again: false }
  }

  /** Plays it as it comes. False when that did not work out and it has to be played from the start. */
  private async playParts(sound: IncomingSound, api: string): Promise<boolean> {
    const audio = this.audio!
    let over = false
    this.short = true
    const goOn = () => {
      if (over || !this.short) return
      this.short = false
      this.play()
    }
    const url = playableParts(
      sound,
      () => {
        if (sound.whole() || (!inOnePiece.has(api) && audio.buffered.length && audio.buffered.end(0) >= HEAD_START)) goOn()
      },
      () => {
        if (!over) this.finish?.(false)
      },
    )
    // It ran out: this API is slower than the voice. The rest of the sentence comes first, now and from now on.
    const onWaiting = () => {
      if (this.short || sound.whole() || !audio.currentTime) return
      inOnePiece.add(api)
      this.short = true
      audio.pause()
    }
    audio.addEventListener('waiting', onWaiting)
    const heard = await this.playAddress(url)
    over = true
    audio.removeEventListener('waiting', onWaiting)
    this.short = false
    return heard
  }

  /** True when it was heard to its end. */
  private async playAddress(url: string): Promise<boolean> {
    const audio = this.audio!
    const played = await new Promise<boolean>((resolve) => {
      this.finish = (played) => {
        this.finish = null
        audio.onended = audio.onerror = null
        audio.pause()
        resolve(played)
      }
      audio.onended = () => this.finish?.(true)
      audio.onerror = () => this.finish?.(false)
      audio.src = url
      audio.preservesPitch = true
      this.tune()
      this.play()
    })
    URL.revokeObjectURL(url)
    return played
  }

  private async playComputer(item: Item, round: number) {
    const { text, sentence } = item
    const voices = await loadComputerVoices()
    // The first words alone often do not tell the language, and their voice reads the rest too.
    const known = () => Boolean(sentence.computer || this.status.settings.language) || sentence.ended || sentence.pieces.map((one) => one.text).join(' ').length >= TELLING
    while (voices.length && round === this.round && !known()) await new Promise<void>((resolve) => (sentence.changed = resolve))
    if (round !== this.round) return
    if (this.paused) {
      this.queue.unshift(item)
      return
    }
    if (!voices.length) {
      this.on.problem('This computer has no speech voices. Connect an audio API in Settings → AI providers to hear answers.')
      return
    }
    const { settings } = this.status
    const { voice, language } = (sentence.computer ??= this.voiceFor(sentence, voices))
    await new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text)
      if (voice) utterance.voice = voice
      utterance.lang = voice?.lang ?? language
      utterance.rate = settings.speed
      utterance.volume = this.quiet ? 0 : Math.min(1, settings.volume / 100)
      this.finish = () => {
        this.finish = null
        utterance.onend = utterance.onerror = null
        resolve()
      }
      utterance.onend = () => this.finish?.(true)
      utterance.onerror = () => this.finish?.(false)
      speechSynthesis.speak(utterance)
    })
  }

  private voiceFor(sentence: Sentence, voices: SpeechSynthesisVoice[]): { voice?: SpeechSynthesisVoice; language: string } {
    const { settings } = this.status
    const language = settings.language || guessLanguage(sentence.pieces.map((one) => one.text).join(' '), this.language)
    const speaks = (voice: SpeechSynthesisVoice) => baseLanguage(voice.lang.replace('_', '-')) === baseLanguage(language)
    const chosen = voices.find((voice) => voice.name === settings.computerVoice)
    // A chosen voice reads its own language; another one gets a voice that knows it.
    return { language, voice: chosen && (speaks(chosen) || !voices.some(speaks)) ? chosen : (voices.find((item) => speaks(item) && item.default) ?? voices.find(speaks) ?? chosen) }
  }
}
