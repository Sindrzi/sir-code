// The Claude models of an API key, from Anthropic's Models API: what each is
// called and what it can do. Prices are not in that list, so they stand here.

import { APIConnectionError, APIError, BaseAnthropic, type ClientOptions } from '@anthropic-ai/sdk'
import { Models, type ModelCapabilities, type ModelInfo } from '@anthropic-ai/sdk/resources/models'

import { AI_PROVIDERS } from '../shared/config'
import { NO_THINKING, type Capabilities, type FastMode, type Price, type Thinking } from './modelCatalog'
import { shownReason } from './providerReason'

export type ClaudeModel = { id: string; name: string; capabilities: Capabilities }

export const HOST = AI_PROVIDERS.find((provider) => provider.id === 'anthropic')!.baseUrl

/**
 * The official client with this key and no other: the SDK would also take a
 * key, an address, headers and more from the environment. The base client
 * leaves out what the app does not use, over a megabyte; each resource is added
 * by itself.
 */
export function claudeClient(apiKey: string, baseUrl: string, options: Pick<ClientOptions, 'timeout' | 'maxRetries' | 'fetch'> = {}): BaseAnthropic {
  const client = new BaseAnthropic({ timeout: 15_000, maxRetries: 1, ...options, apiKey, authToken: null, webhookKey: null, baseURL: baseUrl.replace(/\/+$/, '').replace(/\/v1$/, ''), logLevel: 'off', openTelemetry: false })
  // It takes ANTHROPIC_CUSTOM_HEADERS whatever it is given, and has no option against that.
  const inner = client as unknown as { _options: { defaultHeaders?: unknown } }
  delete inner._options.defaultHeaders
  return client
}

const price = (input: number, cacheWrite: number, cached: number, output: number): Price => ({ input, cacheWrite, cached, output })
const FABLE_5_2 = price(8, 10, 0.2, 40)
const FABLE_5_1 = price(10, 12.5, 0.25, 50)
const FABLE_5 = price(10, 12.5, 1, 50)
const OPUS_5_5 = price(4, 5, 0.2, 20)
const OPUS_5 = price(5, 6.25, 0.5, 25)
const SONNET_5_5 = price(2, 2.5, 0.1, 10)

/**
 * Dollars per million tokens, read on 26 December 2026 at
 * platform.claude.com/docs/en/about-claude/pricing. `cacheWrite` is the price
 * of a cache that is kept for five minutes. A model that is not here shows its
 * tokens without a price.
 */
const PRICES: Record<string, Price> = {
  'claude-fable-5-2': FABLE_5_2,
  'claude-mythos-5-2': FABLE_5_2,
  'claude-fable-5-1': FABLE_5_1,
  'claude-mythos-5-1': FABLE_5_1,
  'claude-fable-5': FABLE_5,
  'claude-mythos-5': FABLE_5,
  'claude-opus-5-6': OPUS_5_5,
  'claude-opus-5-5': OPUS_5_5,
  'claude-opus-5': OPUS_5,
  'claude-opus-4-8': OPUS_5,
  'claude-opus-4-7': OPUS_5,
  'claude-opus-4-6': OPUS_5,
  'claude-opus-4-5': OPUS_5,
  'claude-sonnet-5-6': SONNET_5_5,
  'claude-sonnet-5-5': SONNET_5_5,
  'claude-sonnet-5': price(2, 2.5, 0.2, 10),
  'claude-sonnet-4-6': price(3, 3.75, 0.3, 15),
  'claude-haiku-5-5': { ...price(0.1, 0.125, 0.01, 0.5), long: { above: 100_000, price: price(0.5, 0.625, 0.05, 2.5) } },
  'claude-haiku-4-5': price(1, 1.25, 0.1, 5),
}

/**
 * Fast, read on 1 January 2027 at platform.claude.com/docs/en/build-with-claude/fast-mode:
 * up to two and a half times as many tokens a second. Opus 5 has it as a
 * preview, for accounts that were let in. Opus 5.6 does not have it here.
 */
const fast = (price: Price, headers?: Record<string, string>): FastMode => ({ body: { speed: 'fast' }, ...(headers ? { headers } : {}), price, upTo: 2.5 })
const FAST: Record<string, FastMode> = {
  'claude-fable-5-2': fast(price(16, 20, 0.4, 80)),
  'claude-mythos-5-2': fast(price(16, 20, 0.4, 80)),
  'claude-opus-5-5': fast(price(8, 10, 0.4, 40)),
  'claude-opus-5': fast(price(10, 12.5, 1, 50), { 'anthropic-beta': 'fast-mode-2026-02-01' }),
}
const undated = (id: string) => id.replace(/-\d{8}$/, '')
const own = <T>(table: Record<string, T>, id: string): T | undefined => (Object.hasOwn(table, undated(id)) ? table[undated(id)] : undefined)
export const claudeFast = (id: string) => own(FAST, id)
export const claudePrice = (id: string) => own(PRICES, id)

