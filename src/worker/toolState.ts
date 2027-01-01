// What a conversation has opened from the tool catalog, and the tool list a
// request sends. The list only ever grows and keeps its order, so the model's
// prompt cache survives everything but the step that opens something new.

import { CORE_TOOLS, categoryOf, findCategory, isCatalogTool, toolsIn, type ToolCategory } from './toolCatalog'
import { withCallOptions } from './callOptions'
import { PYTHON } from './phoneJobs'
import type { ToolDef } from './tools'

export type ToolState = {
  /** Opened categories, in the order they were opened. */
  open: string[]
  /** Single tools enabled by a search, in the order they were enabled. */
  tools: string[]
  /** The catalog list's category order, frozen when the chat first replied. */
  order: string[]
  /** Skill categories opened with open_tools, and skills read. Absent until there are any. */
  skills?: string[]
  read?: string[]
}

const EMPTY: ToolState = { open: [], tools: [], order: [] }
const META = new Set(['open_tools', 'search_tools'])
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string')

export function parseToolState(raw: unknown): ToolState {
  if (typeof raw !== 'string' || !raw) return { ...EMPTY }
  try {
    const value = JSON.parse(raw) as Partial<ToolState>
    if (!value || !strings(value.open) || !strings(value.tools) || !strings(value.order)) return { ...EMPTY }
    return {
      open: value.open,
      tools: value.tools,
      order: value.order,
      ...(strings(value.skills) && value.skills.length ? { skills: value.skills } : {}),
      ...(strings(value.read) && value.read.length ? { read: value.read } : {}),
    }
  } catch {
    return { ...EMPTY }
  }
}

export const serializeToolState = (state: ToolState): string => JSON.stringify(state)

/** Whether a category or one of its parents is already open. */
const covered = (open: string[], id: string): boolean => {
  for (let current = findCategory(id); current; current = current.parent ? findCategory(current.parent) : undefined) {
    if (open.includes(current.id)) return true
  }
  return false
}

export function openCategories(state: ToolState, ids: string[], extra: ToolCategory[] = []): ToolState {
  let open = state.open
  for (const id of ids) {
    const category = findCategory(id, extra)
    if (!category || category.large || open.includes(id) || covered(open, id)) continue
    open = [...open, id]
  }
  return open === state.open ? state : { ...state, open }
}

/** Remembers opened skill categories and read skills; like the rest, it only grows. */
export function noteSkills(state: ToolState, seen: { open?: string[]; read?: string[] }): ToolState {
  const add = (have: string[] = [], more: string[] = []) => [...new Set([...have, ...more])]
  const skills = add(state.skills, seen.open)
  const read = add(state.read, seen.read)
  if (skills.length === (state.skills?.length ?? 0) && read.length === (state.read?.length ?? 0)) return state
  return { ...state, ...(skills.length ? { skills } : {}), ...(read.length ? { read } : {}) }
}

const enabledNames = (state: ToolState, extra: ToolCategory[] = []): Set<string> => new Set([...state.open.flatMap((id) => toolsIn(id, extra)), ...state.tools])

export function enableTools(state: ToolState, names: string[], extra: ToolCategory[] = []): ToolState {
  const have = enabledNames(state, extra)
  const tools = [...state.tools]
  for (const name of names) {
    if (!isCatalogTool(name, extra) || have.has(name)) continue
    have.add(name)
    tools.push(name)
  }
  return tools.length === state.tools.length ? state : { ...state, tools }
}

/** After a call: a catalog tool that was not enabled opens its category. */
export function afterCall(state: ToolState, name: string, extra: ToolCategory[] = []): ToolState {
  if (!isCatalogTool(name, extra) || enabledNames(state, extra).has(name)) return state
  const leaf = categoryOf(name, extra)
  if (leaf && findCategory(leaf, extra)?.large) return enableTools(state, [name], extra)
  return leaf ? openCategories(state, [leaf], extra) : state
}

/** The tool names a request sends: core, pinned categories, then what this chat opened. */
export function activeToolNames(state: ToolState, pinned: string[], mcp: ToolCategory[] = []): string[] {
  const names = [
    ...CORE_TOOLS.filter((name) => !META.has(name)),
    ...pinned.flatMap((id) => toolsIn(id)),
    ...state.open.flatMap((id) => (findCategory(id, mcp)?.large ? [] : toolsIn(id, mcp))),
    ...state.tools,
  ]
  return [...new Set(names)]
}

