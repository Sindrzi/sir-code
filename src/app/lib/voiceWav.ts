// Recorded sound as a 16 kHz mono WAV: small enough to send, and accepted by
// every speech-to-text API.

export const SPEECH_RATE = 16_000

/** Loudness of a frame, 0 to 1. */
export function rmsOf(samples: Float32Array): number {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return samples.length ? Math.sqrt(sum / samples.length) : 0
}

/** Averages neighbouring samples, which also keeps the high tones from folding back. */
export function downsample(samples: Float32Array, from: number, to: number): Float32Array {
  if (to >= from) return samples
  const ratio = from / to
  const out = new Float32Array(Math.floor(samples.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)))
    let sum = 0
    for (let at = start; at < end; at++) sum += samples[at]
    out[i] = sum / (end - start)
  }
  return out
}

export function encodeWav(frames: Float32Array[], rate: number): Blob {
  const joined = new Float32Array(frames.reduce((size, frame) => size + frame.length, 0))
  let at = 0
  for (const frame of frames) {
    joined.set(frame, at)
    at += frame.length
  }
  const samples = downsample(joined, rate, SPEECH_RATE)
  const outRate = Math.min(rate, SPEECH_RATE)
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const tag = (offset: number, text: string) => [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, outRate, true)
  view.setUint32(28, outRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
  }
  return new Blob([view.buffer as ArrayBuffer], { type: 'audio/wav' })
}
