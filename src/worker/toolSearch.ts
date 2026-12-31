// search_tools: find catalog tools by what they do, so the agent can enable
// exactly the one it needs without opening a whole category.

import { matchScore } from '../shared/match'
import { categoryOf, findCategory } from './toolCatalog'
import { TOOL_KEYWORDS } from './toolKeywords'
import { ALL_TOOLS } from './tools'
import { callService, type ServiceEnv } from './service'

export type ToolHit = { name: string; category: string; description: string; score: number }

const firstSentence = (text: string) => (text.split(/(?<=\.)\s/)[0] ?? text).replace(/\s+/g, ' ').trim()

/** What a search looks at: a tool here, a skill in skills.ts. */
export type SearchEntry = {
  name: string
  category: string
  words: string
  keywords: string
  categoryText: string
  categoryAbout: string
  description: string
  fullText: string
}

const ENTRIES: SearchEntry[] = ALL_TOOLS.flatMap((tool) => {
  const leaf = categoryOf(tool.function.name)
  if (!leaf) return []
  const category = findCategory(leaf)!
  const parent = category.parent ? findCategory(category.parent) : undefined
  return [
    {
      name: tool.function.name,
      category: leaf,
      words: tool.function.name.replace(/_/g, ' '),
      keywords: (TOOL_KEYWORDS[tool.function.name] ?? []).join(' · '),
      categoryText: [category.name, category.id, parent?.name ?? ''].join(' '),
      categoryAbout: [category.description, parent?.description ?? ''].join(' ').toLowerCase(),
      description: firstSentence(tool.function.description),
      fullText: tool.function.description.toLowerCase(),
    },
  ]
})