/** The tool definitions for a request; extra (open_tools, search_tools) goes right after the core. */
export function activeTools(state: ToolState, pinned: string[], all: ToolDef[], extra: ToolDef[], mcp: { categories: ToolCategory[]; tools: ToolDef[] } = { categories: [], tools: [] }): ToolDef[] {
  const byName = new Map([...all, ...mcp.tools].map((tool) => [tool.function.name, tool]))
  const names = activeToolNames(state, pinned, mcp.categories)
  const core = CORE_TOOLS.filter((name) => !META.has(name)).length
  const defs = (list: string[]) => list.map((name) => byName.get(name)).filter((tool): tool is ToolDef => Boolean(tool))
  // The cloud's only way to run anything is always at hand.
  return withCallOptions([...defs([...names.slice(0, core), ...(byName.has(PYTHON) ? [PYTHON] : [])]), ...extra, ...defs(names.slice(core))])
}

/** What a tool takes, whether or not it was offered yet; undefined for a name nobody knows. */
export function inputOf(name: string, all: ToolDef[], mcp: { tools: ToolDef[] }): unknown {
  const tool = [...all, ...mcp.tools].find((entry) => entry.function.name === name)
  return tool && withCallOptions([tool])[0]!.function.parameters
}

/** How often each tool was called, from saved reply meta rows (message_meta.tools). */
export function countToolUses(rows: { tools: unknown }[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const row of rows) {
    if (typeof row.tools !== 'string') continue
    let list: unknown
    try {
      list = JSON.parse(row.tools)
    } catch {
      continue
    }
    if (!Array.isArray(list)) continue
    for (const call of list) {
      const name = (call as { name?: unknown } | null)?.name
      if (typeof name === 'string') counts[name] = (counts[name] ?? 0) + 1
    }
  }
  return counts
}

/** The person's tool use over their last 300 replies, to rank the category list. */
export async function toolUsageCounts(db: D1Database, owner: string): Promise<Record<string, number>> {
  const { results } = await db
    .prepare(`SELECT tools FROM message_meta WHERE owner_sub = ? ORDER BY rowid DESC LIMIT 300`)
    .bind(owner)
    .all<{ tools: string }>()
  return countToolUses(results ?? [])
}

/** Pinned categories from settings: known top-level ids only, each once. */
export function normalizePinned(raw: unknown): string[] {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return []
    }
  }
  if (!Array.isArray(value)) return []
  const ids = value.filter((id): id is string => typeof id === 'string' && Boolean(findCategory(id)) && !findCategory(id)!.parent)
  return [...new Set(ids)]
}

/** Categories a helper may never open: it cannot run the person's chats, now or later, or make tools. */
export const HELPER_BLOCKED = (id: string) => id === 'chats' || id.startsWith('chats/') || id === 'schedules' || id === 'own-tools'

/**
 * The state a helper starts with: the categories its parent named that exist
 * and a helper may use, and the parent's catalog order.
 */
export function subagentToolState(requested: unknown, order: string[]): ToolState {
  const ids = Array.isArray(requested)
    ? requested.filter((id): id is string => typeof id === 'string').map((id) => id.trim().toLowerCase()).filter((id) => !HELPER_BLOCKED(id))
    : []
  const state = openCategories({ open: [], tools: [], order: [...order] }, ids)
  // Which servers and own tools there are is known when the helper runs; until then the name is enough.
  return { ...state, open: [...new Set([...state.open, ...ids.filter((id) => /^(?:mcp|own)\/[\w-]{1,64}$/.test(id))])] }
}

const helperMay = (id: string, hidden: string[]) => !HELPER_BLOCKED(id) && !hidden.includes(id.split('/')[0])

/** The person's pinned categories, less what a helper may not have. */
export const helperPinned = (pinned: string[], hidden: string[]) => pinned.filter((id) => helperMay(id, hidden))

/** afterCall for a helper: a call to a tool it may not have opens nothing. */
export function helperAfterCall(state: ToolState, name: string, hidden: string[], extra: ToolCategory[] = []): ToolState {
  const leaf = categoryOf(name, extra)
  return leaf && !helperMay(leaf, hidden) ? state : afterCall(state, name, extra)
}
