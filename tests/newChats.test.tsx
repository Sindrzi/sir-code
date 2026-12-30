// "New chat" is always a new chat: first messages that wait for the server
// belong to the empty chat they were sent from, and to no other.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import * as reactDom from 'react-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'

import { Sidebar } from '../src/app/components/Shell'
import { ToastProvider } from '../src/app/components/ui'
import { chatFor, chooseIn, draftAt, draftOf, isUnsure, newChat, newChatNamed, newChatsListed, placeOf, setNewChatFolder, settle, unsentChat, waitingChats } from '../src/app/lib/newChats'
import { changeQueue, newChatQueue, queueOf } from '../src/app/lib/queuedMessages'
import { dropWords, returnWords, setWords, wordsFor } from '../src/app/lib/returnedWords'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { currentTurns, startTurn } from '../src/app/lib/turn'
import { Chat } from '../src/app/pages/Chat'
import type { ApprovalMode } from '../src/shared/config'
import type { ChatEvent, Conversation, Message } from '../src/shared/types'

// What opens over the page has no place in a drawing without a window.
const real = { ...reactDom }
void mock.module('react-dom', () => ({ ...real, createPortal: () => null }))
afterAll(() => void mock.module('react-dom', () => real))

const EMPTY = 'What can I help with?'
const storage = globalThis.localStorage
let client: QueryClient
/** What the server was asked, and how to let it answer. */
let asked: { path: string; body: Record<string, unknown> }[] = []
let start: Record<string, () => void> = {}
let refuse = new Set<string>()
/** A computer with an older version gives a new chat an id of its own. */
let older = false
/** The answer ends before it says anything. */
let silent = false
/** What the window remembers of the last choices. */
let last: Record<string, string> = {}

const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 200 && !check(); tries++) await Bun.sleep(5)
  expect(check()).toBe(true)
}

beforeEach(() => {
  globalThis.localStorage = { getItem: (name: string) => last[name] ?? null, setItem: () => {}, removeItem: () => {} } as unknown as Storage
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['conversations'], { items: [] })
  asked = []
  start = {}
  refuse = new Set()
  older = false
  silent = false
  last = {}
  setTransport({
    kind: 'local',
    send: async (path, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      asked.push({ path, body })
      if (path !== '/chat') return Response.json({ items: [] })
      const content = String(body.content)
      await new Promise<void>((resolve) => (start[content] = resolve))
      if (refuse.has(content)) return Response.json({ error: 'model', message: 'Unknown model.' }, { status: 400 })
      if (silent) return new Response('')
      const id = String(body.conversationId ?? (older ? `chat-${content}` : body.draftId))
      const conversation = { id, title: content, model: 'm', projectId: null, workdir: null, pinned: false, archived: false, createdAt: 1, updatedAt: Date.now() } as Conversation
      const message = (role: Message['role'], text: string): Message => ({ id: `${role}-${content}`, conversationId: id, role, content: text, model: null, interrupted: false, createdAt: 1 })
      const events: ChatEvent[] = [
        { type: 'start', conversation, userMessage: message('user', content), assistantMessageId: `assistant-${content}` },
        { type: 'done', message: message('assistant', `Answer to ${content}`), usage: { used: 1, limit: 50, resetsAt: 0 } },
      ]
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))
    },
  })
})
afterEach(async () => {
  for (const answer of Object.values(start)) answer()
  await until(() => !currentTurns().length)
  setTransport(localTransport())
  globalThis.localStorage = storage
})

