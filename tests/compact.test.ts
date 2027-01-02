// Making room: by /compact, before a reply, and in the middle of one.
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { DEFAULT_MODEL } from '../src/shared/config'
import type { ChatEvent } from '../src/shared/types'
import type { ChatMessage } from '../src/worker/ai'
import { compactPoint, contextSize, rebuilt, sizeOf, squeezed, withLastWords } from '../src/worker/compact'
import { ensureSchema } from '../src/worker/db'
import { isTooLong } from '../src/worker/modelStream'
import { chatFixture, eventsOf, textOf } from './chatFixture'

let app: ReturnType<typeof chatFixture>
beforeEach(async () => {
  app = chatFixture()
  await ensureSchema(app.db)
})
afterEach(() => app.close())

const run = (sql: string, ...args: unknown[]) => app.db.prepare(sql).bind(...args).run()
const send = (path: string, json: object) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })
const say = async (json: object) => {
  const events = eventsOf(await (await send('/chat', { conversationId: 'c', ...json })).text())
  await app.settled()
  return events
}
const chat = async (compactAt?: number) => {
  await run(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at, titled) VALUES ('c', 'me', 'Chat', ?, 1, 1, 1)`, DEFAULT_MODEL)
  if (compactAt) await run(`INSERT INTO user_settings (owner_sub, compact_at, updated_at) VALUES ('me', ?, 1)`, compactAt)
}
const message = (n: number, content: string) =>
  run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES (?, 'me', 'c', ?, ?, ?)`, `m${n}`, n % 2 ? 'assistant' : 'user', content, 10 + n)
const row = async () => (await app.db.prepare(`SELECT summary, summary_up_to FROM conversations WHERE id = 'c'`).first<{ summary: string; summary_up_to: number }>())!
const todo = (id: string, words: string) => ({ tool_calls: [{ index: 0, id, function: { name: 'todo_write', arguments: JSON.stringify({ todos: [{ text: words, status: 'pending' }] }) } }] })
const notes = (events: ChatEvent[]) => events.flatMap((event) => (event.type === 'note' && event.notice ? [event.text] : []))
/** Every call has its result right after it, and no result stands alone. */
const paired = (messages: { role: string; tool_calls?: { id: string }[]; tool_call_id?: string }[]) => {
  let open: string[] = []
  for (const one of messages) {
    if (one.role === 'tool') {
      if (!open.includes(one.tool_call_id!)) return false
      open = open.filter((id) => id !== one.tool_call_id)
    } else if (open.length) return false
    open.push(...(one.tool_calls ?? []).map(({ id }) => id))
  }
  return !open.length
}

test('/compact asks the chat\'s own model at the end of its last request, with what the person wants kept', async () => {
  await chat()
  await say({ content: 'first question' })
  const prompt = app.prompts.at(-1)!
  expect(await (await send('/conversations/c/context', { action: 'compact', focus: 'zapamiętaj rozkład plików i architekturę' })).json()).toMatchObject({ summarized: 2, kept: 0 })
  const [asked] = app.summaries.asked
  expect(asked.model).toBe(DEFAULT_MODEL)
  // The very request the provider has in its cache, tools too, and the answer to it.
  expect(asked.messages.slice(0, prompt.length)).toEqual(prompt)
  expect(asked.tools?.length).toBeGreaterThan(0)
  expect(asked.messages.at(-2)).toEqual({ role: 'assistant', content: 'one two' })
  expect(String(asked.messages.at(-1)!.content)).toContain('zapamiętaj rozkład plików i architekturę')
  const { summary } = await row()
  expect(summary).toStartWith('RECAP')
  expect(summary).toContain('first question')
  await say({ content: 'second question' })
  const next = app.prompts.at(-1)!
  expect(next.filter(({ role }) => role !== 'system').map(({ content }) => String(content).split('\n')[0])).toEqual(['second question'])
  expect(JSON.stringify(next)).toContain('RECAP')
  const spent = await app.db.prepare(`SELECT kind, model FROM side_usage`).all<{ kind: string; model: string }>()
  expect(spent.results).toEqual([{ kind: 'summary', model: DEFAULT_MODEL }])
})

test('a /compact that fails changes nothing', async () => {
  await chat()
  await message(0, 'hello')
  await message(1, 'hi')
  app.summaries.answer = async () => 401
  expect((await send('/conversations/c/context', { action: 'compact' })).status).toBe(502)
  expect(await row()).toEqual({ summary: '', summary_up_to: 0 })
})

test('a long chat is summed up before the reply, and the question stays word for word', async () => {
  await chat(3_000)
  for (let n = 0; n < 8; n++) await message(n, `story${n} ${'word '.repeat(2_000)}`)
  const events = await say({ content: 'and now?' })
  expect(notes(events)[0]).toStartWith('Compacting the conversation')
  expect(textOf(events)).toBe('one two')
  expect(app.summaries.asked).toHaveLength(1)
  const prompt = app.prompts.at(-1)!
  expect(prompt.some(({ role, content }) => role === 'user' && String(content).startsWith('and now?'))).toBe(true)
  expect(JSON.stringify(prompt)).not.toContain('story0')
  expect(await row()).toMatchObject({ summary_up_to: 17 })
})

