import { beforeAll, expect, test } from 'bun:test'

import { parseSlashCommand } from '../src/shared/commands'
import { hottestLimit } from '../src/app/lib/usageReport'
import { ensureSchema, saveUsage } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import { builtinUsageUrl, readLimits } from '../src/worker/planLimits'
import { saveSideUsage } from '../src/worker/sideUsage'
import { conversationUsage, runUsageTool } from '../src/worker/usage'
import { usageReport } from '../src/worker/usageReport'
import { memoryD1 } from './d1'

const NOW = Date.now()
const HOUR = 3_600_000
const db = memoryD1()
const env = { DB: db, OPENAI_BASE_URL: 'http://127.0.0.1:9' } as unknown as Env
const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run()
const chat = (id: string, at: number, title = id) => run(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?, 'me', ?, 'glm-5.3', ?, ?)`, id, title, at, at)
const reply = async (id: string, conversation: string, at: number, prompt: number, tools: unknown[] = []) => {
  await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at) VALUES (?, 'me', ?, 'assistant', 'ok', 'glm-5.3', ?)`, id, conversation, at)
  await run(`INSERT INTO message_meta (message_id, owner_sub, tools) VALUES (?, 'me', ?)`, id, JSON.stringify(tools))
  await saveUsage(db, 'me', id, 'glm-5.3', { prompt, completion: 0 }, 0, { calls: tools.length, tokens: 0, requests: [{ prompt, completion: 0 }] })
}
const report = () => usageReport(env, db, 'me', { chat: 'a', day: NOW - 2 * HOUR, week: NOW - 48 * HOUR, month: NOW - 20 * 24 * HOUR })

beforeAll(async () => {
  await ensureSchema(db)
  await chat('a', NOW - 30 * HOUR, 'Login page')
  await reply('r1', 'a', NOW - HOUR, 60_000, [{ name: 'read_file', output: 'x'.repeat(80_000) }, { name: 'read_file', output: 'y'.repeat(4) }])
  await reply('r2', 'a', NOW - 26 * HOUR, 20_000)
  await saveSideUsage(db, 'me', { id: 'run1', conversationId: 'a', kind: 'helper', refId: 'h', title: 'General', model: 'glm-5.3' }, { prompt: 25_000, completion: 0 }, 0)
  await saveSideUsage(db, 'me', { id: 'run1', conversationId: 'a', kind: 'helper', refId: 'h', title: 'General', model: 'glm-5.3' }, { prompt: 15_000, completion: 0 }, 0)
  // An older reply: nothing says how its count was made.
  await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at) VALUES ('old', 'me', 'a', 'assistant', 'ok', 'glm-5.3', ?)`, NOW - 28 * HOUR)
  await run(`INSERT INTO message_usage (message_id, owner_sub, model, prompt_tokens) VALUES ('old', 'me', 'glm-5.3', 9000000)`)
  // A copy of the chat: its replies were paid for once.
  await chat('copy', NOW - 60_000)
  await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at) VALUES ('r1-copy', 'me', 'copy', 'assistant', 'ok', 'glm-5.3', ?)`, NOW - HOUR)
  await run(`INSERT INTO message_usage (message_id, owner_sub, model, prompt_tokens, requests) VALUES ('r1-copy', 'me', 'glm-5.3', 60000, 1)`)
  // Someone else's.
  await run(`INSERT INTO side_usage (id, owner_sub, conversation_id, kind, model, prompt_tokens, created_at) VALUES ('x', 'you', 'z', 'helper', 'glm-5.3', 5, ?)`, NOW)
})

test('each period adds up replies and subagents, once, and without older counts', async () => {
  const result = await report()
  expect(result.today).toMatchObject({ tokens: 100_000, replies: 1, input: 100_000, unpriced: true })
  expect(result.week).toMatchObject({ tokens: 120_000, replies: 2 })
  expect(result.month.tokens).toBe(120_000)
  expect(result.chat).toMatchObject({ tokens: 120_000, replies: 2 })
  expect(Math.abs(result.countedSince - NOW)).toBeLessThan(120_000)
})

test('the last day names the subagent and the tool', async () => {
  const { day } = (await report()).insights
  const share = (id: string) => day.contributors.find((item) => item.id === id)?.percent
  expect(share('helper:general')).toBeCloseTo(40)
  // 80,000 characters are about 20,000 tokens.
  expect(share('tool-results')).toBeCloseTo(20, 0)
})

