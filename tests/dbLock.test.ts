import { expect, setSystemTime, test } from 'bun:test'

import { ensureSchema } from '../src/worker/db'
import { LOCK_ENDS, takeLock } from '../src/worker/dbLock'
import { memoryD1 } from './d1'

const LOCK = { table: 'key_moves', column: 'running_at', owner: 'o' } as const

test('a lock stays held while its work goes on, and only its holder releases it', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  await db.prepare(`INSERT INTO key_moves (owner_sub) VALUES ('o')`).run()
  const at = async () => (await db.prepare(`SELECT running_at FROM key_moves`).first<{ running_at: number }>())!.running_at
  const until = async (is: (value: number) => boolean) => {
    while (!is(await at())) await new Promise((resolve) => setTimeout(resolve, 1))
  }
  try {
    const release = (await takeLock(db, LOCK, 5))!
    const first = await at()
    setSystemTime(Date.now() + LOCK_ENDS - 1_000)
    await until((value) => value > first)
    setSystemTime(Date.now() + LOCK_ENDS - 1_000)
    expect(await takeLock(db, LOCK)).toBeNull()
    await release()
    expect(await at()).toBe(0)
    // One that slept too long loses it, and does not take it from the next.
    const slept = (await takeLock(db, LOCK, 1_000_000))!
    setSystemTime(Date.now() + LOCK_ENDS + 1_000)
    const next = (await takeLock(db, LOCK, 1_000_000))!
    const held = await at()
    await slept()
    expect(await at()).toBe(held)
    await next()
    expect(await at()).toBe(0)
  } finally {
    setSystemTime()
  }
})
