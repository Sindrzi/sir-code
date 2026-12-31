import { afterEach, beforeEach, expect, test } from 'bun:test'

import type { VoiceStatus } from '../src/shared/voice'
import { VOICE_DEFAULTS } from '../src/shared/voice'
import type { Piece } from '../src/app/lib/voiceText'
import { VoiceSpeaker } from '../src/app/lib/voiceSpeaker'

const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve()
  await Bun.sleep(1)
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

/** What was heard, in order: "api: text" and "computer: text", with "…" when it was left before its end. */
let heard: string[] = []
/** Voices that sound right now; two at once must never happen. */
let sounding = 0
let most = 0
const begin = (line: string) => {
  heard.push(line)
  most = Math.max(most, ++sounding)
}

// ---- a page's sound, as far as the speaker uses it ----

/** The address of a sound leads to its text: a blob is whole, a media source grows. */
const sounds = new Map<string, Blob | FakeSource>()
let mpeg = true
class FakeBuffer extends EventTarget {
  constructor(private source: FakeSource) {
    super()
  }
  appendBuffer(part: Uint8Array) {
    const text = new TextDecoder().decode(part)
    if (text.startsWith('?')) throw new Error('Not MP3')
    this.source.text += text
    audio?.grow()
    queueMicrotask(() => this.dispatchEvent(new Event('updateend')))
  }
}
class FakeSource extends EventTarget {
  static isTypeSupported = (type: string) => mpeg && type === 'audio/mpeg'
  text = ''
  ended = false
  addSourceBuffer = () => new FakeBuffer(this)
  endOfStream() {
    this.ended = true
  }
}
let audio: FakeAudio | null = null
/** Runs when a sound is about to begin. */
let starting = () => {}
class FakeAudio extends EventTarget {
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  playbackRate = 1
  preservesPitch = true
  currentTime = 0
  playing = false
  private address = ''
  constructor() {
    super()
    audio = this
  }
  set src(address: string) {
    this.stop()
    this.address = address
    this.currentTime = 0
    const sound = sounds.get(address)
    if (sound instanceof FakeSource) queueMicrotask(() => sound.dispatchEvent(new Event('sourceopen')))
  }
  removeAttribute() {
    this.stop()
  }
  /** A letter lasts a tenth of a second. */
  get buffered() {
    const sound = sounds.get(this.address)
    const length = sound instanceof FakeSource ? sound.text.length / 10 : 0
    return { length: length ? 1 : 0, end: () => length }
  }
  grow() {}
  private stop() {
    if (this.playing) sounding--
    this.playing = false
  }
  async play() {
    const sound = sounds.get(this.address)
    const { pauses } = this
    starting()
    const text = sound instanceof FakeSource ? sound.text : await sound!.text()
    if (this.pauses !== pauses) throw new DOMException('Interrupted by pause', 'AbortError')
    // "!" stands for a kind that only plays when it is whole.
    if (text.startsWith('?') || (text.startsWith('!') && sound instanceof FakeSource)) return void queueMicrotask(() => this.onerror?.())
    if (this.playing) return
    this.playing = true
    begin(`api: ${text}`)
  }
  private pauses = 0
  pause() {
    this.pauses++
    this.stop()
  }
  /** Everything that came was heard: the sound is over, or there is nothing more to play yet. */
  async reachEnd() {
    const sound = sounds.get(this.address)
    if (sound instanceof FakeSource) heard[heard.length - 1] = `api: ${sound.text}`
    this.currentTime = 1
    if (sound instanceof FakeSource && !sound.ended) this.dispatchEvent(new Event('waiting'))
    else {
      this.stop()
      this.onended?.()
    }
    await settle()
  }
}
const node = () => ({ connect: () => {}, disconnect: () => {}, gain: { value: 1 }, threshold: {}, knee: {}, ratio: {}, attack: {} })
class FakeContext {
  state = 'running'
  destination = {}
  createGain = node
  createDynamicsCompressor = node
  createAnalyser = node
  createMediaElementSource = () => ({ connect: () => ({}) })
  async close() {}
}
/** Which of the computer's voices read, in order. */
let voices: string[] = []
let spoken: { text: string; onend: (() => void) | null } | null = null
const computer = {
  getVoices: () => [{ name: 'Own', lang: 'en-US', default: true }, { name: 'Deutsch', lang: 'de-DE' }],
  speak: (utterance: { text: string; voice?: { name: string }; onend: (() => void) | null }) => {
    spoken = utterance
    voices.push(utterance.voice?.name ?? '')
    begin(`computer: ${utterance.text}`)
  },
  cancel: () => {
    if (spoken) sounding--
    spoken = null
  },
}
const computerDone = async () => {
  const { onend } = spoken!
  sounding--
  spoken = null
  onend?.()
  await settle()
}

