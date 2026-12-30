// The app sends a message in the moment a chat starts to reply on its own.
import { afterEach, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'

import { currentTurns, startTurn } from '../src/app/lib/turn'
import { localTransport, setTransport } from '../src/app/lib/transport'
import type { ChatEvent, Conversation, Message } from '../src/shared/types'

afterEach(() => setTransport(localTransport()))

const conversation = { id: 'c1', title: 'Chat', model: 'm' } as Conversation
const message = (id: string, role: Message['role'], content: string): Message => ({ id, conversationId: 'c1', role, content, model: null, interrupted: false, createdAt: 1 })
const busy = () => Response.json({ error: 'busy', message: 'This chat is already replying.' }, { status: 409 })
const answered = () => {
  const events: ChatEvent[] = [
    { type: 'start', conversation, userMessage: message('u1', 'user', 'Hi'), assistantMessageId: 'mine' },
    { type: 'done', message: message('mine', 'assistant', 'Hello'), conversation, usage: { used: 1, limit: 50, resetsAt: 0 } },
  ]
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))
}
/** What was asked, in order; `running` is what the server lists. */
const world = (posts: (() => Response)[], running: string[], other: (path: string) => Response) => {
  const asked: { path: string; body: Record<string, unknown> }[] = []
  setTransport({
    kind: 'local',
    send: async (path, init) => {
      if (path === '/chat/running') return Response.json({ items: running.map((replyId) => ({ conversationId: 'c1', replyId, waiting: false })) })
      if (path.startsWith('/chat/live')) return new Response(null, { status: 204 })
      asked.push({ path, body: JSON.parse(String(init?.body ?? '{}')) })
      return path === '/chat' ? posts.shift()!() : other(path)
    },
  })
  return asked
}

test('busy, but the reply is over by now: sent again, as the same message', async () => {
  const asked = world([busy, answered], [], () => Response.json({}))
  await startTurn(new QueryClient(), { conversationId: 'c1', content: 'Hi' })
  expect(asked.map((one) => one.path)).toEqual(['/chat', '/chat'])
  expect(asked[1]!.body.clientId).toBe(asked[0]!.body.clientId)
})

test('the reply ends before the direction reaches it: sent again', async () => {
  for (const error of ['finished', 'not_found']) {
    const asked = world([busy, answered], ['r1'], () => Response.json({ error, message: 'x' }, { status: error === 'finished' ? 409 : 404 }))
    await startTurn(new QueryClient(), { conversationId: 'c1', content: `Hi ${error}` })
    expect(asked.map((one) => one.path)).toEqual(['/chat', '/chat/steer', '/chat'])
  }
})

test('a chat that stays busy gives the words back in the end', async () => {
  const asked = world([busy, busy, busy, busy, busy, busy], [], () => Response.json({}))
  expect(await startTurn(new QueryClient(), { conversationId: 'c1', content: 'Hi again' }).catch((error) => error.code)).toBe('busy')
  expect(asked.length).toBeLessThan(6)
  expect(currentTurns()).toEqual([])
})

test('a goal is set in the reply that runs, not said to it as a direction', async () => {
  const asked = world([busy], ['r1'], () => Response.json({ goal: null }))
  await startTurn(new QueryClient(), { conversationId: 'c1', content: 'All tests pass', goal: true })
  expect(asked.map((one) => one.path)).toEqual(['/chat', '/conversations/c1/goal'])
  expect(asked[1]!.body).toEqual({ condition: 'All tests pass' })
})
