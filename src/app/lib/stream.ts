import type { ModelMode } from '../../shared/config'
import type { ChatEvent, ChatKind, InputImage } from '../../shared/types'
import { readError } from './api'
import { send } from './transport'

export type ChatRequest = {
  conversationId?: string
  /** The empty chat this first message was sent from (newChats.ts). The server gives the chat this id. */
  draftId?: string
  content?: string
  /** This message's own id, the same when it is sent again (clientIds.ts). */
  clientId?: string
  /** The id of the queued message this is; it leaves the queue as the reply starts. */
  queued?: string
  model?: string
  regenerate?: boolean
  /** Answer this assistant reply again instead of the last one. */
  replyId?: string
  /** Rewrite this user message and answer it again in place. */
  editMessageId?: string
  effort?: string
  /** Fast or persistent; '' for neither. */
  modelMode?: ModelMode | ''
  /** The most a persistent reply may cost, in dollars; 0 for no limit. */
  costLimit?: number
  approvals?: string
  /** Pictures to show the model with this message. */
  images?: InputImage[]
  /** The project a new chat starts in. */
  projectId?: string
  /** The folder a new chat works in; null means the whole computer. */
  workdir?: string | null
  /** Chat or Code, for a new chat. */
  kind?: ChatKind
  /** Answer once, but leave this exchange out of the context on later turns. */
  aside?: boolean
  /** The message is a condition the chat works for until it is met. */
  goal?: boolean
  /** Draft, save and verify the answer before showing the final one. */
  think?: boolean
  /** Sent from voice mode: the answer will be read aloud. */
  voice?: boolean
}

/**
 * Sends one turn and reads the reply's server-sent events until the server
 * closes the stream. Resolves when the stream ends; rejects with ApiError when
 * the request itself is refused (limit reached, no key, bad input).
 */
/** The clock, timezone and language the model should use for this turn. */
function browserSituation() {
  if (typeof navigator === 'undefined') return undefined
  return {
    now: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: navigator.language,
    languages: Array.isArray(navigator.languages) ? [...navigator.languages] : [],
    platform: navigator.platform,
  }
}

export async function streamChat(body: ChatRequest, options: { signal: AbortSignal; onEvent: (event: ChatEvent) => void }): Promise<void> {
  const response = await send('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ ...body, context: browserSituation() }),
    signal: options.signal,
  })
  if (!response.ok) throw await readError(response)
  await readEvents(response, options.onEvent)
}

/**
 * Joins a reply that is already running, from its beginning. False when the
 * chat is not replying.
 */
export async function streamLive(conversationId: string, options: { signal: AbortSignal; onEvent: (event: ChatEvent) => void }): Promise<boolean> {
  const response = await send(`/chat/live/${encodeURIComponent(conversationId)}`, { signal: options.signal })
  if (!response.ok) throw await readError(response)
  if (response.status === 204) return false
  await readEvents(response, options.onEvent)
  return true
}

async function readEvents(response: Response, onEvent: (event: ChatEvent) => void): Promise<void> {
  if (!response.body) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      let end: number
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const lines = buffer.slice(0, end).split('\n')
        buffer = buffer.slice(end + 2)
        const data = lines
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (data) onEvent(JSON.parse(data) as ChatEvent)
      }
    }
  } finally {
    reader.releaseLock()
  }
}
