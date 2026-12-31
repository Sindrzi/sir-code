// After a reply that failed, the next one in the chat takes its place, and
// nothing that was said gets lost.
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { localTransport, setTransport } from '../src/app/lib/transport'
import { currentTurns, dismissTurn, joinReply, startTurn, turnOf } from '../src/app/lib/turn'
import type { ConversationPage } from '../src/app/lib/api'
import { sse } from './modelFixture'

let client: QueryClient
let saved: { id: string; role: string; content: string; createdAt: number }[]
let count: number
let text: string
let close: () => void

const reply = (nth: number, model = 'one') => ({ type: 'start', conversation: { id: 'c1', title: 'Chat', model }, userMessage: { id: `u${nth}`, role: 'user', content: `message ${nth}`, createdAt: nth }, assistantMessageId: `a${nth}`, startedAt: Date.now(), approvals: 'ask' })
const page = () => ({ conversation: { id: 'c1', title: 'Chat', model: 'one' }, messages: [...saved] })
const shown = () => client.getQueryData<ConversationPage>(['conversation', 'c1'])!

beforeEach(async () => {
  client = new QueryClient()
  saved = []
  count = 0
  text = ''
  setTransport({
    kind: 'local',
    send: async (path: string, init?: { body?: string }) => {
      if (path === '/conversations/c1') {
        // As it was when asked, and slow to arrive.
        const now = page()
        await Bun.sleep(150)
        return Response.json(now)
      }
      if (path.startsWith('/chat/live')) return sse(reply(9), { type: 'error', code: 'x', message: 'error elsewhere' })
      if (path !== '/chat') return Response.json({ ok: true, items: [] })
      const nth = ++count
      saved.push(reply(nth).userMessage)
      if (text) saved.push({ id: `a${nth}`, role: 'assistant', content: text, createdAt: nth })
      // The server names the model this message was sent with.
      return sse(reply(nth, JSON.parse(init?.body ?? '{}').model), ...(text ? [{ type: 'delta', text }] : []), { type: 'error', code: 'x', message: `error ${nth}` })
    },
  } as never)
  // The page of the chat is open.
  const open = new QueryObserver(client, { queryKey: ['conversation', 'c1'], queryFn: async () => (await fetchPage()) as never, staleTime: 60_000 })
  const fetchPage = async () => {
    const now = page()
    await Bun.sleep(150)
    return now
  }
  client.setQueryData(['conversation', 'c1'], page())
  close = open.subscribe(() => {})
})
afterEach(() => {
  close()
  for (const turn of currentTurns()) dismissTurn(turn.key)
  setTransport(localTransport())
})

const send = (nth: number, model = 'one') => startTurn(client, { conversationId: 'c1', content: `message ${nth}`, model } as never)

test('a message after a failed reply takes the place of the error', async () => {
  for (const nth of [1, 2]) {
    await send(nth)
    expect(turnOf(currentTurns(), 'c1')?.error).toBe(`error ${nth}`)
  }
  expect(currentTurns()).toHaveLength(1)
})

test('the message just sent stays, with what the failed reply had written', async () => {
  text = 'Half of'
  await send(1)
  await Bun.sleep(30)
  // Chosen after the failure: closing the failed reply does not take it back.
  client.setQueryData<ConversationPage>(['conversation', 'c1'], (old) => old && { ...old, conversation: { ...old.conversation, model: 'two' } })
  await send(2, 'two')
  await Bun.sleep(250)
  expect(shown().messages.map((message) => message.content)).toEqual(['message 1', 'Half of', 'message 2'])
  expect(shown().messages[1].durationMs ?? 0).toBeLessThan(30)
  expect(shown().conversation.model).toBe('two')
})

test('a reply started elsewhere is not hidden behind an old error', async () => {
  await send(1)
  await joinReply(client, 'c1')
  expect(turnOf(currentTurns(), 'c1')?.error).toBe('error elsewhere')
})
