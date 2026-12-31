import { fold } from './fold'

/**
 * How well a query matches a text: 3+ at the start of a word, 2+ inside one,
 * 1+ as a subsequence, 0 for no match. The fraction rewards a closer length.
 */
export function matchScore(query: string, text: string): number {
  const q = fold(query.trim())
  const t = fold(text)
  if (!q) return 0
  const closeness = q.length / Math.max(t.length, q.length)
  const at = t.indexOf(q)
  if (at === 0 || (at > 0 && !/[\p{L}\p{N}]/u.test(t[at - 1]!))) return 3 + closeness
  if (at > 0) return 2 + closeness
  let i = 0
  for (const ch of t) if (ch === q[i]) i++
  return i === q.length ? 1 + closeness : 0
}
