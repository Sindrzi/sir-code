// The one way from a recording to its text. Dictation and voice mode share it:
// one request at a time, whoever asks, because a computer that listens itself
// only does one after another and would fall behind.

import { transcribeSpeech } from './voiceApi'
import { encodeWav, SPEECH_RATE } from './voiceWav'

let requests: Promise<unknown> = Promise.resolve()

/**
 * Turns the parts of a recording into text. `listen` is the language the person
 * chose; without one, it is found for each part anew, as it can change.
 */
export function createHearing(listen: () => string, transcribe = transcribeSpeech) {
  return (frames: Float32Array[], signal: AbortSignal): Promise<string> => {
    const request = requests.then(async () => {
      signal.throwIfAborted()
      const { text } = await transcribe(encodeWav(frames, SPEECH_RATE), listen(), signal)
      return text
    })
    requests = request.catch(() => undefined)
    return request
  }
}
