// What was paid for is counted and kept, whichever API answers: a reply that is
// stopped or steered, an answer cut at its length, and calls that cannot be used.
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { complete, type Piece } from '../src/worker/ai'
import { startTask } from '../src/worker/backgroundTasks'
import { repliesToday } from '../src/worker/db'
import { getGoal, setGoal } from '../src/worker/goals'
import { replies } from '../src/worker/replyRegistry'
import { runSubagentTool, stopHelper } from '../src/worker/subagents'
import { conversationUsage } from '../src/worker/usage'
import { usageReport } from '../src/worker/usageReport'
import { ADAPTERS, EFFORT, adapterApp, until, type Adapter, type Said } from './adapters'
import { GO, modelServer } from './modelFixture'

let app: Awaited<ReturnType<typeof adapterApp>>
beforeEach(async () => void (app = await adapterApp()))
afterEach(() => app.close())

const DAY = 86_400_000
const today = async () => (await usageReport(app.env, app.db, 'me', { chat: '', day: Date.now() - DAY, week: Date.now() - 7 * DAY, month: Date.now() - 30 * DAY })).today
const chatOf = async () => (await app.db.prepare(`SELECT id, tokens, cost FROM conversations`).first<{ id: string; tokens: number; cost: number }>())!
const usageRow = () => app.db.prepare(`SELECT prompt_tokens AS prompt, completion_tokens AS completion, requests, cost FROM message_usage`).first<{ prompt: number; completion: number; requests: number; cost: number }>()
const meter = async () => (await conversationUsage(app.db, 'me', (await chatOf()).id, async () => 0))!
/** An answer that waits after its first words until the test is over. */
const held = (said: Said): Said => ({ ...said, hold: new Promise((resolve) => setTimeout(resolve, 5_000)) })
/** These say how long the question was before they answer it. */
const EARLY: Adapter[] = ['messages', 'claude']
const LATE = ADAPTERS.filter((adapter) => !EARLY.includes(adapter))

async function stopped(adapter: Adapter, said: Said, more: object = {}) {
  app.state.answers.push(held(said))
  const before = app.asked.length
  const reply = app.start(adapter, more).then(app.read)
  await until(() => app.asked.length > before)
  await Bun.sleep(150)
  const from = Date.now()
  expect((await (await app.post('/chat/stop', { conversationId: replies.running()[0]!.conversationId })).json())).toEqual({ ok: true, running: true })
  expect(Date.now() - from).toBeLessThan(2_000)
  return reply
}

for (const adapter of EARLY)
  test(`${adapter}: what a stopped reply used is counted everywhere`, async () => {
    const { conversationId } = await stopped(adapter, { text: 'Half ', input: 500_000 })
    expect(await usageRow()).toMatchObject({ prompt: 500_000, completion: 1, requests: 1 })
    const [, reply] = await app.messages(conversationId)
    expect(reply).toMatchObject({ content: 'Half ', interrupted: true, usage: { prompt: 500_000, completion: 1 } })
    expect(reply!.cost).toBeGreaterThan(0)
    expect(await today()).toMatchObject({ input: 500_000, replies: 1, cost: reply!.cost, unpriced: false })
    expect(await chatOf()).toMatchObject({ tokens: 500_001, cost: reply!.cost })
    expect(await meter()).toMatchObject({ input: 500_000, tokens: 500_001, uncertain: false })
    expect(await repliesToday(app.db, 'me')).toBe(1)
  })

test('a stopped reply without a word is gone from the chat, not from the counts', async () => {
  const { conversationId } = await stopped('claude', { text: ' ', input: 500_000 })
  expect(await app.messages(conversationId)).toHaveLength(1)
  expect(await today()).toMatchObject({ input: 500_000, replies: 0 })
  expect((await chatOf()).tokens).toBe(500_001)
  expect(await repliesToday(app.db, 'me')).toBe(1)
})

test('a server that counts as it goes is believed when the reply is stopped', async () => {
  await stopped('chat', { text: 'Half ', input: 40_000, counting: true })
  expect(await usageRow()).toMatchObject({ prompt: 40_000, completion: 1, requests: 1 })
})

