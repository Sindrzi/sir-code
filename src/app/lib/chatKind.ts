// Chat or Code: what a new chat starts as. The last choice is a preference of
// this browser; a chat that has begun keeps its own.

import type { ChatKind } from '../../shared/types'

const KEY = 'sircode:chat-kind'

export const readChatKind = (): ChatKind => (globalThis.localStorage?.getItem(KEY) === 'chat' ? 'chat' : 'code')
export const writeChatKind = (kind: ChatKind): void => localStorage.setItem(KEY, kind)
