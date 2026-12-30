import type { Conversation } from '../../shared/types'
import type { Turn } from './turn'

export type ChatState = 'working' | 'approval' | null

/**
 * What a chat is doing, for its row in the sidebar. A reply this window is
 * following is newer than the list, so it decides; otherwise the server does.
 */
export function chatState(
  conversation: Pick<Conversation, 'working' | 'needsApproval'>,
  turn: Pick<Turn, 'status' | 'approval'> | undefined,
): ChatState {
  if (turn && turn.status !== 'error') return turn.approval ? 'approval' : 'working'
  return conversation.needsApproval ? 'approval' : conversation.working ? 'working' : null
}
