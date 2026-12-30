// A D1Database over bun's SQLite, enough for the queries under test.
import { Database } from 'bun:sqlite'

/** In memory, or in a file with a write-ahead log like the app's own. */
export function memoryD1(file = ':memory:'): D1Database {
  const sqlite = new Database(file)
  if (file !== ':memory:') sqlite.exec('PRAGMA journal_mode = WAL')
  const prepare = (sql: string, args: unknown[] = []) => {
    const all = () => sqlite.query(sql).all(...(args as never[]))
    return {
      bind: (...next: unknown[]) => prepare(sql, next),
      all: async () => ({ results: all() }),
      first: async () => all()[0] ?? null,
      run: async () => ({ meta: { changes: sqlite.query(sql).run(...(args as never[])).changes } }),
    }
  }
  return {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      const results = []
      for (const statement of statements) results.push(await statement.all())
      return results
    },
  } as unknown as D1Database
}
