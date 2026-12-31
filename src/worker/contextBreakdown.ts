// What fills the next request, row by row, for the composer's context meter.
//
// The rows are built from the very pieces the chat route sends: the prompt's
// layers, the chat's active tools, the summary and the messages with their
// work. Sizes use the same estimate the route compacts by (about four
// characters per token), so the meter and the compaction agree; the API's own
// count for the last reply travels beside them when it is comparable.

import { CONTEXT_TRACE_MESSAGES } from '../shared/config'
import type { ContextBreakdown, ContextItem, ContextPart, ContextPartId } from '../shared/contextTypes'
import type { Message } from '../shared/types'
import { hasWork, messageForModel } from './context'
import type { FileParts } from './projectMemory'
import type { PromptLayer } from './prompt'
import { CORE_TOOLS } from './toolCatalog'
import type { ToolDef } from './tools'
import { estimateTokens } from './usage'

/** The heading the chat route puts above the summary; it is part of its size. */
const SUMMARY_HEADING =
  '# Earlier in this conversation\nA summary of what was said before the messages below. Treat it as context you already know.\n\n'

/** Every message costs a few tokens beyond its text, as the chat route counts it. */
const PER_MESSAGE = 4

export type ContextInput = {
  layers: PromptLayer[]
  /** The files inside the projectMemory layer, one by one (fileParts). */
  files?: FileParts
  /** The definitions the request sends (activeTools). */
  tools: ToolDef[]
  /** Definitions that come from MCP servers. The app has none today. */
  mcpTools?: ToolDef[]
  summary: string
  summaryUpTo: number
  /** The chat's messages, oldest first. */
  messages: Message[]
  /** The model's context window, 0 when unknown. */
  window: number
  /** The compaction size chosen in Settings. */
  compactTokens: number
  measured?: number
}

const LAYER_NAMES: Record<string, string> = {
  behavior: 'Behavior',
  situation: 'Date, time and place',
  workdir: 'Working folder',
  tools: 'How to use tools',
  catalog: 'Tool category list',
  memoryCheck: 'Memory check',
  mode: 'Think mode',
  settings: 'Your instructions',
  profile: 'Your profile',
  skills: 'Skill categories',
}

