// The folder each chat has for itself: what the person attached there and what
// its tools made without being given a path. It is <workspace>/chats/<chat id>,
// whatever folder the chat works in, and goes when the chat is deleted. Code
// and documents belong in the folder the chat works in, never here.
//
// Used by the Worker and, as plain imports, by the desktop service.

const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const IS_ID = new RegExp(`^${ID}$`, 'i')
const PLACE = new RegExp(String.raw`(?:^|[\\/])chats[\\/](${ID})(?=[\\/]|$)`, 'i')
const STARTS = new RegExp(String.raw`^(?:\.[\\/])?chats[\\/]${ID}(?=[\\/]|$)`, 'i')
/** Where every chat of a folder once put these together. Nobody can tell any more whose they are. */
const PILE = /(?:^|[\\/])\.sircode[\\/](?:attachments|images|audio|analysis|screenshots|outputs|think|tasks)(?=[\\/]|$)/i

export const isChatId = (value: unknown): value is string => typeof value === 'string' && IS_ID.test(value)

/** The chat's folder as every tool takes it: this start always means the workspace. Null for what is no chat. */
export const chatPlace = (chat: string | null | undefined): string | null => (isChatId(chat) ? `chats/${chat.toLowerCase()}` : null)

/** Whether a relative path leads into the folder of a chat. */
export const isChatPlace = (path: string): boolean => STARTS.test(path)

/** The chat a file belongs to; '' when it is one of the old shared piles, null when it is no chat's. */
export const chatOfFile = (path: string): string | null => PLACE.exec(path)?.[1].toLowerCase() ?? (PILE.test(path) ? '' : null)

/** Whether a search on behalf of `chat` leaves this file or folder out. */
export const isOthers = (path: string, chat: string): boolean => {
  const owner = chatOfFile(path)
  return owner !== null && owner !== chat.toLowerCase()
}
