import { afterEach, expect, test } from 'bun:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'

import { renameChat } from '../src/app/lib/api'
import { currentTurns, joinableReplies, startTurn, watchReplies } from '../src/app/lib/turn'
import { localTransport, setTransport } from '../src/app/lib/transport'
import type { ChatEvent, Conversation, Message } from '../src/shared/types'

afterEach(() => setTransport(localTransport()))

const conversation = { id: 'c1', title: 'Chat', model: 'm' } as Conversation
const message = (id: string, role: Message['role'], content: string): Message => ({ id, conversationId: 'c1', role, content, model: null, interrupted: false, createdAt: 1 })
const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 200 && !check(); tries++) await Bun.sleep(10)
  expect(check()).toBe(true)
}

test('a reply shown to its end is not joined again while the server still lists it', async () => {
  const events: ChatEvent[] = [
    { type: 'start', conversation, userMessage: message('u1', 'user', 'Hi'), assistantMessageId: 'r1' },
    { type: 'done', message: message('r1', 'assistant', 'Hello'), conversation, usage: { used: 1, limit: 50, resetsAt: 0 } },
  ]
  let finish = () => {}
  const held = new Promise<void>((resolve) => (finish = resolve))
  setTransport({
    kind: 'local',
    send: async (path) => {
      if (path === '/chat/running') return Response.json({ items: ['r1', 'r2'].map((replyId, at) => ({ conversationId: `c${at + 1}`, replyId, waiting: false })) })
      return new Response(
        new ReadableStream({
          async start(controller) {
            const put = (event: ChatEvent) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
            put(events[0]!)
            await held
            put(events[1]!)
            controller.close()
          },
        }),
      )
    },
  })
  const client = new QueryClient()
  const turn = startTurn(client, { conversationId: 'c1', content: 'Hi' })
  const stop = watchReplies(client)
  const ids = () => joinableReplies().map((reply) => reply.replyId)
  await until(() => ids().length === 2)
  finish()
  await turn
  expect(ids()).toEqual(['r2'])
  stop()
})

test('Auto closes the card for a path outside the folder, unless the keys could be there', async () => {
  for (const [more, stays] of [[{ kind: 'outside' }, false], [{ kind: 'outside', keys: true }, true], [{}, true]] as const) {
    let finish = () => {}
    const held = new Promise<void>((resolve) => (finish = resolve))
    const events: ChatEvent[] = [
      { type: 'start', conversation, userMessage: message('u1', 'user', 'Hi'), assistantMessageId: 'r4' },
      { type: 'approval', approval: { id: 'a1', tool: 'read_file', ...more } },
      { type: 'mode', mode: 'auto' },
      { type: 'done', message: message('r4', 'assistant', 'Hello'), conversation, usage: { used: 1, limit: 50, resetsAt: 0 } },
    ]
    setTransport({
      kind: 'local',
      send: async () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              for (const event of events) {
                if (event.type === 'done') await held
                controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
              }
              controller.close()
            },
          }),
        ),
    })
    const done = startTurn(new QueryClient(), { conversationId: 'c1', content: 'Hi' })
    await until(() => currentTurns()[0]?.mode === 'auto')
    expect([more, Boolean(currentTurns()[0]!.approval)]).toEqual([more, stays])
    finish()
    await done
  }
})

/** A reply in c1 that ends with `named`, while `meanwhile` happens to the chat on the screen. */
async function replyWhile(meanwhile: Partial<Conversation>, named?: string) {
  const row = { ...conversation, projectId: 'alpha', workdir: null, pinned: false, archived: false } as Conversation
  let finish = () => {}
  const held = new Promise<void>((resolve) => (finish = resolve))
  const usage = { used: 1, limit: 50, resetsAt: 0 }
  setTransport({
    kind: 'local',
    send: async () =>
      new Response(
        new ReadableStream({
          async start(controller) {
            const put = (event: ChatEvent) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
            put({ type: 'start', conversation: row, userMessage: message('u1', 'user', 'Hi'), assistantMessageId: 'r3' })
            await held
            // The row as it was read before the reply began.
            put({ type: 'done', message: message('r3', 'assistant', 'Hello'), conversation: { ...row, ...(named ? { title: named } : {}) }, usage })
            controller.close()
          },
        }),
      ),
  })
  const client = new QueryClient()
  const shown = () => client.getQueryData<{ conversation: Conversation }>(['conversation', 'c1'])!.conversation
  client.setQueryData(['conversation', 'c1'], { conversation: row, messages: [] })
  const turn = startTurn(client, { conversationId: 'c1', content: 'Hi' })
  await Bun.sleep(20)
  client.setQueryData(['conversation', 'c1'], (old: object) => ({ ...old, conversation: { ...row, ...meanwhile } }))
  finish()
  await turn
  return shown()
}

test('what the person changed about a chat while it replied stays when the reply ends', async () => {
  const changed = { projectId: 'beta', workdir: '/work/beta', pinned: true, archived: true, title: 'My name' }
  expect(await replyWhile(changed)).toMatchObject(changed)
})

test('the name a chat got from its first reply still arrives', async () => {
  expect(await replyWhile({ projectId: 'beta' }, 'Cold brew')).toMatchObject({ title: 'Cold brew', projectId: 'beta' })
})

