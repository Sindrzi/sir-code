type Chat = string | Uint8Array
export function partsOf(given: Chat): { more: Record<string, unknown>; file: { chat: Record<string, unknown>; messages: Record<string, unknown>[] } }
export function fuller(here: Chat, there: Chat): 'here' | 'there' | null
