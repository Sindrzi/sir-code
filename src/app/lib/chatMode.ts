// Tells the server which mode the person chose in a chat, so the reply and the
// helpers that work there have it from their next call.

import { worksAlone } from '../../shared/config'
import type { ApprovalMode } from '../../shared/config'
import { api } from './api'

/**
 * Auto also answers an open question with yes. Shift+Tab passes it on the way
 * from Ask to Plan, so it counts once the person has stayed on it this long.
 */
const AUTO_WAITS = 700

const waiting = new Map<string, ReturnType<typeof setTimeout>>()
const sending = new Map<string, Promise<void>>()

/** Sends a choice; a later one for the same chat always arrives after it. */
export function pickMode(conversationId: string, mode: ApprovalMode, onError: (error: unknown) => void): void {
  clearTimeout(waiting.get(conversationId))
  waiting.delete(conversationId)
  const post = () => {
    waiting.delete(conversationId)
    const sent: Promise<void> = (sending.get(conversationId) ?? Promise.resolve())
      .then(() => api(`/conversations/${conversationId}/approvals`, { method: 'POST', json: { mode } }))
      .then(() => {}, onError)
      .finally(() => {
        if (sending.get(conversationId) === sent) sending.delete(conversationId)
      })
    sending.set(conversationId, sent)
  }
  if (worksAlone(mode)) waiting.set(conversationId, setTimeout(post, AUTO_WAITS))
  else post()
}

/** The last mode chosen in a chat since its last message went out. A new chat has no id to send it to yet. */
const held = new Map<string, ApprovalMode>()
export const holdMode = (chat: string, mode: ApprovalMode): void => void held.set(chat, mode)
export const heldMode = (chat: string): ApprovalMode | undefined => held.get(chat)
export const dropHeldMode = (chat: string): void => void held.delete(chat)
