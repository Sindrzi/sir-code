// Reads the rows behind /usage. Only replies recorded with their requests are
// counted: older rows can hold a provider's running count many times over.

import { DEFAULT_COMPACT_TOKENS, MODELS } from '../shared/config'
import type { UsagePeriod, UsageReport } from '../shared/usageTypes'
import { availableModels, capabilitiesOf, resolveModel } from './ai'
import type { Env } from './env'
import { CATEGORIES, toolsIn } from './toolCatalog'
import { activeTools, normalizePinned, parseToolState } from './toolState'
import { ALL_TOOLS } from './tools'
import { usageInsights, type InsightInput, type ReplySpend, type SideSpend, type ToolSpend } from './usageInsights'

const DAY = 86_400_000
/** The most replies, and the most other rows, one report looks at in detail. */
const MAX_ROWS = 3_000

export type Periods = { chat?: string | null; day: number; week: number; month: number }
type Row = Record<string, unknown>

const num = (value: unknown) => Number(value ?? 0) || 0
const str = (value: unknown) => (typeof value === 'string' ? value : '')

// ?1 is the owner and ?2 the start. A copied chat brings its replies' rows
// along, but they are older than the copy itself, and were paid for once. What
// an imported chat brings was paid for somewhere else.
const KEPT = `FROM messages m
  JOIN message_usage u ON u.message_id = m.id AND u.owner_sub = m.owner_sub
  JOIN conversations c ON c.id = m.conversation_id AND c.owner_sub = m.owner_sub
  WHERE m.owner_sub = ?1 AND m.role = 'assistant' AND m.created_at >= ?2 AND m.created_at >= MAX(c.created_at, c.imported_at) AND u.requests > 0`
const REPLACED = `FROM message_usage u WHERE u.owner_sub = ?1 AND u.spent_at > 0 AND u.spent_at >= ?2 AND u.requests > 0
  AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = u.conversation_id AND u.spent_at < MAX(c.created_at, c.imported_at))`
const SIDE = `FROM side_usage u WHERE u.owner_sub = ?1 AND u.created_at >= ?2
  AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = u.conversation_id AND u.created_at < c.imported_at)`

/** Adds up a period in the database: at most one row comes back. */
function periodQuery(db: D1Database, owner: string, from: number, chat: string | null) {
  const columns = `u.prompt_tokens AS p, u.completion_tokens AS o, u.cached_tokens AS k, u.cost AS c`
  const only = (column: string) => (chat ? ` AND ${column} = ?3` : '')
  return db
    .prepare(
      `SELECT SUM(p) AS input, SUM(o) AS output, SUM(k) AS cached, SUM(c) AS cost, SUM(reply) AS replies, SUM(CASE WHEN c > 0 THEN 0 ELSE p + o END) AS unpriced
       FROM (SELECT ${columns}, 1 AS reply ${KEPT}${only('m.conversation_id')}
             UNION ALL SELECT ${columns}, 0 ${REPLACED}${only('u.conversation_id')}
             UNION ALL SELECT ${columns}, 0 ${SIDE}${only('u.conversation_id')})`,
    )
    .bind(...(chat ? [owner, from, chat] : [owner, from]))
}

const periodOf = (row: Row | undefined): UsagePeriod => ({
  tokens: num(row?.input) + num(row?.output),
  input: num(row?.input),
  output: num(row?.output),
  cached: num(row?.cached),
  cost: num(row?.cost),
  replies: num(row?.replies),
  unpriced: num(row?.unpriced) > 0,
})

const textTokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4)
let catalogSizes: InsightInput['categories'] | null = null
/** What each tool category's definitions add to a request, about four characters a token. */
function categories(): InsightInput['categories'] {
  const sizeOf = (open: string[]) => textTokens(activeTools({ open, tools: [], order: [] }, [], ALL_TOOLS, []))
  return (catalogSizes ??= CATEGORIES.map((category) => ({ id: category.id, name: category.name, tokens: sizeOf([category.id]) - sizeOf([]), tools: toolsIn(category.id) })))
}

/** The models the person can choose, and the ones they used, with their prices. */
async function pricedModels(env: Env, owner: string, used: string[]): Promise<InsightInput['models']> {
  const work = async () => {
    const offered = await availableModels(env)
    const models = MODELS.flatMap((model) => {
      const known = offered?.get(model.id)
      return known ? [{ id: model.id as string, name: known.name ?? model.name, price: known.cost }] : []
    })
    for (const id of used.slice(0, 12)) {
      if (models.some((model) => model.id === id)) continue
      const target = await resolveModel(env, owner, id)
      const known = target ? await capabilitiesOf(env, target) : undefined
      if (known && known.cost.input + known.cost.output > 0) models.push({ id, name: known.name ?? target!.model, price: known.cost })
    }
    return models
  }
  // Prices only refine the report; a slow API does not hold it up.
  return Promise.race([work().catch(() => []), new Promise<InsightInput['models']>((resolve) => setTimeout(() => resolve([]), 2_500))])
}

