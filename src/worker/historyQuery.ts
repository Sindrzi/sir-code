// What the tools that look back through chats share: the words of a query, the
// days it is limited to, and how a message is shown.

import { isTimeZone, localTime, zonedTime } from '../shared/cron'
import { fold } from '../shared/fold'
import { scopedValue } from './scope'

export const field = (input: unknown, key: string) => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined)
export const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')
export const whole = (value: unknown, least: number, most: number, otherwise: number) => {
  const asked = Number(value ?? NaN)
  return Number.isFinite(asked) ? Math.min(most, Math.max(least, Math.trunc(asked))) : otherwise
}

/** Where the person's clock was last seen to be. Helpers and wake-ups search too, and nobody tells them. */
const clock = scopedValue(() => 'UTC')
export const seeZone = (timezone: string) => clock.set(isTimeZone(timezone) ? timezone : 'UTC')
export const zoneNow = () => clock.get()
export const when = (at: number, timezone: string) => localTime(at, timezone).replace('T', ' ')

export const occurrences = (haystack: string, needle: string) => {
  if (!needle) return 0
  let count = 0
  let at = 0
  while ((at = haystack.indexOf(needle, at)) !== -1) {
    count++
    at += needle.length
    if (count > 20) break
  }
  return count
}

export type Terms = { phrase: string; terms: string[] }

/** Quoted parts stay together; the remaining words are the ranked terms. */
export const parseTerms = (query: string): Terms => {
  const quoted = [...query.matchAll(/"([^"]{2,160})"/g)].map((match) => fold(match[1].trim()))
  const phrase = quoted[0] ?? ''
  const rest = query.replace(/"[^"]*"/g, ' ')
  const terms = [...new Set(rest.split(/\s+/).map((term) => fold(term.trim())).filter((term) => term.length >= 2))].slice(0, 8)
  return { phrase, terms }
}

const two = (value: number) => String(value).padStart(2, '0')

/** The first moment of a day or month in the person's time zone, or the last one of it. */
function edge(text: string, timezone: string, end: boolean): number | null {
  const [, year, month, day] = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(text) ?? []
  if (!year) return null
  const start = zonedTime(`${year}-${month}-${day ?? '01'}T00:00`, timezone)
  if (start === null || !end) return start
  const next = new Date(day ? Date.UTC(Number(year), Number(month) - 1, Number(day) + 1) : Date.UTC(Number(year), Number(month), 1))
  const after = zonedTime(`${next.getUTCFullYear()}-${two(next.getUTCMonth() + 1)}-${two(next.getUTCDate())}T00:00`, timezone)
  return after === null ? null : after - 1
}

/**
 * The time a search is limited to. A day counts whole, on the person's clock:
 * `to` 2026-12-31 takes in all of the 31st. A date nobody can read is an error,
 * as a search that quietly left it out would look like an answer.
 */
export function period(input: unknown, timezone: string): { from?: number; to?: number } | { error: string } {
  const found: { from?: number; to?: number } = {}
  for (const key of ['from', 'to'] as const) {
    const value = field(input, key)
    if (value === undefined || value === null || value === '') continue
    if (typeof value === 'number' && Number.isFinite(value)) {
      found[key] = value
      continue
    }
    const text = String(value).trim()
    const end = key === 'to'
    const hasZone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(text) && /[T ]\d{2}:/.test(text)
    const minute = hasZone ? null : zonedTime(text, timezone)
    // A time without seconds means that whole minute.
    const at = /^\d{11,}$/.test(text) ? Number(text) : hasZone ? Date.parse(text) : minute !== null ? minute + (end ? 59_999 : 0) : edge(text, timezone, end)
    if (at === null || !Number.isFinite(at)) return { error: `"${text}" in ${key} is not a date. Use 2026-12-31, 2026-12 or 2026-12-31T18:30.` }
    found[key] = at
  }
  if (found.from !== undefined && found.to !== undefined && found.from > found.to) return { error: 'from is later than to.' }
  return found
}

/** The person's own words, the model's, or what the app and other agents put into the chat. */
export type Author = 'user' | 'assistant' | 'app'
export const authorAsked = (value: unknown): Author | '' => (value === 'user' || value === 'assistant' || value === 'app' ? value : '')
export const authorSql = (author: Author, table = '') =>
  author === 'assistant' ? `${table}role = 'assistant'` : author === 'user' ? `(${table}role = 'user' AND ${table}kind = '')` : `(${table}role = 'user' AND ${table}kind <> '')`
export const authorOf = (row: { role: string; kind?: string }) => (row.role !== 'user' ? 'Assistant' : row.kind ? 'App or another agent' : 'User')

/** One line of a message, for a list. */
export const line = (content: string, max: number) => {
  const text = content.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max).trimEnd()}… (${text.length.toLocaleString('en-US')} characters)` : text
}

/** The beginning of a message, and how to read the rest of it. */
export const clipped = (content: string, max: number) => {
  const text = content.trim()
  return text.length > max ? `${text.slice(0, max).trimEnd()}…\n[Cut: ${max.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')} characters. Read this message alone for the rest.]` : text
}

/** A long message in parts: the one that starts at `from`. */
export const part = (content: string, from: number, max: number) => {
  const text = content.trim()
  const end = Math.min(text.length, from + max)
  if (!from && end === text.length) return text
  if (from >= text.length) return `[The message has only ${text.length} characters.]`
  return `[Characters ${from + 1}–${end} of ${text.length}.${end < text.length ? ` For the next part, ask again with offset ${end}.` : ''}]\n${text.slice(from, end)}`
}
