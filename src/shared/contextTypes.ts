// What GET /api/conversations/:id/context answers, for the composer's meter.

export type ContextPartId =
  | 'system'
  | 'tools'
  | 'mcp'
  | 'catalog'
  | 'memory'
  | 'instructions'
  | 'files'
  | 'skills'
  | 'summary'
  | 'messages'
  | 'buffer'
  | 'free'

export type ContextItem = {
  label: string
  tokens: number
  /** A file on this computer, by its whole path. */
  path?: string
  /** The app's editor takes it; an imported file is not edited there. */
  editable?: true
  /** Too long: only its start is sent. */
  cut?: true
}

export type ContextPart = {
  id: ContextPartId
  label: string
  tokens: number
  /** What the row is made of, biggest first. */
  items?: ContextItem[]
  /** Files that came with the last reply's tools. In no sum here: what the next request still has of them is in the messages part. */
  joined?: ContextItem[]
  /** Why something is left out, in words for the person. */
  problems?: string[]
}

export type ContextBreakdown = {
  /** The room this chat has: the model's window, or less when Settings compacts sooner. */
  limit: number
  /** The model's own window; 0 when the API does not report one. */
  window: number
  /** Prompt size at which older messages are folded into the summary. */
  compactAt: number
  used: number
  /** Prompt tokens the API counted for the last reply, when that is one request's worth. */
  measured?: number
  parts: ContextPart[]
}
