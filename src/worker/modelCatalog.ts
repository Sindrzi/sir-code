// What is known about models: OpenCode's own list, which says everything, and
// the public models.dev catalog for the providers whose lists only name ids.
// Which thinking levels a model takes is read here and nowhere else.

import { EFFORT_LEVELS, isEffortLevel, type EffortLevel, type ProviderId } from '../shared/config'
import type { Env } from './env'
import { scoped } from './scope'

/** How much a model can be told to think. */
export type Thinking = {
  /**
   * How it is told not to think: by the effort `none`, by a switch of its own,
   * by Claude's `between_tools` where that is the switch, or not at all.
   */
  off: 'effort' | 'toggle' | 'between_tools' | null
  /** The levels, weakest first, without Off. */
  efforts: EffortLevel[]
  /** True where a Claude model thinks as much as it finds right when it is asked to. */
  adaptive?: true
  /** The level the provider names as the one it uses when none is sent. */
  default?: EffortLevel
  /** The most thinking tokens, for a model that takes a budget. */
  budgetMax?: number
}
export const NO_THINKING: Thinking = { off: null, efforts: [] }

/** Prices are dollars per million tokens, as the API publishes them. */
export type Price = {
  input: number
  cached: number
  output: number
  /** For text the provider puts in its cache, where that has a price of its own. */
  cacheWrite?: number
  /** What a whole request costs whose prompt has more tokens than this. */
  long?: { above: number; price: Price }
}
/** The same model at more tokens a second, for more. */
export type FastMode = {
  /** What a request says for it. */
  body: Record<string, unknown>
  headers?: Record<string, string>
  /** What its requests cost; not there when nobody says, or where a plan pays. */
  price?: Price
  /** The price is paid from an account's credits, whatever pays for the usual speed. */
  credits?: true
  /** How many times as much of a plan's allowance it uses. */
  planTimes?: number
  /** Up to how many times as many tokens a second, where the maker says. */
  upTo?: number
}
/** An hour-of-day rule that multiplies the price (busy windows cost more). */
export type MultiplierRule = { factor: number; when: unknown }

export type Capabilities = {
  name?: string
  streaming: boolean
  /** Undefined when nobody could be asked; a model without control has no levels. */
  thinking?: Thinking
  images: boolean
  /** False only when the provider says the model cannot call tools. */
  tools?: boolean
  cost: Price
  /** True when the provider names a price, also when that is nothing. */
  priced?: boolean
  /** The context window, in tokens. */
  context: number
  /** The longest reply, in tokens. */
  output?: number
  /** When it came out, as YYYY-MM-DD. */
  released?: string
  multipliers: MultiplierRule[]
  fast?: FastMode
  /** It can work on one task for up to a day (persistent.ts). */
  persistent?: true
  /** Where the model speaks Anthropic's Messages API, when it does not speak chat completions itself. */
  messagesUrl?: string
}

type Fields = Record<string, unknown>
const record = (value: unknown): Fields => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)

/** A model's name. Others write it, and the agent reads it, so it stays short and on one line. */
const nameOf = (value: unknown) => {
  const name = text(value).replace(/\s+/g, ' ').trim().slice(0, 80)
  return name ? { name } : {}
}

/** Every stop the slider has, weakest first: Off as `none`, then the levels. */
export const levelsOf = (thinking: Thinking | undefined): EffortLevel[] => (thinking ? [...(thinking.off ? (['none'] as const) : []), ...thinking.efforts] : [])

/** Whether a level can be sent. A model nobody could be asked about gets the benefit of the doubt. */
export const takesLevel = (thinking: Thinking | undefined, level: EffortLevel) => !thinking || levelsOf(thinking).includes(level)

function thinkingFrom(levels: unknown, toggle: boolean, preferred?: unknown, budget?: unknown): Thinking {
  const named = list(levels).filter(isEffortLevel)
  const max = record(budget).max
  return {
    // `none` is a level like the others, so it is sent like one where both exist.
    off: named.includes('none') ? 'effort' : toggle ? 'toggle' : null,
    efforts: EFFORT_LEVELS.filter((level) => level !== 'none' && named.includes(level)),
    ...(isEffortLevel(preferred) ? { default: preferred } : {}),
    ...(typeof max === 'number' ? { budgetMax: max } : {}),
  }
}

/** Ids that are not for conversation, in lists that do not say what a model is for. */
const NOT_CHAT = /embed|(?:^|[/:_-])(?:bge|tts|stt|whisper|dall-e|sora|veo|imagen|flux|orpheus|rerank\w*)(?:$|[/:._-])|gpt-image|chatgpt-image|-image(?:$|-)|image-gen|imagine-|moderation|audio|realtime|transcri|speech|prompt-guard|davinci|babbage|stable-diffusion/i
export const looksLikeChat = (id: string) => !NOT_CHAT.test(id)

