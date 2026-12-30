// What uses the most of the person's limits, and what to do about it. Pure:
// rows in, a ranked list out; usageReport.ts reads the rows.
//
// Each contributor has a share of everything spent in the period. One reply can
// be a long context, in a long chat, at high effort, all at once, so the shares
// overlap and are never added up.
//
// The measure is dollars at the models' published prices when nearly all of the
// period has a price. Otherwise it is tokens, with a cached token counted as a
// tenth of a new one, which is about what providers charge for it.

import { compactLabel, DEFAULT_MODEL, effortLabel } from '../shared/config'
import type { UsageAction, UsageContributor, UsageInsights } from '../shared/usageTypes'

/** What a cached token counts for next to a new one, when prices are not known. */
export const CACHED_WEIGHT = 0.1
/** The title of a discarded reply that did not fail: the person stopped it. */
export const STOPPED = 'stopped'
/** Prices are the measure when they cover at least this much of the tokens. */
const PRICED_SHARE = 0.95
/** A smaller share than this is not worth a row. */
const MIN_PERCENT = 5
const MAX_ROWS = 5
/** A subagent gets its own row from this share. */
const HELPER_PERCENT = 10
const LONG_CONTEXT = 100_000
/** A chat is long from this reply on, when it also carries this much context. */
const LONG_CHAT_REPLIES = 30
const LONG_CHAT_CONTEXT = 30_000
/** Providers keep a prompt cached for at least five minutes. */
const BREAK_MS = 5 * 60_000
const COLD_MIN_TOKENS = 20_000
/** Pinned tools count as unused after this many replies without a call. */
const UNUSED_AFTER = 10
const HIGH_EFFORTS = ['high', 'xhigh', 'max']
/** A cheaper model is mentioned when it saves at least this part. */
const CHEAPER_BY = 0.3

export type Price = { input: number; cached: number; output: number }

type Spend = {
  chat: string
  at: number
  model: string
  effort: string
  prompt: number
  completion: number
  cached: number
  reasoning: number
  /** 0 when the model has no known price. */
  cost: number
}

/** One reply. A reply that called tools made several requests; its tokens are their sum. */
export type ReplySpend = Spend & {
  id: string
  chatTitle: string
  /** How long it took, 0 when not recorded. `at` is when it ended. */
  ms: number
  /** What started it: '' the person, 'task' or 'message' a wake-up, 'launch' another chat, 'schedule' the clock. */
  source: string
  /** Its message was regenerated or edited away since. */
  replaced: boolean
  /** Requests it made and the prompt sizes of the first and the largest; 0 when not recorded. */
  requests: number
  firstPrompt: number
  firstCached: number
  peakPrompt: number
  /** Its place in the chat since the start or the last /clear, from 1. */
  ordinal: number
  /** When the chat's previous reply ended. */
  previousAt: number | null
}

/** Tokens spent outside replies: one subagent run, a title, a summary, a reply that was thrown away. */
export type SideSpend = Spend & { id: string; kind: string; title: string }

/** The results one reply got from one tool. */
export type ToolSpend = { reply: string; name: string; calls: number; tokens: number; largest: number }

export type InsightInput = {
  replies: ReplySpend[]
  sides: SideSpend[]
  tools: ToolSpend[]
  /** Categories a chat has opened, and when (0: before the period). They stay open in it. */
  opened?: { chat: string; category: string; at: number }[]
  /** The tool catalog's categories, with what their definitions add to a request. */
  categories: { id: string; name: string; tokens: number; tools: string[] }[]
  /** Models that can be chosen, with their published prices. */
  models: { id: string; name: string; price: Price }[]
  compactTokens: number
  pinned: string[]
  currentChat: string | null
  partial: boolean
}