const spendOf = (row: Row) => ({
  chat: str(row.chat),
  at: num(row.at),
  model: str(row.model),
  effort: str(row.effort),
  prompt: num(row.prompt_tokens),
  completion: num(row.completion_tokens),
  cached: num(row.cached_tokens),
  reasoning: num(row.reasoning_tokens),
  cost: num(row.cost),
})

/** Everything the last seven days hold, for both insight periods. */
async function loadInsights(env: Env, db: D1Database, owner: string, currentChat: string | null, now: number): Promise<UsageReport['insights']> {
  const from = now - 7 * DAY
  const columns = `u.model, u.effort, u.prompt_tokens, u.completion_tokens, u.cached_tokens, u.reasoning_tokens, u.cost`
  const how = `u.requests, u.first_prompt, u.first_cached, u.peak_prompt, u.source`
  const inPeriod = `SELECT m.id ${KEPT} ORDER BY m.created_at DESC LIMIT ${MAX_ROWS}`
  const chats = `SELECT DISTINCT m.conversation_id FROM messages m WHERE m.owner_sub = ?1 AND m.role = 'assistant' AND m.created_at >= ?2`
  const [kept, replaced, side, tools, before, marks, settings, states] = await db.batch<Row>([
    db
      .prepare(
        `SELECT m.id, m.conversation_id AS chat, c.title, m.created_at AS at, COALESCE(a.duration_ms, 0) AS ms, ${columns}, ${how}
         ${KEPT.replace('WHERE', 'LEFT JOIN message_activity a ON a.message_id = m.id AND a.owner_sub = m.owner_sub WHERE')}
         ORDER BY m.created_at DESC LIMIT ${MAX_ROWS}`,
      )
      .bind(owner, from),
    db.prepare(`SELECT u.message_id AS id, u.conversation_id AS chat, u.spent_at AS at, ${columns}, ${how} ${REPLACED} ORDER BY u.spent_at DESC LIMIT ${MAX_ROWS}`).bind(owner, from),
    db.prepare(`SELECT u.id, u.conversation_id AS chat, u.kind, u.title, u.created_at AS at, ${columns} ${SIDE} ORDER BY u.created_at DESC LIMIT ${MAX_ROWS}`).bind(owner, from),
    // The results stay in the database; only their sizes come back.
    db
      .prepare(
        `SELECT meta.message_id AS reply, json_extract(call.value, '$.name') AS name, COUNT(*) AS calls,
                SUM(LENGTH(COALESCE(json_extract(call.value, '$.output'), ''))) AS chars, MAX(LENGTH(COALESCE(json_extract(call.value, '$.output'), ''))) AS largest,
                CASE WHEN json_extract(call.value, '$.name') = 'open_tools' THEN json_group_array(json_extract(call.value, '$.input.categories')) END AS opened
         FROM message_meta meta, json_each(CASE WHEN json_valid(meta.tools) THEN meta.tools ELSE '[]' END) call
         WHERE meta.owner_sub = ?1 AND meta.message_id IN (${inPeriod})
         GROUP BY meta.message_id, name LIMIT 20000`,
      )
      .bind(owner, from),
    // Where each chat stood when the period began, counted from its last /clear.
    db
      .prepare(
        `SELECT m.conversation_id AS chat, COUNT(*) AS replies, MAX(m.created_at) AS last FROM messages m
         WHERE m.owner_sub = ?1 AND m.role = 'assistant' AND m.created_at < ?2 AND m.conversation_id IN (${chats})
           AND m.created_at >= (SELECT c.imported_at FROM conversations c WHERE c.id = m.conversation_id)
           AND m.created_at > COALESCE((SELECT MAX(k.created_at) FROM conversation_marks k WHERE k.owner_sub = ?1 AND k.conversation_id = m.conversation_id AND k.kind = 'clear' AND k.created_at < ?2), 0)
         GROUP BY m.conversation_id`,
      )
      .bind(owner, from),
    db.prepare(`SELECT conversation_id AS chat, created_at AS at FROM conversation_marks WHERE owner_sub = ?1 AND kind = 'clear' AND created_at >= ?2 AND conversation_id IN (${chats}) ORDER BY created_at ASC LIMIT ${MAX_ROWS}`).bind(owner, from),
    db.prepare(`SELECT compact_tokens, pinned_tools FROM user_settings WHERE owner_sub = ?`).bind(owner),
    db.prepare(`SELECT id, tool_state FROM conversations WHERE owner_sub = ?1 AND tool_state <> '' AND id IN (${chats})`).bind(owner, from),
  ])

  const reply = (row: Row): ReplySpend => ({
    ...spendOf(row),
    id: str(row.id),
    chatTitle: str(row.title),
    ms: num(row.ms),
    source: str(row.source),
    replaced: false,
    requests: num(row.requests),
    firstPrompt: num(row.first_prompt),
    firstCached: num(row.first_cached),
    peakPrompt: num(row.peak_prompt),
    ordinal: 0,
    previousAt: null,
  })
  const replies = kept.results.map(reply).reverse()
  const place = new Map(before.results.map((row) => [str(row.chat), { count: num(row.replies), last: num(row.last) as number | null }]))
  const clears = marks.results.map((row) => ({ chat: str(row.chat), at: num(row.at) }))
  for (const row of replies) {
    const known = place.get(row.chat) ?? { count: 0, last: null }
    const cleared = known.last !== null && clears.some((mark) => mark.chat === row.chat && mark.at > known.last! && mark.at < row.at)
    row.ordinal = (cleared ? 0 : known.count) + 1
    row.previousAt = known.last
    place.set(row.chat, { count: row.ordinal, last: row.at })
  }
  const gone = replaced.results.map((row) => ({ ...reply(row), replaced: true, ordinal: 1 }))
  const all = [...replies, ...gone]
  const sides: SideSpend[] = side.results.map((row) => ({ ...spendOf(row), id: str(row.id), kind: str(row.kind), title: str(row.title) }))
  const results: ToolSpend[] = tools.results.map((row) => ({ reply: str(row.reply), name: str(row.name), calls: num(row.calls), tokens: Math.ceil(num(row.chars) / 4), largest: Math.ceil(num(row.largest) / 4) }))

  // A category is counted from the reply that opened it; one opened earlier, all along.
  const openedAt = new Map<string, number>()
  const byId = new Map(replies.map((row) => [row.id, row]))
  for (const row of tools.results) {
    const at = byId.get(str(row.reply))
    if (!at || !row.opened) continue
    for (const category of CATEGORIES) {
      const key = `${at.chat} ${category.id}`
      if (str(row.opened).includes(`"${category.id}\\"`) || str(row.opened).includes(`"${category.id}"`)) openedAt.set(key, Math.min(openedAt.get(key) ?? Infinity, at.at))
    }
  }
  const opened = states.results.flatMap((row) => parseToolState(row.tool_state).open.map((category) => ({ chat: str(row.id), category, at: openedAt.get(`${str(row.id)} ${category}`) ?? 0 })))

  const models = await pricedModels(env, owner, [...new Set([...all, ...sides].map((row) => row.model))])
  const shared = {
    tools: results,
    opened,
    categories: categories(),
    models,
    compactTokens: num(settings.results[0]?.compact_tokens) || DEFAULT_COMPACT_TOKENS,
    pinned: normalizePinned(settings.results[0]?.pinned_tools ?? '[]'),
    currentChat,
    partial: [kept, replaced, side].some((result) => result.results.length >= MAX_ROWS),
  }
  const since = (start: number) => usageInsights({ ...shared, replies: all.filter((row) => row.at >= start), sides: sides.filter((row) => row.at >= start) })
  return { day: since(now - DAY), week: since(from) }
}

export async function countedSince(db: D1Database): Promise<number> {
  return num((await db.prepare(`SELECT at FROM side_usage_since WHERE id = 1`).first<Row>())?.at)
}

export async function usageReport(env: Env, db: D1Database, owner: string, periods: Periods): Promise<UsageReport> {
  const chat = periods.chat || null
  const [sums, insights, since] = await Promise.all([
    db.batch<Row>([periodQuery(db, owner, periods.day, null), periodQuery(db, owner, periods.week, null), periodQuery(db, owner, periods.month, null), ...(chat ? [periodQuery(db, owner, 0, chat)] : [])]),
    loadInsights(env, db, owner, chat, Date.now()),
    countedSince(db),
  ])
  const [today, week, month, own] = sums.map((result) => periodOf(result.results[0]))
  return { chat: own ?? null, today, week, month, insights, countedSince: since }
}
