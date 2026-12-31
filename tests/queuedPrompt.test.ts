// A queued prompt is sent with the model, effort and mode that stand on top of
// it, and the agent changes them there, never to more permissions.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'

import { forPhone } from '../electron/remote/routes.mjs'
import { DEFAULT_MODEL, SUMMARY_MODEL, type ApprovalMode } from '../src/shared/config'
import { joinPrompt, settingsFor, splitPrompt, stricterMode } from '../src/shared/queuedPrompt'
import { ensureSchema } from '../src/worker/db'
import { runQueueTool } from '../src/worker/queue'
import { chatFixture, eventsOf } from './chatFixture'

const { db, env, request, asked, hold, settled, speaking, rows, close } = chatFixture({ efforts: ['none', 'low', 'high'] })
const OTHER = SUMMARY_MODEL
let chat = ''
beforeAll(() => ensureSchema(db))
afterAll(close)

const send = (method: string, path: string, body: object) => request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const post = (path: string, body: object) => send('POST', path, body)
const queued = async () => ((await (await request(`/queue?conversationId=${chat}`)).json()) as { items: { id: string; content: string }[] }).items
const add = async (content: string, more: object = {}) => {
  const id = crypto.randomUUID()
  const answer = await post('/queue', { conversationId: chat, id, content, ...more })
  return { id, status: answer.status, message: ((await answer.json()) as { message?: string }).message ?? '' }
}
const take = async (id: string, more: object = {}) => {
  const [start] = eventsOf(await (await post('/chat', { conversationId: chat, queued: id, content: 'old', model: DEFAULT_MODEL, approvals: 'ask', ...more })).text())
  if (start.type !== 'start') throw new Error(JSON.stringify(start))
  await settled()
  return start
}
const kept = async () => (await db.prepare(`SELECT model, effort, approvals FROM conversations WHERE id = ?`).bind(chat).first<{ model: string; effort: string; approvals: string }>())!
const tool = (name: string, input: object, mode: ApprovalMode = 'ask') => runQueueTool(db, 'me', chat, name, input, { env, mode })

beforeEach(async () => {
  await settled()
  for (const table of ['messages', 'conversations', 'prompt_queue']) await db.prepare(`DELETE FROM ${table}`).run()
  const [start] = eventsOf(await (await post('/chat', { content: 'first', model: DEFAULT_MODEL })).text())
  chat = start.type === 'start' ? start.conversation.id : ''
  await settled()
  asked.length = 0
})

test('the lines are read off the top and only there', () => {
  expect(splitPrompt('/model a\n/effort OFF\n\n/mode auto\nDo it\n/model b')).toEqual({ model: 'a', effort: 'none', mode: 'all', text: 'Do it\n/model b' })
  expect(splitPrompt('Say /model a')).toEqual({ text: 'Say /model a' })
  expect(splitPrompt('/model a\n/model b\nx')).toEqual({ model: 'a', text: '/model b\nx' })
  expect(splitPrompt('/mode wild\nx')).toEqual({ badMode: 'wild', text: 'x' })
  for (const mode of ['ask', 'auto', 'all', 'plan'] as const) expect(splitPrompt(joinPrompt({ model: 'a', effort: 'none', mode }, 'x'))).toEqual({ model: 'a', effort: 'none', mode, text: 'x' })
  expect(joinPrompt({ model: 'a', effort: 'default' }, 'x')).toBe('/model a\nx')
  expect(settingsFor({ model: 'b' }, { model: 'a', effort: 'high' })).toEqual({ model: 'b', effort: 'default' })
  expect(settingsFor({}, { model: 'a', effort: 'high' })).toEqual({ model: 'a', effort: 'high' })
  expect(stricterMode('all', 'ask')).toBe('ask')
})

test('a queued prompt goes with its own model and effort, without the lines, and both stay with the chat', async () => {
  const { id } = await add(`/model ${DEFAULT_MODEL}\n/effort high\nnext`)
  const start = await take(id, { model: OTHER, effort: undefined })
  expect(start.chosenLater).toBeUndefined()
  expect(asked).toEqual([{ model: DEFAULT_MODEL, effort: 'high' }])
  expect((await rows('user')).map((row) => row.content)).toEqual(['first', 'next'])
  expect(await kept()).toMatchObject({ model: DEFAULT_MODEL, effort: 'high' })
  // A model without an effort thinks at its default.
  await take((await add(`/model ${DEFAULT_MODEL}\nagain`)).id, { effort: 'low' })
  expect(asked.at(-1)).toEqual({ model: DEFAULT_MODEL, effort: undefined })
  // Without lines it goes with what the chat has.
  await take((await add('plain')).id, { effort: 'low' })
  expect(asked.at(-1)).toEqual({ model: DEFAULT_MODEL, effort: 'low' })
})

