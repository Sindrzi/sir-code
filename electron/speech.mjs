// Speech to text on this computer: Whisper, run on the CPU. Nothing leaves the
// machine and nothing is paid for. A model is downloaded once, when the person
// asks for it, into .sircode/models/speech, and leaves the memory again after
// a few minutes without work.

import { mkdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const SPEECH_MODELS = {
  small: { repo: 'onnx-community/whisper-small', dtype: 'q8', bytes: 250_000_000 },
  turbo: { repo: 'onnx-community/whisper-large-v3-turbo', dtype: 'q4', bytes: 760_000_000 },
}

const RATE = 16_000
const IDLE_MS = 5 * 60_000
/** Whisper hears 30 seconds at a time. */
const WINDOW = 30 * RATE
/** Below this there is no voice in the recording, and Whisper would invent one. */
const SILENT = 0.001

/** The samples of a 16 kHz mono 16-bit WAV file, or null when it is anything else. */
export function readWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4))
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
  let known = false
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (tag(at) === 'fmt ' && body + 16 <= bytes.length) {
      known = view.getUint16(body, true) === 1 && view.getUint16(body + 2, true) === 1 && view.getUint32(body + 4, true) === RATE && view.getUint16(body + 14, true) === 16
    } else if (tag(at) === 'data') {
      if (!known) return null
      const count = Math.floor(Math.min(size, bytes.length - body) / 2)
      const samples = new Float32Array(count)
      for (let index = 0; index < count; index++) samples[index] = view.getInt16(body + index * 2, true) / 32_768
      return samples
    }
    at = body + size + (size % 2)
  }
  return null
}

/** The production loader: a function that turns samples into text. */
export async function loadWhisper({ repo, dtype }, dir, progress) {
  const { pipeline, Tensor } = await import('@huggingface/transformers')
  const files = new Map()
  const asr = await pipeline('automatic-speech-recognition', repo, {
    dtype,
    cache_dir: dir,
    progress_callback: (event) => {
      if (event.status !== 'progress' || !Number.isFinite(event.loaded)) return
      files.set(event.file, event.loaded)
      progress([...files.values()].reduce((sum, loaded) => sum + loaded, 0))
    },
  })
  return whisperEngine(asr, Tensor)
}

/** Turns samples into `{ text }`. */
export function whisperEngine(asr, Tensor) {
  const { model, processor, tokenizer } = asr
  const config = model.generation_config
  const languages = Object.entries(config.lang_to_id)
  // Lets `generate` take sound that was worked through already.
  if (!model.forward_params.includes('encoder_outputs')) model.forward_params = [...model.forward_params, 'encoder_outputs']

  /** The slow part, the same for a word as for 30 seconds. */
  const hear = async (samples) => {
    const { input_features } = await processor(samples)
    const { encoder_outputs } = await model._prepare_encoder_decoder_kwargs_for_generation({
      inputs_tensor: input_features,
      model_inputs: { input_features },
      model_input_name: 'input_features',
      generation_config: config,
    })
    return { inputs: input_features, encoder_outputs }
  }
  // Without a language the library assumes English and translates into it, so
  // the first decoder step is asked which language it hears.
  const detect = async ({ encoder_outputs }) => {
    const { logits } = await model({ encoder_outputs, decoder_input_ids: new Tensor('int64', [BigInt(config.decoder_start_token_id)], [1, 1]) })
    const scores = logits.data
    let best = languages[0]
    for (const entry of languages) if (scores[entry[1]] > scores[best[1]]) best = entry
    return best[0].slice(2, -2)
  }

  return {
    transcribe: async (samples, language, signal) => {
      // The library works on this thread and cannot be stopped inside a step.
      // Between two, whoever gave up is heard.
      const goOn = async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        signal?.throwIfAborted()
      }
      await goOn()
      const known = language && config.lang_to_id[`<|${language}|>`] !== undefined
      const long = samples.length > WINDOW
      const sound = long && known ? null : await hear(long ? samples.subarray(0, WINDOW) : samples)
      await goOn()
      const options = {
        language: known ? language : await detect(sound),
        task: 'transcribe',
        // Called for each word; what it throws ends the run.
        streamer: { put: () => signal?.throwIfAborted(), end: () => {} },
      }
      const text = long
        ? (await asr(samples, { ...options, chunk_length_s: 30, stride_length_s: 5 })).text
        : tokenizer.decode((await model.generate({ ...sound, ...options }))[0].tolist(), { skip_special_tokens: true })
      return { text: text.trim() }
    },
    dispose: () => asr.dispose(),
  }
}

