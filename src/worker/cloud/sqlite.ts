// The app's database calls over an object's own SQLite, which answers at once
// and not with a promise. Only what the app uses of D1.

/** What SQLite counts only for these; after anything else it still holds the count before. */
const CHANGES = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i

const taken = (value: unknown): SqlStorageValue => {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer
  if (value === undefined) throw new TypeError('D1_TYPE_ERROR: undefined is not a value for the database.')
  return value as SqlStorageValue
}

export function d1Over(storage: Pick<DurableObjectStorage, 'sql' | 'transactionSync'>): D1Database {
  const { sql } = storage
  const prepare = (query: string, args: SqlStorageValue[] = []) => {
    const now = () => {
      const before = CHANGES.test(query) ? totalChanges() : 0
      const cursor = sql.exec(query, ...args)
      const results = cursor.toArray()
      const changes = CHANGES.test(query) && totalChanges() > before ? Number(sql.exec('SELECT changes() AS n').one().n) : 0
      return { success: true as const, results, meta: { changes, rows_read: cursor.rowsRead, rows_written: cursor.rowsWritten } }
    }
    return {
      bind: (...values: unknown[]) => prepare(query, values.map(taken)),
      now,
      all: async () => now(),
      run: async () => now(),
      first: async (column?: string) => {
        const [row] = now().results
        return row ? (column === undefined ? row : row[column]) : null
      },
      raw: async () => [...sql.exec(query, ...args).raw()],
    }
  }
  const totalChanges = () => Number(sql.exec('SELECT total_changes() AS n').one().n)
  return {
    prepare: (query: string) => prepare(query),
    // All of them or none, as in D1.
    batch: async (statements: ReturnType<typeof prepare>[]) => storage.transactionSync(() => statements.map((statement) => statement.now())),
  } as unknown as D1Database
}
