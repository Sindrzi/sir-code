// Tools that call a person's own image or audio API. The provider keys are used
// here, in the Worker (keyStore.ts says where they are kept); only the resulting
// file goes to the desktop service, which reads and writes the workspace.

import { chatPlace } from '../shared/chatPlace'
import type { MessageAttachment } from '../shared/types'
import type { Env } from './env'
import { CF_EYES, CF_PICTURE, CF_PICTURE_FROM, pictureRequest, type PictureAsk } from './cloudflareAi'
import { decide } from './decide'
import { KeyStoreError, readKey } from './keyStore'
import { openCodeKeys, withGo } from './opencodeApi'
import { openCodeAudio, OPENCODE_AUDIO } from './voiceModels'
import type { AllowOutside, ToolOutcome } from './tools'
import type { CheckpointRef } from './checkpoints'
import { callService } from './service'

export type Connection = {
  id: string
  name: string
  kind: string
  baseUrl: string
  /** Asked for with each call, so a list of connections opens no key manager. */
  key: () => Promise<string>
  models: string[]
  /** Sent with every request, for a provider that needs more than a key. */
  headers?: Record<string, string>
}

type ToolInput = Record<string, unknown>

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')


const MAX_IMAGE = 3_900_000
const MAX_AUDIO = 24_000_000

