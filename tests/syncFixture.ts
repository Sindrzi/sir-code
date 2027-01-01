// A computer for the tests of the sync: the app's own routes over a database in memory.
import { Hono } from 'hono'

// @ts-expect-error plain ESM module of the desktop app
import { localChats } from '../electron/sync/chats.mjs'
import { DEFAULT_MODEL } from '../src/shared/config'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { sync } from '../src/worker/routes/sync'
import { memoryD1 } from './d1'

export const START = Date.parse('2026-12-01T10:00:00Z')

export async function computer() {
  const db = memoryD1()
  await ensureSchema(db)
  const env = { OPENAI_API_KEY: 'sk-x', SIRCODE_FILES_URL: 'http://127.0.0.1:1' } as Env
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' })
    await next()
  })
  app.route('/sync', sync)
  const waits: Promise<unknown>[] = []
  const ctx = { waitUntil: (promise: Promise<unknown>) => void waits.push(promise), passThroughOnException() {}, props: {} } as unknown as ExecutionContext
  const insert = (table: string, row: Record<string, unknown>) =>
    db
      .prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`)
      .bind(...Object.values(row))
      .run()
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run()
  const rows = async <T = any>(sql: string, ...args: unknown[]) => (await db.prepare(sql).bind(...args).all<T>()).results
  let at = START
  /** localRequest of electron/remote/request.mjs, without the way over the network. */
  const request = async (path: string, init?: RequestInit) => app.request(path, init, env, ctx)
  return {
    db,
    env,
    request,
    insert,
    run,
    rows,
    chats: localChats(request),
    chat: (id: string, over: object = {}) => insert('conversations', { id, owner_sub: 'me', title: id, model: DEFAULT_MODEL, created_at: START, updated_at: START, ...over }),
    async say(chat: string, id: string, content: string, over: object = {}) {
      at += 1_000
      await insert('messages', { id, owner_sub: 'me', conversation_id: chat, role: 'user', content, model: null, created_at: at, ...over })
      await run(`UPDATE conversations SET updated_at = ? WHERE id = ?`, at, chat)
    },
    said: async (chat: string) => (await rows<{ content: string }>(`SELECT content FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid`, chat)).map((row) => row.content),
    titles: async () => (await rows<{ title: string }>(`SELECT title FROM conversations ORDER BY title`)).map((row) => row.title),
  }
}
export type Computer = Awaited<ReturnType<typeof computer>>