test('a reply that grows too long goes on from a summary, once for each time it grew', async () => {
  await chat(4_000)
  await message(0, 'hello')
  await message(1, 'hi')
  app.script.push(todo('a', `alpha ${'word '.repeat(9_000)}`), todo('b', 'beta'), { content: 'Finished.' })
  const events = await say({ content: 'do the work' })
  expect(textOf(events)).toBe('Finished.')
  expect(events.some((event) => event.type === 'done')).toBe(true)
  expect(app.summaries.asked).toHaveLength(1)
  // The model sums up the request it was in.
  expect(JSON.stringify(app.summaries.asked[0].messages)).toContain('alpha')
  const after = app.prompts[1]!
  expect(after.every((one) => sizeOf([one as ChatMessage]) < 9_000)).toBe(true)
  expect(app.prompts.every((prompt) => paired(prompt as never))).toBe(true)
  expect(after.some(({ role, content }) => role === 'user' && String(content).startsWith('do the work'))).toBe(true)
  expect(String(after.at(-1)!.content)).toContain('Carry on')
  // The next reply starts from it, too, and knows how this one ended.
  await say({ content: 'thanks' })
  const next = JSON.stringify(app.prompts.at(-1))
  expect(next).toContain('RECAP')
  expect(next).toContain('do the work')
  expect(next).toContain('Finished.')
})

test('a request the model refuses as too long is compacted and sent again', async () => {
  await chat()
  for (let n = 0; n < 4; n++) await message(n, `story${n} ${'word '.repeat(2_000)}`)
  app.script.push("This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens.")
  const events = await say({ content: 'go on' })
  expect(textOf(events)).toBe('one two')
  expect(app.summaries.asked).toHaveLength(1)
  expect(app.prompts).toHaveLength(2)
})

test('without a summary the oldest is left out, and the reply still comes', async () => {
  await chat()
  for (let n = 0; n < 6; n++) await message(n, `story${n} ${'word '.repeat(4_000)}`)
  app.summaries.answer = async () => 401
  app.script.push('prompt is too long: 9000 tokens > 8000 maximum')
  const events = await say({ content: 'go on' })
  expect(textOf(events)).toBe('one two')
  expect(sizeOf(app.prompts[1] as ChatMessage[])).toBeLessThan(sizeOf(app.prompts[0] as ChatMessage[]))
  expect(app.prompts[1]!.some(({ role, content }) => role === 'user' && String(content).startsWith('go on'))).toBe(true)
  expect(await row()).toEqual({ summary: '', summary_up_to: 0 })
})

test('a side question never changes what the chat remembers', async () => {
  await chat(3_000)
  for (let n = 0; n < 8; n++) await message(n, `story${n} ${'word '.repeat(2_000)}`)
  expect(textOf(await say({ content: 'by the way?', aside: true }))).toBe('one two')
  expect(await row()).toEqual({ summary: '', summary_up_to: 0 })
})

test('a request made shorter keeps calls with their results and what stands first and last', () => {
  const call = (id: string): ChatMessage => ({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: '{}' } }] })
  const messages: ChatMessage[] = [{ role: 'system', content: 'rules' }, { role: 'user', content: 'x'.repeat(4_000) }]
  for (let n = 0; n < 20; n++) messages.push(call(`c${n}`), { role: 'tool', tool_call_id: `c${n}`, content: 'y'.repeat(20_000) })
  for (const room of [20_000, 3_000, 900, 200, 0]) {
    const less = squeezed(messages, room)
    expect(paired(less)).toBe(true)
    expect(less[0]).toEqual(messages[0])
    expect(less.at(-1)).toEqual(messages.at(-1))
    expect(sizeOf(less)).toBeLessThan(Math.max(room + 1, 7_000))
  }
  const turn: ChatMessage = messages[1]
  const next = rebuilt({ messages, lead: [messages[0]], summary: { role: 'system', content: 'S' }, turn: [turn], said: new Set(), room: 1_000 })
  expect(paired(next)).toBe(true)
  expect(next.map(({ role }) => role)).toEqual(['system', 'system', 'user', 'assistant', 'tool', 'user'])
  expect(sizeOf(next)).toBeLessThan(3_500)
})

test('the size is what the API counted and what came since', () => {
  const size = contextSize(() => [])
  const messages: ChatMessage[] = [{ role: 'user', content: 'x'.repeat(4_000) }]
  expect(size.now(messages)).toBeLessThan(1_010)
  size.counted({ prompt: 5_000, completion: 10 }, messages)
  messages.push({ role: 'user', content: 'y'.repeat(400) })
  expect(size.now(messages)).toBe(5_104)
  // A server that leaves out what it had in its cache is not believed.
  size.counted({ prompt: 3, completion: 10 }, messages)
  expect(size.now(messages)).toBeGreaterThan(1_000)
  expect(compactPoint(256_000, 200_000)).toBe(167_000)
  expect(compactPoint(10_000_000, 0)).toBe(10_000_000)
})

test('the last question and answer stay below the summary', () => {
  const said = (role: 'user' | 'assistant', content: string) => ({ role, content })
  expect(withLastWords('S', [said('user', 'old'), said('assistant', 'older'), said('user', 'which?'), said('assistant', '1 or 2')])).toBe('S\n\n## The last messages, word for word\nThe person:\nwhich?\n\nYou:\n1 or 2')
  expect(withLastWords('S', [])).toBe('S')
})

test('only a request that is too long counts as one', () => {
  for (const words of ["This model's maximum context length is 8192 tokens", 'prompt is too long: 9 tokens > 8 maximum', 'Your input exceeds the context window of this model', 'Input is too long for requested model', 'context_length_exceeded']) expect(isTooLong(undefined, words)).toBe(true)
  for (const words of ['The field "name" is too long', 'Rate limit reached for tokens per minute', 'Unknown parameter', undefined]) expect(isTooLong(undefined, words)).toBe(false)
})