/** Base64 without Buffer, which a Worker does not always have. */
export const toBase64 = (bytes: Uint8Array) => {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

export const fromBase64 = (value: string) => {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
  return bytes
}

type ConnectionRow = { id: string; name: string; kind: string; base_url: string; api_key: string; key_ref: string; models: string }

const connections = async (env: Env, owner: string, column: 'kind' | 'provider', value: string): Promise<Connection[]> => {
  if (!env.DB) return []
  const { results } = await env.DB.prepare(`SELECT id, name, kind, base_url, api_key, key_ref, models FROM ai_connections WHERE owner_sub = ? AND ${column} = ? ORDER BY created_at ASC`)
    .bind(owner, value)
    .all<ConnectionRow>()
  return results.map((row) => {
    let models: string[] = []
    try {
      const parsed = JSON.parse(row.models || '[]') as unknown
      if (Array.isArray(parsed)) models = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    } catch {
      /* unreadable metadata is left out */
    }
    return { id: row.id, name: row.name, kind: row.kind, baseUrl: row.base_url.replace(/\/$/, ''), key: () => readKey(env, row.api_key, row.key_ref), models }
  })
}

/** The person's connections of one kind, oldest first. */
export const connectionsFor = (env: Env, owner: string, kind: 'image' | 'audio'): Promise<Connection[]> => connections(env, owner, 'kind', kind)

/** The person's connections to one provider, oldest first. */
const connectionsOf = (env: Env, owner: string, provider: string): Promise<Connection[]> => connections(env, owner, 'provider', provider)

const connectionFor = async (env: Env, owner: string, kind: 'image' | 'audio'): Promise<Connection | null> => (await connectionsFor(env, owner, kind))[0] ?? null

/** What can speak or listen through an API: the person's own connections, then OpenCode. */
export const audioConnections = async (env: Env, owner: string): Promise<Connection[]> => {
  const [own, keys] = await Promise.all([connectionsFor(env, owner, 'audio'), openCodeKeys(env, owner)])
  return [...own, ...openCodeAudio(keys)]
}

/** Why no answer came: the key manager's reason, or the API's. */
export const unreachable = ({ name }: Connection, error: unknown) => ({
  error: error instanceof KeyStoreError ? error.message : `Could not reach ${name}. Check the base URL in Settings → AI providers.`,
})

/** A readable reason from a provider's error body, without echoing the key. */
export async function providerError(response: Response): Promise<string> {
  let detail = ''
  try {
    const body = (await response.json()) as { error?: { message?: string } | string; message?: string; errors?: Array<{ message?: string }> }
    const raw = typeof body.error === 'string' ? body.error : (body.error?.message ?? body.message ?? body.errors?.[0]?.message ?? '')
    detail = raw.slice(0, 180)
  } catch {
    /* not JSON */
  }
  if (response.status === 402 && /opencode/i.test(detail)) {
    return 'The OpenCode balance is empty. Speech models are paid from the balance; a Go plan does not include them. Add credit at opencode.ai, or choose This device in Settings → Voice.'
  }
  if (response.status === 401 || response.status === 403) return 'The API key for this connection was refused. Check it in Settings → AI providers.'
  if (response.status === 404) return `The provider has no such model or endpoint${detail ? `: ${detail}` : '.'}`
  if (response.status === 429) return 'The provider is busy or the account is out of credits. Try again in a moment.'
  return detail || `The provider answered HTTP ${response.status}.`
}

/** Where a call works: the chat's folder, and the chat whose own folder is always open to it. */
type Place = { root?: string; chat?: string }
/** What gets no path goes to the chat's own folder, so chats never mix up what they made. */
const ownFolder = ({ chat }: Place) => chatPlace(chat) ?? '.sircode'

type LocalRead = { dataUrl?: string; name?: string; mediaType?: string; error?: string; path?: string; bytes?: number }

async function localBinary(env: Env, action: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    const response = await callService(env, action === 'attach' ? '/attach' : '/binary', {
      json: action === 'attach' ? payload : { action, ...payload },
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) return { error: 'The local file service refused that file.' }
    return ((await response.json()) as Record<string, unknown>) ?? {}
  } catch {
    return { error: 'The local file service is not running, so that file cannot be reached. Open the Sir Code desktop app.' }
  }
}

const slug = (value: string, fallback: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || fallback

/**
 * The chat-facing attachment for a file this Worker just saved. The desktop
 * service turns a workspace path into the tokenised preview and download
 * links the message renders.
 */
async function attachSaved(env: Env, place: Place, path: string, caption: string): Promise<MessageAttachment | undefined> {
  const body = await localBinary(env, 'attach', { path, ...place })
  if (typeof body.error === 'string' || typeof body.url !== 'string' || typeof body.downloadUrl !== 'string' || typeof body.name !== 'string') return undefined
  const kinds = ['image', 'video', 'audio', 'pdf', 'file']
  return {
    name: body.name,
    path: typeof body.path === 'string' ? body.path : path,
    kind: typeof body.kind === 'string' && kinds.includes(body.kind) ? (body.kind as MessageAttachment['kind']) : 'file',
    bytes: typeof body.bytes === 'number' ? body.bytes : 0,
    mediaType: typeof body.mediaType === 'string' ? body.mediaType : 'application/octet-stream',
    url: body.url,
    downloadUrl: body.downloadUrl,
    caption,
  }
}

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
}

/** Makes a requested name match the bytes' real type, so a JPEG is not a .png. */
function pathForType(path: string, mediaType: string): string {
  const extension = MIME_EXTENSIONS[mediaType.toLowerCase()]
  if (!extension) return path
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  if (dot > slash + 1) {
    const current = path.slice(dot + 1).toLowerCase()
    if (current === extension || (extension === 'jpg' && current === 'jpeg')) return path
    return `${path.slice(0, dot)}.${extension}`
  }
  return `${path}.${extension}`
}

/** Saves a data URL in the workspace, returning the path or a short reason. */
async function saveFile(env: Env, place: Place, path: string, dataUrl: string, checkpoint?: CheckpointRef, allowOutside: AllowOutside = false): Promise<{ path?: string; note?: string }> {
  const saved = await localBinary(env, 'write', { path, dataUrl, allowOutside, ...place, ...(checkpoint ? { checkpoint } : {}) })
  if (typeof saved.error === 'string') return { note: saved.error }
  return { path: typeof saved.path === 'string' ? saved.path : path }
}

/** Why a file cannot go to that place, asked before anything is made and paid for. */
async function noPlace(env: Env, place: Place, path: string, allowOutside: AllowOutside): Promise<ToolOutcome | null> {
  if (!path) return null
  const { refused } = await localBinary(env, 'place', { path, allowOutside, ...place })
  return typeof refused === 'string' ? { error: `Nothing was made. ${refused} Choose another path, or leave it out.` } : null
}

/**
 * The default image backend, for when nobody connected an image API. It is a
 * public text-to-image endpoint that needs no key, so the tool works out of
 * the box; a connected API takes precedence because it offers other models.
 */
async function defaultImage(env: Env, input: ToolInput, place: Place, checkpoint: CheckpointRef | undefined, allowOutside: AllowOutside): Promise<ToolOutcome> {
  const prompt = text(input.prompt, 4_000)
  if (!prompt) return { error: 'Describe the picture to make.' }
  const asked = ['1024x1024', '1536x1024', '1024x1536'].includes(String(input.size)) ? String(input.size) : '1024x1024'
  // The keyless endpoint caps the area at 768 × 768, keeping the shape.
  let [width, height] = asked === '1536x1024' ? ['768', '512'] : asked === '1024x1536' ? ['512', '768'] : ['768', '768']
  if (number(input.width, 64, 768)) width = String(Math.round(number(input.width, 64, 768)!))
  if (number(input.height, 64, 768)) height = String(Math.round(number(input.height, 64, 768)!))
  const model = 'flux'
  const url = new URL(`https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}`)
  url.searchParams.set('width', width)
  url.searchParams.set('height', height)
  url.searchParams.set('nologo', 'true')
  url.searchParams.set('seed', String(number(input.seed, 0, 2 ** 32 - 1) ?? -1))

  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
  } catch {
    return { error: 'The default image service could not be reached. Connect an image API in Settings → AI providers to use another one.' }
  }
  if (!response.ok) {
    return {
      error: `The default image service answered HTTP ${response.status}. Try again, or connect an image API in Settings → AI providers.`,
    }
  }
  const type = response.headers.get('content-type')?.split(';')[0] ?? ''
  if (!type.startsWith('image/')) return { error: 'The default image service returned no picture. Connect an image API in Settings → AI providers.' }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!bytes.length) return { error: 'The default image service returned an empty file.' }
  const dataUrl = `data:${type};base64,${toBase64(bytes)}`
  const extension = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg'
  const requested = text(input.path, 300) || `${ownFolder(place)}/images/${slug(prompt, 'image')}-${Date.now()}.${extension}`
  const saved = await saveFile(env, place, pathForType(requested, type), dataUrl, checkpoint, allowOutside)
  const attachment = saved.path ? await attachSaved(env, place, saved.path, prompt) : undefined
  const output = [
    `Generated a ${width}×${height} picture with ${model} (default image service, no API key).`,
    saved.path ? `Saved to ${saved.path}${attachment ? ' and attached it to the reply' : '; open it with open_path to show it'}.` : `It could not be saved: ${saved.note}`,
    'The free default caps the size at 768 px and adds a small pollinations.ai watermark; connect an image API in Settings → AI providers for clean images and other models.',
  ].join('\n')
  return {
    output,
    ...(dataUrl.length <= MAX_IMAGE ? { images: [{ name: saved.path?.split('/').pop() || `image.${extension}`, dataUrl }] } : {}),
    ...(attachment ? { attachments: [attachment] } : {}),
  }
}