for (const adapter of LATE)
  test(`${adapter}: a stopped request that had said nothing yet is a request with unknown tokens`, async () => {
    const { conversationId } = await stopped(adapter, { text: 'Half ' })
    expect(await usageRow()).toMatchObject({ prompt: 0, completion: 0, requests: 1 })
    const [, reply] = await app.messages(conversationId)
    expect(reply!.usage).toBeUndefined()
    expect(reply!.speed).toMatchObject({ requests: 1, unreported: 1 })
    expect(await today()).toMatchObject({ input: 0, replies: 1 })
    expect(await repliesToday(app.db, 'me')).toBe(1)
  })

for (const adapter of ADAPTERS)
  test(`${adapter}: a direction in the middle, and both requests count`, async () => {
    app.state.answers.push({ text: Array(60).fill('The old way '), every: 40, input: 300_000 }, { text: 'The new way.', input: 2_000, output: 10 })
    const reply = app.start(adapter).then(app.read)
    await until(() => app.asked.length === 1)
    await Bun.sleep(100)
    const { conversationId, replyId } = replies.running()[0]!
    expect((await app.post('/chat/steer', { conversationId, replyId, content: 'Another way' })).status).toBeLessThan(300)
    const { message } = await reply
    expect(message!.content).toBe('The new way.')
    const early = EARLY.includes(adapter)
    expect(await usageRow()).toMatchObject({ prompt: early ? 302_000 : 2_000, requests: 2 })
    expect(message!.usage).toMatchObject({ prompt: early ? 302_000 : 2_000 })
    if (!early) expect(message!.speed).toMatchObject({ requests: 2, unreported: 1 })
  })

test('a goal counts what a stopped reply used', async () => {
  app.state.answers.push({ text: 'Yes.', input: 100 })
  const { conversationId } = await app.say('claude')
  await setGoal(app.db, 'me', conversationId, 'All is done')
  const before = (await getGoal(app.db, 'me', conversationId))!.tokens
  await stopped('claude', { text: 'Half ', input: 70_000 }, { conversationId })
  expect((await getGoal(app.db, 'me', conversationId))!.tokens - before).toBe(70_001)
})