const send = (content: string, draftId = crypto.randomUUID()) => {
  const over = startTurn(client, { draftId, content })
  over.catch(() => {})
  return { draftId, over }
}
/** The app as it is drawn at an address; `draft` is the empty chat that is open there. */
const screen = (path: string, draft?: string) => {
  // Drawing asks whether the window is hidden.
  globalThis.document = { hidden: false } as Document
  try {
    return drawn(path, draft)
  } finally {
    delete (globalThis as { document?: Document }).document
  }
}
const drawn = (path: string, draft?: string) =>
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[{ pathname: path, state: draft ? { draft } : null }]}>
          <Sidebar />
          <Routes>
            <Route index element={<Chat />} />
            <Route path="c/:id" element={<Chat />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
const list = (html: string) => html.slice(html.indexOf('aria-label="Chats"')).split('</nav>')[0]!
const chat = (html: string) => html.slice(html.indexOf('<h1'))
const times = (html: string, words: string) => html.split(words).length - 1

test('New chat is empty right after sending, and still after the server has named the first one', async () => {
  const first = send('apples')
  await until(() => Boolean(start.apples))
  expect(screen('/', first.draftId)).not.toContain(EMPTY)
  expect(screen('/')).toContain(EMPTY)
  expect(times(list(screen('/')), '>apples<')).toBe(1)
  start.apples!()
  await first.over
  expect(screen('/')).toContain(EMPTY)
  expect(times(list(screen('/')), '>apples<')).toBe(1)
})

test('three first messages at once: none stops another, and each is on its own screen', async () => {
  const sent = ['one', 'two', 'three'].map((content) => ({ content, ...send(content) }))
  await until(() => ['one', 'two', 'three'].every((content) => start[content]))
  expect(currentTurns().map((turn) => turn.userMessage?.content)).toEqual(['one', 'two', 'three'])
  for (const { content, draftId } of sent) {
    const shown = chat(screen('/', draftId))
    for (const other of ['one', 'two', 'three']) expect([content, other, shown.includes(`>${other}<`)]).toEqual([content, other, other === content])
  }
  for (const content of ['two', 'three', 'one']) start[content]!()
  await Promise.all(sent.map(({ over }) => over))
  expect(asked.some(({ path }) => path === '/chat/stop')).toBe(false)
})

test('a chat the list already had when it was named is not listed twice', async () => {
  const first = send('pears')
  await until(() => Boolean(start.pears))
  client.setQueryData(['conversations'], { items: [{ id: first.draftId, title: 'pears', model: 'm', projectId: null, pinned: false, archived: false, createdAt: 1, updatedAt: Date.now(), working: true }] })
  expect(times(list(screen('/')), '>pears<')).toBe(1)
  // Opened from there it is the same chat, with its words once.
  client.setQueryData(['conversation', first.draftId], { conversation: { id: first.draftId, title: 'Fruit', model: 'm' }, messages: [{ id: 'u', conversationId: first.draftId, role: 'user', content: 'pears', model: null, interrupted: false, createdAt: 1, clientId: currentTurns()[0]!.userMessage!.clientId }] })
  expect(times(chat(screen(`/c/${first.draftId}`)), 'pears<')).toBe(1)
  start.pears!()
  await first.over
  expect(client.getQueryData<{ items: Conversation[] }>(['conversations'])!.items.map((chat) => chat.id)).toEqual([first.draftId])
})

test('the same words in two new chats are two messages, also when the first got lost', async () => {
  refuse.add('hello')
  const first = send('hello')
  await until(() => Boolean(start.hello))
  start.hello!()
  await expect(first.over).rejects.toThrow('Unknown model.')
  delete start.hello
  refuse.clear()
  const second = send('hello')
  await until(() => Boolean(start.hello))
  start.hello!()
  await second.over
  const ids = asked.filter(({ path }) => path === '/chat').map(({ body }) => body.clientId)
  expect(new Set(ids).size).toBe(2)
})

const nowhere = () => false

test('the page moves to the address of the chat it shows, and only of that one', async () => {
  older = true
  const first = send('plums', unsentChat())
  await until(() => Boolean(start.plums))
  const next = unsentChat()
  expect(next).not.toBe(first.draftId)
  expect([settle(first.draftId, null, nowhere), settle(next, null, nowhere)]).toEqual([null, null])
  changeQueue(newChatQueue(first.draftId), () => [{ id: 'q', content: 'and pears' }])
  start.plums!()
  await first.over
  expect([settle(first.draftId, null, nowhere), settle(next, null, nowhere)]).toEqual([{ to: '/c/chat-plums' }, null])
  // What is kept for it stays with it, under either name.
  expect(draftOf('chat-plums')).toBe(first.draftId)
  expect([queueOf('chat-plums').length, queueOf(newChatQueue(first.draftId)).length, queueOf(newChatQueue(next)).length]).toEqual([1, 0, 0])
})

test('one that could not be sent stays in the list with its words, and the next one stays empty', async () => {
  refuse.add('melons')
  const first = send('melons', unsentChat())
  await until(() => Boolean(start.melons))
  start.melons!()
  await expect(first.over).rejects.toThrow('Unknown model.')
  returnWords(first.draftId, 'melons')
  expect(list(screen('/'))).toContain('Not sent')
  expect(draftAt(placeOf(newChat(first.draftId)!).draft)).toBe(unsentChat())
  expect(draftAt({ draft: placeOf(newChat(first.draftId)!).draft })).toBe(first.draftId)
  expect(wordsFor(unsentChat())).toBe('')
  expect(chat(screen('/', first.draftId))).toContain('>melons</textarea>')
  // The server had it after all: that is the chat.
  expect(settle(first.draftId, null, (id) => id === first.draftId)).toEqual({ to: `/c/${first.draftId}` })
  dropWords(first.draftId)
  expect(waitingChats()).toEqual([])
})

test('an unsent message is still in its project; asked for in another one it leaves the folder behind', () => {
  const draft = unsentChat()
  expect(settle(undefined, 'shop', nowhere)).toEqual({ to: '/?project=shop', draft })
  expect(settle(draft, 'shop', nowhere)).toBeNull()
  setWords(draft, 'half a thought')
  setNewChatFolder(draft, '/work/shop/api')
  expect(settle(undefined, null, nowhere)).toEqual({ to: '/?project=shop', draft })
  // Chosen beside the message box: the same chat, with its folder.
  settle(draft, 'garden', nowhere)
  expect(newChat(draft)).toMatchObject({ projectId: 'garden', folder: '/work/shop/api' })
  expect(settle(undefined, 'shop', nowhere)).toEqual({ to: '/?project=shop', draft })
  expect([newChat(draft)?.folder, wordsFor(draft)]).toEqual([null, 'half a thought'])
  dropWords(draft)
  expect(settle(undefined, null, nowhere)).toEqual({ to: '/', draft })
})

test('a place in the history from before the app was loaded again is the chat it became, or a new one', () => {
  expect(settle('0f0f', null, (id) => id === '0f0f')).toEqual({ to: '/c/0f0f' })
  expect(settle('0f0f', null, nowhere)).toEqual({ to: '/', draft: unsentChat() })
})

test('what is queued behind a first message that was refused waits', async () => {
  refuse.add('kiwis')
  const first = send('kiwis', unsentChat())
  await until(() => Boolean(start.kiwis))
  changeQueue(newChatQueue(first.draftId), () => [{ id: 'queued-1', content: 'and limes' }])
  let paused = false
  const over = first.over.catch(() => {})
  start.kiwis!()
  // The moment the chat is no longer busy is the moment its queue could run.
  await until(() => !currentTurns().length)
  paused = screen('/', first.draftId).includes('Paused')
  await over
  expect(paused).toBe(true)
  changeQueue(newChatQueue(first.draftId), () => [])
})

test('a chat that was sent keeps its mode and effort, whatever is chosen in the next one', async () => {
  const draftId = unsentChat()
  const choices = { approvals: 'ask' as ApprovalMode, efforts: {} }
  const over = startTurn(client, { draftId, content: 'figs', approvals: 'ask' }, { choices })
  await until(() => Boolean(start.figs))
  last = { approvals: 'auto' }
  expect(screen('/')).toContain('Tool permissions: Guarded')
  expect(screen('/', draftId)).toContain('Tool permissions: Ask before risky tools')
  chooseIn(draftId, { approvals: 'plan', efforts: { m: 'high' } })
  chooseIn(unsentChat(), { approvals: 'plan' })
  start.figs!()
  await over
  // Also at its address, and the empty one still goes by the last choice.
  expect(screen(`/c/${draftId}`)).toContain('Tool permissions: Plan')
  expect(newChat(draftId)?.choices).toEqual({ approvals: 'plan', efforts: { m: 'high' } })
  expect(newChat(unsentChat())?.choices).toBeNull()
})

test('other words in a chat whose answer got lost are another chat, with all it holds', async () => {
  refuse.add('dates')
  const first = send('dates', unsentChat())
  await until(() => Boolean(start.dates))
  start.dates!()
  await expect(first.over).rejects.toThrow('Unknown model.')
  changeQueue(newChatQueue(first.draftId), () => [{ id: 'queued-2', content: 'later' }])
  expect(chatFor(first.draftId, 'dates')).toBe(first.draftId)
  const other = chatFor(first.draftId, 'dates and nuts')
  expect(other).not.toBe(first.draftId)
  expect([newChat(first.draftId), queueOf(newChatQueue(first.draftId)).length, queueOf(newChatQueue(other)).length]).toEqual([undefined, 0, 1])
  // Its old place is the chat the server has.
  expect(settle(first.draftId, null, (id) => id === first.draftId)).toEqual({ to: `/c/${first.draftId}` })
  changeQueue(newChatQueue(other), () => [])
})

test('stopped, and then the answer ends without a word: not working any more', async () => {
  silent = true
  const first = send('grapes', unsentChat())
  await until(() => Boolean(start.grapes))
  void currentTurns()[0]!.stop()
  start.grapes!()
  await expect(first.over).rejects.toThrow('Could not reach the server.')
  expect(newChat(first.draftId)?.state).toBe('failed')
})

test('queues of new chats nobody knows go to their chat once it is listed, else to the empty one', () => {
  changeQueue(newChatQueue('gone-1'), () => [{ id: 'queued-3', content: 'arrived' }])
  changeQueue(newChatQueue('gone-2'), () => [{ id: 'queued-4', content: 'lost' }])
  expect(isUnsure('gone-1')).toBe(true)
  newChatsListed((id) => id === 'gone-1', false)
  expect(queueOf(newChatQueue('gone-1'))).toHaveLength(1)
  newChatsListed((id) => id === 'gone-1', true)
  expect([queueOf('gone-1'), queueOf(newChatQueue(unsentChat()))].map((items) => items.map(({ content }) => content))).toEqual([['arrived'], ['lost']])
  changeQueue('gone-1', () => [])
  changeQueue(newChatQueue(unsentChat()), () => [])
})

/** Runs `body` in a page that was loaded with this much in its storage. */
const loaded = async (session: Record<string, unknown>, queues: unknown, body: string, setup = '') => {
  const text = Object.fromEntries(Object.entries(session).map(([name, value]) => [name, typeof value === 'string' ? value : JSON.stringify(value)]))
  const script = `
    const store = (all) => ({ all, getItem: (k) => all[k] ?? null, setItem: (k, v) => void (all[k] = v), removeItem: (k) => void delete all[k] })
    globalThis.localStorage = store({ 'sircode:queues:v1': ${JSON.stringify(JSON.stringify(queues))} })
    globalThis.sessionStorage = store(${JSON.stringify(text)})
    ${setup}
    const n = await import('./src/app/lib/newChats'), q = await import('./src/app/lib/queuedMessages'), w = await import('./src/app/lib/returnedWords'), c = await import('./src/app/lib/clientIds')
    const stored = () => Object.values(sessionStorage.all).join(' ')
    console.log(JSON.stringify(await (async () => { ${body} })()))`
  const run = Bun.spawn([process.execPath, '-e', script], { cwd: `${import.meta.dir}/..`, stdout: 'pipe', stderr: 'pipe' })
  const [out, wrong] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()])
  if (!out) throw new Error(wrong)
  return JSON.parse(out) as unknown
}
const NEW = 'sircode:new-chats:v1'
const WORDS = 'sircode:words:v1'
const UNSURE = 'sircode:unsure:v1'
const row = (id: string, state: string, more = {}) => ({ id, was: [], state, projectId: null, folder: null, conversationId: null, title: `${id} words`, content: `${id} words`, model: 'm', choices: { approvals: 'ask', efforts: {} }, sentAt: 1, ...more })

