// Without a computer a reply can lose its process in the middle: the service
// starts again or lets the work go because no phone was there, or Android ends
// the app that the agent works in. What the reply had done is in its chat by
// then (replyDrafts.ts). The chat goes on from it by itself, as it would after
// “continue”, when a phone is there again.

import type { TaskNoticeMeta } from '../shared/taskNotice'
import { deliverToChat, type TaskRuntime } from './backgroundTasks'

export const WAITED = 'Went on after the app was closed'
export const CUT = 'Went on after an interruption'
/** A reply that ends its process each time must not do so for ever. */
const TRIES = 3

const words = (waited: boolean) => `# Note from the app, not from the person
${waited ? 'The person closed the app while you worked, so your reply was paused. They are back.' : 'Your reply was interrupted by a restart.'} Go on with the task exactly where the reply above stops, without repeating what it says and without mentioning this note. A call marked as cut off has an unknown result: look what it did before you repeat it. A question or an approval that was open has to be asked again.`

/** How many times in a row the chat was cut off and went on by itself. */
async function cutInARow(db: D1Database, owner: string, chat: string): Promise<number> {
  const rows = (await db.prepare(`SELECT role, interrupted, meta FROM messages WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 40`).bind(owner, chat).all<{ role: string; interrupted: number; meta: string | null }>()).results
  let times = 0
  for (const row of rows) {
    if (row.role === 'assistant') {
      if (!row.interrupted) break
      continue
    }
    const meta = row.meta ? (JSON.parse(row.meta) as Partial<TaskNoticeMeta>) : {}
    if (meta.kind !== 'resumed') break
    if (meta.title === CUT) times++
  }
  return times
}

export async function goOn(runtime: TaskRuntime, chats: string[], waited: boolean): Promise<void> {
  const { db, owner } = runtime
  for (const chat of chats) {
    try {
      if (!waited && (await cutInARow(db, owner, chat)) >= TRIES) continue
      await deliverToChat(runtime, chat, { kind: 'task', content: words(waited), meta: { taskId: chat, kind: 'resumed', title: waited ? WAITED : CUT, status: 'completed', summary: '' } })
    } catch (error) {
      console.error('Could not go on with a chat', error)
    }
  }
}