// ---- the speech API ----

type Asked = { text: string; send(part: string): Promise<void>; end(): Promise<void>; fail(): Promise<void>; refuse(): Promise<void>; whole(): Promise<void>; aborted: boolean }
let asked: Asked[] = []
const last = (text: string) => asked.findLast((one) => one.text === text)!

const kept = Object.fromEntries(['fetch', 'Audio', 'AudioContext', 'MediaSource', 'speechSynthesis', 'SpeechSynthesisUtterance'].map((name) => [name, (globalThis as Record<string, unknown>)[name]]))
const { createObjectURL, revokeObjectURL } = URL
beforeEach(() => {
  heard = []
  voices = []
  asked = []
  sounding = most = 0
  mpeg = true
  audio = null
  spoken = null
  URL.createObjectURL = ((sound: Blob | FakeSource) => {
    const address = `blob:${sounds.size}`
    sounds.set(address, sound)
    return address
  }) as typeof URL.createObjectURL
  URL.revokeObjectURL = () => {}
  Object.assign(globalThis, {
    Audio: FakeAudio,
    AudioContext: FakeContext,
    MediaSource: FakeSource,
    speechSynthesis: computer,
    SpeechSynthesisUtterance: class {
      onend = null
      constructor(public text: string) {}
    },
    fetch: (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        let to: ReadableStreamDefaultController<Uint8Array>
        const body = new ReadableStream<Uint8Array>({ start: (controller) => void (to = controller) })
        const response = new Response(body, { headers: { 'content-type': 'audio/mpeg' } })
        const answer = () => resolve(response)
        const one: Asked = {
          text: JSON.parse(String(init.body)).text,
          aborted: false,
          send: (part) => (answer(), to.enqueue(new TextEncoder().encode(part)), settle()),
          end: () => (to.close(), settle()),
          fail: () => (to.error(new Error('Connection lost')), settle()),
          refuse: () => (resolve(Response.json({ message: 'Busy.' }, { status: 502 })), settle()),
          whole: async () => {
            await one.send(one.text)
            await one.end()
          },
        }
        init.signal?.addEventListener('abort', () => {
          one.aborted = true
          reject(new DOMException('Aborted', 'AbortError'))
          try {
            to.error(new DOMException('Aborted', 'AbortError'))
          } catch {
            /* it is over */
          }
        })
        asked.push(one)
      }),
  })
})
afterEach(() => {
  Object.assign(globalThis, kept)
  URL.createObjectURL = createObjectURL
  URL.revokeObjectURL = revokeObjectURL
  expect(most).toBeLessThanOrEqual(1)
})

let models = 0
/** A speaker with an API of its own, as what is learned about one is remembered. */
function setup(model = `tts-${++models}`, settings: Partial<VoiceStatus['settings']> = {}) {
  const problems: string[] = []
  const status = { settings: { ...VOICE_DEFAULTS, ...settings }, speak: { model } } as VoiceStatus
  let playing = false
  const speaker = new VoiceSpeaker(status, 'en', { playing: (on) => (playing = on), problem: (message) => problems.push(message) })
  return { speaker, problems, model, playing: () => playing, say: (...texts: Piece[]) => (texts.forEach((text) => speaker.say(text)), settle()) }
}