/** What a model costs. Some ids end with a date. */
function costFor(id: string): Pick<Capabilities, 'cost' | 'priced' | 'fast'> {
  const known = claudePrice(id)
  const quick = claudeFast(id)
  return known ? { cost: known, priced: true, ...(quick ? { fast: quick } : {}) } : { cost: { input: 0, cached: 0, output: 0 }, priced: false }
}

/** What a list says of a model. Anthropic's names every ability; a gateway in its place may leave some out. */
type Said = { [key in keyof ModelCapabilities]?: Partial<ModelCapabilities[key]> | null }

/** Off is there only where the model can be switched off; the newest always think. */
function thinkingOf({ effort, thinking }: Said): Thinking {
  const efforts = (['low', 'medium', 'high', 'xhigh', 'max'] as const).filter((level) => effort?.[level]?.supported)
  const { adaptive, disabled, between_tools } = thinking?.types ?? {}
  // An older one thinks only when it is given a budget, so there is nothing to switch off.
  if (!efforts.length && !adaptive?.supported) return NO_THINKING
  return { off: !thinking?.supported ? null : disabled?.supported ? 'toggle' : between_tools?.supported ? 'between_tools' : null, efforts, ...(adaptive?.supported ? { adaptive: true } : {}) }
}

function describe(model: ModelInfo): ClaudeModel {
  const { id, max_input_tokens: context, max_tokens: output } = model
  const capabilities = model.capabilities as Said | null | undefined
  const name = model.display_name || id
  const released = model.created_at?.slice(0, 10)
  return {
    id,
    name,
    capabilities: {
      name,
      streaming: true,
      ...(capabilities?.effort || capabilities?.thinking ? { thinking: thinkingOf(capabilities) } : {}),
      images: capabilities?.image_input?.supported ?? true,
      ...costFor(id),
      context: context ?? 0,
      ...(output ? { output } : {}),
      // The first day of 1970 stands for a date nobody knows.
      ...(released && released > '1971' ? { released } : {}),
      multipliers: [],
    },
  }
}

const REFUSED = 'Anthropic refused this API key. Check it in the Claude Console, or make a new one there.'

/** Why the list could not be read, in plain words. Never includes the key. */
function problem(error: unknown, key: string): string {
  if (error instanceof APIConnectionError) return 'Could not reach Anthropic. Check the internet connection and try again.'
  if (!(error instanceof APIError)) return 'The answer from Anthropic could not be read.'
  if (error.status === 401) return REFUSED
  if (error.status === 402) return 'The Anthropic account of this key has no credit left. Add some in the Claude Console.'
  const reason = shownReason(error.apiMessage, { key })
  return `Anthropic answered HTTP ${error.status}${reason ? `: ${reason}` : '.'}`
}

/** Every model the key may use, newest first. Throws with a sentence for the person. */
export async function claudeModels(apiKey: string, baseUrl = HOST): Promise<ClaudeModel[]> {
  // No header can carry it, and the error about that would repeat it.
  if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new Error(REFUSED)
  const models: ClaudeModel[] = []
  try {
    for await (const model of new Models(claudeClient(apiKey, baseUrl)).list({ limit: 1000 })) models.push(describe(model))
  } catch (error) {
    throw new Error(problem(error, apiKey))
  }
  if (!models.length) throw new Error('Anthropic listed no models for this key.')
  return models
}

/** The abilities as the connection keeps them: reading them again needs the key. */
export const claudeDetails = (models: ClaudeModel[]) => JSON.stringify(Object.fromEntries(models.map(({ id, capabilities: { cost: _, priced: __, fast: ___, ...abilities } }) => [id, abilities])))

/** What is known about a model of a connection. The price is always today's from the table. */
export function claudeCapabilities(details: string, id: string): Capabilities {
  let kept: Record<string, Omit<Capabilities, 'cost' | 'fast'>> = {}
  try {
    kept = JSON.parse(details || '{}') as typeof kept
  } catch {
    /* unreadable abilities are left out */
  }
  return { ...(Object.hasOwn(kept, id) ? kept[id] : { streaming: true, images: true, context: 0, multipliers: [] }), ...costFor(id) }
}
