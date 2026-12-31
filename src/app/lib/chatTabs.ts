// The tabs of the right sidebar. Each chat keeps its own; a tab can be shared
// with every chat instead. An agent works in the tabs of its own chat, also
// while another chat is on screen, so all of them are kept in one place.

import { useSyncExternalStore } from 'react'

import { onForgetChats } from './keptForReload'
import { newChat } from './newChats'

/** The apps the right sidebar can hold. */
export type AppId = 'files' | 'terminal' | 'browser' | 'diff'
export type AppTab = {
  id: string
  app: AppId
  path?: string
  folder?: boolean
  /** Where a text opens. */
  line?: number
  /** Counts what the agent did to a preview: each one shows the path, or reads it, again. */
  shown?: number
  reloaded?: number
  url?: string
  /** Where the page is now, for when it has to be opened again. Never stored. */
  at?: string
  shared?: boolean
  private?: boolean
}
/** `page` is the browser tab last in front, `unseen` that the agent opened something nobody has looked at yet. */
export type ChatTabs = { tabs: AppTab[]; active: string | null; open: boolean; page?: string; unseen?: boolean }
/** `live` names the browser tabs whose page is there, on screen or not. */
export type TabsState = { chats: Record<string, ChatTabs>; shared: AppTab[]; live: string[] }

