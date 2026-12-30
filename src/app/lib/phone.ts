import type { Notice } from './platform'
import type { RunningReply } from './turn'

/** What the back button does now. `depth` counts the pages opened in this run. */
export function backStep({ covered, path, depth }: { covered: boolean; path: string; depth: number }): 'close' | 'back' | 'home' | 'leave' {
  if (covered) return 'close'
  if (depth > 0) return 'back'
  return path === '/' ? 'leave' : 'home'
}

/** What to say when the replies went from `before` to `now` and nobody was looking. */
export function replyNotices(before: RunningReply[], now: RunningReply[], title: (conversationId: string) => string | undefined): Notice[] {
  const notice = ({ conversationId }: RunningReply, body: string): Notice => ({ title: title(conversationId) ?? 'Your chat', body, conversationId })
  const find = (list: RunningReply[], reply: RunningReply) => list.find((item) => item.replyId === reply.replyId)
  return [
    ...now.filter((reply) => reply.waiting && !find(before, reply)?.waiting).map((reply) => notice(reply, 'Waiting for your answer.')),
    ...before.filter((reply) => !find(now, reply)).map((reply) => notice(reply, 'The reply is ready.')),
  ]
}

// A share can open the app on any page, or start it. The photos wait here
// until a composer can take them.
let waiting: File[] = []
let taker: ((files: File[]) => void) | null = null

export function offerFiles(files: File[]): void {
  if (taker) taker(files)
  else waiting.push(...files)
}

/** Gives files to the message box that is open; without one they go nowhere. */
export const giveFiles = (files: File[]): void => taker?.(files)

export function onOfferedFiles(listener: (files: File[]) => void): () => void {
  taker = listener
  const files = waiting
  waiting = []
  if (files.length) listener(files)
  return () => {
    if (taker === listener) taker = null
  }
}
