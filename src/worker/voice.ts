// The voice mode's side of the Worker: which connected audio API hears and
// which one speaks, how the settings reach it, and the agent's voice_settings
// tool. The main model does all the thinking; these calls only turn sound into
// text and text into sound. Keys are used here and never leave the Worker.

import {
  applyVoiceChange,
  baseLanguage,
  type LocalModel,
  languageName,
  LOCAL_MODELS,
  normalizeVoice,
  type VoiceModel,
  type VoiceOption,
  type VoiceSettings,
  type VoiceStatus,
  type VoiceSupport,
} from '../shared/voice'
import { audioConnections, providerError, unreachable, type Connection } from './apiTools'
import { now } from './db'
import type { Env } from './env'
import { scoped } from './scope'
import type { ToolDef, ToolOutcome } from './tools'
import { KNOWN_VOICES, KOKORO_VOICES, OPENCODE_AUDIO, OPENCODE_PRICES } from './voiceModels'
import { callService, type ServiceRequest } from './service'

export type AudioConnection = Connection
export type Picked = { connection: Connection; model: string }

const HEARS = /whisper|transcri|parakeet|canary|\bstt\b|\basr\b/i
const SPEAKS = /tts|speech|kokoro|orpheus|piper|^sonic/i
const NOT_HEARING = /diarize|realtime/i
const NOT_SPEAKING = /transcri|whisper|realtime|\bstt\b/i

const pick = (connections: Connection[], wanted: RegExp, avoid: RegExp, fallback: string): Picked | null => {
  for (const connection of connections) {
    // An API that listed no models may still serve the usual one.
    if (!connection.models.length) return { connection, model: fallback }
    const model = connection.models.find((name) => wanted.test(name) && !avoid.test(name))
    if (model) return { connection, model }
  }
  return null
}

export const pickTranscriber = (connections: Connection[]) => pick(connections, HEARS, NOT_HEARING, 'whisper-1')
export const pickSpeech = (connections: Connection[]) => pick(connections, SPEAKS, NOT_SPEAKING, 'tts-1')

// --- What is used -----------------------------------------------------------

export type LocalSpeech = NonNullable<VoiceStatus['local']>

const own = (connections: Connection[]) => connections.filter((connection) => connection.id !== OPENCODE_AUDIO)
const modelId = ({ connection, model }: Picked) => `${connection.id}/${model}`

/** Every model that can do one job, one entry each. */
const choices = (connections: Connection[], wanted: RegExp, avoid: RegExp, fallback: string): Picked[] =>
  connections.flatMap((connection) =>
    connection.models.length ? connection.models.filter((model) => wanted.test(model) && !avoid.test(model)).map((model) => ({ connection, model })) : [{ connection, model: fallback }],
  )
const speakers = (connections: Connection[]) => choices(connections, SPEAKS, NOT_SPEAKING, 'tts-1')
const hearers = (connections: Connection[]) => choices(connections, HEARS, NOT_HEARING, 'whisper-1')

/** The API model that speaks, or null for the computer's own voices. OpenCode costs credit, so it is never picked unasked. */
export function speakWith(settings: VoiceSettings, connections: Connection[]): Picked | null {
  if (settings.engine === 'computer') return null
  if (settings.engine === 'auto') return pickSpeech(own(connections))
  return speakers(connections).find((choice) => modelId(choice) === settings.speakModel) ?? pickSpeech(connections)
}

export type Hearing = { engine: 'api'; picked: Picked } | { engine: 'computer'; model: LocalModel }

/** What turns speech into text, or null when nothing can. A model still to be downloaded counts as this computer. */
export function hearWith(settings: VoiceSettings, connections: Connection[], local: LocalSpeech | null): Hearing | null {
  const computer: Hearing | null = local && { engine: 'computer', model: settings.localModel }
  if (settings.hearing === 'computer') return computer
  if (settings.hearing === 'auto') {
    const picked = pickTranscriber(own(connections))
    return picked ? { engine: 'api', picked } : computer
  }
  const picked = hearers(connections).find((choice) => modelId(choice) === settings.hearModel) ?? pickTranscriber(connections)
  return picked && { engine: 'api', picked }
}

// --- Speech recognition on this computer --------------------------------------

/** Ends after a while, or when whoever asked gives up. */
const within = (ms: number, signal?: AbortSignal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))

const service = (env: Env, path: string, request: ServiceRequest = {}, timeoutMs = 5_000) =>
  callService(env, `/speech${path}`, { ...request, signal: within(timeoutMs, request.signal) })

/** Which local models are there; null when the desktop app is not running. */
export async function localSpeech(env: Env): Promise<LocalSpeech | null> {
  try {
    const response = await service(env, '')
    return response.ok ? ((await response.json()) as { models: LocalSpeech }).models : null
  } catch {
    return null
  }
}