test('loaded again while first messages wait: each keeps its place, words and queue', async () => {
  const queues = { queues: { 'new:a': [{ id: 'q1', content: 'after a' }], 'new:b': [{ id: 'q2', content: 'after b' }] }, paused: ['new:b'] }
  const session = { [NEW]: { unsent: 'c', chats: [row('a', 'sending'), row('b', 'sending'), row('c', 'unsent', { choices: null })] }, [WORDS]: [['c', 'typed']] }
  const seen = await loaded(session, queues, `
    const before = [n.isUnsure('a'), n.settle('a', null, () => false), q.queueOf('new:a').length]
    n.newChatsListed((id) => id === 'a', true)
    return [before, n.settle('a', null, () => false), n.newChat('a').choices.approvals, q.queueOf('a').length, n.newChat('b').state, w.wordsFor('b'), q.queueOf('new:b').length, w.wordsFor(n.unsentChat())]`)
  expect(seen).toEqual([[true, null, 1], { to: '/c/a' }, 'ask', 1, 'failed', 'b words', 1, 'typed'])
})

test('a tab loaded with the storage of another one has a new chat of its own', async () => {
  const session = { [NEW]: { unsent: 'c', chats: [row('c', 'unsent', { choices: null, projectId: 'shop', folder: '/work/shop' })] }, [WORDS]: [['c', 'typed']] }
  // The other tab sent "c" meanwhile: a place that names it is still this tab's empty chat.
  const seen = await loaded(session, {}, `
    const mine = n.unsentChat(), chat = n.newChat(mine)
    return [mine === 'c', n.draftAt({ draft: 'c' }) === mine, n.isUnsure('c'), n.settle('c', 'shop', (id) => id === 'c'), chat.projectId, chat.folder, w.wordsFor(mine), w.wordsFor('c')]`)
  expect(seen).toEqual([false, true, false, null, 'shop', '/work/shop', 'typed', ''])
})