test('a stopped helper counts too', async () => {
  for (const adapter of ['claude', 'chat'] as const) {
    await app.db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?, 'me', 'c', ?, 1, 1)`).bind(adapter, app.models[adapter]).run()
    app.state.answers.push(held({ text: 'Half ', input: 90_000 }))
    const ctx = { db: app.db, env: app.env, owner: 'me', conversationId: adapter, depth: 0, maxDepth: 1, model: app.models[adapter], effort: undefined, approvals: 'auto', projectId: null, waitUntil: app.context.waitUntil }
    const before = app.asked.length
    await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Look' })
    await until(() => app.asked.length > before)
    await Bun.sleep(100)
    const { id } = (await app.db.prepare(`SELECT id FROM subagents WHERE conversation_id = ?`).bind(adapter).first<{ id: string }>())!
    await stopHelper({ db: app.db, env: app.env, owner: 'me', waitUntil: app.context.waitUntil } as never, id)
    await app.settled()
    expect(await app.db.prepare(`SELECT prompt_tokens AS prompt, requests FROM side_usage WHERE conversation_id = ? AND kind = 'helper'`).bind(adapter).first<object>()).toEqual({ prompt: adapter === 'claude' ? 90_000 : 0, requests: 1 })
  }
})

for (const adapter of ADAPTERS) {
  test(`${adapter}: an answer cut at its length is kept and says so, new or in place of another`, async () => {
    app.state.answers.push({ text: 'The old one.' }, { text: 'Half of it', cut: true, input: 5_000 })
    const { conversationId } = await app.say(adapter)
    const { error } = await app.say(adapter, { conversationId, content: undefined, regenerate: true })
    expect(error).toMatchObject({ code: 'cut_off', kept: true })
    expect(error!.message).toContain('Write "continue" to go on from there.')
    const list = await app.messages(conversationId)
    expect(list.map(({ role, content, interrupted }) => [role, content, interrupted])).toEqual([['user', 'Hi', false], ['assistant', 'Half of it', true]])
    expect(list[1]!.usage).toMatchObject({ prompt: 5_000 })
    app.state.answers.push({ text: 'Half again', cut: true })
    const next = await app.say(adapter, { conversationId, content: 'More' })
    expect(next.error).toMatchObject({ code: 'cut_off' })
    expect(next.error).not.toHaveProperty('kept')
    expect((await app.messages(conversationId)).at(-1)).toMatchObject({ content: 'Half again', interrupted: true })
    // The old answer, the one that took its place and the next: all stay counted.
    expect((await chatOf()).tokens).toBe(1_010 + 5_010 + 1_010)
  })

  test(`${adapter}: thinking alone up to the length leaves the old answer, and does not ask to continue`, async () => {
    app.state.answers.push({ text: 'The old one.' }, { thinking: 'Hm', cut: true })
    const { conversationId } = await app.say(adapter)
    const { error } = await app.say(adapter, { conversationId, content: undefined, regenerate: true })
    expect(error).toMatchObject({ code: 'cut_off' })
    expect(error!.message).toContain('Choose a lower thinking level, or ask for less at once.')
    expect(error!.message).not.toContain('continue')
    expect((await app.messages(conversationId)).map(({ content }) => content)).toEqual(['Hi', 'The old one.'])
    expect((await chatOf()).tokens).toBe(2_020)
  })

  test(`${adapter}: after three rounds with nothing but unusable calls the reply ends, and keeps its work`, async () => {
    const good = { name: 'todo_write', input: '{"todos":[{"text":"One","status":"pending"}]}' }
    const bad = { name: 'todo_write', input: '{"todos":[{"te' }
    // Cut off, not even a whole input is used.
    const rounds: Said[] = [{ calls: [bad] }, { calls: [good], cut: true }, { calls: [good, bad] }, { calls: [bad] }, { text: 'Once more.', calls: [good, bad], cut: true }, { calls: [bad] }, { text: 'Never asked.' }]
    app.state.answers.push({ text: 'The old one.' })
    const { conversationId } = await app.say(adapter)
    for (const more of [{ content: 'Go on' }, { regenerate: true }]) {
      app.state.answers = [...rounds]
      const before = app.asked.length
      const { error, events } = await app.say(adapter, { conversationId, content: undefined, ...more })
      expect(app.asked.length - before).toBe(6)
      expect(error).toMatchObject({ code: 'unusable_calls' })
      expect(error!.message).toContain('3 times in a row')
      expect(events.filter((event) => event.type === 'tool' && event.tool.status === 'completed')).toHaveLength(1)
      const list = await app.messages(conversationId)
      expect(list).toHaveLength(4)
      expect(list[3]).toMatchObject({ role: 'assistant', interrupted: true, usage: { prompt: 6_000 } })
      expect(list[3]!.activity!.filter((step) => step.kind === 'tool')).toHaveLength(8)
      expect(list[3]!.activity!.some((step) => step.kind === 'note' && step.text === 'Once more.')).toBe(true)
    }
  })

  test(`${adapter}: /think uses a draft that was cut, and does not pay twice for an end that comes again`, async () => {
    app.state.answers.push({ text: 'A long draft', cut: true }, { text: 'Checked.' })
    const { message, conversationId } = await app.say(adapter, { think: true })
    expect(message!.content).toBe('Checked.')
    expect(JSON.stringify(app.asked[1]!.body)).toContain('A long draft')
    expect(JSON.stringify(app.asked[1]!.body)).toContain('reached its longest length')
    app.state.answers.push({ thinking: 'Hm', cut: true }, { text: 'Paid again.' })
    const next = await app.say(adapter, { conversationId, content: 'More', think: true })
    expect(next.error).toMatchObject({ code: 'cut_off' })
    expect(app.asked).toHaveLength(3)
  })
}

test('a helper with nothing but unusable calls ends as well', async () => {
  for (const adapter of ['claude', 'chat'] as const) {
    await app.db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?, 'me', 'c', ?, 1, 1)`).bind(adapter, app.models[adapter]).run()
    app.state.answers = Array.from({ length: 6 }, () => ({ text: 'I try.', calls: [{ name: 'todo_write', input: '{"to' }] }))
    const ctx = { db: app.db, env: app.env, owner: 'me', conversationId: adapter, depth: 0, maxDepth: 1, model: app.models[adapter], effort: undefined, approvals: 'auto', projectId: null, waitUntil: app.context.waitUntil }
    await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Look' })
    await app.settled()
    expect(app.state.answers).toHaveLength(3)
    const row = (await app.db.prepare(`SELECT id, status, error FROM subagents WHERE conversation_id = ?`).bind(adapter).first<{ id: string; status: string; error: string }>())!
    expect(row.status).toBe('error')
    expect(row.error).toContain('3 times in a row')
    expect((await app.db.prepare(`SELECT content FROM subagent_messages WHERE subagent_id = ? AND role = 'assistant'`).bind(row.id).all<{ content: string }>()).results).toEqual([{ content: 'I try.' }])
  }
})

