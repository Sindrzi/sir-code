// The voice mode's ears and mouth. POST /transcribe takes a recording and
// returns its text; POST /speak takes text and streams back sound. The
// conversation itself is an ordinary chat turn.

import { Hono } from 'hono'

import { normalizeVoice, SOUND_END } from '../../shared/voice'
import { audioConnections } from '../apiTools'
import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { defaultVoice, downloadLocal, getReady, hearWith, isAudioType, loadVoice, localSpeech, openSpeech, saveVoice, speakWith, speechVoices, transcribe, transcribeLocally, voicesFrom, voiceStatus } from '../voice'
import { stoppable, stopVoice } from '../voiceStop'

export const voice = new Hono<AppContext>()

/** Ten minutes of 16 kHz speech is about 19 MB; providers stop at 25 MB. */
const MAX_AUDIO = 24_000_000
const MAX_TEXT = 4_000

const NOT_CONNECTED = (job: string) => ({
  error: 'no_audio',
  message: `Nothing is set up that can ${job}. Choose this computer or an API in Settings → Voice.`,
})

/** Reads the body up to the limit; null when it is larger. */
async function readBody(request: Request): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_AUDIO) return null
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_AUDIO) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  return bytes
}

voice.get('/', async (c) => privateJson(c, await voiceStatus(c.env, c.get('db'), c.get('user').sub)))

/** Saves settings; fields left out stay as they are. `computerVoices` is what the browser can speak with. */
voice.put('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const input = await c.req.json<{ settings?: unknown; computerVoices?: unknown }>().catch(() => null)
  if (!input || typeof input !== 'object') return c.json({ error: 'Nothing to update.' }, 400)
  const saved = await loadVoice(db, owner)
  const patch = input.settings && typeof input.settings === 'object' ? input.settings : {}
  await saveVoice(db, owner, {
    settings: normalizeVoice({ ...saved.settings, ...patch }),
    computerVoices: Array.isArray(input.computerVoices) ? voicesFrom(input.computerVoices) : saved.computerVoices,
  })
  return privateJson(c, await voiceStatus(c.env, db, owner))
})

voice.post('/transcribe', async (c) => {
  const type = (c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (!isAudioType(type)) return c.json({ error: 'type', message: 'Send the recording as WAV, WebM, OGG, MP3, MP4 or FLAC audio.' }, 415)
  const language = c.req.query('language') ?? ''
  if (language && !/^[a-z]{2,3}(-[a-z]{2})?$/i.test(language)) return c.json({ error: 'language', message: 'Unknown language code.' }, 400)
  const bytes = await readBody(c.req.raw)
  if (!bytes) return c.json({ error: 'too_long', message: 'That recording is too long. Keep it under ten minutes.' }, 413)
  if (!bytes.length) return c.json({ error: 'empty', message: 'The recording is empty.' }, 400)
  const owner = c.get('user').sub
  const [{ settings }, connections, local] = await Promise.all([loadVoice(c.get('db'), owner), audioConnections(c.env, owner), localSpeech(c.env)])
  const hears = hearWith(settings, connections, local)
  if (!hears) return c.json(NOT_CONNECTED('turn speech into text'), 409)
  const { signal, done } = stoppable(c.req.query('id'))
  const result = await (hears.engine === 'api' ? transcribe(hears.picked, bytes, type, language, signal) : transcribeLocally(c.env, hears.model, bytes, language, signal)).finally(done)
  if ('error' in result) return c.json({ error: 'provider', message: result.error }, 502)
  return privateJson(c, result)
})

/** A recording or a sentence is no longer wanted. */
voice.post('/stop', async (c) => {
  const { id } = await c.req.json<{ id?: unknown }>().catch(() => ({ id: null }))
  if (typeof id !== 'string' || !id || id.length > 100) return c.json({ error: 'invalid_input', message: 'Say which one to stop.' }, 400)
  stopVoice(id)
  return privateJson(c, { ok: true })
})

/** The microphone opens, or a reply is about to be read aloud. */
voice.post('/ready', async (c) => {
  const input = await c.req.json<{ hear?: unknown; speak?: unknown }>().catch(() => ({}) as { hear?: unknown; speak?: unknown })
  const owner = c.get('user').sub
  const { settings } = await loadVoice(c.get('db'), owner)
  await getReady(c.env, owner, settings, { hear: input.hear === true, speak: input.speak === true })
  return privateJson(c, { ok: true })
})

/** Starts the download of a local model; GET / says how far it is. */
voice.post('/download', async (c) => {
  const input = await c.req.json<{ model?: unknown }>().catch(() => ({}) as { model?: unknown })
  if (input.model !== 'small' && input.model !== 'turbo') return c.json({ error: 'model', message: 'There is no such speech model.' }, 400)
  if (!(await downloadLocal(c.env, input.model))) return c.json({ error: 'offline', message: 'Speech recognition on this computer needs the Sir Code desktop app running.' }, 503)
  return privateJson(c, await voiceStatus(c.env, c.get('db'), c.get('user').sub))
})

voice.post('/speak', async (c) => {
  const input = await c.req.json<{ text?: unknown; voice?: unknown }>().catch(() => ({}) as { text?: unknown; voice?: unknown })
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text) return c.json({ error: 'empty', message: 'Give the text to read aloud.' }, 400)
  if (text.length > MAX_TEXT) return c.json({ error: 'too_long', message: `Text to read can be up to ${MAX_TEXT.toLocaleString()} characters at a time.` }, 400)
  const owner = c.get('user').sub
  const [{ settings }, connections] = await Promise.all([loadVoice(c.get('db'), owner), audioConnections(c.env, owner)])
  const picked = speakWith(settings, connections)
  if (!picked) return c.json(NOT_CONNECTED('speak'), 409)
  const wanted = typeof input.voice === 'string' ? { ...settings, voice: input.voice.trim().slice(0, 100) } : settings
  const { signal, done } = stoppable(c.req.query('id'))
  const result = await openSpeech(picked, text, { ...wanted, voice: wanted.voice || defaultVoice(await speechVoices(picked), settings.language) }, signal)
  if (!(result instanceof Response) || !result.body) {
    done()
    return c.json({ error: 'provider', message: result instanceof Response ? 'The speech API sent no sound.' : result.error }, 502)
  }
  const type = result.headers.get('content-type')?.split(';')[0] ?? ''
  const marked = new TransformStream<Uint8Array, Uint8Array>({
    // Only after a proper end: what breaks off goes without the mark.
    flush: (to) => to.enqueue(new TextEncoder().encode(SOUND_END)),
  })
  void result.body.pipeTo(marked.writable).catch(() => undefined).finally(done)
  return new Response(marked.readable, {
    headers: { 'content-type': `${type.startsWith('audio/') ? type : 'audio/mpeg'}; end="${SOUND_END}"`, 'cache-control': 'private, no-store' },
  })
})