const TABS_KEY = 'sircode.apps.tabs.v2'
export const EMPTY_CHAT: ChatTabs = { tabs: [], active: null, open: false }
/** A browser-style tab id: one app per tab, the same app may fill several. */
export const tabId = () => `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

// ---------------------------------------------------------------------------
// What happens to the tabs, without a window.

export const chatTabs = (state: TabsState, chat: string): ChatTabs => state.chats[chat] ?? EMPTY_CHAT
export const changeChat = (state: TabsState, chat: string, change: (current: ChatTabs) => ChatTabs): TabsState => {
  const next = change(chatTabs(state, chat))
  // Whichever way a browser tab came to the front, it is the chat's page now.
  const front = next.tabs.find((tab) => tab.id === next.active && tab.app === 'browser')
  return { ...state, chats: { ...state.chats, [chat]: front ? { ...next, page: front.id } : next } }
}
const changeTab = (state: TabsState, id: string, change: (tab: AppTab) => AppTab): TabsState => {
  const has = (tabs: AppTab[]) => tabs.some((tab) => tab.id === id)
  const each = (tabs: AppTab[]) => tabs.map((tab) => (tab.id === id ? change(tab) : tab))
  if (has(state.shared)) return { ...state, shared: each(state.shared) }
  const [chat, group] = Object.entries(state.chats).find(([, { tabs }]) => has(tabs)) ?? []
  return chat && group ? { ...state, chats: { ...state.chats, [chat]: { ...group, tabs: each(group.tabs) } } } : state
}

/**
 * The tab an agent of this chat works in: the one in front there, else the
 * chat's own. A shared tab is the person's, so only while it is in front.
 */
export function agentTab(state: TabsState, chat: string, app: AppId): AppTab | undefined {
  const { tabs, active, open, page } = chatTabs(state, chat)
  const own = tabs.filter((tab) => tab.app === app)
  return (
    own.find((tab) => tab.id === active) ??
    (open ? state.shared.find((tab) => tab.id === active && tab.app === app) : undefined) ??
    (app === 'browser' ? own.find((tab) => tab.id === page) : undefined) ??
    own.at(-1)
  )
}

/** The pages of these tabs are there from now on. */
export const keepPages = (state: TabsState, ids: string[]): TabsState => {
  const added = ids.filter((id) => !state.live.includes(id))
  return added.length ? { ...state, live: [...state.live, ...added] } : state
}

export const closePages = (state: TabsState, ids: string[]): TabsState => ({ ...state, live: state.live.filter((id) => !ids.includes(id)) })
/** The page of a tab went somewhere else. */
export const pageMoved = (state: TabsState, id: string, at: string): TabsState => changeTab(state, id, (tab) => (tab.at === at ? tab : { ...tab, at }))
/** The browser tabs whose page is there, with their chat; null for a shared one. In an order that never changes, because a page that moves in the document loads again. */
export const livePages = (state: TabsState): { tab: AppTab; chat: string | null }[] =>
  [...state.shared.map((tab) => ({ tab, chat: null })), ...Object.entries(state.chats).flatMap(([chat, { tabs }]) => tabs.map((tab) => ({ tab, chat })))]
    .filter(({ tab }) => tab.app === 'browser' && state.live.includes(tab.id))
    .sort((a, b) => (a.tab.id < b.tab.id ? -1 : 1))

export type OpenedPage = { tab: string; /** Its page is only being made, at the address asked for. */ fresh: boolean }
/** The agent of a chat, or the person, opens a page. `screen` is the chat on screen. */
export function openPage(state: TabsState, chat: string, url: string, screen: string | null): { state: TabsState; opened: OpenedPage } {
  const known = agentTab(state, chat, 'browser')
  const tab = known ?? { id: tabId(), app: 'browser' as const }
  const fresh = !state.live.includes(tab.id)
  const listed = known ? state : changeChat(state, chat, (current) => ({ ...current, tabs: [...current.tabs, tab] }))
  const addressed = changeTab(listed, tab.id, (old) => ({ ...old, url, at: undefined }))
  return { state: inFront(keepPages(addressed, [tab.id]), chat, tab.id, screen), opened: { tab: tab.id, fresh } }
}
/** Has the page of a chat made again, at its last address. Null when it has none. */
export function returnPage(state: TabsState, chat: string): { state: TabsState; opened: OpenedPage } | null {
  const tab = agentTab(state, chat, 'browser')
  return tab ? { state: keepPages(state, [tab.id]), opened: { tab: tab.id, fresh: !state.live.includes(tab.id) } } : null
}
const inFront = (state: TabsState, chat: string, id: string, screen: string | null) =>
  changeChat(state, chat, (current) => ({ ...current, active: id, open: true, ...(chat === screen ? {} : { unseen: true }) }))

export function openPreview(state: TabsState, chat: string, { path, folder = false, line }: { path: string; folder?: boolean; line?: number }, screen: string | null): TabsState {
  const known = agentTab(state, chat, 'files')
  const show = (tab: AppTab): AppTab => ({ ...tab, path, folder, line, shown: (tab.shown ?? 0) + 1 })
  if (known) return inFront(changeTab(state, known.id, show), chat, known.id, screen)
  const tab = show({ id: tabId(), app: 'files' })
  return inFront(changeChat(state, chat, (current) => ({ ...current, tabs: [...current.tabs, tab] })), chat, tab.id, screen)
}
export const parentOf = (file: string) => {
  const at = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
  return at > 0 ? file.slice(0, at) : at === 0 ? file[0] : file
}
/** Back to the list of the folder the file is in. */
export const closePreview = (state: TabsState, chat: string): TabsState => {
  const tab = agentTab(state, chat, 'files')
  return tab ? changeTab(state, tab.id, (old) => ({ ...old, ...(old.path && !old.folder ? { path: parentOf(old.path), folder: true } : {}), shown: (old.shown ?? 0) + 1 })) : state
}
export const reloadPreview = (state: TabsState, chat: string): TabsState => {
  const tab = agentTab(state, chat, 'files')
  return tab ? changeTab(state, tab.id, (old) => ({ ...old, reloaded: (old.reloaded ?? 0) + 1 })) : state
}

/** A new chat takes its tabs along to its address. */
export function moveTabs(state: TabsState, from: string, to: string): TabsState {
  const { [from]: draft, ...chats } = state.chats
  if (!draft || from === to) return state
  return changeChat({ ...state, chats }, to, (target) => ({
    tabs: [...draft.tabs, ...target.tabs],
    active: draft.active ?? target.active,
    open: draft.open || target.open,
    page: draft.page ?? target.page,
    unseen: target.unseen,
  }))
}

// ---------------------------------------------------------------------------
// The tabs of this window.

const readTabs = (): TabsState => {
  const none: TabsState = { chats: {}, shared: [], live: [] }
  if (typeof localStorage === 'undefined') return none
  try {
    const stored = JSON.parse(localStorage.getItem(TABS_KEY) ?? '{}') as Partial<TabsState>
    const isTab = (tab: AppTab): tab is AppTab => Boolean(tab) && typeof tab.id === 'string' && typeof tab.app === 'string'
    const chats: Record<string, ChatTabs> = {}
    for (const [key, value] of Object.entries(stored.chats ?? {})) {
      // Tabs of new chats were kept under this name once.
      if (key === 'new' || !value || !Array.isArray(value.tabs)) continue
      chats[key] = {
        tabs: value.tabs.filter(isTab),
        active: typeof value.active === 'string' ? value.active : null,
        open: value.open === true,
        ...(typeof value.page === 'string' ? { page: value.page } : {}),
        ...(value.unseen === true ? { unseen: true } : {}),
      }
    }
    return { ...none, chats, shared: Array.isArray(stored.shared) ? stored.shared.filter(isTab) : [] }
  } catch {
    return none
  }
}

let state = readTabs()
/** The chat on screen, while one is. */
let screen: string | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const read = () => state

/** Keeps the tabs for the next start: where a page went since it was opened is not for the disk. */
export function storeTabs(): void {
  const plain = (tabs: AppTab[]) => tabs.map(({ at: _at, shown: _shown, reloaded: _reloaded, ...tab }) => tab)
  // A new chat that was never sent is gone with the window.
  const chats = Object.fromEntries(Object.entries(state.chats).flatMap(([key, group]) => (newChat(key)?.state === 'unsent' ? [] : [[key, { ...group, tabs: plain(group.tabs) }]])))
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify({ chats, shared: plain(state.shared) }))
  } catch {
    /* the tabs still work for this session */
  }
}
export function changeTabs(change: (state: TabsState) => TabsState): void {
  const next = change(state)
  if (next === state) return
  state = next
  storeTabs()
  listeners.forEach((listener) => listener())
}
export const readTabsState = read
export const useTabsState = (): TabsState => useSyncExternalStore(subscribe, read, read)
/** Whether the agent of a chat opened something there that nobody has looked at yet. */
export const useUnseen = (chat: string): boolean => {
  const unseen = () => state.chats[chat]?.unseen === true
  return useSyncExternalStore(subscribe, unseen, unseen)
}

export const chatOnScreen = () => screen
/** Says which chat is on screen; what was opened in it is seen then. */
export function showChat(chat: string | null): void {
  screen = chat
  if (chat && state.chats[chat]?.unseen) changeTabs((old) => changeChat(old, chat, ({ unseen: _seen, ...current }) => current))
}

const gone = new Set<(chat: string) => void>()
/** Hears of each deleted chat, once its tabs are gone. */
export const onTabsDropped = (listener: (chat: string) => void) => {
  gone.add(listener)
  return () => void gone.delete(listener)
}
onForgetChats((id) => {
  const chats = id ? [id] : Object.keys(state.chats).filter((chat) => !newChat(chat) || newChat(chat)!.state === 'named')
  changeTabs((old) => {
    const rest = Object.fromEntries(Object.entries(old.chats).filter(([chat]) => !chats.includes(chat)))
    return Object.keys(rest).length === Object.keys(old.chats).length ? old : { ...old, chats: rest }
  })
  for (const chat of chats) gone.forEach((listener) => listener(chat))
})

/** What the main process answers with when an agent, or the person, wants a page. Without a chat it is the person's own click. */
export function askForPage({ chat = screen ?? undefined, url }: { chat?: string; url?: string }): OpenedPage | null {
  if (!chat) return null
  const answer = url ? openPage(state, chat, url, screen) : returnPage(state, chat)
  if (!answer) return null
  changeTabs(() => answer.state)
  return answer.opened
}