const short = (tokens: number): string =>
  tokens >= 999_500 ? `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : tokens >= 1_000 ? `${Math.round(tokens / 1_000)}k` : String(Math.round(tokens))
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
const replyCount = (n: number) => count(n, 'reply', 'replies')
const sum = <T>(items: T[], of: (item: T) => number) => items.reduce((total, item) => total + of(item), 0)

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const name = key(item)
    const group = groups.get(name)
    if (group) group.push(item)
    else groups.set(name, [item])
  }
  return groups
}

/** Subagents that do the same job: "Worker 1" and "Worker 2" are both "Worker". */
export const helperGroup = (title: string): string =>
  /^history research\b/i.test(title) ? 'History research' : title.replace(/[\s#\-–(]*\d+\)?$/, '').trim() || title.trim() || 'Untitled'

const RESULT_TIPS: [RegExp, string][] = [
  [/^read_(file|many)$/, 'Ask for the lines or the function you need instead of whole files.'],
  [/^(run_command|terminal_)/, 'Ask for only the end of long output, for example with tail or grep.'],
  [/^(web_|fetch_url|browser_)/, 'Name the part of the page you need instead of having all of it read.'],
]

export function usageInsights(input: InsightInput): UsageInsights {
  const { models, currentChat } = input
  const spent = (row: Spend) => row.prompt + row.completion > 0
  const replies = input.replies.filter(spent)
  const sides = input.sides.filter(spent)
  const rows: Spend[] = [...replies, ...sides]
  const tokens = sum(rows, (row) => row.prompt + row.completion)
  const priced = sum(rows, (row) => (row.cost > 0 ? row.prompt + row.completion : 0))
  const basis = tokens > 0 && priced >= tokens * PRICED_SHARE ? 'cost' : 'tokens'
  const priceOf = new Map(models.map((model) => [model.id, model.price]))
  const nameOf = (id: string) => models.find((model) => model.id === id)?.name ?? id.replace(/^p:[^/]+\//, '').replace(/^cg:/, '')

  /** A row's weight, split into new input, cached input and output. */
  const parts = (row: Spend) => {
    const cached = Math.min(row.cached, row.prompt)
    const price = basis === 'cost' ? priceOf.get(row.model) : undefined
    const known = price && price.input + price.output > 0 ? price : { input: 1, cached: CACHED_WEIGHT, output: 1 }
    const raw = { fresh: (row.prompt - cached) * known.input, cached: cached * known.cached, output: row.completion * known.output }
    const total = raw.fresh + raw.cached + raw.output
    // The saved cost is what was charged then; today's prices only split it.
    const scale = basis === 'cost' ? (total > 0 ? row.cost / total : 0) : 1
    return { fresh: raw.fresh * scale, cached: raw.cached * scale, output: raw.output * scale }
  }
  const weight = (row: Spend) => {
    const { fresh, cached, output } = parts(row)
    return fresh + cached + output
  }
  const whole = sum(rows, weight)
  if (!(whole > 0)) return { basis, contributors: [], partial: input.partial }

  const percent = (value: number) => Math.min(100, (value / whole) * 100)
  /** What `amount` of the prompt's tokens weighed, at the prompt's own mix of new and cached. */
  const ofInput = (row: Spend, amount: number) => {
    const { fresh, cached } = parts(row)
    return row.prompt > 0 ? (fresh + cached) * Math.min(1, amount / row.prompt) : 0
  }
  const found: UsageContributor[] = []
  const add = (item: Omit<UsageContributor, 'percent'>, value: number) => found.push({ ...item, percent: percent(value) })

  /** A model to use instead, with what the same tokens would have weighed less. */
  const cheaper = (model: string, group: Spend[]) => {
    const now = priceOf.get(model)
    if (basis !== 'cost' || !now) return null
    const dollars = (price: Price) => sum(group, (row) => (row.prompt - row.cached) * price.input + row.cached * price.cached + row.completion * price.output)
    const options = models
      .filter((other) => other.id !== model && other.price.input + other.price.output > 0)
      .map((other) => ({ model: other, saves: 1 - dollars(other.price) / dollars(now), used: rows.filter((row) => row.model === other.id).length }))
      .filter((option) => option.saves >= CHEAPER_BY)
      // One the person already uses, then the app's default, then the cheapest.
      .sort((a, b) => b.used - a.used || Number(b.model.id === DEFAULT_MODEL) - Number(a.model.id === DEFAULT_MODEL) || b.saves - a.saves)
    return options[0] ?? null
  }
  const samePrice = (name: string) => `The same tokens at ${name}’s published prices. Another model may use more or fewer.`

  // Subagents, by what they are called.
  const helpers = sides.filter((row) => row.kind === 'helper')
  const helperRow = (id: string, label: string, group: SideSpend[], names?: string) => {
    const value = sum(group, weight)
    const [model, onModel] = [...groupBy(group, (row) => row.model)].sort((a, b) => sum(b[1], weight) - sum(a[1], weight))[0]
    const other = cheaper(model, onModel)
    add(
      {
        id,
        label,
        detail: `${count(group.length, 'run')} at ${short(sum(group, (row) => row.prompt + row.completion) / group.length)} tokens each on average, ${onModel.length === group.length ? '' : 'mostly '}on ${nameOf(model)}.${names ? ` ${names}` : ''}`,
        tip: other
          ? `When you ask for subagents, say “run them on ${other.model.name}”, or at a lower effort. Keep small jobs in the chat itself.`
          : 'Each subagent reads the project from the start. Ask for fewer with narrower tasks, on a cheaper model or at a lower effort, and keep small jobs in the chat itself.',
        ...(other ? { estimate: { percent: percent(sum(onModel, weight) * other.saves), how: samePrice(other.model.name) } } : {}),
      },
      value,
    )
  }
  if (helpers.length) {
    const groups = [...groupBy(helpers, (row) => helperGroup(row.title).toLowerCase())].map(([key, group]) => ({ key, group, label: helperGroup(group[0].title), value: sum(group, weight) })).sort((a, b) => b.value - a.value)
    const own = groups.length === 1 ? groups : groups.filter((group) => percent(group.value) >= HELPER_PERCENT)
    for (const group of own) helperRow(`helper:${group.key}`, `Subagent “${group.label}”`, group.group)
    const rest = groups.filter((group) => !own.includes(group))
    if (rest.length) {
      helperRow('helpers', own.length ? 'Other subagents' : 'Subagents', rest.flatMap((group) => group.group), `The largest: ${rest.slice(0, 3).map((group) => `“${group.label}”`).join(', ')}.`)
    }
  }

  // Requests that carried a long context.
  const long = replies.filter((row) => row.peakPrompt > LONG_CONTEXT)
  if (long.length) {
    // /autocompact works between replies, so it could only have cut what a
    // reply started with: that much less in each of its requests.
    const excess = (row: ReplySpend) => Math.max(0, row.firstPrompt - LONG_CONTEXT) * Math.max(1, row.requests)
    const cut = sum(long, excess)
    const helps = input.compactTokens > LONG_CONTEXT
    const label = compactLabel(LONG_CONTEXT)
    add(
      {
        id: 'long-context',
        label: `Contexts above ${label} tokens`,
        detail: `${replyCount(long.length)} carried more than ${label} tokens of context, the largest ${short(Math.max(...long.map((row) => row.peakPrompt)))}.`,
        tip: helps
          ? cut > 0
            ? `/autocompact ${label} would have cut about ${short(cut)} input tokens. It applies to every chat; older messages are summarized sooner.`
            : `/autocompact ${label} keeps chats from starting a reply this large. These grew while a reply was working, so splitting the task helps too.`
          : 'Chats already compact below this size, so these grew inside a single reply. Split large tasks into steps, or ask for less to be read at once.',
        ...(helps ? { action: { kind: 'autocompact', tokens: LONG_CONTEXT } as UsageAction } : {}),
        ...(helps && cut > 0
          ? { estimate: { percent: percent(sum(long, (row) => ofInput(row, excess(row)))), how: `Input above ${label} at the start of each reply, times its requests, at the price it had. Writing the summaries is not included.` } }
          : {}),
      },
      sum(long, weight),
    )
  }

  // Chats that went on and on, still carrying their history.
  const late = replies.filter((row) => row.ordinal > LONG_CHAT_REPLIES && row.firstPrompt >= LONG_CHAT_CONTEXT)
  if (late.length) {
    const [chat, group] = [...groupBy(late, (row) => row.chat)].sort((a, b) => sum(b[1], weight) - sum(a[1], weight))[0]
    const title = group[0].chatTitle
    const chats = new Set(late.map((row) => row.chat)).size
    add(
      {
        id: 'long-chat',
        label: 'Long chats without /clear',
        detail: `${replyCount(late.length)} came after the ${LONG_CHAT_REPLIES}th${chats > 1 ? ` in ${chats} chats` : ''}. “${title}” is at ${Math.max(...group.map((row) => row.ordinal))} replies and starts each with about ${short(sum(group, (row) => row.firstPrompt) / group.length)} tokens.`,
        tip: 'Use /clear when a task is done, or start a new chat for the next one. Nothing is deleted, the old messages are only left out.',
        action: chat === currentChat ? { kind: 'clear' } : { kind: 'open-chat', id: chat, title },
      },
      sum(late, weight),
    )
  }

  // The first message after a break, when the provider has dropped the cache.
  const caches = new Set(rows.filter((row) => row.cached > 0).map((row) => row.model))
  const cold = replies.filter(
    (row) =>
      row.previousAt !== null &&
      row.ordinal > 1 &&
      row.at - row.ms - row.previousAt > BREAK_MS &&
      row.firstPrompt >= COLD_MIN_TOKENS &&
      row.firstCached < row.firstPrompt * 0.2 &&
      caches.has(row.model),
  )
  if (cold.length) {
    const again = (row: ReplySpend) => row.firstPrompt - row.firstCached
    const here = cold.some((row) => row.chat === currentChat)
    add(
      {
        id: 'cold-cache',
        label: 'Coming back after a break',
        detail: `${replyCount(cold.length)} came more than 5 minutes after the last one, when the cached context was gone: ${short(sum(cold, again))} tokens were read again at the full price.`,
        tip: 'Run /compact before you step away, or /clear if the next task is a new one. Then there is little to read again.',
        ...(here ? { action: { kind: 'compact' } as UsageAction } : {}),
      },
      sum(cold, (row) => {
        const fresh = Math.max(1, row.prompt - row.cached)
        return parts(row).fresh * Math.min(1, again(row) / fresh)
      }),
    )
  }

  // What tools brought in, counted once each: later requests read it again.
  const byId = new Map(replies.map((row) => [row.id, row]))
  const results = [...groupBy(input.tools.filter((tool) => tool.tokens > 0 && byId.has(tool.reply)), (tool) => tool.name)]
    .map(([name, group]) => ({
      name,
      group,
      value: sum(group, (tool) => {
        const row = byId.get(tool.reply)!
        return parts(row).fresh * Math.min(1, tool.tokens / Math.max(1, row.prompt - row.cached))
      }),
    }))
    .sort((a, b) => b.value - a.value)[0]
  if (results) {
    add(
      {
        id: 'tool-results',
        label: `Results of ${results.name}`,
        detail: `${count(sum(results.group, (tool) => tool.calls), 'result')} with about ${short(sum(results.group, (tool) => tool.tokens))} tokens, the largest ${short(Math.max(...results.group.map((tool) => tool.largest)))}. Counted once each, though they stay in the context.`,
        tip: RESULT_TIPS.find(([pattern]) => pattern.test(results.name))?.[1] ?? 'Ask for narrower results: fewer items, or only the part you need.',
      },
      results.value,
    )
  }

  // Tools pinned for every chat that no reply called.
  if (replies.length >= UNUSED_AFTER) {
    const called = new Set(input.tools.map((tool) => tool.name))
    const unused = input.categories.filter((category) => input.pinned.includes(category.id) && category.tokens > 0 && !category.tools.some((name) => called.has(name)))
    if (unused.length) {
      const size = sum(unused, (category) => category.tokens)
      const value = sum(replies, (row) => ofInput(row, size * Math.max(1, row.requests)))
      const names = unused.map((category) => category.name)
      add(
        {
          id: 'unused-tools',
          label: 'Pinned tools that were not used',
          detail: `${names.join(', ')}: about ${short(size)} tokens in every request, and none of them was called in ${replyCount(replies.length)}.`,
          tip: 'Unpin them. The agent can still open them in a chat that needs them.',
          estimate: { percent: percent(value), how: 'The size of the definitions times the requests made, at the price the input had.' },
          action: { kind: 'unpin', categories: unused.map((category) => category.id), names },
        },
        value,
      )
    }
  }

  // Tools a chat opened and then never called.
  const calledIn = new Map([...groupBy(replies, (row) => row.chat)].map(([chat, group]) => [chat, new Set(input.tools.filter((tool) => group.some((row) => row.id === tool.reply)).map((tool) => tool.name))]))
  const idle = (input.opened ?? []).flatMap(({ chat, category, at }) => {
    const known = input.categories.find((item) => item.id === category)
    const after = replies.filter((row) => row.chat === chat && row.at > at)
    if (!known || !after.length || input.pinned.includes(category.split('/')[0]) || known.tools.some((name) => calledIn.get(chat)?.has(name))) return []
    return [{ chat, name: known.name, value: sum(after, (row) => ofInput(row, known.tokens * Math.max(1, row.requests))) }]
  })
  if (idle.length) {
    const names = [...new Set(idle.sort((a, b) => b.value - a.value).map((item) => item.name))]
    add(
      {
        id: 'opened-tools',
        label: 'Tools opened and not used',
        detail: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}, opened in ${count(new Set(idle.map((item) => item.chat)).size, 'chat')} and never called there.`,
        tip: 'Opened tools stay in a chat until it ends. Start a new chat when you move on to other work.',
      },
      sum(idle, (item) => item.value),
    )
  }

  // Thinking, where a high effort was chosen.
  const hard = rows.filter((row) => HIGH_EFFORTS.includes(row.effort) && row.reasoning > 0)
  if (hard.length) {
    const levels = HIGH_EFFORTS.filter((level) => hard.some((row) => row.effort === level)).map(effortLabel)
    add(
      {
        id: 'thinking',
        label: 'Thinking at high effort',
        detail: `${short(sum(hard, (row) => row.reasoning))} tokens of thinking in ${count(hard.length, 'reply or subagent run', 'replies and subagent runs')} at ${levels.join(' and ')} effort.`,
        tip: 'Keep high effort for hard problems. Medium is often enough for small edits and questions; change it with /effort.',
        action: { kind: 'effort', effort: 'medium' },
      },
      sum(hard, (row) => parts(row).output * Math.min(1, row.reasoning / Math.max(1, row.completion))),
    )
  }

  // The model most of it went to, when a cheaper one is at hand.
  const [model, onModel] = [...groupBy(replies as Spend[], (row) => row.model)].sort((a, b) => sum(b[1], weight) - sum(a[1], weight))[0] ?? []
  const other = model && onModel ? cheaper(model, onModel) : null
  if (model && onModel && other) {
    add(
      {
        id: 'model',
        label: nameOf(model),
        detail: `${replyCount(onModel.length)} ran on it. ${other.model.name} costs about ${Math.round(other.saves * 100)}% less for the same tokens.`,
        tip: `Use ${other.model.name} for simple tasks and keep ${nameOf(model)} for the hard ones.`,
        estimate: { percent: percent(sum(onModel, weight) * other.saves), how: samePrice(other.model.name) },
        action: { kind: 'model', model: other.model.id, name: other.model.name },
      },
      sum(onModel, weight),
    )
  }

  const apart = (id: string, label: string, group: Spend[], detail: string, tip: string) => group.length && add({ id, label, detail, tip }, sum(group, weight))
  const woken = replies.filter((row) => row.source === 'task' || row.source === 'message')
  apart(
    'wake',
    'Replies started by background work',
    woken,
    `${replyCount(woken.length)} began on their own when a task ended or another agent wrote, sending ${short(sum(woken, (row) => row.prompt))} tokens of context.`,
    'Every wake-up sends the whole chat again. Ask the agent to wait for its tasks together, and /clear before you start long background work.',
  )
  const forGoals = replies.filter((row) => row.source === 'goal')
  const judged = sides.filter((row) => row.kind === 'goal')
  if (forGoals.length + judged.length) {
    add(
      {
        id: 'goal',
        label: 'Goals',
        detail: `${replyCount(forGoals.length)} started by a goal, and ${count(judged.length, 'check')} whether it was met.`,
        tip: 'Give a goal a limit of its own, such as "or stop after 10 turns", or choose a cheaper model for the checks in Settings → General.',
      },
      sum(forGoals, weight) + sum(judged, weight),
    )
  }
  const launched = replies.filter((row) => row.source === 'launch')
  apart(
    'launch',
    'Chats started by the agent',
    launched,
    `${replyCount(launched.length)} in ${count(new Set(launched.map((row) => row.chat)).size, 'chat')} that another chat started.`,
    'Parallel chats each read the project on their own. Start fewer at once, or name a cheaper model for them.',
  )
  const scheduled = replies.filter((row) => row.source === 'schedule')
  apart(
    'schedule',
    'Scheduled tasks',
    scheduled,
    `${replyCount(scheduled.length)} started by the clock.`,
    'Run a task less often, turn off the ones you no longer read, or choose a cheaper model for them on the Scheduled page.',
  )
  const replaced = replies.filter((row) => row.replaced)
  apart(
    'replaced',
    'Regenerated and edited replies',
    replaced,
    `${replyCount(replaced.length)} no longer in ${replaced.length === 1 ? 'its chat was' : 'their chats were'} still paid for.`,
    'Steer a reply while it is being written instead of running it again from the start.',
  )
  const upkeep = sides.filter((row) => row.kind === 'title' || row.kind === 'summary')
  apart('upkeep', 'Chat titles and summaries', upkeep, `${count(upkeep.length, 'request')} to name chats and to compact them.`, 'Use /clear instead of /compact when you do not need the earlier messages.')
  const discarded = sides.filter((row) => row.kind === 'discarded' && row.title !== STOPPED)
  apart('discarded', 'Replies that failed', discarded, `${replyCount(discarded.length)} ended with an error before there was an answer to keep.`, 'If it keeps happening, try another model or check the connection in Settings.')

  return {
    basis,
    contributors: found
      .filter((item) => item.percent >= MIN_PERCENT)
      .sort((a, b) => b.percent - a.percent)
      .slice(0, MAX_ROWS),
    partial: input.partial,
  }
}
