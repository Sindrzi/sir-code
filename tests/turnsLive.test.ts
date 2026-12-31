// The replies this window shows: which one counts, what it is told when one
// ends in an unusual way, and that earlier states of a turn stay as they were.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test } from 'bun:test'

import { localTransport, setTransport } from '../src/app/lib/transport'
import { currentTurns, dismissTurn, joinReply, joinableReplies, onTurnStopped, startTurn, turnOf, watchReplies, type Turn } from '../src/app/lib/turn'
import type { ChatEvent, Conversation, Message } from '../src/shared/types'

afterEach(() => {
  for (const turn of currentTurns()) dismissTurn(turn.key)
  setTransport(localTransport())
})

const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 400 && !check(); tries++) await Bun.sleep(10)
  expect(check()).toBe(true)
}
const chat = (id: string) => ({ id, title: 'Chat', model: 'm' }) as Conversation
const message = (chatId: string, id: string, role: Message['role'], content: string): Message => ({ id, conversationId: chatId, role, content, model: null, interrupted: false, createdAt: 1 })
const start = (chatId: string, nth: string | number): ChatEvent => ({ type: 'start', conversation: chat(chatId), userMessage: message(chatId, `u${nth}`, 'user', 'Hi'), assistantMessageId: `${chatId}-r${nth}` })
const done = (chatId: string, nth: string | number): ChatEvent => ({ type: 'done', message: message(chatId, `${chatId}-r${nth}`, 'assistant', 'Hello'), conversation: chat(chatId), usage: { used: 1, limit: 50, resetsAt: 0 } })

/** A stream that the test writes. */
function wire() {
  let to!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (controller) => void (to = controller) })
  return {
    response: () => new Response(body),
    put: (...events: ChatEvent[]) => events.forEach((event) => to.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))),
    close: () => to.close(),
  }
}
/** `streams`: the replies asked for, in order. */
const serve = (streams: ReturnType<typeof wire>[], other: (path: string) => unknown = () => ({ ok: true, items: [] })) => {
  const asked: { path: string; body?: string }[] = []
  setTransport({
    kind: 'local',
    send: async (path: string, init?: { body?: string }) => {
      asked.push({ path, body: init?.body })
      if (path === '/chat' || path.startsWith('/chat/live/')) return streams.shift()!.response()
      return Response.json(other(path))
    },
  } as never)
  return asked
}

test('the new reply is the chat’s turn while the one it replaced is still ending', async () => {
  const [a, b] = [wire(), wire()]
  serve([a, b])
  const client = new QueryClient()
  const first = startTurn(client, { conversationId: 'l1', content: 'one' })
  a.put(start('l1', 1))
  await until(() => turnOf(currentTurns(), 'l1')?.assistantMessageId === 'l1-r1')
  const second = startTurn(client, { conversationId: 'l1', content: 'two' })
  b.put(start('l1', 2))
  await until(() => currentTurns().length === 2 && currentTurns().some((turn) => turn.assistantMessageId === 'l1-r2'))
  expect(turnOf(currentTurns(), 'l1')?.assistantMessageId).toBe('l1-r2')
  a.close()
  await first
  b.put(done('l1', 2))
  b.close()
  await second
  expect(currentTurns()).toEqual([])
})

test('a reply that ended elsewhere is loaded behind an old error, but not the one that is shown', async () => {
  const [a, b] = [wire(), wire()]
  let items: object[] = []
  serve([a, b], (path) => (path === '/chat/running' ? { items } : { ok: true, items: [] }))
  const client = new QueryClient()
  for (const id of ['l2', 'l3']) client.setQueryData(['conversation', id], { conversation: chat(id), messages: [] })
  a.put(start('l2', 1), { type: 'error', code: 'x', message: 'no' })
  a.close()
  await startTurn(client, { conversationId: 'l2', content: 'Hi' })
  expect(turnOf(currentTurns(), 'l2')?.status).toBe('error')
  const shown = startTurn(client, { conversationId: 'l3', content: 'Hi' })
  b.put(start('l3', 1))
  await until(() => turnOf(currentTurns(), 'l3')?.assistantMessageId === 'l3-r1')

  items = [{ conversationId: 'l2', replyId: 'l2-r2', waiting: false }, { conversationId: 'l3', replyId: 'l3-r1', waiting: false }]
  const stop = watchReplies(client)
  await until(() => joinableReplies().length > 0)
  const old = (id: string) => client.getQueryState(['conversation', id])!.isInvalidated
  expect([old('l2'), old('l3')]).toEqual([false, false])
  items = []
  await until(() => old('l2'))
  expect(old('l3')).toBe(false)
  stop()
  b.put(done('l3', 1))
  b.close()
  await shown
}, 10_000)