test('a new name reaches the list and the open chat, but not over one the person gave', async () => {
  const named = ['c1', 'c2'].map((conversationId) => ({ conversationId, was: 'plan a trip', title: 'Trip to Rome' }))
  setTransport({ kind: 'local', send: async () => Response.json({ items: [], named }) })
  const client = new QueryClient()
  const chats = [{ id: 'c1', title: 'plan a trip' }, { id: 'c2', title: 'My name' }, { id: 'c3', title: 'plan a trip' }] as Conversation[]
  for (const key of [['conversations'], ['conversations', 'project']]) client.setQueryData(key, { items: chats })
  for (const chat of chats) client.setQueryData(['conversation', chat.id], { conversation: chat, messages: [] })
  const titles = (key: string[]) => client.getQueryData<{ items: Conversation[] }>(key)!.items.map((chat) => chat.title)
  const open = (id: string) => client.getQueryData<{ conversation: Conversation }>(['conversation', id])!.conversation.title
  const stop = watchReplies(client)
  await until(() => open('c1') === 'Trip to Rome')
  stop()
  expect(titles(['conversations'])).toEqual(['Trip to Rome', 'My name', 'plan a trip'])
  expect(titles(['conversations', 'project'])).toEqual(['Trip to Rome', 'My name', 'plan a trip'])
  expect([open('c2'), open('c3')]).toEqual(['My name', 'plan a trip'])
})

test('a name given in another window arrives here, whatever name was shown', async () => {
  setTransport({ kind: 'local', send: async () => Response.json({ items: [], named: [{ conversationId: 'c1', title: 'My trip' }] }) })
  const client = new QueryClient()
  const chat = { id: 'c1', title: 'Trip to Rome' } as Conversation
  client.setQueryData(['conversations'], { items: [chat] })
  client.setQueryData(['conversation', 'c1'], { conversation: chat, messages: [] })
  const stop = watchReplies(client)
  await until(() => client.getQueryData<{ conversation: Conversation }>(['conversation', 'c1'])!.conversation.title === 'My trip')
  stop()
  expect(client.getQueryData<{ items: Conversation[] }>(['conversations'])!.items[0]!.title).toBe('My trip')
})

test('a name leaves a page and a list as old as they were', async () => {
  setTransport({ kind: 'local', send: async () => Response.json({ items: [], named: [{ conversationId: 'c7', title: 'My trip' }, { conversationId: 'c8', title: 'Same' }] }) })
  const client = new QueryClient()
  const chats = [{ id: 'c7', title: 'Trip to Rome' }, { id: 'c8', title: 'Same' }] as Conversation[]
  const old = { updatedAt: 1_000 }
  client.setQueryData(['conversations'], { items: chats }, old)
  client.setQueryData(['conversations', 'other'], { items: [chats[1]] }, old)
  for (const chat of chats) client.setQueryData(['conversation', chat.id], { conversation: chat, messages: [] }, old)
  // One that something else already marked for loading stays marked.
  await client.invalidateQueries({ queryKey: ['conversation', 'c7'] })
  const stop = watchReplies(client)
  await until(() => client.getQueryData<{ conversation: Conversation }>(['conversation', 'c7'])!.conversation.title === 'My trip')
  stop()
  const states = client.getQueryCache().getAll().map(({ queryKey, state }) => [queryKey.join('/'), state.dataUpdatedAt, state.isInvalidated])
  expect(states).toEqual([['conversations', 1_000, false], ['conversations/other', 1_000, false], ['conversation/c7', 1_000, true], ['conversation/c8', 1_000, false]])
})

test('a look that began before the person gave a name does not undo it', async () => {
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  const named = [{ conversationId: 'c9', was: 'plan a trip', title: 'Trip to Rome' }]
  let looks = 0
  setTransport({
    kind: 'local',
    send: async (path) => {
      if (path !== '/chat/running') return Response.json({ conversation: { id: 'c9', title: 'plan a trip' } })
      if (looks++) return Response.json({ items: [], named: [] })
      await held
      return Response.json({ items: [], named })
    },
  })
  const client = new QueryClient()
  client.setQueryData(['conversation', 'c9'], { conversation: { id: 'c9', title: 'Trip to Rome' }, messages: [] })
  const stop = watchReplies(client)
  await until(() => looks === 1)
  await renameChat(client, { id: 'c9', title: 'plan a trip' })
  answer()
  await Bun.sleep(30)
  stop()
  expect(client.getQueryData<{ conversation: Conversation }>(['conversation', 'c9'])!.conversation.title).toBe('plan a trip')
})

test('a name for a chat the list does not have makes the window load the list again, once', async () => {
  let lists = 0
  let looks = 0
  setTransport({
    kind: 'local',
    send: async (path) => {
      if (path === '/chat/running') return looks++, Response.json({ items: [], named: [{ conversationId: 'far', was: 'a', title: 'b' }] })
      return Response.json({ items: [] })
    },
  })
  const client = new QueryClient()
  const observer = new QueryObserver(client, { queryKey: ['conversations'], queryFn: async () => (lists++, { items: [] as Conversation[] }) })
  const leave = observer.subscribe(() => {})
  await until(() => lists === 1)
  await Bun.sleep(10)
  const stop = watchReplies(client)
  await until(() => lists === 2)
  await until(() => looks === 2)
  await Bun.sleep(30)
  stop()
  leave()
  expect(lists).toBe(2)
})