const GIVEN_UP = { error: 'That recording was given up.' }

export function createSpeech({ dir, load = loadWhisper, idleMs = IDLE_MS }) {
  /** One model in memory at a time: { id, engine: Promise }. */
  let loaded = null
  let timer = null
  let downloading = null
  let failed = null
  /** Recordings are heard one after another. */
  let work = Promise.resolve()
  /** Looking on the disk takes its time; whoever asked first still gets its place first. */
  let looked = Promise.resolve()

  const folder = (id) => path.join(dir, id)
  const marker = (id) => path.join(folder(id), 'ready')
  const isReady = async (id) => Boolean(await stat(marker(id)).catch(() => null))

  const unload = async () => {
    clearTimeout(timer)
    const old = loaded
    loaded = null
    if (old) await old.engine.then((engine) => engine.dispose()).catch(() => {})
  }
  const engineFor = async (id, progress = () => {}) => {
    if (loaded?.id !== id) {
      await unload()
      const engine = load(SPEECH_MODELS[id], folder(id), progress)
      loaded = { id, engine }
      engine.catch(() => {
        if (loaded?.engine === engine) loaded = null
      })
    }
    return loaded.engine
  }
  const rest = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void queue(unload), idleMs)
    timer.unref?.()
  }
  const queue = (job) => {
    const result = work.then(job)
    work = result.catch(() => {})
    return result
  }

  return {
    async status() {
      const models = {}
      for (const [id, { bytes }] of Object.entries(SPEECH_MODELS)) {
        models[id] =
          downloading?.id === id
            ? { state: 'downloading', progress: Math.min(0.99, downloading.loaded / bytes) }
            : (await isReady(id))
              ? { state: 'ready' }
              : { state: 'absent', ...(failed?.id === id ? { error: failed.message } : {}) }
      }
      return models
    },
    /** Starts the download and returns at once; status() follows it. */
    async download(id) {
      if (!SPEECH_MODELS[id]) throw new Error('There is no such speech model.')
      if (downloading || (await isReady(id))) return
      const mine = { id, loaded: 0 }
      downloading = mine
      failed = null
      void queue(async () => {
        try {
          await mkdir(folder(id), { recursive: true })
          await engineFor(id, (bytes) => (mine.loaded = bytes))
          await writeFile(marker(id), '')
          rest()
        } catch (error) {
          failed = { id, message: `The speech model could not be downloaded: ${error?.message ?? error}` }
        } finally {
          downloading = null
        }
      })
    },
    /** Somebody is about to speak: the model is in memory when the first words come. */
    async open(id) {
      if (!SPEECH_MODELS[id] || !(await isReady(id))) return
      void queue(async () => {
        await engineFor(id)
        rest()
      }).catch(() => {})
    },
    /** `{ text }` or `{ error }`. One that `signal` gives up is stopped, or not begun at all. */
    async transcribe(id, bytes, language, signal) {
      if (!SPEECH_MODELS[id]) return { error: 'There is no such speech model.' }
      const ready = (looked = looked.then(() => isReady(id)))
      if (!(await ready)) return { error: 'The speech model is not downloaded yet. Download it in Settings → Voice.' }
      const samples = readWav(bytes)
      if (!samples) return { error: 'Speech recognition on this computer takes 16 kHz mono WAV recordings.' }
      let power = 0
      for (const sample of samples) power += sample * sample
      if (!samples.length || Math.sqrt(power / samples.length) < SILENT) return { text: '' }
      return queue(async () => {
        if (signal?.aborted) return GIVEN_UP
        clearTimeout(timer)
        try {
          const engine = await engineFor(id)
          return await engine.transcribe(samples, language, signal)
        } catch (error) {
          if (signal?.aborted) return GIVEN_UP
          throw error
        } finally {
          rest()
        }
      })
    },
  }
}