test('a subagent run is one row, and part of its chat’s total', async () => {
  expect(await db.prepare(`SELECT requests, prompt_tokens FROM side_usage WHERE id = 'run1'`).first<Record<string, number>>()).toEqual({ requests: 2, prompt_tokens: 40_000 })
  const usage = (await conversationUsage(db, 'me', 'a', async () => 0))!
  expect(usage.helpers).toEqual({ runs: 1, tokens: 40_000, cost: 0 })
  expect(usage.replaced).toBeNull()
  expect(usage.uncertain).toBe(true)
})

test('a regenerated reply stays in the period', async () => {
  await reply('gone', 'a', NOW - HOUR, 30_000)
  await run(`UPDATE message_usage SET conversation_id = 'a', spent_at = ? WHERE message_id = 'gone'`, NOW - HOUR)
  await run(`DELETE FROM messages WHERE id = 'gone'`)
  const result = await report()
  expect(result.today).toMatchObject({ tokens: 130_000, replies: 1 })
  expect(result.insights.day.contributors.some((item) => item.id === 'replaced')).toBe(true)
})

test('the usage tool answers with the same report', async () => {
  const answer = await runUsageTool(db, 'me', 'chat_usage', { explain: true }, { env, conversationId: 'a' })
  const body = JSON.parse(answer!.output!) as { last24Hours: { contributors: { label: string }[] }; planLimits: unknown }
  expect(body.last24Hours.contributors.map((item) => item.label)).toContain('Subagent “General”')
  expect(body.planLimits).toBeNull()
  const plain = JSON.parse((await runUsageTool(db, 'me', 'chat_usage', {}))!.output!) as { totals: Record<string, number> }
  expect(plain.totals.subagentTokens).toBe(40_000)
})

test('plan limits are read, and only what is there', () => {
  const body = { usage: { rolling: { status: 'ok', percent: 30, resetsAt: '2026-12-22T10:00:00Z' }, weekly: { status: 'ok', percent: 104.2, resetsAt: 'soon' }, monthly: { status: 'none' } } }
  expect(readLimits(body)).toEqual([
    { id: 'rolling', label: '5-hour limit', percent: 30, resetsAt: Date.UTC(2026, 11, 22, 10) },
    { id: 'weekly', label: 'Weekly limit', percent: 100, resetsAt: null },
  ])
  for (const bad of [null, {}, { usage: null }, { usage: { rolling: { percent: 'x' } } }]) expect(readLimits(bad)).toEqual([])
})

test('the built-in key goes to OpenCode and nowhere else', () => {
  expect(builtinUsageUrl(undefined)).toBe('https://opencode.ai/inference/go/v1/usage')
  expect(builtinUsageUrl('https://opencode.ai/zen/go/v1')).toBe('https://opencode.ai/inference/go/v1/usage')
  for (const other of ['http://opencode.ai/v1', 'https://opencode.ai.evil.com/v1', 'https://evil.com/opencode.ai', 'https://opencode.ai:8443/v1', 'https://api.openai.com/v1', 'nonsense']) expect(builtinUsageUrl(other)).toBeNull()
})

test('one hint, for the fullest limit past 80%', () => {
  const at = (rolling: number, weekly: number) => ({ plan: 'OpenCode Go', limits: [{ id: 'rolling' as const, label: '5-hour limit', percent: rolling, resetsAt: null }, { id: 'weekly' as const, label: 'Weekly limit', percent: weekly, resetsAt: null }] })
  expect(hottestLimit(null)).toBeNull()
  expect(hottestLimit(at(79, 10))).toBeNull()
  expect(hottestLimit(at(81, 92))!.id).toBe('weekly')
})

test('/usage and its longer name', () => {
  expect(parseSlashCommand('/usage')?.command.name).toBe('usage')
  expect(parseSlashCommand('/explain-usage')?.command.name).toBe('usage')
  expect(parseSlashCommand('/Explain-Usage week')).toMatchObject({ command: { name: 'usage' }, arg: 'week' })
  for (const text of ['/usage-', '/-usage', '/explain--usage', '/explain', '/usr/bin/env', '/usage/x', '/clear-all']) expect(parseSlashCommand(text)).toBeNull()
})