export async function downloadLocal(env: Env, model: LocalModel): Promise<boolean> {
  return service(env, `/download?model=${model}`, { method: 'POST' }).then((response) => response.ok, () => false)
}

/** Has the model in memory by the time the first words come. */
const openLocal = (env: Env, model: LocalModel) => service(env, `/open?model=${model}`, { method: 'POST' }, 60_000)

/** Makes the connection the next request will use. It needs no key, and whatever is answered will do. */
const openConnection = ({ baseUrl }: Connection) => fetch(`${baseUrl}/models`, { method: 'HEAD', signal: AbortSignal.timeout(10_000) })

/** Somebody is about to speak, or to be spoken to: what takes time to open is opened now. Nothing depends on it. */
export async function getReady(env: Env, owner: string, settings: VoiceSettings, { hear, speak }: { hear: boolean; speak: boolean }): Promise<void> {
  const [connections, local] = await Promise.all([audioConnections(env, owner), hear ? localSpeech(env) : null])
  const hears = hear ? hearWith(settings, connections, local) : null
  const used = [hears?.engine === 'api' ? hears.picked.connection : null, speak ? speakWith(settings, connections)?.connection : null].filter((one) => one != null)
  await Promise.allSettled([
    ...(hears?.engine === 'computer' && local?.[hears.model].state === 'ready' ? [openLocal(env, hears.model)] : []),
    ...[...new Map(used.map((one) => [one.baseUrl, one])).values()].map(openConnection),
  ])
}

const CLOSED = 'Speech recognition on this computer needs the Sir Code desktop app running.'

export async function transcribeLocally(env: Env, model: LocalModel, bytes: Uint8Array, language: string, signal?: AbortSignal): Promise<{ text: string } | { error: string }> {
  try {
    // A long dictation on a slow processor takes about as long as it lasted.
    const response = await service(env, `/transcribe?model=${model}&language=${baseLanguage(language)}`, { method: 'POST', body: new Uint8Array(bytes), headers: { 'content-type': 'application/octet-stream' }, signal }, 12 * 60_000)
    const body = (await response.json()) as { text?: string; error?: string }
    return typeof body.text === 'string' ? { text: body.text } : { error: body.error || CLOSED }
  } catch (error) {
    return { error: error instanceof DOMException && error.name === 'TimeoutError' ? 'That took this computer too long. Try the fast model or an API in Settings → Voice.' : CLOSED }
  }
}

const TTS_1 = ['alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer']
const TTS_NEW = [...TTS_1, 'ballad', 'cedar', 'marin', 'verse'].sort()
const ORPHEUS = ['autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy']

/** Kokoro names its voices by origin and gender: bf_emma is a British woman. */
const KOKORO: Record<string, [string, string]> = {
  a: ['en-US', 'American'],
  b: ['en-GB', 'British'],
  e: ['es', ''],
  f: ['fr', ''],
  h: ['hi', ''],
  i: ['it', ''],
  j: ['ja', ''],
  p: ['pt-BR', 'Brazilian'],
  z: ['zh', ''],
}

const words = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 100) : '')

const option = (id: string, name = ''): VoiceOption => {
  const kokoro = /^([abefhijpz])([fm])_(\w+)$/.exec(id)
  const own = name || (kokoro ? kokoro[3] : id)
  const [language, accent] = kokoro ? KOKORO[kokoro[1]] : ['', '']
  return {
    id,
    name: own.charAt(0).toUpperCase() + own.slice(1),
    ...(language ? { language } : {}),
    ...(accent ? { accent } : {}),
    ...(kokoro ? { gender: kokoro[2] === 'f' ? 'female' : 'male' } : {}),
  }
}

