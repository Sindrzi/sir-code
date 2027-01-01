// What an account has used today, by UTC days, as the limits of the free
// service are counted.

export type Daily = {
  /** Counts one more, or answers false when the day has no more. */
  take(what: string, limit: number): boolean
  used(what: string): number
}

const today = () => new Date().toISOString().slice(0, 10)
export const nextDay = () => new Date().setUTCHours(24, 0, 0, 0)

export function dailyIn({ sql }: DurableObjectStorage): Daily {
  sql.exec('CREATE TABLE IF NOT EXISTS cloud_days (what TEXT PRIMARY KEY, day TEXT NOT NULL, used INTEGER NOT NULL) WITHOUT ROWID')
  const used = (what: string) => Number(sql.exec('SELECT used FROM cloud_days WHERE what = ? AND day = ?', what, today()).toArray()[0]?.used ?? 0)
  return {
    used,
    take(what, limit) {
      const before = used(what)
      if (before >= limit) return false
      sql.exec('INSERT OR REPLACE INTO cloud_days (what, day, used) VALUES (?, ?, ?)', what, today(), before + 1)
      return true
    },
  }
}
