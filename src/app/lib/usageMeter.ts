// What the chat's usage meter says, as plain data. A figure nobody reported is
// left out rather than shown as zero.

import type { ConversationUsage } from '../../shared/types'
import { costLabel, tokenCount, tokenLabel } from './format'

export type UsageRow = { label: string; value: string; /** Part of the row above it. */ part?: boolean; strong?: boolean }
export type UsageSection = { title: string; rows: UsageRow[] }

/** The compact text in the header, or null before the first reply. */
export function meterLabel(usage: ConversationUsage): { tokens: string; cost: string | null } | null {
  if (!usage.replies) return null
  return { tokens: usage.tokens > 0 ? tokenCount(usage.tokens) : 'Usage', cost: usage.cost > 0 ? costLabel(usage.cost) : null }
}

/** The same in full words, for the button's name. */
export function meterTitle(usage: ConversationUsage): string {
  const parts = [usage.tokens > 0 && tokenLabel(usage.tokens), usage.cost > 0 && `${costLabel(usage.cost)} estimated`].filter(Boolean)
  return parts.length ? `Chat usage: ${parts.join(', ')}` : 'Chat usage'
}

/** How full the context is, in whole percent, never past 100. */
export function contextShare({ used, limit }: ConversationUsage['context']): number {
  return limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0
}

export function usageSections(usage: ConversationUsage, nameOf: (model: string) => string): UsageSection[] {
  const spent = ({ tokens, cost }: { tokens: number; cost: number }) => `${tokenCount(tokens)}${cost > 0 ? ` · ${costLabel(cost)}` : ''}`
  const known = (label: string, amount: number, part = false): UsageRow[] => (amount > 0 ? [{ label, value: amount.toLocaleString('en-US'), part }] : [])
  const sections: UsageSection[] = [
    {
      title: 'Tokens',
      rows: [
        ...known('Input', usage.input),
        ...known('Cached', usage.cached, true),
        ...known('Cache write', usage.cacheWrite, true),
        ...known('Output', usage.output),
        ...known('Reasoning', usage.reasoning, true),
        ...(usage.helpers ? known(`Subagents (${usage.helpers.runs} ${usage.helpers.runs === 1 ? 'run' : 'runs'})`, usage.helpers.tokens) : []),
        ...(usage.other ? known('Titles and other requests', usage.other.tokens) : []),
        ...(usage.replaced ? known('Replaced replies', usage.replaced.tokens) : []),
        ...known('Total', usage.tokens).map((row) => ({ ...row, strong: true })),
      ],
    },
    {
      title: 'Estimated cost',
      rows: [
        ...(usage.cost > 0 ? [{ label: 'This chat', value: costLabel(usage.cost), strong: true }] : []),
        ...(usage.helpers && usage.helpers.cost > 0 ? [{ label: 'Subagents', value: costLabel(usage.helpers.cost), part: true }] : []),
        ...(usage.last && usage.last.cost > 0 ? [{ label: 'Last reply', value: costLabel(usage.last.cost) }] : []),
      ],
    },
    { title: 'Activity', rows: [...known('Replies', usage.replies), ...known('Tool calls', usage.toolCalls)] },
    { title: 'By model', rows: usage.models.length > 1 ? usage.models.map((model) => ({ label: nameOf(model.model), value: spent(model) })) : [] },
  ]
  return sections.filter((section) => section.rows.length > 0)
}