/** A server's voice list, in any of the shapes compatible servers answer with. */
export function voicesFrom(body: unknown): VoiceOption[] {
  const value = body as { voices?: unknown; data?: unknown } | null
  const list = Array.isArray(body) ? body : Array.isArray(value?.voices) ? value.voices : Array.isArray(value?.data) ? value.data : []
  const voices: VoiceOption[] = []
  for (const entry of list.slice(0, 300) as unknown[]) {
    if (typeof entry === 'string') {
      if (words(entry)) voices.push(option(words(entry)))
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const labels = (item.labels && typeof item.labels === 'object' ? item.labels : {}) as Record<string, unknown>
    const id = words(item.id) || words(item.voice_id) || words(item.voice) || words(item.name)
    if (!id) continue
    const about = (key: string) => words(item[key]) || words(labels[key])
    const language = about('language') || about('lang') || about('locale')
    voices.push({
      ...option(id, words(item.name)),
      ...(language ? { language } : {}),
      ...(about('accent') ? { accent: about('accent') } : {}),
      ...(about('gender') ? { gender: about('gender') } : {}),
    })
  }
  return voices
}

const cached = scoped(() => new Map<string, { at: number; voices: VoiceOption[] | null }>())

/** What the connected speech API can do, its voices included. */
export async function speechVoices({ connection, model }: Picked): Promise<VoiceSupport> {
  const directed = /gpt-.*tts/i.test(model)
  const base = { engine: 'api' as const, name: connection.name, model, style: directed, accent: directed, language: false }
  if (connection.id === OPENCODE_AUDIO) {
    const kokoro = /kokoro/i.test(model)
    return { ...base, voices: (kokoro ? KOKORO_VOICES : (KNOWN_VOICES[model] ?? [])).map((id) => option(id)), listed: kokoro }
  }
  if (/orpheus/i.test(model)) return { ...base, voices: ORPHEUS.map((id) => option(id)), listed: true }
  if (/^https:\/\/api\.openai\.com\b/i.test(connection.baseUrl)) return { ...base, voices: (directed ? TTS_NEW : TTS_1).map((id) => option(id)), listed: true }
  const key = `${connection.id} ${model}`
  let known = cached.get(key)
  if (!known || Date.now() - known.at > 10 * 60_000) {
    let voices: VoiceOption[] | null = null
    try {
      const response = await fetch(`${connection.baseUrl}/audio/voices?model=${encodeURIComponent(model)}`, {
        headers: { ...connection.headers, authorization: `Bearer ${await connection.key()}`, accept: 'application/json' },
        signal: AbortSignal.timeout(4_000),
      })
      if (response.ok) voices = voicesFrom(await response.json())
    } catch {
      /* it has no such list */
    }
    known = { at: Date.now(), voices: voices?.length ? voices : null }
    cached.set(key, known)
  }
  return known.voices ? { ...base, voices: known.voices, listed: true } : { ...base, voices: (directed ? TTS_NEW : TTS_1).map((id) => option(id)), listed: false }
}

/** The voice when none was chosen: one that knows the answer language, else the usual one. */
export function defaultVoice({ name, voices }: VoiceSupport, language: string): string {
  // An OpenCode model with voices it did not name speaks with its own default.
  if (!voices.length && name === 'OpenCode') return ''
  const speaks = language && voices.find((voice) => baseLanguage(voice.language ?? '') === baseLanguage(language))
  return (speaks || voices.find((voice) => voice.id === 'alloy') || voices[0])?.id ?? 'alloy'
}

const EXTENSIONS: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/flac': 'flac',
}
export const isAudioType = (type: string) => type in EXTENSIONS