type Picture = { dataUrl: string; note: string; name: string }

/** Saves a picture that an API made, attaches it and shows it to the model. */
async function finishImage(env: Env, input: ToolInput, place: Place, checkpoint: CheckpointRef | undefined, allowOutside: AllowOutside, { dataUrl, note, name }: Picture): Promise<ToolOutcome> {
  const prompt = text(input.prompt, 4_000)
  const requested = text(input.path, 300) || `${ownFolder(place)}/images/${slug(prompt, 'image')}-${Date.now()}.png`
  const saved = await saveFile(env, place, pathForType(requested, dataUrl.slice(5, dataUrl.indexOf(';'))), dataUrl, checkpoint, allowOutside)
  const attachment = saved.path ? await attachSaved(env, place, saved.path, prompt) : undefined
  const output = [
    note,
    saved.path ? `Saved to ${saved.path}${attachment ? ' and attached it to the reply' : '; open it with open_path to show it'}.` : `It could not be saved: ${saved.note}`,
  ].join('\n')
  return {
    output,
    ...(dataUrl.length <= MAX_IMAGE ? { images: [{ name: saved.path?.split('/').pop() || name, dataUrl }] } : {}),
    ...(attachment ? { attachments: [attachment] } : {}),
  }
}

/** The type that base64 picture bytes begin with. */
const typed = (base64: string) => `data:${base64.startsWith('/9j/') ? 'image/jpeg' : base64.startsWith('UklGR') ? 'image/webp' : 'image/png'};base64,${base64}`

const number = (value: unknown, least: number, most: number) => (value === undefined || value === null || value === '' || !Number.isFinite(Number(value)) ? undefined : Math.min(most, Math.max(least, Number(value))))

