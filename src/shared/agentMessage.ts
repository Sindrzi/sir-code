// A message one chat or helper sent to another, as the chat shows it. Shared by
// the Worker, which writes it, and the app, which draws it like a tool card.

import type { Undelivered } from './taskNotice'

export type AgentMessageMeta = {
  from: { kind: 'chat' | 'subagent'; id: string; title: string }
  /** Why the agent was not woken for it. */
  undelivered?: Undelivered
}

/** The card's one line, e.g. `Message from Subagent “General”`. */
export function messageLabel(kind: 'chat' | 'subagent', title: string): string {
  return `Message from ${kind === 'subagent' ? 'Subagent' : 'Chat'} “${title.trim().replace(/\s+/g, ' ')}”`
}
