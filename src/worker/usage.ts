// Usage and cost accounting across chats.
//
// Every reply stores what the API reported for it in message_usage: prompt and
// completion tokens, cache reads and writes, thinking tokens, the tools it
// called, and what those tokens cost at the model's prices. This module turns
// those rows into one report, for this chat or for every chat in the account,
// and answers the agent's chat_usage tool.
//
// Two numbers are estimates, because the API does not report them separately:
// tool tokens (from the saved inputs and outputs, about four characters per
// token) and thinking tokens for replies recorded before the API's
// completion_tokens_details were stored. Both are marked in the report.

import { compactLabel, CONTEXT_TRACE_MESSAGES, DEFAULT_COMPACT_TOKENS } from '../shared/config'
import type { UsageAction, UsageInsights } from '../shared/usageTypes'
import type { ActivityStep, ConversationUsage, ToolCall } from '../shared/types'
import { messageForModel } from './context'
import { mapMessage, UNFINISHED_PART } from './db'
import type { Env } from './env'
import { planLimits } from './planLimits'
import { countedSince, usageReport } from './usageReport'
import type { ToolOutcome } from './tools'

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')
const field = (input: unknown, key: string) => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined)
const finite = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/** About four characters per token, for text the API did not count for us. */
export const estimateTokens = (text: string) => (text ? Math.ceil(text.length / 4) : 0)

const callText = (tool: ToolCall) =>
  [JSON.stringify(tool.input ?? ''), tool.output ?? '', tool.error ?? '', tool.title ?? ''].join('\n')

/** How many tools a reply called, and roughly how many tokens they carried. */
export function toolUsageOf(steps: ActivityStep[]): { calls: number; tokens: number } {
  const seen = new Map<string, ToolCall>()
  for (const step of steps) {
    if (step.kind === 'tool') seen.set(step.tool.id, step.tool)
  }
  let tokens = 0
  for (const tool of seen.values()) tokens += estimateTokens(callText(tool))
  return { calls: seen.size, tokens }
}

type UsageRow = {
  id: string
  title: string
  model: string
  updated_at: number
  archived: number
  replies: number
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  cache_write_tokens: number
  reasoning_tokens: number
  tool_calls: number
  tool_tokens: number
  cost: number
  helper_tokens: number
  side_tokens: number
}

