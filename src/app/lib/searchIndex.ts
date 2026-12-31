// What the search palette shows for a query and a tab. Pure, so it can be
// tested without the app: the palette feeds it items and renders the groups.

export type PaletteTab = 'all' | 'chats' | 'artifacts' | 'projects' | 'plugins' | 'models' | 'settings'
export type PaletteItem = {
  kind: Exclude<PaletteTab, 'all'> | 'action'
  id: string
  title: string
  subtitle?: string
  href: string
  updatedAt?: number
}
export type PaletteGroup = { label: string; items: PaletteItem[] }

export const PALETTE_TABS: { id: PaletteTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'chats', label: 'Chats' },
  { id: 'artifacts', label: 'Artifacts' },
  { id: 'projects', label: 'Projects' },
  { id: 'plugins', label: 'Plugins' },
  { id: 'models', label: 'Models' },
  { id: 'settings', label: 'Settings' },
]

const LABELS: Record<PaletteItem['kind'], string> = {
  chats: 'Chats',
  artifacts: 'Artifacts',
  projects: 'Projects',
  plugins: 'Plugins',
  models: 'Models',
  settings: 'Settings',
  action: 'Actions',
}

/**
 * How well a query matches a text, 0 for not at all. A match at the start of a
 * word beats one inside a word, which beats letters scattered in order; among
 * equals the shorter text, closer to the query, wins.
 */

import { matchScore } from '../../shared/match'

export { matchScore }

const scoreOf = (query: string, item: PaletteItem) => Math.max(matchScore(query, item.title), matchScore(query, item.subtitle ?? '') * 0.5)

export function buildPalette(input: {
  query: string
  tab: PaletteTab
  active: PaletteItem[]
  recent: PaletteItem[]
  actions: PaletteItem[]
  sources: PaletteItem[]
  /** Messages the server found: the words may be outside their snippet, so they are not matched again. */
  found?: PaletteItem[]
}): PaletteGroup[] {
  const { query, tab } = input
  const inTab = (item: PaletteItem) => tab === 'all' || item.kind === tab
  if (!query.trim()) {
    if (tab !== 'all') {
      const items = input.sources.filter(inTab)
      return items.length ? [{ label: LABELS[tab], items }] : []
    }
    return [
      { label: 'Active', items: input.active },
      { label: 'Recent', items: input.recent },
      { label: 'Actions', items: input.actions },
    ].filter((g) => g.items.length)
  }
  const byKind = new Map<PaletteItem['kind'], { item: PaletteItem; score: number }[]>()
  const found = new Set(input.found)
  for (const item of [...input.sources, ...found, ...input.actions].filter(inTab)) {
    const score = scoreOf(query, item) || (found.has(item) ? 1 : 0)
    if (!score) continue
    const list = byKind.get(item.kind) ?? []
    list.push({ item, score })
    byKind.set(item.kind, list)
  }
  return [...byKind.entries()]
    .map(([kind, list]) => {
      list.sort((a, b) => b.score - a.score)
      return { label: LABELS[kind], best: list[0]!.score, items: list.map((entry) => entry.item) }
    })
    .sort((a, b) => b.best - a.best)
    .map(({ label, items }) => ({ label, items }))
}
