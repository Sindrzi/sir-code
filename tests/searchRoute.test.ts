import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import type { SearchHit } from '../src/shared/types'
import { mentionToken } from '../src/shared/mentions'
import { ensureSchema } from '../src/worker/db'
import type { AppContext } from '../src/worker/env'
import { search } from '../src/worker/routes/search'
import { memoryD1 } from './d1'

let db: D1Database
beforeEach(async () => {
  db = memoryD1()
  await ensureSchema(db)
  await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c1', 'me', 'Release', 'm', 1, 1)`).run()
})
const save = (id: string, content: string, { role = 'user', kind = '', meta = '', at = 1 } = {}) =>
  db.prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, kind, meta, created_at) VALUES (?, 'me', 'c1', ?, ?, ?, ?, ?)`).bind(id, role, content, kind, meta, at).run()
const find = async (query: string) => {
  const app = new Hono<AppContext>()
  app.use(async (c, next) => {
    c.set('user', { sub: 'me' } as never)
    c.set('db', db)
    await next()
  })
  app.route('/', search)
  return ((await (await app.request(`/?q=${encodeURIComponent(query)}`)).json()) as { items: SearchHit[] }).items
}

test('a hit shows what the person reads, not what is written for the model', async () => {
  await save('n', '# Background task finished\ntask id: task-1\nkind: command\nresult:\nthree tests failed', { kind: 'task' })
  await save('u', `Read ${mentionToken({ kind: 'file', ref: 'docs/the plan.md', label: 'the plan.md' })} first`)
  expect((await find('tests failed')).map((hit) => hit.snippet)).toEqual(['three tests failed'])
  expect((await find('first')).map((hit) => hit.snippet)).toEqual(['Read the plan.md first'])
  expect(await find('task-1')).toEqual([])
  // The chat's name still finds it.
  expect((await find('release')).map((hit) => hit.title)).toEqual(['Release'])
})

test('a reply is searched as it was written, and a typed path whole', async () => {
  await save('a', 'Add @fontsource/inter/400.css to main.tsx', { role: 'assistant' })
  await save('u', 'Open @src/app/main.ts')
  expect((await find('fontsource')).map((hit) => hit.snippet)).toEqual(['Add @fontsource/inter/400.css to main.tsx'])
  expect((await find('src/app')).map((hit) => hit.messageId)).toEqual(['u'])
})

test('a notice is found by the title on its card, and never hides what was said', async () => {
  const meta = JSON.stringify({ taskId: 't', kind: 'command', title: 'npm test', status: 'completed', summary: '', exitCode: 0 })
  await save('said', 'What was the result', {})
  for (let n = 0; n < 201; n++) await save(`n${n}`, '# Background task finished\nsummary: Command "npm test" finished with exit code 0\nresult:\nok', { kind: 'task', meta, at: 2 })
  expect((await find('npm test'))[0]?.snippet).toBe('Command finished · npm test · exit 0 ok')
  expect((await find('result')).map((hit) => hit.messageId)).toEqual(['said'])
})