test('when the storage is full, nothing old is read back as if it were true', async () => {
  const session = { [NEW]: { unsent: 'c', chats: [row('c', 'unsent')] } }
  expect(await loaded(session, {}, `return sessionStorage.getItem('${NEW}')`, `sessionStorage.setItem = () => { throw new Error('full') }`)).toBeNull()
})

test('broken stored data does not stop the app', async () => {
  for (const broken of [{ chats: {} }, { chats: [null] }, { a: 1 }, [['a', 5]], {}, [null], [['a', null]], { unsent: 'c', chats: [{ id: 'c', state: 'unsent' }, row('d', 'named')] }, 'x', 7, null, '{'])
    expect(await loaded({ [NEW]: broken, [WORDS]: broken, [UNSURE]: broken }, {}, `return [Boolean(n.unsentChat()), n.waitingChats().length]`)).toEqual([true, 0])
  // What is right beside it is still used.
  expect(await loaded({ [WORDS]: [null, ['a', 5], ['b', 'typed']] }, {}, `return w.wordsFor('b')`)).toBe('typed')
})

test('no text of a chat stays in storage once the server has it, or it is deleted', async () => {
  const session = { [NEW]: { unsent: 'c', chats: [row('a', 'sending'), row('b', 'failed'), row('c', 'unsent')] }, [WORDS]: [['b', 'b words'], ['old', 'half a thought'], ['other', 'kept']] }
  const seen = await loaded(session, { queues: { old: [{ id: 'q1', content: 'queued there' }] } }, `
    const { forgetChats } = await import('./src/app/lib/keptForReload')
    c.giveUpClientId(c.clientIdFor('old', 'sent there'))
    n.newChatsListed((id) => id === 'a', true)
    const named = [stored().includes('a words'), stored().includes('b words'), n.newChat('a').choices.approvals]
    forgetChats('old')
    const one = [stored().includes('half a thought'), stored().includes('sent there'), q.queueOf('old').length, stored().includes('kept')]
    w.setWords(n.unsentChat(), 'still mine')
    forgetChats(null)
    return [named, one, n.newChat('a') === undefined, stored().includes('kept'), stored().includes('still mine'), w.wordsFor('b')]`)
  expect(seen).toEqual([[false, true, 'ask'], [false, false, 0, true], true, false, true, 'b words'])
})