test('a reply whose stream just closes is not offered to be joined again', async () => {
  const a = wire()
  serve([a], (path) => (path === '/chat/running' ? { items: [{ conversationId: 'l4', replyId: 'l4-r1', waiting: false }] } : { ok: true, items: [] }))
  const client = new QueryClient()
  client.setQueryData(['conversation', 'l4'], { conversation: chat('l4'), messages: [] })
  const turn = startTurn(client, { conversationId: 'l4', content: 'Hi' })
  a.put(start('l4', 1), { type: 'delta', text: 'Half' })
  const stop = watchReplies(client)
  await until(() => joinableReplies().some((reply) => reply.replyId === 'l4-r1'))
  a.close()
  await turn
  expect(joinableReplies()).toEqual([])
  expect(client.getQueryData<{ messages: Message[] }>(['conversation', 'l4'])!.messages.at(-1)).toMatchObject({ content: 'Half', interrupted: true })
  stop()
})

test.each([true, false])('a stop is told once, also when the reply was done first (joined: %p); a replacement never', async (joined) => {
  const id = `l5${joined}`
  const told: (string | null)[] = []
  const off = onTurnStopped(({ conversationId }) => void told.push(conversationId))
  const client = new QueryClient()
  for (const last of [done(id, 1), null]) {
    const a = wire()
    const asked = serve([a])
    const turn = joined ? joinReply(client, id) : startTurn(client, { conversationId: id, content: 'Hi' })
    a.put(start(id, 1), { type: 'delta', text: 'He' })
    await until(() => turnOf(currentTurns(), id)?.text === 'He')
    await turnOf(currentTurns(), id)!.stop()
    expect(asked.at(-1)).toMatchObject({ path: '/chat/stop', body: JSON.stringify({ conversationId: id }) })
    if (last) a.put(last)
    a.close()
    await turn
  }
  expect(told).toEqual([id, id])

  const [a, b] = [wire(), wire()]
  serve([a, b])
  const first = joined ? joinReply(client, id) : startTurn(client, { conversationId: id, content: 'Hi' })
  a.put(start(id, 1))
  await until(() => turnOf(currentTurns(), id)?.assistantMessageId === `${id}-r1`)
  const second = startTurn(client, { conversationId: id, content: 'instead' })
  a.put(done(id, 1))
  a.close()
  await first
  b.put(start(id, 2), done(id, 2))
  b.close()
  await second
  expect(told).toHaveLength(2)
  off()
})

test('thoughts grow as new steps, so an earlier state of the turn stays as it was', async () => {
  const a = wire()
  serve([a])
  const turn = startTurn(new QueryClient(), { conversationId: 'l6', content: 'Hi' })
  const now = () => turnOf(currentTurns(), 'l6') as Turn
  const texts = (of: Turn) => of.activity.map((step) => (step.kind === 'tool' ? step.tool.name : step.text))
  a.put(start('l6', 1), { type: 'reasoning', text: 'Let me', part: 0 })
  await until(() => now()?.activity.length === 1)
  const early = now()
  await Bun.sleep(5)
  a.put({ type: 'reasoning', text: ' think', part: 0 })
  await until(() => texts(now())[0] === 'Let me think')
  const later = now()
  expect(texts(early)).toEqual(['Let me'])
  a.put({ type: 'tool', tool: { id: 't1', name: 'read_file', input: {}, status: 'completed' } }, { type: 'reasoning', text: 'Then', part: 1 }, { type: 'reasoning', text: ' this', part: 1 }, { type: 'delta', text: 'So' })
  await until(() => now().text === 'So')
  expect(texts(now())).toEqual(['Let me think', 'read_file', 'Then this'])
  expect(now().activity[0]!.ms).toBeGreaterThan(0)
  expect([early.activity[0]!.ms, later.activity[0]!.ms]).toEqual([0, 0])
  a.put(done('l6', 1))
  a.close()
  await turn
})