test('an answer that comes whole and was cut says so as well', async () => {
  const server = modelServer({
    // With the usual models too: the app keeps a list by its address, and a later test may get the same port.
    list: () => Response.json({ data: [...GO.data, { id: 'whole', name: 'Whole', capabilities: { streaming: false } }] }),
    answer: () => Response.json({ choices: [{ finish_reason: 'length', message: rounds.shift() }], usage: { prompt_tokens: 9, completion_tokens: 2 } }),
  })
  const rounds: object[] = [{ content: 'Half' }, { content: '' }, { tool_calls: [{ id: 'c', function: { name: 'read_file', arguments: '{"path":"a"}' } }] }]
  const ask = async () => {
    const pieces: Piece[] = []
    const error = await (async () => {
      for await (const piece of complete(server.env, { model: 'whole' as never, messages: [{ role: 'user', content: 'Hi' }] })) pieces.push(piece)
    })().catch((caught: Error) => caught.message)
    expect(pieces.at(-1)).toEqual({ kind: 'usage', usage: { prompt: 9, completion: 2 } })
    return { pieces, error }
  }
  try {
    expect((await ask()).error).toBe('Whole stopped at its longest answer. Write "continue" to go on from there.')
    expect((await ask()).error).toBe('Whole reached its longest answer before it wrote anything. Choose a lower thinking level, or ask for less at once.')
    expect((await ask()).pieces[0]).toMatchObject({ kind: 'tool', tool: { status: 'error' } })
  } finally {
    server.close()
  }
})

