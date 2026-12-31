// What the page of a chat shows of an answer written again, an edit and a
// direction: over the real routes, compared with what the server holds.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import * as reactDom from 'react-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'

import { ToastProvider } from '../src/app/components/ui'
import { api, type ConversationPage } from '../src/app/lib/api'
import type { ChatRequest } from '../src/app/lib/stream'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { currentTurns, dismissTurn, joinReply, startTurn, steerReply } from '../src/app/lib/turn'
import { Chat } from '../src/app/pages/Chat'
import type { Message } from '../src/shared/types'
import { replies } from '../src/worker/replyRegistry'
import { adapterApp, until, type Said } from './adapters'

// What opens over the page has no place in a drawing without a window.
const real = { ...reactDom }
void mock.module('react-dom', () => ({ ...real, createPortal: () => null }))
afterAll(() => void mock.module('react-dom', () => real))

const [storage, page] = [globalThis.localStorage, globalThis.document]
let app: Awaited<ReturnType<typeof adapterApp>>
let client: QueryClient
let id: string
beforeEach(async () => {
  app = await adapterApp()
  client = new QueryClient()
  id = ''
  setTransport({ kind: 'local', send: async (path: string, init?: RequestInit) => app.request(path, init) } as never)
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} } as never
  globalThis.document = { hidden: false } as never
})
afterEach(async () => {
  for (const turn of currentTurns()) dismissTurn(turn.key)
  await app.close()
  setTransport(localTransport())
  Object.assign(globalThis, { localStorage: storage, document: page })
})

const ask = async (said: Said, request: Partial<ChatRequest>) => {
  app.state.answers.push(said)
  await startTurn(client, { ...(id ? { conversationId: id } : {}), model: app.models.chat, ...request } as ChatRequest, { onConversation: (conversation) => void (id = conversation.id) })
}
const cached = () => client.getQueryData<ConversationPage>(['conversation', id])!.messages
const plain = (messages: Message[]) => messages.map(({ id, role, content, interrupted, aside = false, unfinished = false }) => ({ id, role, content, interrupted, aside, unfinished }))
const same = async () => expect(plain(cached())).toEqual(plain((await api<ConversationPage>(`/conversations/${id}`)).messages))
const idOf = (content: string) => cached().find((message) => message.content === content)!.id
/** The page below its title, which has the words of the first question. */
const drawn = () =>
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[`/c/${id}`]}>
          <Routes>
            <Route path="/c/:id" element={<Chat />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  ).replace(/[\s\S]*<\/header>/, '')

test('a refused edit shows its words until it is put away, and then the chat as it was', async () => {
  await ask({ text: 'answer one' }, { content: 'question one' })
  const before = plain(cached())
  await ask({ status: 400 }, { editMessageId: idOf('question one'), content: 'other words' })
  expect(currentTurns()[0]).toMatchObject({ status: 'error', saved: false, userMessage: { content: 'other words' } })
  expect(plain(cached())).toEqual(before)
  expect(drawn()).toContain('other words')
  expect(drawn()).not.toContain('question one')
  dismissTurn(currentTurns()[0]!.key)
  expect(plain(cached())).toEqual(before)
  expect(drawn()).toContain('question one')
  await same()
})

test('a question without an answer can be answered, and the answer before it is not offered to go', async () => {
  await ask({ text: 'answer one' }, { content: 'question one' })
  expect(drawn()).toContain('aria-label="Regenerate"')
  expect(drawn()).not.toContain('Get an answer')
  await ask({ status: 400 }, { content: 'question two' })
  dismissTurn(currentTurns()[0]!.key)
  expect(drawn()).toContain('Get an answer')
  expect(drawn()).not.toContain('aria-label="Regenerate"')
  await ask({ text: 'answer two' }, { regenerate: true })
  expect(cached().map((message) => message.content)).toEqual(['question one', 'answer one', 'question two', 'answer two'])
  expect(drawn()).not.toContain('Get an answer')
  await same()
})

test('a direction leaves the text on screen above it, marked, and a side question stays one', async () => {
  app.state.answers.push({ text: Array(60).fill('Half a thought '), every: 40 })
  const reply = ask({ text: 'The new way.' }, { content: 'question one' })
  await until(() => Boolean(currentTurns()[0]?.text))
  await steerReply(client, { conversationId: id, replyId: currentTurns()[0]!.assistantMessageId!, content: 'Another way' })
  await reply
  expect(cached().map((message) => message.content.slice(0, 14))).toEqual(['question one', 'Half a thought', 'Another way', 'The new way.'])
  await same()
  const html = drawn()
  expect(html).toContain('Not finished')
  expect(html.indexOf('Half a thought')).toBeLessThan(html.indexOf('Another way'))
  await ask({ text: 'aside' }, { content: 'by the way', aside: true })
  await ask({ text: 'aside again' }, { regenerate: true, replyId: idOf('aside') })
  expect(cached().at(-1)).toMatchObject({ content: 'aside again', aside: true })
  await same()
})

test('a window that joins an edit shows the new words over the old chat', async () => {
  await ask({ text: 'answer one' }, { content: 'question one' })
  let goOn = () => {}
  app.state.answers.push({ text: 'new', hold: new Promise<void>((resolve) => (goOn = resolve)) })
  const elsewhere = app.start('chat', { conversationId: id, editMessageId: idOf('question one'), content: 'other words' }).then(app.read)
  await until(() => Boolean(replies.running()[0]?.events.some((event) => event.type === 'delta')))
  const joined = joinReply(client, id)
  await until(() => Boolean(currentTurns()[0]?.text))
  const html = drawn()
  expect(html).toContain('other words')
  for (const old of ['question one', 'answer one']) expect(html).not.toContain(old)
  goOn()
  await Promise.all([elsewhere, joined])
  expect(cached().map((message) => message.content)).toEqual(['other words', 'new'])
  await same()
})
