// A lock in the database, for work that only one request may do at a time.
// Requests share no memory that would do. Who holds it says so every few
// seconds, however long the work takes; a stop frees it soon after.

import { now } from './db'
import { pause } from './replyRegistry'

type Lock = {
  table: 'chatgpt_accounts' | 'opencode_accounts' | 'key_moves'
  column: 'renewing_at' | 'running_at'
  owner: string
  /** The row's `updated_at` as it was read: a row that changed since is not locked. */
  seen?: number
}

/** A holder that was silent for this long has died. */
export const LOCK_ENDS = 15_000

/** Whether somebody holds a lock with this sign now. */
export const isHeld = (at: number) => at >= now() - LOCK_ENDS

/**
 * Does something with the database once its file is free. While cleanDatabase
 * (electron/) writes the file anew, D1 refuses at once: writes with the first
 * two of these, reads with the third. Only for work that may be done twice.
 */
export async function whenFree<T>(work: () => Promise<T>, wait = 15_000): Promise<T> {
  const until = now() + wait
  for (;;) {
    try {
      return await work()
    } catch (error) {
      if (now() > until || !/database is locked|SQLITE_BUSY|session commit token/.test(String((error as Error | null)?.message))) throw error
    }
    await pause(100)
  }
}

/** Takes the lock and gives what releases it, or null when somebody has it. */
export async function takeLock(db: D1Database, { table, column, owner, seen }: Lock, beat = 4_000): Promise<(() => Promise<void>) | null> {
  let mine = now()
  const taken = await db
    .prepare(`UPDATE ${table} SET ${column} = ? WHERE owner_sub = ? AND ${column} < ?${seen === undefined ? '' : ' AND updated_at = ?'}`)
    .bind(mine, owner, mine - LOCK_ENDS, ...(seen === undefined ? [] : [seen]))
    .run()
  if (!taken.meta.changes) return null
  /** Only while it is still held: after a long sleep of the computer it may be somebody else's. */
  const set = async (next: number) => {
    const { meta } = await db.prepare(`UPDATE ${table} SET ${column} = ? WHERE owner_sub = ? AND ${column} = ?`).bind(next, owner, mine).run()
    if (meta.changes) mine = next
  }
  let last: Promise<void> = Promise.resolve()
  const timer = setInterval(() => (last = last.then(() => set(now())).catch(() => {})), beat)
  return async () => {
    clearInterval(timer)
    await last
    await set(0)
  }
}