/** What a person may add for a model that has settings of its own: plain values only. */
const extraFields = (value: unknown): Record<string, string | number | boolean> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string | number | boolean] => ['string', 'number', 'boolean'].includes(typeof entry[1]) && !['prompt', 'model'].includes(entry[0])).slice(0, 20))
    : {}

/** A workspace picture, upright and made to fit what is asked. */
async function sentPicture(env: Env, place: Place, path: string, allowOutside: AllowOutside, limit: { side: number; bytes?: number; region?: Record<string, unknown> }): Promise<{ dataUrl: string } | { error: string }> {
  const body = (await localBinary(env, 'picture', { path, allowOutside, ...limit, ...place })) as LocalRead
  if (typeof body.dataUrl === 'string') return { dataUrl: body.dataUrl }
  return { error: body.error ?? `${path} could not be read.` }
}

const bytesOf = (dataUrl: string) => fromBase64(dataUrl.slice(dataUrl.indexOf(',') + 1))

/** The person's Cloudflare connection, which is one for everything it can do. */
async function cloudflareFor(env: Env, owner: string): Promise<Connection | null> {
  return (await connectionsOf(env, owner, 'cloudflare'))[0] ?? null
}

async function generateImage(env: Env, owner: string, input: ToolInput, place: Place, checkpoint: CheckpointRef | undefined, allowOutside: AllowOutside): Promise<ToolOutcome> {
  const prompt = text(input.prompt, 4_000)
  if (!prompt) return { error: 'Describe the picture to make.' }
  const refused = await noPlace(env, place, text(input.path, 300), allowOutside)
  if (refused) return refused
  const asked = text(input.model, 200)
  const references = (Array.isArray(input.reference_images) ? input.reference_images : []).map((path) => text(path, 300)).filter(Boolean).slice(0, 4)
  const own = await connectionFor(env, owner, 'image')
  const cloudflare = await cloudflareFor(env, owner)
  if (asked.startsWith('@cf/') && !cloudflare) return { error: 'That is a Cloudflare model. Connect Cloudflare Workers AI in Settings → AI providers.' }
  const connection = asked.startsWith('@cf/') || !own ? cloudflare : own
  if (!connection) {
    if (references.length) return { error: 'The free default service takes no reference pictures. Connect Cloudflare Workers AI or an image API in Settings → AI providers.' }
    return defaultImage(env, input, place, checkpoint, allowOutside)
  }

  const viaCloudflare = connection === cloudflare
  const model = asked || (viaCloudflare ? (references.length ? CF_PICTURE_FROM : CF_PICTURE) : connection.models[0] || 'gpt-image-1')
  const sent: Uint8Array<ArrayBuffer>[] = []
  for (const path of references) {
    // FLUX.2 wants each of them under 512 pixels a side.
    const read = await sentPicture(env, place, path, allowOutside, { side: viaCloudflare ? 511 : 2048 })
    if ('error' in read) return { error: read.error }
    sent.push(bytesOf(read.dataUrl))
  }
  const ask: PictureAsk = {
    model,
    prompt,
    steps: number(input.steps, 1, 100),
    guidance: number(input.guidance, 0, 30),
    seed: number(input.seed, 0, 2 ** 32 - 1),
    width: number(input.width, 64, 4096),
    height: number(input.height, 64, 4096),
    negative: text(input.negative_prompt, 2_000) || undefined,
    strength: number(input.strength, 0, 1),
    references: sent,
    extra: extraFields(input.extra),
  }

  const shape = ['1024x1024', '1536x1024', '1024x1536'].includes(String(input.size)) ? String(input.size) : ''
  let response: Response
  let size = ask.width && ask.height ? `${ask.width}x${ask.height}` : shape || '1024x1024'
  // DALL·E 3 uses its own landscape and portrait sizes.
  if (/dall-e-3/i.test(model)) size = size === '1536x1024' ? '1792x1024' : size === '1024x1536' ? '1024x1792' : size
  try {
    const authorization = `Bearer ${await connection.key()}`
    const signal = AbortSignal.timeout(180_000)
    if (viaCloudflare) {
      if (shape && !ask.width && !ask.height && !/flux-1-schnell/.test(model)) [ask.width, ask.height] = shape.split('x').map(Number)
      const { url, body, json } = pictureRequest(connection.baseUrl, ask, toBase64)
      response = await fetch(url, { method: 'POST', headers: { authorization, ...(json ? { 'content-type': 'application/json' } : {}) }, body, signal })
    } else {
      const fields = { steps: ask.steps, guidance: ask.guidance, seed: ask.seed, negative_prompt: ask.negative, strength: ask.strength, ...ask.extra }
      const settings = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
      if (sent.length) {
        const form = new FormData()
        for (const [name, value] of Object.entries({ model, prompt, n: 1, size, ...settings })) form.append(name, String(value))
        sent.forEach((bytes, index) => form.append(sent.length > 1 ? 'image[]' : 'image', new Blob([bytes], { type: 'image/png' }), `reference-${index}.png`))
        response = await fetch(`${connection.baseUrl}/images/edits`, { method: 'POST', headers: { authorization }, body: form, signal })
      } else {
        const headers = { authorization, 'content-type': 'application/json', accept: 'application/json' }
        response = await fetch(`${connection.baseUrl}/images/generations`, { method: 'POST', headers, body: JSON.stringify({ model, prompt, n: 1, size, ...settings }), signal })
      }
    }
  } catch (error) {
    return unreachable(connection, error)
  }
  if (!response.ok) return { error: await providerError(response) }

  let dataUrl = ''
  const type = response.headers.get('content-type')?.split(';')[0] ?? ''
  if (type.startsWith('image/')) {
    dataUrl = `data:${type};base64,${toBase64(new Uint8Array(await response.arrayBuffer()))}`
  } else {
    const body = (await response.json().catch(() => ({}))) as { data?: Array<{ b64_json?: string; url?: string }>; result?: { image?: string }; image?: string }
    const first = body.data?.[0]
    const base64 = first?.b64_json ?? body.result?.image ?? body.image
    if (base64) {
      dataUrl = typed(base64)
    } else if (first?.url) {
      try {
        const image = await fetch(first.url, { signal: AbortSignal.timeout(60_000) })
        if (!image.ok) throw new Error('fetch')
        const fetched = image.headers.get('content-type')?.split(';')[0] || 'image/png'
        dataUrl = `data:${fetched};base64,${toBase64(new Uint8Array(await image.arrayBuffer()))}`
      } catch {
        return { error: 'The image was generated, but it could not be downloaded from the provider.' }
      }
    }
  }
  if (!dataUrl) return { error: 'The image API returned no picture.' }
  const what = viaCloudflare ? (ask.width && ask.height ? `${ask.width}x${ask.height} ` : '') : `${size} `
  return finishImage(env, input, place, checkpoint, allowOutside, { dataUrl, name: 'image.png', note: `Generated a ${what}picture with ${model} (${connection.name}).` })
}

