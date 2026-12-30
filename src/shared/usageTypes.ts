// The usage report behind /usage: totals, plan limits, and what uses the most.

export type UsagePeriod = {
  /** Every token spent: replies, replaced replies, subagents, titles and summaries. */
  tokens: number
  input: number
  output: number
  cached: number
  /** Dollars at the models' published prices. Zero when no price is known. */
  cost: number
  replies: number
  /** Part of the tokens was spent on models without a known price. */
  unpriced: boolean
}

/** One thing the person can do about a contributor, as a single click. */
export type UsageAction =
  | { kind: 'autocompact'; tokens: number }
  | { kind: 'compact' }
  | { kind: 'clear' }
  | { kind: 'model'; model: string; name: string }
  | { kind: 'effort'; effort: string }
  | { kind: 'unpin'; categories: string[]; names: string[] }
  | { kind: 'open-chat'; id: string; title: string }

export type UsageContributor = {
  id: string
  label: string
  /** Its share of everything spent in the period, in percent. Shares overlap. */
  percent: number
  /** What the data says, in numbers. */
  detail: string
  /** What to do about it. */
  tip: string
  /** What following the tip would have saved, in percent of the period. */
  estimate?: { percent: number; how: string }
  action?: UsageAction
}

export type UsageInsights = {
  /** What the shares are measured in. */
  basis: 'cost' | 'tokens'
  contributors: UsageContributor[]
  /** True when the period held more than was read. */
  partial: boolean
}

export type UsageReport = {
  chat: UsagePeriod | null
  today: UsagePeriod
  week: UsagePeriod
  month: UsagePeriod
  /** The last 24 hours and the last 7 days. */
  insights: { day: UsageInsights; week: UsageInsights }
  /** When subagents, titles and summaries started to be counted. */
  countedSince: number
}

export type PlanLimit = { id: 'rolling' | 'weekly' | 'monthly'; label: string; percent: number; resetsAt: number | null }
export type PlanLimits = { plan: string; limits: PlanLimit[] } | null