/** What lists call the models that do not hold a conversation. */
const OTHER_TYPE = /^(?:decision|embeddings?|images?|videos?|audio|speech|tts|stt|realtime|transcri\w*|moderation|rerank\w*)$/i

/**
 * Most lists say what a model is for only by its name. A type is a list's own
 * word (Mistral's calls every model "base"), so one nobody knows decides nothing.
 */
function holdsConversation(id: string, entry: Fields, capabilities: Fields): boolean {
  if (entry.type === 'chat') return true
  if (OTHER_TYPE.test(text(entry.type))) return false
  const { output_modalities: output } = record(entry.architecture)
  return looksLikeChat(id) && capabilities.completion_chat !== false && (!Array.isArray(output) || output.includes('text'))
}

/** The models for conversation in a list as OpenCode serves it, by id and in its order. */
export function readModelList(body: unknown): Map<string, Capabilities> {
  const models = new Map<string, Capabilities>()
  for (const entry of list(record(body).data).map(record)) {
    const id = text(entry.id)
    const capabilities = record(entry.capabilities)
    if (!id || !holdsConversation(id, entry, capabilities)) continue
    const reasoning = record(capabilities.reasoning)
    const limit = record(entry.limit)
    const prices = record(record(entry.cost).text)
    const input = record(prices.input)
    const api = record(entry.api)
    const messagesUrl = 'chat-completions' in api ? '' : text(record(api.messages).base_url)
    models.set(id, {
      ...nameOf(entry.name),
      // Streaming is the norm; only an explicit `false` turns it off.
      streaming: capabilities.streaming !== false,
      thinking: thinkingFrom(reasoning.effort, reasoning.toggle === true, record(reasoning.default).value, reasoning.budget),
      images: list(record(entry.modalities).input).some((kind) => typeof kind === 'string' && kind.startsWith('image')),
      ...(record(capabilities.tools).supported === false ? { tools: false } : {}),
      cost: { input: amount(input.price), cached: amount(record(input.cache).read), output: amount(record(prices.output).price) },
      priced: typeof input.price === 'number',
      context: amount(limit.context),
      ...(amount(limit.output) ? { output: amount(limit.output) } : {}),
      ...(text(entry.release_date) ? { released: text(entry.release_date) } : {}),
      multipliers: list(record(entry.cost).multipliers)
        .map(record)
        .filter((rule) => typeof rule.factor === 'number')
        .map((rule) => ({ factor: rule.factor as number, when: rule.when })),
      ...(messagesUrl ? { messagesUrl: messagesUrl.replace(/\/+$/, '') } : {}),
    })
  }
  return models
}

const priceIn = (cost: Fields): Price => ({ input: amount(cost.input), cached: amount(cost.cache_read), output: amount(cost.output), ...(typeof cost.cache_write === 'number' ? { cacheWrite: amount(cost.cache_write) } : {}) })
const scaled = ({ input, cached, output, cacheWrite }: Price, by: number): Price => ({ input: input * by, cached: cached * by, output: output * by, ...(cacheWrite === undefined ? {} : { cacheWrite: cacheWrite * by }) })

/** A model's price, with the higher one of long prompts. */
function costIn(cost: Fields): Price {
  const long = list(cost.tiers).map(record).find((tier) => record(tier.tier).type === 'context' && amount(record(tier.tier).size))
  return { ...priceIn(cost), ...(long ? { long: { above: amount(record(long.tier).size), price: priceIn(long) } } : {}) }
}

/** Fast as the catalog describes it: its price, and the words of a request. */
function fastIn(entry: Fields, usual: Price): { fast?: FastMode } {
  const mode = record(record(record(entry.experimental).modes).fast)
  const { body, headers } = record(mode.provider)
  const price = priceIn(record(mode.cost))
  // Others write this file, so nothing but these words goes into a request.
  if (record(body).service_tier !== 'priority' || headers || !price.output || !usual.output) return {}
  const { long } = usual
  return { fast: { body: { service_tier: 'priority' }, price: { ...price, ...(long ? { long: { above: long.above, price: scaled(long.price, price.output / usual.output) } } : {}) } } }
}