/** Bytes for an audio file, from the workspace or a URL. */
async function audioBytes(env: Env, input: ToolInput, place: Place, allowOutside: AllowOutside): Promise<{ bytes: Uint8Array; name: string; type: string } | { error: string }> {
  const path = text(input.path, 300)
  const url = text(input.url, 2_000)
  if (!path && !url) return { error: 'Give an audio file path or an http(s) URL.' }
  if (path) {
    const read = (await localBinary(env, 'read', { path, allowOutside, ...place })) as LocalRead
    if (read.error) return { error: read.error }
    if (typeof read.dataUrl !== 'string') return { error: 'That file could not be read.' }
    const comma = read.dataUrl.indexOf(',')
    const bytes = fromBase64(read.dataUrl.slice(comma + 1))
    if (bytes.length > MAX_AUDIO) return { error: 'That audio file is larger than 25 MB.' }
    return { bytes, name: read.name ?? path.split('/').pop() ?? 'audio.mp3', type: read.mediaType ?? 'audio/mpeg' }
  }
  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  } catch {
    return { error: 'That audio URL could not be downloaded.' }
  }
  if (!response.ok) return { error: `That audio URL answered HTTP ${response.status}.` }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!bytes.length) return { error: 'That audio URL returned an empty file.' }
  if (bytes.length > MAX_AUDIO) return { error: 'That audio file is larger than 25 MB.' }
  const type = response.headers.get('content-type')?.split(';')[0] || 'audio/mpeg'
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'audio.mp3')
  return { bytes, name: /\.(mp3|mp4|m4a|wav|webm|ogg|oga|flac)$/i.test(name) ? name : `${name}.mp3`, type }
}