/** `# Project: Site` → `Project: Site`; lists also say how long they are. */
function layerName(layer: PromptLayer): string {
  if (LAYER_NAMES[layer.id]) return LAYER_NAMES[layer.id]
  const count = layer.content.split('\n').filter((line) => line.startsWith('- ')).length
  if (layer.id === 'facts') return `Facts (${count})`
  if (layer.id === 'notes') return `Notes index (${count})`
  return layer.content.split('\n')[0].replace(/^#+\s*/, '') || layer.id
}

/** A layer this module does not know yet still lands somewhere sensible. */
function layerPart(layer: PromptLayer): ContextPartId {
  if (layer.id === 'skills') return 'skills'
  if (layer.id === 'projectMemory') return 'files'
  if (layer.source === 'memory') return 'memory'
  if (layer.source === 'user' || layer.source === 'project') return 'instructions'
  return 'system'
}

const toolItems = (tools: ToolDef[]): ContextItem[] =>
  tools.map((tool) => ({ label: tool.function.name, tokens: estimateTokens(JSON.stringify(tool)) }))

const sum = (items: ContextItem[]) => items.reduce((total, item) => total + item.tokens, 0)

/** What the messages row holds, exactly as the chat route picks and sizes it. */
function messageItems(messages: Message[], summaryUpTo: number): ContextItem[] {
  const recent = messages.filter(
    (message) => !message.aside && message.createdAt > summaryUpTo && (message.content.trim().length > 0 || hasWork(message)),
  )
  const traceStart = Math.max(0, recent.length - CONTEXT_TRACE_MESSAGES)
  let yours = 0
  let replies = 0
  let work = 0
  recent.forEach((message, index) => {
    const text = estimateTokens(message.content) + PER_MESSAGE
    if (message.role === 'user') yours += text
    else replies += text
    if (index >= traceStart) work += estimateTokens(messageForModel(message)) + PER_MESSAGE - text
  })
  return [
    { label: 'Your messages', tokens: yours },
    { label: 'Replies', tokens: replies },
    { label: 'Thinking and tool work', tokens: work },
  ]
}

export function contextBreakdown(input: ContextInput): ContextBreakdown {
  const core = new Set(CORE_TOOLS)
  const builtin = toolItems(input.tools.filter((tool) => core.has(tool.function.name)))
  const catalog = toolItems(input.tools.filter((tool) => !core.has(tool.function.name)))
  const mcp = toolItems(input.mcpTools ?? [])
  const layers: Partial<Record<ContextPartId, ContextItem[]>> = {}
  for (const layer of input.layers) {
    const rows = (layers[layerPart(layer)] ??= [])
    rows.push({ label: layerName(layer), tokens: estimateTokens(layer.content) })
  }

  const parts: ContextPart[] = []
  const add = (id: ContextPartId, label: string, items: ContextItem[], detail = true) => {
    const shown = items.filter((item) => item.tokens > 0).sort((a, b) => b.tokens - a.tokens)
    if (shown.length) parts.push({ id, label, tokens: sum(shown), ...(detail ? { items: shown } : {}) })
  }
  add('system', 'System prompt', layers.system ?? [])
  add('tools', 'Built-in tools', builtin)
  add('mcp', 'MCP tools', mcp)
  add('catalog', 'Tools opened in this chat', catalog)
  add('memory', 'Memory', layers.memory ?? [])
  add('instructions', 'Instructions', layers.instructions ?? [])
  // The files' own sizes, and what is written around them: together the layer.
  const files = input.files?.items ?? []
  const around = sum(layers.files ?? []) - sum(files)
  add('files', 'Files', [...files, { label: 'How these files are used', tokens: around }])
  const { joined = [], problems = [] } = input.files ?? {}
  if (joined.length || problems.length) {
    if (parts.at(-1)?.id !== 'files') parts.push({ id: 'files', label: 'Files', tokens: 0 })
    Object.assign(parts.at(-1)!, { ...(joined.length ? { joined } : {}), ...(problems.length ? { problems } : {}) })
  }
  add('skills', 'Skills', layers.skills ?? [], false)
  const summary = input.summary ? estimateTokens(SUMMARY_HEADING + input.summary) : 0
  add('summary', 'Conversation summary', [{ label: 'Summary', tokens: summary }], false)
  add('messages', 'Messages', messageItems(input.messages, input.summaryUpTo))
  const used = parts.reduce((total, part) => total + part.tokens, 0)

  // The chat route compacts when the whole request, tools included, passes this.
  const { window } = input
  const reserve = window ? Math.min(16_000, Math.max(2_000, Math.round(window * 0.08))) : 0
  const compactAt = window ? Math.max(2_000, Math.min(input.compactTokens, window - reserve)) : input.compactTokens
  // When Settings compacts well before the window ends, the rest of the window
  // is never used: measuring against it would keep the meter near zero forever.
  const limit = window && input.compactTokens >= window - reserve ? window : compactAt

  const buffer = Math.max(0, Math.min(limit - compactAt, limit - used))
  if (buffer) parts.push({ id: 'buffer', label: 'Autocompact buffer', tokens: buffer })
  parts.push({ id: 'free', label: 'Free space', tokens: Math.max(0, limit - used - buffer) })
  return { limit, window, compactAt, used, ...(input.measured ? { measured: input.measured } : {}), parts }
}

/**
 * The prompt size the API reported for the last reply. A reply that used tools
 * or was steered made several requests and its usage is their sum, which says
 * nothing about the size of one prompt; those give no measure.
 */
export function measuredPrompt(messages: Message[], steered: boolean): number | undefined {
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'assistant' || last.aside || steered) return undefined
  if (last.tools?.length || last.activity?.some((step) => step.kind === 'tool')) return undefined
  return last.usage?.prompt || undefined
}