test('a sentence is heard while the rest of its sound still comes', async () => {
  const { say, playing } = setup()
  await say('Hello there.')
  await last('Hello there.').send('Hello ')
  expect(heard).toEqual(['api: Hello '])
  await last('Hello there.').send('there.')
  await last('Hello there.').end()
  await audio!.reachEnd()
  expect(heard).toEqual(['api: Hello there.'])
  expect(playing()).toBe(false)
  expect(asked).toHaveLength(1)
})

test('it does not begin with less than it can go on with', async () => {
  const { say } = setup()
  await say('Hello there.')
  await last('Hello there.').send('He')
  expect(heard).toEqual([])
  await last('Hello there.').send('llo')
  expect(heard).toEqual(['api: Hello'])
})

test('the next two are fetched while one is heard, also when they come later, and all are heard in order', async () => {
  const { say } = setup()
  await say('One one.')
  await last('One one.').whole()
  await say('Two two.', 'Three.', 'Four four.')
  expect(asked.map((one) => one.text)).toEqual(['One one.', 'Two two.', 'Three.'])
  // The third comes first; it waits for its turn.
  await last('Three.').whole()
  await last('Two two.').whole()
  await audio!.reachEnd()
  expect(asked.map((one) => one.text)).toEqual(['One one.', 'Two two.', 'Three.', 'Four four.'])
  await audio!.reachEnd()
  await last('Four four.').whole()
  await audio!.reachEnd()
  expect(heard).toEqual(['api: One one.', 'api: Two two.', 'api: Three.', 'api: Four four.'])
})

test('sound that breaks off is asked for again and heard from its beginning, in the same voice', async () => {
  const { say, problems } = setup()
  await say('Hello there.', 'Next one.')
  await last('Hello there.').send('Hello ')
  await last('Hello there.').fail()
  expect(asked.filter((one) => one.text === 'Hello there.')).toHaveLength(2)
  await last('Hello there.').send('Hello ')
  // This time nothing is heard before all of it is there.
  expect(heard).toEqual(['api: Hello '])
  await last('Hello there.').send('there.')
  await last('Hello there.').end()
  expect(heard).toEqual(['api: Hello ', 'api: Hello there.'])
  expect(problems).toEqual([])
})

test('when it breaks off again the computer reads the whole sentence, and goes on in that voice', async () => {
  const { say, problems } = setup()
  await say('Hello there.', 'Next one.', 'Last one.')
  await last('Next one.').whole()
  await last('Last one.').whole()
  await last('Hello there.').send('Hello ')
  await last('Hello there.').fail()
  await last('Hello there.').send('Hel')
  await last('Hello there.').fail()
  await computerDone()
  await computerDone()
  await computerDone()
  expect(heard).toEqual(['api: Hello ', 'computer: Hello there.', 'computer: Next one.', 'computer: Last one.'])
  expect(problems).toHaveLength(1)
  expect(asked.filter((one) => one.text !== 'Hello there.')).toHaveLength(2)
})

test('an API that refuses is left at once; one that only refused a sentence ahead is asked again', async () => {
  const down = setup()
  await down.say('Hello there.')
  await last('Hello there.').refuse()
  expect(heard).toEqual(['computer: Hello there.'])
  expect(asked).toHaveLength(1)
  await computerDone()
  heard = []
  const busy = setup()
  await busy.say('First one.', 'Second.')
  await last('Second.').refuse()
  await last('First one.').whole()
  await audio!.reachEnd()
  await last('Second.').whole()
  await audio!.reachEnd()
  expect(heard).toEqual(['api: First one.', 'api: Second.'])
  expect(busy.problems).toEqual([])
})