// Only real word matches count: a scattered-letter match in a long
// description would make every query find something.
const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// A word counts only where a word of the text starts with it: "let" is not in
// "delete", "na" is not in "terminal".
const startsAWord = (word: string, text: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(word)}`, 'iu').test(text)

const wordScore = (word: string, text: string) => {
  if (!startsAWord(word, text)) return 0
  const score = matchScore(word, text)
  return score >= 2 ? score : 0
}

// Words that say nothing about what a tool does. A query like "how to open
// a page" should match on "open" and "page", not on "to".
const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'how', 'what', 'that', 'this', 'can', 'use', 'tool', 'tools'])


// In a long description only the start of a whole word counts, so "na" never
// matches inside "terminal".
const descriptionScore = (word: string, text: string) => (new RegExp(`(^|[^\\p{L}\\p{N}_])${escape(word)}`, 'u').test(text) ? 1 : 0)

// How much a match by meaning counts: a clear match (cosine 0.7) is worth
// about as much as one word found in both a tool's name and its keywords. Below the floor, everything is a little similar.
const SEMANTIC_FLOOR = 0.35
const SEMANTIC_WEIGHT = 40
const SEMANTIC_TIMEOUT_MS = 400

export type ToolQuery = {
  query: string
  keywords: string[]
  names: string[]
  limit: number
  /** Only tools, or only skills; both when absent. */
  for?: 'tools' | 'skills'
}

const DEFAULT_LIMIT = 8
const MAX_LIMIT = 20

// Every word is compared with every tool, on the thread that serves all chats.
const MAX_QUERY_CHARS = 500
const MAX_TERMS = 20
const MAX_TERM_CHARS = 80

const textList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        .slice(0, MAX_TERMS)
        .map((item) => item.trim().slice(0, MAX_TERM_CHARS))
    : []

/** search_tools input: a description, keywords, guessed names, a limit. */
export function parseToolQuery(input: unknown): ToolQuery | { error: string } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const query = typeof raw.query === 'string' ? raw.query.trim().slice(0, MAX_QUERY_CHARS) : ''
  const keywords = textList(raw.keywords)
  const names = textList(raw.names)
  if (!query && !keywords.length && !names.length) {
    return { error: 'Give search_tools a query, keywords or names (in English), e.g. {"query": "take a screenshot of the page"}.' }
  }
  const asked = typeof raw.limit === 'number' && Number.isFinite(raw.limit) ? Math.round(raw.limit) : DEFAULT_LIMIT
  const only = raw.for === 'tools' || raw.for === 'skills' ? { for: raw.for as 'tools' | 'skills' } : {}
  return { query, keywords, names, limit: Math.min(MAX_LIMIT, Math.max(1, asked)), ...only }
}

// Words match at the start of a word, so a plural or an -ing form would miss
// the tool it names: "downloading files" has to find download_file.
const stem = (word: string) =>
  word.length > 5 && word.endsWith('ing') ? word.slice(0, -3) : word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[\s_,\-]+/)
    .filter((word) => word.length > 2 && !STOPWORDS.has(word))
    .map(stem)

/** The catalog tools that best match, best first; at most the query's limit (20 at most). */
export function searchTools(q: ToolQuery | string, limit?: number, semantic?: Map<string, number> | null, extra: SearchEntry[] = []): ToolHit[] {
  const query: ToolQuery = typeof q === 'string' ? { query: q, keywords: [], names: [], limit: limit ?? DEFAULT_LIMIT } : q
  return rankEntries([...ENTRIES, ...extra], query, limit, semantic)
}

/** The ranker behind search_tools, for tools and skills alike. `semantic` is keyed by `keyOf`. */
export function rankEntries(
  entries: SearchEntry[],
  query: ToolQuery,
  limit?: number,
  semantic?: Map<string, number> | null,
  keyOf: (entry: SearchEntry) => string = (entry) => entry.name,
): ToolHit[] {
  const max = Math.min(MAX_LIMIT, Math.max(1, limit ?? query.limit))
  const words = wordsOf(query.query)
  const keywords = query.keywords.flatMap(wordsOf)
  const nameWords = query.names.flatMap(wordsOf)
  if (!words.length && !keywords.length && !nameWords.length && !semantic?.size) return []
  return entries.map((entry) => {
    const meaning = semantic?.get(keyOf(entry)) ?? 0
    let score = meaning >= SEMANTIC_FLOOR ? meaning * SEMANTIC_WEIGHT : 0
    const general = (word: string) =>
      wordScore(word, entry.words) * 3 +
      wordScore(word, entry.keywords) * 3 +
      wordScore(word, entry.categoryText) * 2 +
      descriptionScore(word, entry.categoryAbout) +
      descriptionScore(word, entry.fullText)
    for (const word of words) score += general(word)
    for (const word of keywords) score += general(word) * 2
    // A guessed name is about what the tool is called, not what it says.
    for (const word of nameWords) score += (wordScore(word, entry.words) + wordScore(word, entry.keywords)) * 3
    return { name: entry.name, category: entry.category, description: entry.description, score }
  })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    // Every hit is enabled for the rest of the chat, so a weak match next to a
    // strong one is left out rather than added on the off chance.
    .filter((hit, _, all) => hit.score * 3 >= all[0].score)
    .slice(0, max)
}

// What the model compares a search against: the tool's name, its keywords and
// the first sentence of its description.
/** A text the embedding model compares a search against. */
export type SearchDoc = { id: string; text: string }
const SEMANTIC_DOCS: SearchDoc[] = ENTRIES.map((entry) => ({ id: entry.name, text: `${entry.words}. ${entry.keywords}. ${entry.description}` }))

/**
 * Scores by meaning from the desktop service's embedding model, or null when
 * it is slow, loading, off or unreachable: the search then goes by words.
 */
export async function semanticScores(
  env: ServiceEnv,
  q: ToolQuery,
  opts: { timeoutMs?: number; docs?: SearchDoc[] } = {},
): Promise<Map<string, number> | null> {
  const text = [q.query, ...q.keywords, ...q.names.map((name) => name.replace(/[_-]+/g, ' '))].filter(Boolean).join('. ')
  if (!text) return null
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, opts.timeoutMs ?? SEMANTIC_TIMEOUT_MS)
  })
  const ask = (async () => {
    const response = await callService(env, '/embed-rank', {
      json: { query: text, docs: [...SEMANTIC_DOCS, ...(opts.docs ?? [])] },
      signal: controller.signal,
    })
    if (!response.ok) return null
    const body = (await response.json()) as { scores?: { id: string; score: number }[] }
    if (!Array.isArray(body.scores)) return null
    return new Map(body.scores.filter((item) => typeof item.id === 'string' && Number.isFinite(item.score)).map((item) => [item.id, item.score]))
  })().catch(() => null)
  try {
    return await Promise.race([ask, late])
  } finally {
    clearTimeout(timer)
  }
}

/** semanticScores, unless the person turned smart tool search off. */
export const toolSearchSemantic = (env: ServiceEnv, q: ToolQuery, enabled: boolean, docs?: SearchDoc[]) =>
  enabled ? semanticScores(env, q, { docs }) : Promise.resolve(null)
