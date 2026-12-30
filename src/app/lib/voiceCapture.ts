// The microphone as 20 ms frames of 16 kHz mono sound, with the browser's own
// echo cancelling and noise reduction in front.

import { downsample, rmsOf, SPEECH_RATE } from './voiceWav'

export const FRAME_MS = 20

export type Microphone = { stop(): void }

const WORKLET = `
class SirCodeVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new Float32Array(Math.round(sampleRate / 50))
    this.at = 0
  }
  process(inputs) {
    const input = inputs[0]
    if (!input || !input[0]) return true
    for (let i = 0; i < input[0].length; i++) {
      this.frame[this.at++] = input[0][i]
      if (this.at === this.frame.length) {
        this.port.postMessage(this.frame, [this.frame.buffer])
        this.frame = new Float32Array(Math.round(sampleRate / 50))
        this.at = 0
      }
    }
    return true
  }
}
registerProcessor('sircode-voice-capture', SirCodeVoiceCapture)
`

/** Why the microphone did not open, in words a person can act on. */
export function microphoneError(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The microphone is blocked. Allow it for Sir Code in the system or browser settings.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.'
  if (name === 'NotReadableError' || name === 'AbortError') return 'The microphone is in use by another app.'
  return 'The microphone could not be opened.'
}

export async function openMicrophone(onFrame: (samples: Float32Array, level: number) => void, onLost: () => void): Promise<Microphone> {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('No access', 'SecurityError')
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  })
  const context = new AudioContext()
  let open = true
  const stop = () => {
    open = false
    for (const track of stream.getTracks()) track.stop()
    if (context.state !== 'closed') void context.close()
  }
  try {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
    try {
      await context.audioWorklet.addModule(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    if (context.state === 'suspended') await context.resume()
    const node = new AudioWorkletNode(context, 'sircode-voice-capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' })
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (!open) return
      const samples = downsample(event.data, context.sampleRate, SPEECH_RATE)
      onFrame(samples, rmsOf(samples))
    }
    context.createMediaStreamSource(stream).connect(node)
    // The person unplugged it, or the system took it away.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (!open) return
      stop()
      onLost()
    })
  } catch (error) {
    stop()
    throw error
  }
  return { stop }
}
