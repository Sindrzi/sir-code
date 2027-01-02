// Chat or Code: what a new chat starts as. The last choice is a preference of
// this browser; a chat that has begun keeps its own. In the cloud there is no
// computer to work on, so every new chat is in Chat mode.

import type { ChatKind } from '../../shared/types'
import { noComputer } from './transport'

const KEY = 'sircode:chat-kind'

export const readChatKind = (): ChatKind => (noComputer() || globalThis.localStorage?.getItem(KEY) === 'chat' ? 'chat' : 'code')
export const writeChatKind = (kind: ChatKind): void => localStorage.setItem(KEY, kind)
