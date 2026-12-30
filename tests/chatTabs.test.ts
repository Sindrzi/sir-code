// An agent opens its pages and previews in the tabs of its own chat.
import { expect, test } from 'bun:test'

import { agentTab, askForPage, changeTabs, closePreview, moveTabs, onTabsDropped, openPage, openPreview, readTabsState, reloadPreview, returnPage, showChat, type AppTab, type ChatTabs, type TabsState } from '../src/app/lib/chatTabs'
import { forgetChats } from '../src/app/lib/keptForReload'

const tab = (id: string, app: AppTab['app'] = 'browser', more: Partial<AppTab> = {}): AppTab => ({ id, app, ...more })
const group = (tabs: AppTab[], active: string | null = tabs[0]?.id ?? null, more: Partial<ChatTabs> = {}): ChatTabs => ({ tabs, active, open: true, ...more })
const start = (chats: TabsState['chats'] = {}, shared: AppTab[] = [], live: string[] = []): TabsState => ({ chats, shared, live })

test('a page opens in the chat of its agent and changes no other chat', () => {
  const before = start({ screen: group([tab('mine')]) }, [], ['mine'])
  const { state, opened } = openPage(before, 'away', 'https://a.test/', 'screen')
  expect(opened.fresh).toBe(true)
  expect(state.chats.screen).toBe(before.chats.screen!)
  expect(state.chats.away).toEqual({ tabs: [{ id: opened.tab, app: 'browser', url: 'https://a.test/', at: undefined }], active: opened.tab, open: true, unseen: true, page: opened.tab })
  expect(state.live).toEqual(['mine', opened.tab])
  // The next one goes on in the same tab.
  const again = openPage(state, 'away', 'https://b.test/', 'screen')
  expect(again.opened).toEqual({ tab: opened.tab, fresh: false })
})

test('in the chat on screen it is seen at once', () => {
  expect(openPage(start(), 'screen', 'https://a.test/', 'screen').state.chats.screen!.unseen).toBeUndefined()
  expect(openPreview(start(), 'screen', { path: '/a.html' }, 'screen').chats.screen!.unseen).toBeUndefined()
  expect(openPreview(start(), 'away', { path: '/a.html' }, null).chats.away!.unseen).toBe(true)
})

test('a shared tab is used only where it is open and in front', () => {
  const shared = [tab('s', 'browser', { url: 'https://person.test/' }), tab('f', 'files', { path: '/person.txt' })]
  for (const mine of [undefined, group([], 's', { open: false }), group([tab('t', 'terminal')], 't')]) {
    const state = start(mine ? { a: mine } : {}, shared)
    expect(agentTab(state, 'a', 'browser')).toBeUndefined()
    expect(returnPage(state, 'a')).toBeNull()
    const opened = openPage(state, 'a', 'https://a.test/', null)
    expect(opened.opened.tab).not.toBe('s')
    expect(opened.state.shared).toBe(shared)
    expect(openPreview(state, 'a', { path: '/a.html' }, null).shared).toBe(shared)
  }
  const front = start({ a: group([tab('own')], 's') }, shared, ['s'])
  expect(openPage(front, 'a', 'https://a.test/', null).opened).toEqual({ tab: 's', fresh: false })
  expect(openPreview(start({ a: group([], 'f') }, shared), 'a', { path: '/a.html' }, null).shared[1]!.path).toBe('/a.html')
})

test('the page of a chat stays its page while another app is in front', () => {
  let state = openPage(start({ a: group([tab('one'), tab('two')], 'one', { page: 'one' }) }, [], ['one', 'two']), 'a', 'https://a.test/', 'a').state
  state = openPreview(state, 'a', { path: '/shot.png' }, 'a')
  expect(agentTab(state, 'a', 'files')!.id).toBe(state.chats.a!.active!)
  expect(agentTab(state, 'a', 'browser')!.id).toBe('one')
})

test('a page that was closed comes back at its last address', () => {
  const state = start({ a: group([tab('one', 'browser', { url: 'https://a.test/', at: 'https://a.test/deep' })]) })
  const back = returnPage(state, 'a')!
  expect(back.opened).toEqual({ tab: 'one', fresh: true })
  expect(agentTab(back.state, 'a', 'browser')!.at).toBe('https://a.test/deep')
  expect(back.state.chats.a!.unseen).toBeUndefined()
  // Opened somewhere else, the old address is over.
  expect(agentTab(openPage(state, 'a', 'https://b.test/', null).state, 'a', 'browser')).toMatchObject({ url: 'https://b.test/', at: undefined })
})

test('closing and reloading a preview touches only the chat of the agent', () => {
  const state = start({ a: group([tab('a', 'files', { path: '/w/x/a.html' })]), b: group([tab('b', 'files', { path: '/w/b.html' })]) })
  const closed = closePreview(state, 'a')
  expect(closed.chats.a!.tabs[0]).toMatchObject({ path: '/w/x', folder: true, shown: 1 })
  expect(closed.chats.b!.tabs[0]).toBe(state.chats.b!.tabs[0]!)
  expect(reloadPreview(state, 'a').chats.a!.tabs[0]).toMatchObject({ path: '/w/x/a.html', reloaded: 1 })
  expect(closePreview(state, 'c')).toBe(state)
  // The same file opens again after it was closed.
  expect(openPreview(closed, 'a', { path: '/w/x/a.html' }, null).chats.a!.tabs[0]).toMatchObject({ path: '/w/x/a.html', folder: false, shown: 2 })
})

test('what opens in the first reply goes along to the address of the chat', () => {
  const draft = openPage(start(), 'draft', 'https://a.test/', 'draft')
  const early = openPreview(draft.state, 'named', { path: '/a.html' }, 'draft')
  const moved = moveTabs(early, 'draft', 'named')
  expect(Object.keys(moved.chats)).toEqual(['named'])
  expect(moved.chats.named!.tabs.map(({ app }) => app)).toEqual(['browser', 'files'])
  expect(agentTab(moved, 'named', 'browser')!.id).toBe(draft.opened.tab)
  expect(moveTabs(moved, 'draft', 'named')).toBe(moved)
})

test('in the window: a page for a chat, for the person, and none for a deleted chat', () => {
  changeTabs(() => start())
  showChat('screen')
  expect(askForPage({ chat: 'away' })).toBeNull()
  const away = askForPage({ chat: 'away', url: 'https://a.test/' })!
  const mine = askForPage({ url: 'https://mine.test/' })!
  expect(readTabsState().chats.screen!.tabs.map(({ id }) => id)).toEqual([mine.tab])
  expect(readTabsState().chats.away!.unseen).toBe(true)
  showChat('away')
  expect(readTabsState().chats.away!.unseen).toBeUndefined()
  const dropped: string[] = []
  const off = onTabsDropped((chat) => dropped.push(chat))
  forgetChats('away')
  off()
  expect([dropped, Object.keys(readTabsState().chats)]).toEqual([['away'], ['screen']])
  expect(away.tab).not.toBe(mine.tab)
  showChat(null)
  expect(askForPage({ url: 'https://x.test/' })).toBeNull()
  changeTabs(() => start())
})
