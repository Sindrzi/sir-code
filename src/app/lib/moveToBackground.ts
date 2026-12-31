// Moving a running tool call to the background: which calls can go, and the
// request that lets one go. The reply then carries on without waiting for it.

import { useSyncExternalStore } from 'react'

import type { ToolCall } from '../../shared/types'
import { NO_BACKGROUND } from '../../worker/callOptions'
import { api, ApiError } from './api'
import type { Turn } from './turn'

/** Waiting for a helper cannot start in the background, but the wait can be let go. */
export const canMoveToBackground = (tool: ToolCall): boolean =>
  tool.status === 'running' &&
  (tool.name === 'wait_subagent' || !NO_BACKGROUND.has(tool.name)) &&
  (tool.input as { run_in_background?: unknown } | null | undefined)?.run_in_background !== true

/** The running call that started last, or null when nothing can be moved. */
export function newestRunningCall(
  turn: Pick<Turn, 'assistantMessageId' | 'activity' | 'approval' | 'status'>,
  skip: (tool: ToolCall) => boolean = () => false,
): ToolCall | null {
  // While the person is being asked, the call is held, not running.
  if (!turn.assistantMessageId || turn.approval || turn.status === 'error') return null
  for (const step of [...turn.activity].reverse()) {
    if (step.kind === 'tool' && canMoveToBackground(step.tool) && !skip(step.tool)) return step.tool
  }
  return null
}

export const isMac = (): boolean => typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform)

/** Ctrl+B, or Cmd+B on a Mac, where Ctrl+B moves the caret. */
export const isMoveShortcut = (
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat'>,
  mac: boolean,
): boolean =>
  event.key.toLowerCase() === 'b' &&
  (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
  !event.shiftKey &&
  !event.altKey &&
  !event.repeat

// Calls already asked to move. One stays here once the server agreed, until
// its result arrives, so neither the button nor the shortcut asks twice.
let requested: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
const keyOf = (replyId: string, callId: string) => `${replyId}:${callId}`
const mark = (key: string, on: boolean) => {
  const next = new Set(requested)
  if (on) next.add(key)
  else next.delete(key)
  requested = next
  listeners.forEach((listener) => listener())
}

export const isMoving = (replyId: string, callId: string): boolean => requested.has(keyOf(replyId, callId))

export function useIsMoving(replyId: string | null | undefined, callId: string): boolean {
  const read = () => Boolean(replyId) && isMoving(replyId!, callId)
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    read,
    read,
  )
}

/** Asks the reply to let go of a call, or of a whole group. Rejects with a message to show. */
export async function moveToBackground(replyId: string, callId: string, batch = false): Promise<void> {
  if (isMoving(replyId, callId)) return
  const key = keyOf(replyId, callId)
  mark(key, true)
  try {
    await api<{ ok: true }>('/tasks/detach', { method: 'POST', json: batch ? { replyId, batch: callId } : { replyId, callId } })
  } catch (error) {
    mark(key, false)
    if (error instanceof ApiError && error.status === 409) throw new Error('This can no longer be moved to the background.')
    throw new Error('Could not move this to the background.')
  }
}