test('words given back are taken out again when the list has their chat, however late', async () => {
  const session = {
    [NEW]: { unsent: 'c', chats: [row('a', 'failed'), row('b', 'failed'), row('c', 'unsent')] },
    [WORDS]: [['a', 'a words'], ['b', 'b words\n\nand more']],
    [UNSURE]: [['id-a', { key: 'a\n\na words', content: 'a words', at: 1, onItsWay: false }]],
  }
  const seen = await loaded(session, {}, `
    n.newChatsListed((id) => id === 'a', true)
    const first = [w.wordsFor('a'), w.wordsFor('b'), n.newChat('b').state]
    n.newChatsListed(() => true, true)
    return [first, w.wordsFor('b'), n.newChat('b').state, stored().includes('a words')]`)
  expect(seen).toEqual([['', 'b words\n\nand more', 'failed'], 'and more', 'named', false])
})

test('a queued message that went out as a first message is not sent again once the list has that chat', async () => {
  const two = { id: 'queued-2', content: 'two', sentIn: 'a' }
  const three = { id: 'queued-3', content: 'three' }
  // One that this window sent, one that a closed window left behind, and one that did not arrive.
  const session = { [NEW]: { chats: [row('a', 'failed', { content: 'two' })] } }
  const queues = { queues: { 'new:a': [two, three], 'new:b': [{ ...two, sentIn: 'b' }, three], 'new:d': [{ ...two, sentIn: 'd' }] }, paused: ['new:a', 'new:b'] }
  const seen = await loaded(session, queues, `
    n.newChatsListed((id) => id === 'a' || id === 'b', true)
    const text = (key) => q.queueOf(key).map(({ content }) => content)
    return [text('a'), text('b'), text('new:' + n.unsentChat())]`)
  expect(seen).toEqual([['three'], ['three'], ['two']])
})

test('the same when the answer comes after all, and only for the chat it went out in', () => {
  const draft = 'first-of-two'
  changeQueue(newChatQueue(draft), () => [{ id: 'queued-5', content: 'two', sentIn: draft }, { id: 'queued-6', content: 'two' }, { id: 'queued-7', content: 'x', sentIn: 'elsewhere' }])
  newChatNamed(draft, 'chat-of-two')
  expect(queueOf('chat-of-two').map(({ id }) => id)).toEqual(['queued-6', 'queued-7'])
  changeQueue('chat-of-two', () => [])
})

test('a full storage loses no draft that is stored already', async () => {
  const seen = await loaded({ [WORDS]: [['seed', 'half a thought']], [NEW]: { chats: [row('c', 'unsent')] } }, {}, `
    w.setWords('other', 'more')
    c.clientIdFor('other', 'sent')
    return [stored().includes('half a thought'), sessionStorage.getItem('${NEW}')]`, `sessionStorage.setItem = () => { throw new Error('full') }`)
  expect(seen).toEqual([true, null])
})
