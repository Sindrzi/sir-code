// What the picker and the running reply say about Fast and persistent work.
import { MAX_COST_LIMIT, isCostLimit } from '../../shared/config'
import type { FastOffer, ModelInfo, PersistentState } from '../../shared/types'
import { costLabel } from './format'

const dollars = (value: number) => `$${Number(value.toFixed(value < 1 ? 3 : 2))}`
const rate = (value: number) => `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} tok/s`

/** How much more Fast costs, and what it brings, as far as somebody says or this person's replies show. */
export function fastWords({ times, price, from, upTo, measured }: FastOffer, usual?: ModelInfo['price']): { cost: string; gain: string; own: string } {
  const prices = price && `${dollars(price.input)} in and ${dollars(price.output)} out per million tokens`
  const cost =
    from === 'plan'
      ? `Uses ${times}× as much of your ChatGPT plan.`
      : from === 'credits'
        ? `Paid from your Claude usage credits, also while your plan has some left${prices ? `: ${prices}` : ''}.`
        : prices
          ? `${times ? `${times}× the price: ` : ''}${prices}${usual ? `, instead of ${dollars(usual.input)} and ${dollars(usual.output)}` : ''}.`
          : 'Costs more than the usual speed.'
  const { usual: slow, fast } = measured ?? {}
  return {
    cost,
    gain: upTo ? `Up to ${upTo}× as many tokens a second, says Anthropic.` : 'Answers sooner. OpenAI gives no number for how much.',
    own: fast && slow ? `In your replies: ${rate(fast)} with Fast, ${rate(slow)} without (${Math.round((fast / slow) * 10) / 10}×).` : slow ? `Your replies without Fast: ${rate(slow)}. Once you use it, both are compared here.` : fast ? `Your replies with Fast: ${rate(fast)}.` : '',
  }
}

/** "2× price", next to the switch. */
export const fastPrice = ({ times, from }: FastOffer): string => (from === 'credits' ? 'usage credits' : times ? `${times}× ${from === 'plan' ? 'plan use' : 'price'}` : 'costs more')

/** The limit that was typed: 0 for none, null when it is not an amount. */
export function costLimitFrom(text: string): number | null {
  const typed = text.trim().replace(/^\$\s*|\s*\$$/g, '').replace(',', '.')
  if (!typed) return 0
  const value = /^\d+(?:\.\d+)?$/.test(typed) ? Number(typed) : NaN
  return isCostLimit(value) ? value : null
}
export const COST_LIMIT_HELP = `Give an amount in dollars, up to ${MAX_COST_LIMIT.toLocaleString('en-US')}, or leave it empty.`

const span = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** The parts of the line under a persistent reply: how long it worked, what is left, and what it used. */
export function persistentParts({ since, deadline, tokens, cost, costLimit }: PersistentState, now: number): string[] {
  return [
    `${span(now - since)} so far`,
    ...(deadline ? [deadline > now ? `${span(deadline - now)} left` : 'time is over'] : []),
    `${tokens.toLocaleString('en-US')} tokens`,
    `${costLabel(cost)}${costLimit ? ` of ${dollars(costLimit)}` : ''}`,
  ]
}