const round = (value: number, places = 6) => {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

const totalsOf = (rows: UsageRow[]) => {
  const sum = (pick: (row: UsageRow) => number) => rows.reduce((total, row) => total + pick(row), 0)
  const replies = sum((row) => row.replies)
  const cost = sum((row) => row.cost)
  return {
    chats: rows.length,
    replies,
    toolCalls: sum((row) => row.tool_calls),
    toolTokens: sum((row) => row.tool_tokens),
    inputTokens: sum((row) => row.input_tokens),
    outputTokens: sum((row) => row.output_tokens),
    cachedTokens: sum((row) => row.cached_tokens),
    cacheWriteTokens: sum((row) => row.cache_write_tokens),
    thinkingTokens: sum((row) => row.reasoning_tokens),
    subagentTokens: sum((row) => row.helper_tokens),
    otherTokens: sum((row) => row.side_tokens - row.helper_tokens),
    totalTokens: sum((row) => row.input_tokens + row.output_tokens + row.side_tokens),
    cost: round(cost),
    costPerReply: replies ? round(cost / replies) : 0,
  }
}

/**
 * Runs the cross-chat usage tool. Returns null when the name is not
 * `chat_usage`, so the caller can pass the call on.
 */
export async function runUsageTool(
  db: D1Database,
  owner: string,
  name: string,
  input: unknown,
  caller?: { env: Env; conversationId: string },
): Promise<ToolOutcome | null> {
  if (name !== 'chat_usage') return null
  if (field(input, 'explain') === true) return caller ? explainUsage(db, owner, caller) : { error: 'The usage report is not available here.' }

  const id = clean(field(input, 'id') ?? field(input, 'conversationId'), 100)
  const from = finite(field(input, 'from'))
  const to = finite(field(input, 'to'))
  if (from !== undefined && to !== undefined && from > to) {
    return { error: 'The date range is backwards: "from" must be earlier than "to".' }
  }
  const requestedLimit = Number(field(input, 'limit') ?? 20)
  const limit = Number.isFinite(requestedLimit) ? Math.min(50, Math.max(1, Math.round(requestedLimit))) : 20
  const requestedSort = clean(field(input, 'sort'), 12)
  const sort = requestedSort === 'tokens' || requestedSort === 'recent' ? requestedSort : 'cost'

  if (id) {
    const known = await db.prepare(`SELECT 1 FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, id).first()
    if (!known) return { error: 'There is no chat with that id. list_chats shows the ids.' }
  }

  // What an imported chat brought was spent somewhere else, and what a copy
  // brought is counted where it was spent.
  const mainWhere = [`c.owner_sub = ?`, `m.role = 'assistant'`, `m.created_at >= MAX(c.created_at, c.imported_at)`]
  const mainBinds: unknown[] = [owner]
  if (id) {
    mainWhere.push('c.id = ?')
    mainBinds.push(id)
  }
  if (from !== undefined) {
    mainWhere.push('m.created_at >= ?')
    mainBinds.push(from)
  }
  if (to !== undefined) {
    mainWhere.push('m.created_at <= ?')
    mainBinds.push(to)
  }

  const rows = (
    await db
      .prepare(
        `SELECT c.id, c.title, c.model, c.updated_at, COALESCE(c.archived, 0) AS archived,
                COUNT(m.id) AS replies,
                COALESCE(SUM(u.prompt_tokens), 0) AS input_tokens,
                COALESCE(SUM(u.completion_tokens), 0) AS output_tokens,
                COALESCE(SUM(u.cached_tokens), 0) AS cached_tokens,
                COALESCE(SUM(u.cache_write_tokens), 0) AS cache_write_tokens,
                COALESCE(SUM(u.reasoning_tokens), 0) AS reasoning_tokens,
                COALESCE(SUM(u.tool_calls), 0) AS tool_calls,
                COALESCE(SUM(u.tool_tokens), 0) AS tool_tokens,
                COALESCE(SUM(u.cost), 0) AS cost
         FROM conversations c
         JOIN messages m ON m.owner_sub = c.owner_sub AND m.conversation_id = c.id
         LEFT JOIN message_usage u ON u.owner_sub = m.owner_sub AND u.message_id = m.id
         WHERE ${mainWhere.join(' AND ')}
         GROUP BY c.id`,
      )
      .bind(...mainBinds)
      .all<Record<string, unknown>>()
  ).results

  const byId = new Map<string, UsageRow>(
    rows.map((row) => [
      String(row.id),
      {
        id: String(row.id),
        title: String(row.title ?? ''),
        model: String(row.model ?? ''),
        updated_at: Number(row.updated_at ?? 0),
        archived: Number(row.archived ?? 0),
        replies: Number(row.replies ?? 0),
        input_tokens: Number(row.input_tokens ?? 0),
        output_tokens: Number(row.output_tokens ?? 0),
        cached_tokens: Number(row.cached_tokens ?? 0),
        cache_write_tokens: Number(row.cache_write_tokens ?? 0),
        reasoning_tokens: Number(row.reasoning_tokens ?? 0),
        tool_calls: Number(row.tool_calls ?? 0),
        tool_tokens: Number(row.tool_tokens ?? 0),
        cost: Number(row.cost ?? 0),
        helper_tokens: 0,
        side_tokens: 0,
      },
    ]),
  )

  // Replies recorded before tool accounting existed have tool_calls = 0 while
  // their tools are still in message_meta. Those rows are folded in here, so a
  // report over old chats is not blank. COALESCE also covers replies whose
  // usage row is missing.
  const metaWhere = [`m.owner_sub = ?`, `m.role = 'assistant'`, `COALESCE(u.tool_calls, 0) = 0`, `NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = m.conversation_id AND m.created_at < MAX(c.created_at, c.imported_at))`]
  const metaBinds: unknown[] = [owner]
  if (id) {
    metaWhere.push('m.conversation_id = ?')
    metaBinds.push(id)
  }
  if (from !== undefined) {
    metaWhere.push('m.created_at >= ?')
    metaBinds.push(from)
  }
  if (to !== undefined) {
    metaWhere.push('m.created_at <= ?')
    metaBinds.push(to)
  }
  let olderToolsUnread = false
  try {
    const olderTools = await db
      .prepare(
        `SELECT m.conversation_id AS id, SUM(json_array_length(meta.tools)) AS calls, SUM(LENGTH(meta.tools)) AS chars
         FROM messages m
         JOIN message_meta meta ON meta.message_id = m.id AND meta.owner_sub = m.owner_sub
         LEFT JOIN message_usage u ON u.message_id = m.id AND u.owner_sub = m.owner_sub
         WHERE ${metaWhere.join(' AND ')} AND meta.tools <> '[]' AND meta.tools <> ''
         GROUP BY m.conversation_id`,
      )
      .bind(...metaBinds)
      .all<{ id: string; calls: number | null; chars: number | null }>()
    for (const row of olderTools.results ?? []) {
      const chat = byId.get(row.id)
      if (!chat) continue
      chat.tool_calls += Math.max(0, Number(row.calls ?? 0))
      chat.tool_tokens += Math.ceil(Math.max(0, Number(row.chars ?? 0)) / 4)
    }
  } catch {
    // json_array_length is missing on an engine without JSON1; the rest of the
    // report is still useful.
    olderToolsUnread = true
  }

  // The same fallback for thinking: old rows have no reasoning_tokens, but the
  // reasoning text itself was saved.
  try {
    const olderThoughts = await db
      .prepare(
        `SELECT m.conversation_id AS id, SUM(LENGTH(meta.reasoning)) AS chars
         FROM messages m
         JOIN message_meta meta ON meta.message_id = m.id AND meta.owner_sub = m.owner_sub
         LEFT JOIN message_usage u ON u.message_id = m.id AND u.owner_sub = m.owner_sub
         WHERE ${metaWhere.join(' AND ')} AND COALESCE(u.reasoning_tokens, 0) = 0
           AND meta.reasoning <> '[]' AND meta.reasoning <> ''
         GROUP BY m.conversation_id`,
      )
      .bind(...metaBinds)
      .all<{ id: string; chars: number | null }>()
    for (const row of olderThoughts.results ?? []) {
      const chat = byId.get(row.id)
      if (chat) chat.reasoning_tokens += Math.ceil(Math.max(0, Number(row.chars ?? 0)) / 4)
    }
  } catch {
    /* the reported thinking count is enough */
  }

  // What subagents, titles and summaries spent, for the chats in the report.
  const sideWhere = ['owner_sub = ?', 'NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = side_usage.conversation_id AND side_usage.created_at < c.imported_at)', ...(id ? ['conversation_id = ?'] : []), ...(from !== undefined ? ['created_at >= ?'] : []), ...(to !== undefined ? ['created_at <= ?'] : [])]
  const sideRows = await db
    .prepare(
      `SELECT conversation_id AS id, SUM(CASE WHEN kind = 'helper' THEN prompt_tokens + completion_tokens ELSE 0 END) AS helper, SUM(prompt_tokens + completion_tokens) AS tokens, SUM(cost) AS cost
       FROM side_usage WHERE ${sideWhere.join(' AND ')} GROUP BY conversation_id`,
    )
    .bind(owner, ...(id ? [id] : []), ...(from !== undefined ? [from] : []), ...(to !== undefined ? [to] : []))
    .all<{ id: string; helper: number; tokens: number; cost: number }>()
  for (const row of sideRows.results) {
    const chat = byId.get(row.id)
    if (!chat) continue
    chat.helper_tokens = Number(row.helper)
    chat.side_tokens = Number(row.tokens)
    chat.cost += Number(row.cost)
  }

  const all = [...byId.values()]
  const sorted = all.sort((a, b) =>
    sort === 'recent'
      ? b.updated_at - a.updated_at
      : sort === 'tokens'
        ? b.input_tokens + b.output_tokens + b.side_tokens - (a.input_tokens + a.output_tokens + a.side_tokens)
        : b.cost - a.cost,
  )

  const chatRow = (row: UsageRow) => ({
    id: row.id,
    title: row.title,
    model: row.model,
    archived: row.archived === 1,
    updatedAt: new Date(row.updated_at).toISOString(),
    replies: row.replies,
    toolCalls: row.tool_calls,
    toolTokens: row.tool_tokens,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cachedTokens: row.cached_tokens,
    cacheWriteTokens: row.cache_write_tokens,
    thinkingTokens: row.reasoning_tokens,
    subagentTokens: row.helper_tokens,
    totalTokens: row.input_tokens + row.output_tokens + row.side_tokens,
    cost: round(row.cost),
    costPerReply: row.replies ? round(row.cost / row.replies) : 0,
  })

  const totals = totalsOf(all)
  const archived = all.filter((row) => row.archived === 1).length
  const report = {
    currency: 'USD',
    scope: id ? 'chat' : 'account',
    range: {
      from: from !== undefined ? new Date(from).toISOString() : null,
      to: to !== undefined ? new Date(to).toISOString() : null,
    },
    totals,
    chats: sorted.slice(0, limit).map(chatRow),
    notes: [
      'Totals cover every chat in scope; the chats list is the top ' + limit + ' by ' + sort + '.',
      'toolTokens is an estimate from the saved tool inputs and outputs (about four characters per token); the API does not report tool tokens separately.',
      'thinkingTokens comes from the API completion_tokens_details when available; for older replies it is estimated from the saved reasoning text.',
      `totalTokens and cost include subagents (subagentTokens) and titles, summaries and failed replies (otherTokens). They are counted since ${new Date(await countedSince(db)).toISOString()}; replies from before then may be counted too high.`,
      'Costs are in USD at the price in effect when each reply was generated. Archived chats are included.',
      ...(archived ? [`${archived} archived chat${archived === 1 ? '' : 's'} included.`] : []),
      ...(olderToolsUnread ? ['Tool counts for older replies could not be read from this database.'] : []),
    ],
  }
  return { output: JSON.stringify(report, null, 2) }
}

const FIXES: Record<UsageAction['kind'], (action: never) => string> = {
  autocompact: (action: { tokens: number }) => `/autocompact ${compactLabel(action.tokens)}`,
  compact: () => '/compact in this chat',
  clear: () => '/clear in this chat',
  model: (action: { name: string }) => `switch the model to ${action.name}`,
  effort: (action: { effort: string }) => `/effort ${action.effort}`,
  unpin: (action: { names: string[] }) => `unpin ${action.names.join(', ')} in Settings`,
  'open-chat': (action: { title: string }) => `/clear in the chat “${action.title}”`,
}

/** The same report as /usage, for the agent to read out. */
async function explainUsage(db: D1Database, owner: string, { env, conversationId }: { env: Env; conversationId: string }): Promise<ToolOutcome> {
  const now = Date.now()
  const [report, limits] = await Promise.all([
    usageReport(env, db, owner, { chat: conversationId, day: now - 86_400_000, week: now - 7 * 86_400_000, month: now - 30 * 86_400_000 }),
    planLimits(env, owner),
  ])
  const explained = (period: typeof report.today, insights: UsageInsights) => ({
    totals: period,
    measuredIn: insights.basis === 'cost' ? 'cost at published prices' : 'tokens, with a cached token counted as a tenth',
    contributors: insights.contributors.map(({ id: _, percent, estimate, action, ...item }) => ({
      ...item,
      percentOfPeriod: Math.round(percent),
      ...(estimate ? { estimatedSaving: `about ${Math.round(estimate.percent)}% of the period. ${estimate.how}` } : {}),
      ...(action ? { fix: FIXES[action.kind](action as never) } : {}),
    })),
  })
  return {
    output: JSON.stringify(
      {
        thisChat: report.chat,
        last24Hours: explained(report.today, report.insights.day),
        last7Days: explained(report.week, report.insights.week),
        last30Days: { totals: report.month },
        planLimits: limits && { plan: limits.plan, limits: limits.limits.map((limit) => ({ ...limit, resetsAt: limit.resetsAt && new Date(limit.resetsAt).toISOString() })) },
        notes: [
          `Counted since ${new Date(report.countedSince).toISOString()}; earlier replies and subagents are left out, as are deleted chats and other devices.`,
          'One reply can count for several contributors, so their percentages overlap: never add them up.',
          'Name the top contributors with their numbers, then the fix for each. The person can apply the fixes in /usage. Savings are estimates: say so.',
        ],
      },
      null,
      2,
    ),
  }
}

/** One saved reply with what the API reported for it; nulls when it said nothing. */
export type ReplyUsageRow = {
  model: string | null
  prompt_tokens: number | null
  completion_tokens: number | null
  cached_tokens: number | null
  cache_write_tokens: number | null
  reasoning_tokens: number | null
  tool_calls: number | null
  cost: number | null
  /** 0 or missing on rows from before requests were counted one by one. */
  requests?: number | null
}

/** What a chat spent outside its replies; the helper figures are part of the rest. */
export type SideTotals = { runs: number; helperTokens: number; helperCost: number; tokens: number; cost: number }
const NO_SIDE: SideTotals = { runs: 0, helperTokens: 0, helperCost: 0, tokens: 0, cost: 0 }

/**
 * Adds up one chat's replies, oldest first. `spent` is the running total kept
 * on the conversation: it also holds replies that were regenerated or edited
 * away, whose own rows no longer belong to the chat.
 */
export function summarizeUsage(rows: ReplyUsageRow[], spent: { tokens: number; cost: number }, side: SideTotals = NO_SIDE): Omit<ConversationUsage, 'context'> {
  const total = { replies: rows.length, toolCalls: 0, input: 0, output: 0, cached: 0, cacheWrite: 0, reasoning: 0, unpriced: false }
  const models = new Map<string, ConversationUsage['models'][number]>()
  let cost = 0
  let last: ConversationUsage['last'] = null
  for (const row of rows) {
    const input = Number(row.prompt_tokens ?? 0)
    const output = Number(row.completion_tokens ?? 0)
    const price = Number(row.cost ?? 0)
    const tokens = input + output
    total.toolCalls += Number(row.tool_calls ?? 0)
    last = tokens > 0 ? { tokens, cost: price } : null
    if (!last) continue
    total.input += input
    total.output += output
    total.cached += Number(row.cached_tokens ?? 0)
    total.cacheWrite += Number(row.cache_write_tokens ?? 0)
    total.reasoning += Number(row.reasoning_tokens ?? 0)
    if (price <= 0) total.unpriced = true
    cost += price
    const name = row.model ?? ''
    const model = models.get(name) ?? { model: name, replies: 0, tokens: 0, cost: 0 }
    model.replies++
    model.tokens += tokens
    model.cost += price
    models.set(name, model)
  }
  const replacedTokens = Math.max(0, spent.tokens - total.input - total.output - side.tokens)
  const replacedCost = Math.max(0, spent.cost - cost - side.cost)
  return {
    ...total,
    tokens: total.input + total.output + side.tokens + replacedTokens,
    cost: round(cost + side.cost + (replacedTokens > 0 ? replacedCost : 0)),
    last,
    replaced: replacedTokens > 0 ? { tokens: replacedTokens, cost: round(replacedCost) } : null,
    helpers: side.runs > 0 ? { runs: side.runs, tokens: side.helperTokens, cost: round(side.helperCost) } : null,
    other: side.tokens > side.helperTokens ? { tokens: side.tokens - side.helperTokens, cost: round(side.cost - side.helperCost) } : null,
    uncertain: rows.some((row) => row.requests !== undefined && !Number(row.requests) && Number(row.prompt_tokens ?? 0) > 0),
    models: [...models.values()].map((model) => ({ ...model, cost: round(model.cost) })).sort((a, b) => b.tokens - a.tokens),
  }
}

/** The conversation's share of the next prompt, counted as routes/chat.ts does. */
export const contextTokens = (summary: string, messageChars: number[]) =>
  estimateTokens(summary) + messageChars.reduce((total, chars) => total + Math.ceil(chars / 4) + 4, 0)

/** How large the context may grow before older turns are summarized: the same budget routes/chat.ts applies. */
export function contextLimit(compactAt: number, contextWindow: number): number {
  if (!contextWindow) return compactAt
  const reserve = Math.min(16_000, Math.max(2_000, Math.round(contextWindow * 0.08)))
  return Math.max(2_000, Math.min(compactAt, contextWindow - reserve))
}

/** Everything the chat's usage meter shows, or null when there is no such chat. */
export async function conversationUsage(
  db: D1Database,
  owner: string,
  conversationId: string,
  windowOf: (model: string) => Promise<number>,
): Promise<ConversationUsage | null> {
  const chat = await db
    .prepare(`SELECT model, tokens, cost, summary, summary_up_to, created_at, imported_at FROM conversations WHERE owner_sub = ? AND id = ?`)
    .bind(owner, conversationId)
    .first<{ model: string; tokens: number; cost: number; summary: string; summary_up_to: number; created_at: number; imported_at: number }>()
  if (!chat) return null
  const importedAt = Number(chat.imported_at ?? 0)
  // What is older came with a copy or an import, and was spent in another chat.
  const since = Math.max(importedAt, Number(chat.created_at))
  const [replies, sizes, newest, settings, side, replaced] = await db.batch<Record<string, unknown>>([
    // A reply still being written is an empty row, and is not counted yet.
    // Replies from before tool accounting have their tools in message_meta.
    db
      .prepare(
        `SELECT COALESCE(u.model, m.model) AS model, u.prompt_tokens, u.completion_tokens, u.cached_tokens, u.cache_write_tokens,
                u.reasoning_tokens, u.cost, u.requests,
                CASE WHEN COALESCE(u.tool_calls, 0) > 0 THEN u.tool_calls
                     WHEN json_valid(meta.tools) THEN json_array_length(meta.tools) ELSE 0 END AS tool_calls
         FROM messages m
         LEFT JOIN message_usage u ON u.message_id = m.id AND u.owner_sub = m.owner_sub
         LEFT JOIN message_meta meta ON meta.message_id = m.id AND meta.owner_sub = m.owner_sub
         WHERE m.owner_sub = ? AND m.conversation_id = ? AND m.role = 'assistant' AND m.meta <> '${UNFINISHED_PART}' AND m.created_at >= ? AND NOT (m.content = '' AND m.interrupted = 0)
         ORDER BY m.created_at ASC, m.rowid ASC`,
      )
      .bind(owner, conversationId, since),
    db
      .prepare(
        `SELECT id, LENGTH(content) AS chars FROM messages
         WHERE owner_sub = ? AND conversation_id = ? AND created_at > ? AND aside = 0 AND NOT (content = '' AND interrupted = 0)
         ORDER BY created_at ASC, rowid ASC`,
      )
      .bind(owner, conversationId, chat.summary_up_to),
    // Only the newest messages are sent with their work attached.
    db
      .prepare(
        `SELECT msg.*, meta.reasoning AS reasoning, meta.tools AS tools, act.steps AS activity_steps, act.duration_ms AS activity_duration
         FROM messages msg
         LEFT JOIN message_meta meta ON meta.message_id = msg.id AND meta.owner_sub = msg.owner_sub
         LEFT JOIN message_activity act ON act.message_id = msg.id AND act.owner_sub = msg.owner_sub
         WHERE msg.owner_sub = ? AND msg.conversation_id = ? AND msg.created_at > ? AND msg.aside = 0
           AND NOT (msg.content = '' AND msg.interrupted = 0)
         ORDER BY msg.created_at DESC, msg.rowid DESC LIMIT ?`,
      )
      .bind(owner, conversationId, chat.summary_up_to, CONTEXT_TRACE_MESSAGES),
    db.prepare(`SELECT compact_tokens FROM user_settings WHERE owner_sub = ?`).bind(owner),
    db
      .prepare(
        `SELECT COALESCE(SUM(kind = 'helper'), 0) AS runs, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens, COALESCE(SUM(cost), 0) AS cost,
                COALESCE(SUM(CASE WHEN kind = 'helper' THEN prompt_tokens + completion_tokens ELSE 0 END), 0) AS helperTokens,
                COALESCE(SUM(CASE WHEN kind = 'helper' THEN cost ELSE 0 END), 0) AS helperCost
         FROM side_usage WHERE owner_sub = ? AND conversation_id = ? AND created_at >= ?`,
      )
      .bind(owner, conversationId, since),
    db
      .prepare(`SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens, COALESCE(SUM(cost), 0) AS cost FROM message_usage WHERE owner_sub = ? AND conversation_id = ? AND spent_at >= ? AND spent_at > 0`)
      .bind(owner, conversationId, since),
  ])
  const withWork = new Map(newest.results.map((row) => [String(row.id), messageForModel(mapMessage(row)).length]))
  const chars = sizes.results.map((row) => withWork.get(String(row.id)) ?? Number(row.chars ?? 0))
  const compactAt = Number(settings.results[0]?.compact_tokens) || DEFAULT_COMPACT_TOKENS
  // The total of an imported chat holds what the file says was spent, so what was spent here is added up.
  const here = [...replies.results.map((row) => ({ tokens: Number(row.prompt_tokens ?? 0) + Number(row.completion_tokens ?? 0), cost: row.cost })), side.results[0], replaced.results[0]]
  const spent = importedAt ? { tokens: here.reduce((total, row) => total + Number(row.tokens ?? 0), 0), cost: here.reduce((total, row) => total + Number(row.cost ?? 0), 0) } : { tokens: Number(chat.tokens ?? 0), cost: Number(chat.cost ?? 0) }
  return {
    ...summarizeUsage(replies.results as ReplyUsageRow[], spent, side.results[0] as SideTotals),
    context: { used: contextTokens(chat.summary ?? '', chars), limit: contextLimit(compactAt, await windowOf(chat.model)) },
  }
}