test('what the person chooses during a reply leaves it alone and holds from the next one on', async () => {
  const goOn = hold()
  const running = post('/chat', { conversationId: chat, content: 'second', model: DEFAULT_MODEL, effort: 'low' })
  await speaking()
  const { id } = await add(`/model ${DEFAULT_MODEL}\n/effort high\nnext`)
  await Bun.sleep(5)
  expect((await send('PATCH', `/conversations/${chat}`, { model: OTHER, effort: 'default' })).status).toBe(200)
  goOn()
  await (await running).text()
  await settled()
  expect(await kept()).toMatchObject({ model: OTHER, effort: '' })
  // The prompt queued before that choice has its own model; the chat keeps the choice.
  const start = await take(id, { model: OTHER })
  expect(asked.map((one) => one.effort)).toEqual(['low', 'high'])
  expect(start.chosenLater).toBe(true)
  expect(await kept()).toMatchObject({ model: OTHER, effort: '' })
  expect((await send('PATCH', `/conversations/${chat}`, { effort: 'wild' })).status).toBe(400)
})

test('a model that is not there and an effort it does not take are refused', async () => {
  expect(await add('/model nobody\nx')).toMatchObject({ status: 400, message: expect.stringContaining('list_models') })
  expect(await add('/effort max\nx')).toMatchObject({ status: 400, message: expect.stringContaining('off, low, high') })
  expect(await add(`/model ${OTHER}\n/effort high\nx`)).toMatchObject({ status: 400, message: expect.stringContaining('none to choose') })
  expect(await add('/effort wild\nx')).toMatchObject({ status: 400 })
  expect(await add('/mode wild\nx')).toMatchObject({ status: 400 })
  expect(await add(`/model ${OTHER}`)).toMatchObject({ status: 400, message: expect.stringContaining('empty') })
  expect(await queued()).toEqual([])
  // The model of the prompt before it counts.
  await add(`/model ${OTHER}\nx`)
  expect(await add('/effort high\ny')).toMatchObject({ status: 400 })
  expect(await add('/effort high\ny', { position: 1 })).toMatchObject({ status: 200 })
})

test('the agent sees and changes the lines like the text, and those it leaves out stay', async () => {
  const { id } = await add(`/model ${DEFAULT_MODEL}\n/effort high\n/mode ask\nnext`)
  expect((await tool('list_prompt_queue', {}))?.output).toContain(`/model ${DEFAULT_MODEL}\n/effort high\n/mode ask\nnext`)
  await tool('update_queued_prompt', { id, content: 'better' })
  expect((await queued())[0].content).toBe(`/model ${DEFAULT_MODEL}\n/effort high\n/mode ask\nbetter`)
  await tool('update_queued_prompt', { id, content: '/effort low' })
  expect((await queued())[0].content).toBe(`/model ${DEFAULT_MODEL}\n/effort low\n/mode ask\nbetter`)
  await tool('update_queued_prompt', { id, content: `/model ${OTHER}` })
  expect((await queued())[0].content).toBe(`/model ${OTHER}\n/mode ask\nbetter`)
  expect((await tool('update_queued_prompt', { id, content: '/effort max' }))?.error).toContain('does not accept')
  expect((await tool('add_prompt_to_queue', { content: '/model nobody\nx' }))?.error).toContain('Unknown model')
})

test('the agent never gives a prompt more permissions than the chat has, then or later', async () => {
  expect((await tool('add_prompt_to_queue', { content: '/mode auto\nx' }))?.error).toContain('ask mode')
  expect((await tool('add_prompt_to_queue', { content: '/mode auto\nx' }, 'auto'))?.error).toContain('guarded mode')
  expect((await tool('add_prompt_to_queue', { content: '/mode auto\nx' }, 'all'))?.error).toBeUndefined()
  // The person went back to Ask before it was sent.
  const start = await take((await queued())[0].id, { approvals: 'ask' })
  expect(start.approvals).toBe('ask')
  // A prompt of the person's that the agent rewrote is the agent's.
  const { id } = await add('/mode auto\nx')
  await tool('update_queued_prompt', { id, content: 'y' })
  expect((await take(id, { approvals: 'ask' })).approvals).toBe('ask')
})

test('a prompt the person queued in Auto goes in Auto, and the chat is back in its own mode after it', async () => {
  const { id } = await add('/mode auto\nx')
  expect((await take(id, { approvals: 'ask' })).approvals).toBe('all')
  expect((await kept()).approvals).toBe('ask')
  expect((await take((await add('/mode plan\nx')).id, { approvals: 'all' })).approvals).toBe('plan')
})

test('a phone that may not use Auto neither queues nor sends one in Auto', async () => {
  const phone = (path: string, body: object) => JSON.parse(forPhone(path, JSON.stringify(body), { neverAuto: true, startedBy: 'phone:1' })) as object
  const id = crypto.randomUUID()
  await post('/queue', phone('/queue', { conversationId: chat, id, content: '/mode auto\nx' }))
  expect((await take(id, { approvals: 'all' })).approvals).toBe('ask')
  const own = await add('/mode auto\nx')
  const [start] = eventsOf(await (await post('/chat', phone('/chat', { conversationId: chat, queued: own.id, content: 'x', approvals: 'all' }))).text())
  expect(start).toMatchObject({ type: 'start', approvals: 'ask' })
})