for (const adapter of ADAPTERS) {
  test(`${adapter}: the answer of a helper that was cut at its length reaches who asked for it`, async () => {
    await app.db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c', 'me', 'c', ?, 1, 1)`).bind(app.models[adapter]).run()
    const ctx = { db: app.db, env: app.env, owner: 'me', conversationId: 'c', depth: 0, maxDepth: 1, model: app.models[adapter], effort: EFFORT[adapter], approvals: 'auto', projectId: null, waitUntil: app.context.waitUntil }
    const helper = async (said: Said) => {
      app.state.answers = [said]
      await runSubagentTool(ctx as never, 'spawn_subagent', { task: 'Look' })
      const { id } = (await app.db.prepare(`SELECT id FROM subagents ORDER BY rowid DESC`).first<{ id: string }>())!
      const got = (await runSubagentTool(ctx as never, 'wait_subagent', { id }))!
      const task = await app.db.prepare(`SELECT status, output FROM background_tasks WHERE ref_id = ?`).bind(id).first<{ status: string; output: string }>()
      const row = await app.db.prepare(`SELECT status, result, error FROM subagents WHERE id = ?`).bind(id).first<{ status: string; result: string; error: string }>()
      return { got, task: task!, row: row! }
    }
    const cut = await helper({ text: 'LONG REPORT', cut: true })
    expect(cut.row).toMatchObject({ status: 'idle', error: '' })
    expect(cut.task.status).toBe('done')
    for (const text of [cut.got.output!, cut.task.output, cut.row.result]) {
      expect(text).toContain('LONG REPORT')
      expect(text).toContain('its end is missing')
      expect(text).not.toContain('"continue"')
    }
    const nothing = await helper({ thinking: 'Hm', cut: true })
    expect(nothing.row).toMatchObject({ status: 'error', result: '' })
    expect(nothing.got.error).toContain('before it wrote anything')
  })

  test(`${adapter}: so does that of a chat an agent started`, async () => {
    app.state.answers.push({ text: 'Hello.' }, { text: 'LONG REPORT', cut: true })
    const { conversationId } = await app.say(adapter)
    const task = await startTask({ db: app.db, owner: 'me', conversationId: 'nowhere', subagentId: null, replyId: null }, { kind: 'chat', title: 'Chat', refId: conversationId })
    await app.say(adapter, { conversationId, content: 'More' })
    const row = (await app.db.prepare(`SELECT status, output FROM background_tasks WHERE id = ?`).bind(task.id).first<{ status: string; output: string }>())!
    expect(row.status).toBe('done')
    expect(row.output).toContain('LONG REPORT')
    expect(row.output).toContain('its end is missing')
  })

  test(`${adapter}: Stop while it waits to try again uses up nothing`, async () => {
    for (const away of [false, true]) {
      app.state.away = away
      app.state.answers = [{ status: 503 }]
      const tried = () => app.asked.length + app.state.tried
      const before = tried()
      const reply = app.start(adapter, { content: 'Hi' }).then(app.read)
      await until(() => tried() > before)
      await Bun.sleep(100)
      await app.post('/chat/stop', { conversationId: replies.running()[0]!.conversationId })
      await reply
      expect(tried()).toBe(before + 1)
      expect(await repliesToday(app.db, 'me')).toBe(0)
      expect((await app.db.prepare(`SELECT kind FROM side_usage WHERE kind = 'discarded'`).all()).results).toEqual([])
    }
  })

  test(`${adapter}: a goal goes on after a reply cut at its length, and pauses after unusable calls`, async () => {
    app.state.answers.push({ text: 'Hello.' })
    const { conversationId } = await app.say(adapter)
    await setGoal(app.db, 'me', conversationId, 'All is done')
    app.state.answers.push({ text: 'Half of the proof', cut: true }, { text: '{"verdict":"met","reason":"Proof seen."}' })
    await app.say(adapter, { conversationId, content: 'Go on' })
    expect(JSON.stringify(app.asked.at(-1)!.body)).toContain('The record, as JSON')
    expect(JSON.stringify(app.asked.at(-1)!.body)).toContain('Half of the proof')
    expect(await getGoal(app.db, 'me', conversationId)).toMatchObject({ status: 'met', reason: 'Proof seen.' })

    await setGoal(app.db, 'me', conversationId, 'All is done')
    app.state.answers = Array.from({ length: 4 }, () => ({ calls: [{ name: 'todo_write', input: '{"to' }] }))
    await app.say(adapter, { conversationId, content: 'Go on' })
    expect(app.state.answers).toHaveLength(1)
    const goal = (await getGoal(app.db, 'me', conversationId))!
    expect(goal.status).toBe('paused')
    expect(goal.reason).toContain('3 times in a row')
  })

  test(`${adapter}: a side question cut at its length does not ask to continue`, async () => {
    app.state.answers.push({ text: 'Hello.' }, { text: 'Half', cut: true })
    const { conversationId } = await app.say(adapter)
    const { error } = await app.say(adapter, { conversationId, content: 'By the way?', aside: true })
    expect(error).toMatchObject({ code: 'cut_off' })
    expect(error!.message).toContain('stopped at its longest answer')
    expect(error!.message).toContain('A side question cannot be continued')
    expect(error!.message).not.toContain('"continue"')
  })
}

test('replies that failed are not those the person stopped', async () => {
  const failed = async () => (await usageReport(app.env, app.db, 'me', { chat: '', day: Date.now() - DAY, week: Date.now() - 7 * DAY, month: Date.now() - 30 * DAY })).insights.day.contributors.find((entry) => entry.id === 'discarded')
  await stopped('claude', { text: ' ', input: 500_000 })
  expect(await failed()).toBeUndefined()
  app.state.answers.push({ thinking: 'Hm', cut: true, input: 500_000 })
  // Its thinking is kept in a new reply, but no old answer gives way to that.
  const [chat] = (await app.db.prepare(`SELECT id FROM conversations`).all<{ id: string }>()).results
  app.state.answers.unshift({ text: 'Old.' })
  await app.say('claude', { conversationId: chat!.id })
  await app.say('claude', { conversationId: chat!.id, content: undefined, regenerate: true })
  expect((await failed())!.detail).toStartWith('1 reply ')
})