test('sound that comes slower than it is spoken waits for all of itself, once', async () => {
  const slow = setup()
  await slow.say('Hello there.', 'Next one.')
  await last('Hello there.').send('Hello ')
  await audio!.reachEnd()
  expect(audio!.playing).toBe(false)
  await last('Hello there.').send('the')
  expect(audio!.playing).toBe(false)
  await last('Hello there.').send('re.')
  await last('Hello there.').end()
  expect(audio!.playing).toBe(true)
  await audio!.reachEnd()
  heard = []
  await last('Next one.').send('Next ')
  expect(heard).toEqual([])
  await last('Next one.').send('one.')
  await last('Next one.').end()
  expect(heard).toEqual(['api: Next one.'])
  await audio!.reachEnd()
  // Known from now on, also to the next conversation.
  heard = []
  const later = setup(slow.model)
  await later.say('Hello again.')
  await last('Hello again.').send('Hello ')
  expect(heard).toEqual([])
})

test('sound the page cannot play in parts is played whole, and what it cannot play at all is read by the computer', async () => {
  mpeg = false
  const whole = setup()
  await whole.say('Hello there.')
  await last('Hello there.').send('Hello ')
  expect(heard).toEqual([])
  await last('Hello there.').send('there.')
  await last('Hello there.').end()
  expect(heard).toEqual(['api: Hello there.'])
  await audio!.reachEnd()
  mpeg = true
  heard = []
  const strange = setup()
  await strange.say('Other one.')
  await last('Other one.').send('?????')
  await last('Other one.').end()
  expect(heard).toEqual(['computer: Other one.'])
  expect(strange.problems).toHaveLength(1)
})

test('a kind that turns out to play only when it is whole is not tried in parts again', async () => {
  const { say, problems } = setup()
  await say('!First.', '!Second.')
  await last('!First.').send('!First')
  await last('!First.').send('.')
  await last('!First.').end()
  await audio!.reachEnd()
  const before = sounds.size
  await last('!Second.').send('!Second')
  expect(sounds.size).toBe(before)
  await last('!Second.').send('.')
  await last('!Second.').end()
  await audio!.reachEnd()
  expect(heard).toEqual(['api: !First.', 'api: !Second.'])
  expect(problems).toEqual([])
})

test('paused, nothing is heard until it goes on; cleared, nothing at all', async () => {
  const { speaker, say } = setup()
  await say('Hello there.', 'Next one.')
  await last('Hello there.').send('Hello ')
  speaker.pause()
  await last('Hello there.').send('there.')
  await last('Hello there.').end()
  expect(audio!.playing).toBe(false)
  speaker.resume()
  await settle()
  expect(audio!.playing).toBe(true)
  heard = []
  speaker.clear()
  await settle()
  expect(audio!.playing).toBe(false)
  expect(last('Next one.').aborted).toBe(true)
  expect(heard).toEqual([])
  await say('New one.')
  await last('New one.').whole()
  expect(heard).toEqual(['api: New one.'])
})

test('paused in the moment it begins, a sentence is still heard afterwards', async () => {
  const { speaker, say, problems } = setup()
  await say('Hello there.', 'Next one.')
  await last('Next one.').whole()
  await last('Hello there.').whole()
  starting = () => {
    starting = () => {}
    queueMicrotask(() => speaker.pause())
  }
  await audio!.reachEnd()
  expect(audio!.playing).toBe(false)
  speaker.resume()
  await settle()
  await audio!.reachEnd()
  expect(heard).toEqual(['api: Hello there.', 'api: Next one.'])
  expect(problems).toEqual([])
})

test('while the voice is being changed nothing is fetched in the old one', async () => {
  const { speaker, say } = setup()
  await say('Hello there.')
  await last('Hello there.').whole()
  let changed = () => {}
  speaker.hold(new Promise<void>((resolve) => (changed = resolve)))
  await say('Next one.')
  expect(asked).toHaveLength(1)
  changed()
  await settle()
  expect(asked.map((one) => one.text)).toEqual(['Hello there.', 'Next one.'])
})

const begun = { text: 'Kurz gesagt funktioniert alles,', end: false }
const rest = { text: 'aber die Tests sind nicht fertig.', end: true }

