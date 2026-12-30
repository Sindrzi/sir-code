// Tokens spent outside a reply's own requests: subagent runs, chat titles,
// summaries, and replies that were thrown away. Each is kept in side_usage and
// added to its chat's running total, so the totals are what was really spent.

import type { TokenUsage } from '../shared/types'
import { capabilitiesOf, costOf, multiplierAt, resolveModel } from './ai'
import { id, now } from './db'
import type { Env } from './env'

export type SideKind = 'helper' | 'title' | 'summary' | 'discarded' | 'decision' | 'goal'

export type SideEntry = {
  /** One id per subagent run: its later requests add to the same row. */
  id: string
  conversationId: string
  kind: SideKind
  refId?: string
  title?: string
  model: string
  effort?: string
}

/** `unknown`: how many of the requests were stopped before their API said what they used. */
export async function saveSideUsage(db: D1Database, owner: string, entry: SideEntry, usage: TokenUsage, cost: number, requests = 1, unknown = 0): Promise<void> {
  if (usage.prompt <= 0 && usage.completion <= 0 && !unknown) return
  await db.batch([
    // Nothing is kept for a chat that was deleted meanwhile.
    db
      .prepare(
        `INSERT INTO side_usage (id, owner_sub, conversation_id, kind, ref_id, title, model, effort, requests,
           prompt_tokens, completion_tokens, cached_tokens, cache_write_tokens, reasoning_tokens, cost, created_at)
         SELECT ?, c.owner_sub, c.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM conversations c WHERE c.owner_sub = ? AND c.id = ?
         ON CONFLICT(id) DO UPDATE SET requests = requests + excluded.requests, prompt_tokens = prompt_tokens + excluded.prompt_tokens,
           completion_tokens = completion_tokens + excluded.completion_tokens, cached_tokens = cached_tokens + excluded.cached_tokens,
           cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens, reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens,
           cost = cost + excluded.cost`,
      )
      .bind(
        entry.id, entry.kind, entry.refId ?? '', (entry.title ?? '').slice(0, 120), entry.model, entry.effort ?? '', requests,
        usage.prompt, usage.completion, usage.cached ?? 0, usage.cacheWrite ?? 0, usage.reasoning ?? 0, cost, now(), owner, entry.conversationId,
      ),
    db.prepare(`UPDATE conversations SET tokens = tokens + ?, cost = cost + ? WHERE owner_sub = ? AND id = ?`).bind(usage.prompt + usage.completion, cost, owner, entry.conversationId),
  ])
}

/**
 * A place to report the usage of one piece of work, request by request; null for
 * one that was stopped before its API said what it used. Counting
 * never breaks the work itself: a failure is logged and the tokens go unseen.
 */
export function sideMeter(env: Env, db: D1Database, owner: string, entry: Omit<SideEntry, 'id'>): (usage: TokenUsage | null) => Promise<void> {
  const row = { ...entry, id: id() }
  return async (usage) => {
    try {
      if (!usage) return await saveSideUsage(db, owner, row, { prompt: 0, completion: 0 }, 0, 1, 1)
      const target = await resolveModel(env, owner, entry.model)
      const capabilities = target ? await capabilitiesOf(env, target) : undefined
      await saveSideUsage(db, owner, row, usage, capabilities ? costOf(capabilities.cost, usage, multiplierAt(capabilities.multipliers)) : 0)
    } catch (error) {
      console.error('Could not save what a request spent', error)
    }
  }
}
