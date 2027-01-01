// The ways a model can work besides its thinking level, and who offers them:
// Fast, the same model at more tokens a second for more money, and persistent,
// one task for up to a day. What a request says for them is written here; a new
// one needs a line in `modesOf`, its words in a request, and a test.
//
// Read on 1 January 2027: developers.openai.com/api/docs/guides/fast-mode and
// /persistent-reasoning, platform.claude.com/docs/en/build-with-claude/fast-mode,
// openrouter.ai/docs (service tiers) and learn.chatgpt.com/docs/pricing.

import type { FastOffer } from '../shared/types'
import type { Described } from './ai'
import { HOST, claudeFast } from './claudeModels'
import { catalogOf, type Capabilities, type FastMode, type Price } from './modelCatalog'
import type { Env } from './env'

const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname : '')
export const isOpenAI = (url: string) => hostOf(url) === 'api.openai.com'

const TIER = { service_tier: 'priority' }

/** How much more of a ChatGPT plan's allowance Fast uses. What is not here has no Fast there. */
const PLAN_TIMES: Record<string, number> = {
  'gpt-6.3-astra': 2,
  'gpt-6.2-astra': 2,
  'gpt-6.2-sol': 2,
  'gpt-6.1-sol': 2.5,
  'gpt-6.1-terra': 2.5,
  'gpt-6-astra': 2.5,
  'gpt-6-sol': 2.5,
  'gpt-6-luna': 2.5,
}

/** OpenRouter passes Fast on to the two makers, at their prices. Their older models have none there. */
async function atOpenRouter(env: Env, model: string): Promise<FastMode | undefined> {
  const [, maker, name = ''] = /^(openai|anthropic)\/([^:]+)$/.exec(model) ?? []
  const own = maker === 'anthropic' ? claudeFast(name.replace(/(\d)\.(\d)/g, '$1-$2')) : maker === 'openai' && !/^gpt-4/.test(name) ? (await catalogOf(env, 'openai', name))?.fast : undefined
  return own && { body: TIER, ...(own.price ? { price: own.price } : {}), ...(own.upTo ? { upTo: own.upTo } : {}) }
}

/** Only the API itself has it, so a ChatGPT sign-in and OpenRouter do not. */
export const isPersistent = (model: string): boolean => PERSISTENT.test(model)
const PERSISTENT = /^gpt-6\.3-astra(?:-\d{4}-\d{2}-\d{2})?$/

/** What a model offers at the address it is asked at. A server of the person's own in place of the maker's may not know the words, so it is not asked. */
export async function modesOf(env: Env, target: Described, known: Capabilities | undefined): Promise<Pick<Capabilities, 'fast' | 'persistent'>> {
  if (target.kind === 'chatgpt') {
    const times = PLAN_TIMES[target.model]
    return times ? { fast: { body: TIER, planTimes: times } } : {}
  }
  if (target.kind === 'anthropic') return hostOf(target.baseUrl) === hostOf(HOST) && known?.fast ? { fast: known.fast } : {}
  if (target.kind === 'agent') return known?.fast ? { fast: known.fast } : {}
  if (target.kind !== 'compatible') return {}
  if (target.provider === 'openrouter') {
    const fast = await atOpenRouter(env, target.model)
    return fast ? { fast } : {}
  }
  if (target.provider !== 'openai' || !isOpenAI(target.baseUrl)) return {}
  return { ...(known?.fast ? { fast: known.fast } : {}), ...(PERSISTENT.test(target.model) ? { persistent: true } : {}) }
}

/** Fast in the person's own Claude Code. Every request of it is paid from usage credits, also while the plan has some left. `id`: the model behind the name in its list. */
export function claudeAgentFast(id: string | undefined): FastMode | undefined {
  if (!id) return undefined
  const known = claudeFast(id.replace(/\[.*\]$/, ''))
  return { body: {}, credits: true, upTo: 2.5, ...(known?.price ? { price: known.price } : {}) }
}

/** Whether a tier or a speed that an API names is the fast one. */
export const isFastTier = (named: string) => named === 'fast' || named === 'priority'

const shorter = (value: number) => Math.round(value * 100) / 100

/** What the picker says of it. */
export function fastOffer(fast: FastMode, cost: Price): FastOffer {
  const { price, planTimes, upTo, credits } = fast
  // The two prices rarely grow apart; the larger step is the honest one.
  const times = planTimes ?? (price && cost.output ? Math.max(cost.input ? price.input / cost.input : 0, price.output / cost.output) : undefined)
  return {
    ...(times ? { times: shorter(times) } : {}),
    ...(price ? { price: { input: price.input, output: price.output } } : {}),
    ...(planTimes ? { from: 'plan' as const } : credits ? { from: 'credits' as const } : {}),
    ...(upTo ? { upTo } : {}),
  }
}