/** Speech to text. Silence is an empty text, not an error. */
export async function transcribe({ connection, model }: Picked, bytes: Uint8Array, type: string, language: string, signal?: AbortSignal): Promise<{ text: string } | { error: string }> {
  const form = new FormData()
  form.append('file', new File([new Uint8Array(bytes)], `speech.${EXTENSIONS[type] ?? 'wav'}`, { type }))
  form.append('model', model)
  if (language) form.append('language', baseLanguage(language))
  let response: Response
  try {
    response = await fetch(`${connection.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { ...connection.headers, authorization: `Bearer ${await connection.key()}` },
      body: form,
      signal: within(90_000, signal),
    })
  } catch (error) {
    return unreachable(connection, error)
  }
  if (!response.ok) return { error: await providerError(response) }
  const body = (await response.json().catch(() => null)) as { text?: unknown } | null
  return typeof body?.text === 'string' ? { text: body.text.trim() } : { error: `${connection.name} answered without a transcript.` }
}

/** The speaking directions for a model that takes them. */
function directions(settings: VoiceSettings): string {
  return [
    settings.style && `Speak like this: ${settings.style}.`,
    settings.accent && `Use this accent: ${settings.accent}.`,
    settings.language && `The text is in ${languageName(settings.language)}.`,
  ]
    .filter(Boolean)
    .join(' ')
}

/** Text to speech: the provider's own answer, so its sound can be streamed on. */
export async function openSpeech({ connection, model }: Picked, text: string, settings: VoiceSettings, signal?: AbortSignal): Promise<Response | { error: string }> {
  const instructions = /gpt-.*tts/i.test(model) ? directions(settings) : ''
  // These have no MP3.
  const wav = /orpheus|^gemini/i.test(model)
  let response: Response
  try {
    response = await fetch(`${connection.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: { ...connection.headers, authorization: `Bearer ${await connection.key()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        input: text,
        ...(settings.voice ? { voice: settings.voice } : {}),
        // Volume and speed are applied in the player, live and for every API.
        response_format: wav ? 'wav' : 'mp3',
        ...(instructions ? { instructions } : {}),
      }),
      signal: within(60_000, signal),
    })
  } catch (error) {
    return unreachable(connection, error)
  }
  if (!response.ok) return { error: await providerError(response) }
  return response
}

type Saved = { settings: VoiceSettings; computerVoices: VoiceOption[] }

export async function loadVoice(db: D1Database, owner: string): Promise<Saved> {
  const row = await db.prepare(`SELECT voice FROM user_settings WHERE owner_sub = ?`).bind(owner).first<{ voice: string }>()
  let raw: { settings?: unknown; computerVoices?: unknown } = {}
  try {
    raw = (JSON.parse(row?.voice || '{}') as typeof raw) ?? {}
  } catch {
    /* unreadable settings start over */
  }
  return { settings: normalizeVoice(raw.settings), computerVoices: voicesFrom(raw.computerVoices ?? []) }
}

export async function saveVoice(db: D1Database, owner: string, saved: Saved): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_settings (owner_sub, voice, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(owner_sub) DO UPDATE SET voice = excluded.voice, updated_at = excluded.updated_at`,
    )
    .bind(owner, JSON.stringify(saved), now())
    .run()
}

export async function voiceStatus(env: Env, db: D1Database, owner: string): Promise<VoiceStatus> {
  const [{ settings }, connections, local] = await Promise.all([loadVoice(db, owner), audioConnections(env, owner), localSpeech(env)])
  const hears = hearWith(settings, connections, local)
  const speaks = speakWith(settings, connections)
  const ready = hears?.engine === 'computer' && local?.[hears.model].state === 'ready'
  const listed = (picked: Picked[]): VoiceModel[] =>
    picked.map((choice) => ({ id: modelId(choice), name: choice.connection.name, model: choice.model, ...(choice.connection.id === OPENCODE_AUDIO ? { price: OPENCODE_PRICES[choice.model] } : {}) }))
  return {
    settings,
    transcribe:
      hears?.engine === 'api' ? { engine: 'api', name: hears.picked.connection.name, model: hears.picked.model } : ready ? { engine: 'computer', name: 'this computer', model: `Whisper, ${LOCAL_MODELS[hears.model].name.toLowerCase()}` } : null,
    needsModel: hears?.engine === 'computer' && !ready ? hears.model : null,
    local,
    speakers: listed(speakers(connections)),
    hearers: listed(hearers(connections)),
    speak: speaks && (await speechVoices(speaks)),
  }
}

export const VOICE_SETTINGS_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'voice_settings',
    description:
      'Changes how your answers sound when the app reads them aloud in voice mode: louder, quieter, faster, slower, another voice, language, accent, tone. Call it when the person asks you to speak differently; it applies from your next spoken sentence and stays in Settings → Voice. Volume and speed always work. Voice, language, accent and style depend on the connected speech engine: the result says plainly what it could not do and what is closest. With no fields it returns the current settings, what the engine supports and its voices.',
    parameters: {
      type: 'object',
      properties: {
        volume: { type: ['number', 'string'], description: '0 to 150, 100 is normal; or relative, e.g. "+20" or "-20".' },
        speed: { type: ['number', 'string'], description: '0.5 to 2, 1 is normal; or relative, e.g. "+0.25" or "-20%".' },
        voice: { type: 'string', description: 'A voice id or name from the list this tool returns; "default" goes back.' },
        language: { type: 'string', description: 'The language to speak, as a code or English name; "auto" follows the conversation.' },
        accent: { type: 'string', description: 'An accent or country, e.g. "British".' },
        style: { type: 'string', description: 'Tone, timbre, mood or pace in a few words, e.g. "calm, low".' },
        reset: { type: 'boolean', description: 'Go back to the default voice; other fields given are applied after it.' },
      },
      required: [],
    },
  },
}

export async function runVoiceSettings(env: Env, owner: string | undefined, input: unknown): Promise<ToolOutcome> {
  if (!owner || !env.DB) return { error: 'The voice settings are not available here.' }
  const saved = await loadVoice(env.DB, owner)
  const speaks = speakWith(saved.settings, await audioConnections(env, owner))
  const support: VoiceSupport = speaks
    ? await speechVoices(speaks)
    : { engine: 'computer', name: 'this computer', model: '', voices: saved.computerVoices, listed: saved.computerVoices.length > 0, style: false, accent: false, language: true }
  const result = applyVoiceChange(saved.settings, input && typeof input === 'object' ? (input as Record<string, unknown>) : {}, support)
  if (result.error) return { error: result.error }
  if (result.changed) await saveVoice(env.DB, owner, { ...saved, settings: result.settings })
  return { output: result.output }
}
