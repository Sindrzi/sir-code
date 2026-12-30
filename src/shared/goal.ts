// A goal for a chat: the agent goes on, reply after reply, until a judge finds
// in the conversation that the condition is met. Shared by the Worker, which
// keeps it, and the app, which shows it.

import type { Undelivered } from './taskNotice'

export type GoalStatus = 'active' | 'paused' | 'met' | 'impossible' | 'cleared'

export type Goal = {
  conversationId: string
  condition: string
  status: GoalStatus
  /** What the judge said last, or why the goal is paused. */
  reason: string
  turns: number
  /** What the chat has spent since the goal began, its helpers and the judge included. */
  tokens: number
  startedAt: number
  endedAt: number | null
  /** The judge is reading the conversation right now. */
  judging?: boolean
}

export type Verdict = { verdict: 'met' | 'not_yet' | 'impossible'; reason: string }

export const MAX_GOAL_CHARS = 4_000

const END = new Set(['clear', 'stop', 'off', 'reset', 'none', 'cancel'])

/** What `/goal …` asks for. */
export function goalCommand(arg: string): { action: 'show' | 'end' } | { action: 'set'; condition: string } | { error: string } {
  const text = arg.trim()
  if (!text) return { action: 'show' }
  if (END.has(text.toLowerCase())) return { action: 'end' }
  const wrong = goalError(text)
  return wrong ? { error: wrong } : { action: 'set', condition: text }
}

export const goalError = (condition: string): string | null =>
  !condition.trim()
    ? 'Say what should be true when the goal is met.'
    : condition.trim().length > MAX_GOAL_CHARS
      ? `A goal can be up to ${MAX_GOAL_CHARS.toLocaleString('en-US')} characters.`
      : null

/** A row the goal wrote into the chat. */
export type GoalNoticeMeta = {
  goal: 'set' | 'not_yet' | 'met' | 'impossible' | 'check_in' | 'resumed'
  reason: string
  /** The goal it belongs to, and the state of it the row was written in; not in an imported chat. */
  goalId?: string
  version?: string
  undelivered?: Undelivered
}

const LABEL: Record<GoalNoticeMeta['goal'], string> = {
  set: 'Goal set',
  not_yet: 'Goal not met yet',
  met: 'Goal met',
  impossible: 'Goal cannot be met',
  check_in: 'Goal is waiting for background work',
  resumed: 'Going on with the goal',
}

/** The card's one line, e.g. `Goal not met yet: two tests still fail`. */
export function goalLabel(meta: GoalNoticeMeta): string {
  const reason = meta.reason.replace(/\s+/g, ' ').trim()
  return reason ? `${LABEL[meta.goal]}: ${reason}` : LABEL[meta.goal]
}

/** What an opened card shows: the whole reason, or the work it waits for, without what is written for the model. */
export const goalBody = (content: string, meta: unknown): string => {
  const reason = meta && typeof meta === 'object' && 'reason' in meta ? String(meta.reason).trim() : ''
  return reason || content.split('\n').filter((line) => line.startsWith('- ')).join('\n')
}

const span = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`
}

const STATUS: Record<GoalStatus, string> = { active: 'active', paused: 'paused', met: 'met', impossible: 'cannot be met', cleared: 'ended' }

/** `Goal active · 12 min · 4 turns` */
export const goalLine = (goal: Goal, now: number): string =>
  `Goal ${STATUS[goal.status]} · ${span((goal.endedAt ?? now) - goal.startedAt)} · ${goal.turns} ${goal.turns === 1 ? 'turn' : 'turns'}`
