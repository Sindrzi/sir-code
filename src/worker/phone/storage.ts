// The database of an agent that works in the phone, in the shape the cloud's
// objects give theirs. As there, all that is written before the code waits for
// something is kept in one go: on a phone each write on its own takes a while.

import type { Database } from '@sqlite.org/sqlite-wasm'

import type { AccountStorage } from '../cloud/accountApp'

type Row = SqlStorageValue[]

/** What leaves the database as it was. */
const READS = /^\s*(?:SELECT|PRAGMA|EXPLAIN)\b/i

const given = (value: unknown): SqlStorageValue => {
  if (typeof value === 'bigint') return Number(value)
  if (value instanceof Uint8Array) return (value.byteLength === value.buffer.byteLength ? value.buffer : value.slice().buffer) as ArrayBuffer
  return value as SqlStorageValue
}

/** `later` runs its work once the running code has come to its end. `failed` hears of changes that could not be kept. */
export function storageOver(db: Database, { later, failed }: { later(work: () => void): void; failed(error: unknown): void }): AccountStorage & { settle(): void } {
  let open = false
  const settle = () => {
    if (!open) return
    open = false
    try {
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // SQLite had given up the whole of it by itself.
      }
      failed(error)
    }
  }
  const begin = () => {
    if (open) return
    db.exec('BEGIN')
    open = true
    later(settle)
  }

  function exec(query: string, ...args: unknown[]) {
    if (!READS.test(query)) begin()
    const names: string[] = []
    const rows: Row[] = []
    db.exec({ sql: query, ...(args.length ? { bind: args as never } : {}), rowMode: 'array', columnNames: names, resultRows: rows as never })
    for (const row of rows) for (let at = 0; at < row.length; at++) row[at] = given(row[at])
    const object = (row: Row) => Object.fromEntries(names.map((name, at) => [name, row[at]]))
    return {
      columnNames: names,
      rowsRead: rows.length,
      rowsWritten: 0,
      toArray: () => rows.map(object),
      one: () => {
        if (rows.length !== 1) throw new Error(`Expected one row and got ${rows.length}.`)
        return object(rows[0]!)
      },
      raw: () => rows.values(),
      [Symbol.iterator]: () => rows.map(object).values(),
    }
  }

  return {
    sql: { exec } as unknown as SqlStorage,
    transactionSync(work) {
      begin()
      return db.savepoint(work)
    },
    settle,
  }
}
