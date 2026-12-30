// Sound that is still coming from the speech API. It is read on by itself, so
// a sentence that waits for its turn is there in time, and it can be played
// from its first bytes where the page can do that.

import { SOUND_END } from '../../shared/voice'

export type IncomingSound = {
  type: string
  /** Everything came. */
  whole(): boolean
  /** Settles when it did, and fails when it broke off. */
  all(): Promise<Blob>
  /** The parts, as they come. */
  parts(): AsyncGenerator<Uint8Array<ArrayBuffer>>
}

export function incomingSound(response: Response): IncomingSound {
  const given = response.headers.get('content-type') ?? ''
  const type = given.split(';')[0] || 'audio/mpeg'
  const marked = given.includes(SOUND_END)
  const parts: Uint8Array<ArrayBuffer>[] = []
  let done = false
  let tell = () => {}
  let news = Promise.resolve()
  const listen = () => (news = new Promise<void>((resolve) => (tell = resolve)))
  listen()
  const add = (part: Uint8Array<ArrayBuffer>) => {
    if (!part.length) return
    parts.push(part)
    tell()
    listen()
  }
  const read = async () => {
    const reader = response.body?.getReader()
    /** The newest bytes, which may turn out to be the mark. */
    let held = new Uint8Array()
    for (;;) {
      const { value, done: over } = (await reader?.read()) ?? { value: undefined, done: true }
      if (over) break
      const bytes = new Uint8Array(held.length + value!.length)
      bytes.set(held)
      bytes.set(value!, held.length)
      const sure = marked ? Math.max(0, bytes.length - SOUND_END.length) : bytes.length
      held = bytes.slice(sure)
      add(bytes.slice(0, sure))
    }
    if (marked && new TextDecoder().decode(held) !== SOUND_END) throw new Error('The speech API stopped in the middle.')
    if (!parts.length) throw new Error('The speech API sent no sound.')
    done = true
  }
  const reading = read()
  // Whoever plays it is told; one that is dropped before that is nobody's error.
  reading.catch(() => undefined)
  return {
    type,
    whole: () => done,
    all: () => reading.then(() => new Blob(parts, { type })),
    async *parts() {
      for (let at = 0; ; ) {
        while (at < parts.length) yield parts[at++]!
        if (done) return
        // Fails when it broke off.
        await Promise.race([news, reading])
      }
    },
  }
}

/** Whether the page can play this kind before all of it is there. An iPhone cannot, and gets it whole. */
export const canPlayParts = (type: string): boolean => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(type)

/** An address that plays the sound while it comes. `came` is called after each part, `failed` when it cannot go on. */
export function playableParts(sound: IncomingSound, came: () => void, failed: () => void): string {
  const source = new MediaSource()
  const feed = async () => {
    const buffer = source.addSourceBuffer(sound.type)
    for await (const part of sound.parts()) {
      await new Promise<void>((resolve, reject) => {
        buffer.addEventListener('updateend', () => resolve(), { once: true })
        buffer.addEventListener('error', () => reject(new Error('The sound cannot be played in parts.')), { once: true })
        buffer.appendBuffer(part)
      })
      came()
    }
    source.endOfStream()
    came()
  }
  source.addEventListener('sourceopen', () => void feed().catch(failed), { once: true })
  return URL.createObjectURL(source)
}
