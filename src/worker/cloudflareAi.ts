// Cloudflare Workers AI. Replies go through its OpenAI-compatible address,
// .../ai/v1; pictures and the list of models are its own, one level up.

export const isCloudflare = (provider: string) => provider === 'cloudflare'

/** Without a picture to start from, and with one. */
export const CF_PICTURE = '@cf/black-forest-labs/flux-1-schnell'
export const CF_PICTURE_FROM = '@cf/black-forest-labs/flux-2-klein-4b'
export const CF_EYES = '@cf/meta/llama-4-scout-17b-16e-instruct'

const account = (baseUrl: string) => baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')
const PAGE = 100

/** The models that write, which are the ones a chat can use. */
export async function cloudflareModels(apiKey: string, baseUrl: string): Promise<string[]> {
  const ids: string[] = []
  for (let page = 1; page <= 10; page++) {
    const response = await fetch(`${account(baseUrl)}/models/search?task=Text%20Generation&per_page=${PAGE}&page=${page}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) {
      throw new Error(response.status === 401 || response.status === 403 ? 'Cloudflare refused the token. It needs the Workers AI permission for that account.' : `Cloudflare answered HTTP ${response.status}.`)
    }
    const { result } = ((await response.json().catch(() => ({}))) as { result?: Array<{ name?: unknown; task?: { name?: unknown } }> })
    const found = Array.isArray(result) ? result : []
    ids.push(...found.flatMap((model) => (typeof model.name === 'string' && (model.task?.name ?? 'Text Generation') === 'Text Generation' ? [model.name] : [])))
    if (found.length < PAGE) break
  }
  if (!ids.length) throw new Error('Cloudflare listed no chat models.')
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b))
}

export type PictureAsk = {
  model: string
  prompt: string
  steps?: number
  guidance?: number
  seed?: number
  width?: number
  height?: number
  negative?: string
  strength?: number
  /** Pictures to start from, already small enough to send. */
  references: Uint8Array<ArrayBuffer>[]
  extra: Record<string, string | number | boolean>
}

/**
 * The request for one picture. Only what was asked for is sent: some models
 * refuse a field they do not know. FLUX.2 takes a form and up to four pictures;
 * the others take JSON, and one picture.
 */
export function pictureRequest(baseUrl: string, ask: PictureAsk, base64: (bytes: Uint8Array) => string): { url: string; body: FormData | string; json: boolean } {
  const url = `${account(baseUrl)}/run/${ask.model}`
  const stepsName = /phoenix|stable-diffusion|dreamshaper/i.test(ask.model) ? 'num_steps' : 'steps'
  const fields = {
    prompt: ask.prompt,
    [stepsName]: ask.steps,
    guidance: ask.guidance,
    seed: ask.seed,
    width: ask.width,
    height: ask.height,
    negative_prompt: ask.negative,
    strength: ask.strength,
    ...ask.extra,
  }
  const given = Object.entries(fields).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined && entry[1] !== '')
  if (/flux-2/i.test(ask.model)) {
    const form = new FormData()
    for (const [name, value] of given) form.append(name, String(value))
    ask.references.slice(0, 4).forEach((bytes, index) => form.append(`input_image_${index}`, new Blob([bytes]), `reference-${index}`))
    return { url, body: form, json: false }
  }
  const first = ask.references[0]
  return { url, body: JSON.stringify({ ...Object.fromEntries(given), ...(first ? { image_b64: base64(first) } : {}) }), json: true }
}