async function transcribeAudio(env: Env, owner: string, input: ToolInput, place: Place, allowOutside: AllowOutside): Promise<ToolOutcome> {
  const [connection] = await audioConnections(env, owner)
  if (!connection) {
    return { error: 'No audio API is connected. Add one in Settings → AI providers and mark it "Used for: Audio".' }
  }
  const model = text(input.model, 200) || connection.models.find((entry) => /whisper|transcribe/i.test(entry)) || connection.models[0] || 'whisper-1'
  const audio = await audioBytes(env, input, place, allowOutside)
  if ('error' in audio) return { error: audio.error }

  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(audio.bytes)], { type: audio.type }), audio.name)
  form.append('model', model)
  const language = text(input.language, 10)
  if (language) form.append('language', language)

  let response: Response
  try {
    response = await fetch(`${connection.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { ...connection.headers, authorization: `Bearer ${await connection.key()}` },
      body: form,
      signal: AbortSignal.timeout(180_000),
    })
  } catch (error) {
    return unreachable(connection, error)
  }
  if (!response.ok) return { error: await providerError(response) }
  const body = (await response.json().catch(() => ({}))) as { text?: unknown }
  const transcript = typeof body.text === 'string' ? body.text.trim() : ''
  if (!transcript) return { error: 'The audio API returned no text.' }
  return { output: [`Transcript of ${audio.name} (${model}, ${connection.name}):`, '', transcript].join('\n') }
}

const KOKORO_NAMES: Record<string, string> = { alloy: 'af_alloy', echo: 'am_echo', fable: 'bm_fable', onyx: 'am_onyx', nova: 'af_nova' }

async function speak(env: Env, owner: string, input: ToolInput, place: Place, checkpoint: CheckpointRef | undefined, allowOutside: AllowOutside): Promise<ToolOutcome> {
  const [connection] = await audioConnections(env, owner)
  if (!connection) {
    return { error: 'No audio API is connected. Add one in Settings → AI providers and mark it "Used for: Audio".' }
  }
  const content = text(input.text, 4_000)
  if (!content) return { error: 'Give the text to read aloud.' }
  const refused = await noPlace(env, place, text(input.path, 300), allowOutside)
  if (refused) return refused
  const model = text(input.model, 200) || connection.models.find((entry) => /tts|speech|kokoro/i.test(entry)) || 'tts-1'
  const voice = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'].includes(String(input.voice)) ? String(input.voice) : 'alloy'
  // OpenCode's models name their voices themselves; Kokoro's version of the same name is close.
  const spoken = connection.id !== OPENCODE_AUDIO ? { voice } : /kokoro/i.test(model) ? { voice: KOKORO_NAMES[voice] ?? 'af_heart' } : {}
  const wav = /^gemini/i.test(model)

  let response: Response
  try {
    response = await fetch(`${connection.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: { ...connection.headers, authorization: `Bearer ${await connection.key()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: content, ...spoken, response_format: wav ? 'wav' : 'mp3' }),
      signal: AbortSignal.timeout(180_000),
    })
  } catch (error) {
    return unreachable(connection, error)
  }
  if (!response.ok) return { error: await providerError(response) }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!bytes.length) return { error: 'The audio API returned no sound.' }
  const requested = text(input.path, 300) || `${ownFolder(place)}/audio/${slug(content, 'speech')}-${Date.now()}.${wav ? 'wav' : 'mp3'}`
  const type = wav ? 'audio/wav' : 'audio/mpeg'
  const saved = await saveFile(env, place, pathForType(requested, type), `data:${type};base64,${toBase64(bytes)}`, checkpoint, allowOutside)
  if (!saved.path) return { error: `The audio was made but could not be saved: ${saved.note}` }
  const attachment = await attachSaved(env, place, saved.path, content.slice(0, 120))
  return {
    output: [
      `Spoke ${content.length} characters with ${model} (${spoken.voice ?? 'default voice'}, ${connection.name}).`,
      `Saved to ${saved.path}${attachment ? ' and attached it to the reply' : '; open_path shows it in the sidebar'}.`,
    ].join('\n'),
    ...(attachment ? { attachments: [attachment] } : {}),
  }
}

const MAX_OCR_TEXT = 60_000
/** OCR.space's own codes for the two letters people write. */
const OCR_LANGUAGES: Record<string, string> = { deu: 'ger', fra: 'fre', ces: 'cze', nld: 'dut', pl: 'pol', en: 'eng', de: 'ger', fr: 'fre', es: 'spa', it: 'ita', pt: 'por', ru: 'rus', uk: 'ukr', cs: 'cze', nl: 'dut', sv: 'swe', tr: 'tur', zh: 'chs', ja: 'jpn', ko: 'kor' }
const OCR_ENGINES = ['ocrspace', 'cloudflare', 'mistral'] as const

/** Reads the text of a picture or PDF with one of the person's APIs. */
async function ocrApi(env: Env, owner: string, input: ToolInput, place: Place, allowOutside: AllowOutside): Promise<ToolOutcome> {
  const path = text(input.path, 300)
  if (!path) return { error: 'Give the picture or PDF to read.' }
  const engine = OCR_ENGINES.find((each) => each === input.engine)
  if (!engine) return { error: `There is no OCR engine called ${text(input.engine, 40)}. Choose ${env.CLOUD ? '' : 'local, '}${OCR_ENGINES.join(', ')}.` }
  const connection = (await connectionsOf(env, owner, engine))[0]
  if (!connection) {
    const connected: string[] = []
    for (const each of OCR_ENGINES) if ((await connectionsOf(env, owner, each)).length) connected.push(each)
    return {
      error: `${engine} is not connected. ${connected.length ? `Connected: ${connected.join(', ')}.` : 'In Settings → AI providers add OCR.space (free key at ocr.space/ocrapi/freekey), Cloudflare Workers AI (free daily allowance) or Mistral (paid).'}${env.CLOUD ? ' Without one, a model that sees pictures can read the file itself: name it in "look" of run_python.' : ' engine local reads pictures on this computer without any.'}`,
    }
  }
  const region = Object.fromEntries(['x', 'y', 'width', 'height', 'normalized'].flatMap((key) => (input[key] === undefined ? [] : [[key, input[key]]])))

  const pdf = /\.pdf$/i.test(path)
  let dataUrl: string
  if (pdf) {
    if (Object.keys(region).length) return { error: 'A region can only be read from a picture, not from a PDF.' }
    if (engine === 'cloudflare') return { error: 'The Cloudflare vision model reads pictures, not PDF files. Use OCR.space or Mistral for a PDF.' }
    const read = (await localBinary(env, 'read', { path, allowOutside, ...place })) as LocalRead
    if (typeof read.dataUrl !== 'string') return { error: read.error ?? `${path} could not be read.` }
    dataUrl = `data:application/pdf;base64,${read.dataUrl.slice(read.dataUrl.indexOf(',') + 1)}`
    if (engine === 'ocrspace' && bytesOf(dataUrl).length > 1_000_000) return { error: 'OCR.space’s free plan takes files up to 1 MB. Use engine mistral, or split the PDF.' }
  } else {
    const read = await sentPicture(env, place, path, allowOutside, { region, ...(engine === 'ocrspace' ? { side: 2600, bytes: 1_000_000 } : { side: 2000, bytes: 2_800_000 }) })
    if ('error' in read) return { error: read.error }
    dataUrl = read.dataUrl
  }

  // Tesseract takes several joined with +; OCR.space takes one.
  const language = text(input.lang, 20).toLowerCase().split('+')[0]
  const table = input.table === true
  const model = text(input.model, 200) || (engine === 'cloudflare' ? CF_EYES : engine === 'mistral' ? 'mistral-ocr-latest' : '')
  let response: Response
  try {
    const key = await connection.key()
    const signal = AbortSignal.timeout(180_000)
    if (engine === 'ocrspace') {
      const form = new FormData()
      form.append('base64Image', dataUrl)
      // Engine 3 is the more accurate and the more limited one.
      form.append('OCREngine', model === '3' ? '3' : '2')
      form.append('scale', 'true')
      form.append('detectOrientation', 'true')
      if (table) form.append('isTable', 'true')
      if (language) form.append('language', OCR_LANGUAGES[language] ?? language)
      response = await fetch(`${connection.baseUrl}/parse/image`, { method: 'POST', headers: { apikey: key }, body: form, signal })
    } else {
      const ask = `Transcribe all the text in this picture exactly, in its own language and reading order${table ? ', with tables as Markdown tables' : ''}. Answer with the text only.`
      const [url, body] =
        engine === 'mistral'
          ? [`${connection.baseUrl}/ocr`, { model, document: pdf ? { type: 'document_url', document_url: dataUrl } : { type: 'image_url', image_url: dataUrl } }]
          : [`${connection.baseUrl}/chat/completions`, { model, max_tokens: 4096, messages: [{ role: 'user', content: [{ type: 'text', text: ask }, { type: 'image_url', image_url: { url: dataUrl } }] }] }]
      response = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal })
    }
  } catch (error) {
    return unreachable(connection, error)
  }
  if (!response.ok) return { error: await providerError(response) }

  const body = (await response.json().catch(() => ({}))) as {
    ParsedResults?: Array<{ ParsedText?: string }>
    IsErroredOnProcessing?: boolean
    ErrorMessage?: string | string[]
    pages?: Array<{ markdown?: string }>
    choices?: Array<{ message?: { content?: string } }>
  }
  const failed = body.IsErroredOnProcessing ? [body.ErrorMessage].flat().filter(Boolean).join(' ').slice(0, 300) : ''
  const parts = engine === 'ocrspace' ? body.ParsedResults?.map((page) => page.ParsedText) : engine === 'mistral' ? body.pages?.map((page) => page.markdown) : [body.choices?.[0]?.message?.content]
  const found = (parts ?? []).map((part) => (typeof part === 'string' ? part.trim() : '')).filter(Boolean).join('\n\n')
  // OCR.space may say that a later page failed and still give the first ones.
  if (!found) return { error: failed || 'No text was found.' }
  const cut = found.length > MAX_OCR_TEXT
  return {
    output: [`Text of ${path} (${connection.name}):`, '', cut ? found.slice(0, MAX_OCR_TEXT) : found, ...(cut ? ['', `[Cut after ${MAX_OCR_TEXT} characters.]`] : []), ...(failed ? ['', `Not all of it was read: ${failed}`] : [])].join('\n'),
  }
}

/** Typed questions to a decision model, with files and pictures from the workspace. */
async function runDecision(env: Env, owner: string, input: ToolInput, place: Place, allowOutside: AllowOutside): Promise<ToolOutcome> {
  // A path outside the folder stops the call: the reply asks the person, then runs it again.
  let outside = ''
  let keys = false
  const read = async (action: string, path: string) => {
    const body = await localBinary(env, action, { path, allowOutside, ...place })
    if (typeof body.outside === 'string') {
      outside ||= body.outside
      keys ||= body.keys === true
    }
    return body
  }
  const outcome = await decide(input, {
    access: withGo(await openCodeKeys(env, owner)),
    readText: async (path) => {
      const { dataUrl, error } = (await read('read', path)) as LocalRead
      if (error || !dataUrl) return { error: error ?? `${path} could not be read.` }
      const text = new TextDecoder().decode(fromBase64(dataUrl.slice(dataUrl.indexOf(',') + 1)))
      return text.includes('\0') ? { error: `${path} is not a text file.` } : { text }
    },
    readImage: async (path) => {
      const body = await read('decision-image', path)
      if (typeof body.dataUrl !== 'string') return { error: typeof body.error === 'string' ? body.error : `${path} could not be read.` }
      return { dataUrl: body.dataUrl, scaleX: Number(body.scaleX) || 1, scaleY: Number(body.scaleY) || 1 }
    },
  })
  return outside ? { outside, ...(keys ? { outsideKeys: true as const } : {}) } : outcome
}

/** Runs one API-backed tool; null when the name belongs to another runner. */
export async function runApiTool(env: Env, owner: string, name: string, input: unknown, place: Place, allowOutside: AllowOutside = false, checkpoint?: CheckpointRef, inAuto: AllowOutside = false): Promise<ToolOutcome | null> {
  // These have no question of their own for a path outside: only a mode that works alone goes there.
  const auto = inAuto
  const value = input && typeof input === 'object' && !Array.isArray(input) ? (input as ToolInput) : {}
  if (name === 'generate_image') return generateImage(env, owner, value, place, checkpoint, auto)
  if (name === 'image_ocr') return ocrApi(env, owner, value, place, auto)
  if (name === 'decide') return runDecision(env, owner, value, place, allowOutside)
  if (name === 'transcribe_audio') return transcribeAudio(env, owner, value, place, auto)
  if (name === 'speak') return speak(env, owner, value, place, checkpoint, auto)
  return null
}