/** What models.dev calls the providers the app can connect. OpenCode's own list says more. */
const CATALOG_IDS: Partial<Record<ProviderId, string>> = {
  openai: 'openai',
  openrouter: 'openrouter',
  groq: 'groq',
  deepseek: 'deepseek',
  mistral: 'mistral',
  xai: 'xai',
  together: 'togetherai',
  cloudflare: 'cloudflare-workers-ai',
}

/** A model from the catalog; `chat` is false for pictures, sound and embeddings. */
export type CatalogEntry = Capabilities & { chat: boolean }
export type Catalog = Map<string, Map<string, CatalogEntry>>

/** The providers the app knows, out of models.dev's whole file. */
export function readCatalog(body: unknown): Catalog {
  const catalog: Catalog = new Map()
  for (const key of Object.values(CATALOG_IDS)) {
    const models = new Map<string, CatalogEntry>()
    for (const [id, value] of Object.entries(record(record(record(body)[key]).models))) {
      const entry = record(value)
      const options = list(entry.reasoning_options).map(record)
      const cost = record(entry.cost)
      const limit = record(entry.limit)
      const { input, output } = record(entry.modalities)
      const budget = options.find((option) => option.type === 'budget_tokens')
      models.set(id, {
        ...nameOf(entry.name),
        chat: (output === undefined || list(output).includes('text')) && looksLikeChat(id) && !text(entry.family).includes('embed'),
        streaming: true,
        thinking: thinkingFrom(options.find((option) => option.type === 'effort')?.values, options.some((option) => option.type === 'toggle'), undefined, budget),
        images: list(input).includes('image'),
        ...(entry.tool_call === false ? { tools: false } : {}),
        cost: costIn(cost),
        ...fastIn(entry, costIn(cost)),
        priced: typeof cost.input === 'number',
        context: amount(limit.context),
        ...(amount(limit.output) ? { output: amount(limit.output) } : {}),
        ...(text(entry.release_date) ? { released: text(entry.release_date) } : {}),
        multipliers: [],
      })
    }
    if (models.size) catalog.set(key, models)
  }
  return catalog
}

const CATALOG_URL = 'https://models.dev/api.json'
const CATALOG_TTL = 24 * 60 * 60_000
/** How soon a list that could not be read is asked for again. */
export const RETRY_AFTER = 60_000
/** A reply does not wait longer than this for the catalog; the file is large and only refines it. */
const PATIENCE = 4_000

const kept = new Map<string, { until: number; catalog: Catalog | null }>()
/** Per account: a request can die with the account's object, and nobody else may wait for it. */
const inflight = scoped(() => new Map<string, Promise<Catalog | null>>())

/** The catalog, read once a day. The last good one stays when it cannot be read again; null when there is none. */
function loadCatalog(env: Pick<Env, 'MODELS_CATALOG_URL'>): Promise<Catalog | null> {
  const url = env.MODELS_CATALOG_URL || CATALOG_URL
  const known = kept.get(url)
  if (known && Date.now() < known.until) return Promise.resolve(known.catalog)
  let work = inflight.get(url)
  if (!work) {
    work = (async () => {
      let catalog: Catalog | null = null
      try {
        const response = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'sir-code/1.0' }, signal: AbortSignal.timeout(30_000) })
        if (response.ok) catalog = readCatalog(await response.json())
      } catch {
        /* the last one stays */
      } finally {
        inflight.delete(url)
      }
      const fresh = Boolean(catalog?.size)
      const best = fresh ? catalog : (known?.catalog ?? null)
      kept.set(url, { until: Date.now() + (fresh ? CATALOG_TTL : RETRY_AFTER), catalog: best })
      return best
    })()
    inflight.set(url, work)
  }
  if (known?.catalog) return Promise.resolve(known.catalog)
  return Promise.race([work, new Promise<null>((resolve) => setTimeout(() => resolve(null), PATIENCE))])
}

/** The entry for an id, also when the provider adds a date or a variant to it. */
function find(models: Map<string, CatalogEntry> | undefined, id: string): CatalogEntry | null {
  return models?.get(id) ?? models?.get(id.replace(/-\d{4}-\d{2}-\d{2}$/, '')) ?? models?.get(id.replace(/:[\w-]+$/, '')) ?? null
}

/**
 * Name, levels, context, prices and type of a provider's model, from models.dev.
 * Null when the catalog does not list it, undefined when it could not be read.
 */
export async function catalogOf(env: Pick<Env, 'MODELS_CATALOG_URL'>, provider: ProviderId, model: string): Promise<CatalogEntry | null | undefined> {
  const key = CATALOG_IDS[provider]
  if (!key) return null
  const catalog = await loadCatalog(env)
  return catalog ? find(catalog.get(key), model) : undefined
}
