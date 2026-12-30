import { describe, expect, test } from 'bun:test'

import app from '../src/worker/index'
import { runSubagentTool } from '../src/worker/subagents'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const setup = async () => {
  const db = memoryD1()
  const env = { DB: db, SIRCODE_LOCAL_KEY: TEST_KEY } as never
  await app.fetch(new Request('http://sir.test/api/projects', { headers: { 'x-sircode-key': TEST_KEY } }), env, { waitUntil() {}, passThroughOnException() {} } as never)
  for (const chat of ['me', 'other']) await db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?1, 'dev-user', ?1, 'gpt-5', 1, 1)`).bind(chat).run()
  await db
    .prepare(`INSERT INTO subagents (id, owner_sub, conversation_id, depth, title, task, model, effort, approvals, status, result, created_at, updated_at) VALUES ('h1', 'dev-user', 'other', 1, 'Old', 'x', 'gpt-5', '', 'auto', 'done', 'secret report', 1, 1)`)
    .run()
  const ctx = { db, env, owner: 'dev-user', conversationId: 'me', depth: 0, maxDepth: 2, model: 'gpt-5', waitUntil() {} } as never
  return { db, ctx }
}

describe('a helper belongs to its chat', () => {
  test.each([
    ['send_subagent_message', { message: 'work' }],
    ['resume_subagent', { task: 'work' }],
    ['stop_subagent', {}],
    ['wait_subagent', { timeout_seconds: 5 }],
    ['delete_subagent', {}],
  ])('%s does not reach a helper of another chat', async (name, input) => {
    const { db, ctx } = await setup()
    const outcome = await runSubagentTool(ctx, name, { id: 'h1', ...input })
    expect(outcome?.error).toContain('no subagent with id "h1"')
    expect((await db.prepare(`SELECT status FROM subagents WHERE id = 'h1'`).first<{ status: string }>())?.status).toBe('done')
  })
})