test('the computer reads all of one sentence in one voice, the one for its language', async () => {
  const { say, playing } = setup(undefined, { engine: 'computer' })
  await say(begun)
  // The first words alone do not tell which language it is.
  expect(heard).toEqual([])
  await say(rest, 'This is the next one.')
  await computerDone()
  await computerDone()
  await computerDone()
  expect(heard).toEqual([`computer: ${begun.text}`, `computer: ${rest.text}`, 'computer: This is the next one.'])
  expect(voices).toEqual(['Deutsch', 'Deutsch', 'Own'])
  expect(playing()).toBe(false)
  // A sentence of which nothing more comes is still read, and with a chosen language nothing has to be waited for.
  heard = []
  await say(begun)
  await say({ text: '', end: true })
  expect(heard).toEqual([`computer: ${begun.text}`])
  await computerDone()
  voices = []
  const chosen = setup(undefined, { engine: 'computer', language: 'de' })
  await chosen.say(begun)
  expect(voices).toEqual(['Deutsch'])
  await computerDone()
})

test('what the API began, the computer reads again from its beginning when it takes over', async () => {
  const { say } = setup()
  await say(begun)
  await last(begun.text).whole()
  expect(heard).toEqual([`api: ${begun.text}`])
  await say(rest, 'This is the next one.')
  await last('This is the next one.').whole()
  await last(rest.text).send('aber')
  await last(rest.text).fail()
  await audio!.reachEnd()
  await last(rest.text).refuse()
  await computerDone()
  await computerDone()
  await computerDone()
  expect(heard).toEqual([`api: ${begun.text}`, 'api: aber', `computer: ${begun.text}`, `computer: ${rest.text}`, 'computer: This is the next one.'])
  expect(voices).toEqual(['Deutsch', 'Deutsch', 'Own'])
})

test('a sentence the computer began stays with it, also when the API is back', async () => {
  const { say, speaker, model } = setup(undefined, { engine: 'computer', language: 'de' })
  await say(begun)
  speaker.configure({ settings: { ...VOICE_DEFAULTS, language: 'de' }, speak: { model } } as VoiceStatus)
  await say(rest, 'Next one.')
  await computerDone()
  await computerDone()
  await last('Next one.').whole()
  expect(heard).toEqual([`computer: ${begun.text}`, `computer: ${rest.text}`, 'api: Next one.'])
  expect(voices).toEqual(['Deutsch', 'Deutsch'])
})

test('paused or cleared while it waits for the rest of a sentence, nothing is lost or left behind', async () => {
  const { say, speaker, playing } = setup(undefined, { engine: 'computer' })
  await say(begun)
  speaker.pause()
  await say(rest)
  expect(heard).toEqual([])
  speaker.resume()
  await settle()
  await computerDone()
  await computerDone()
  expect(heard).toEqual([`computer: ${begun.text}`, `computer: ${rest.text}`])
  heard = []
  await say(begun)
  speaker.clear()
  await settle()
  expect(playing()).toBe(false)
  await say(rest, 'New one.')
  await computerDone()
  await computerDone()
  expect(heard).toEqual([`computer: ${rest.text}`, 'computer: New one.'])
})

test('silenced, it reads on without a sound; the computer begins its sentence again at the new volume', async () => {
  const { speaker, say } = setup(undefined, { engine: 'computer' })
  const volume = () => (spoken as unknown as { volume: number }).volume
  await say('Hello there.', 'Next one.')
  expect(volume()).toBeGreaterThan(0)
  speaker.silence(true)
  await settle()
  expect(volume()).toBe(0)
  await computerDone()
  expect(volume()).toBe(0)
  speaker.silence(false)
  await settle()
  expect(volume()).toBeGreaterThan(0)
  expect(heard).toEqual(['computer: Hello there.', 'computer: Hello there.', 'computer: Next one.', 'computer: Next one.'])
  expect(most).toBe(1)
})
