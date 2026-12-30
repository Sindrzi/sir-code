// Connects the tabs to the desktop app: what agents open goes into the tabs of
// their own chat, and the main process knows which page belongs to which chat.

import { useCallback, useEffect, useRef, useState } from 'react'

import { agentTab, askForPage, changeTabs, chatOnScreen, closePages, closePreview, keepPages, onTabsDropped, openPreview, reloadPreview, useTabsState } from './chatTabs'
import { desktop } from './desktop'
import { useTurns } from './turn'

/** `shown` are the tabs of the open panel. Call the answer when a page is ready. */
export function useAgentPages(shown: string[]): () => void {
  const state = useTabsState()
  const [ready, setReady] = useState(0)
  useEffect(() => {
    const bridge = desktop()
    /** Without a chat it is the person's own click. */
    const inChat = (chat: string | undefined, act: (chat: string) => void) => {
      const at = chat ?? chatOnScreen()
      if (at) act(at)
    }
    const off = [
      bridge?.onPreview?.((preview) => inChat(preview.chat, (chat) => changeTabs((old) => openPreview(old, chat, preview, chatOnScreen())))),
      bridge?.onPreviewClose?.(({ chat }) => inChat(chat, (at) => changeTabs((old) => closePreview(old, at)))),
      bridge?.onPreviewReload?.(({ chat }) => inChat(chat, (at) => changeTabs((old) => reloadPreview(old, at)))),
      bridge?.onWebOpen?.(askForPage),
      bridge?.onWebClose?.(({ tabs }) => changeTabs((old) => closePages(old, tabs))),
      onTabsDropped((chat) => void bridge?.web?.drop(chat)),
    ]
    return () => off.forEach((stop) => stop?.())
  }, [])

  // The agent's cursor belongs to its turn: when the reply is over the page is
  // the person's again, instead of a cursor left parked there.
  const turns = useTurns()
  const working = useRef<string[]>([])
  useEffect(() => {
    const now = turns.flatMap(({ conversationId, status }) => (conversationId && status !== 'error' ? [conversationId] : []))
    for (const chat of working.current) if (!now.includes(chat)) void desktop()?.web?.hideCursor(chat)
    working.current = now
  }, [turns])

  // The pages in front stay when another chat comes on screen, until the main process says which may go.
  const list = shown.join()
  useEffect(() => {
    const tabs = list ? list.split(',') : []
    changeTabs((old) => keepPages(old, tabs))
    void desktop()?.web?.show(tabs)
  }, [list])

  // Only what changed is sent, and all of it again when a page got ready.
  const sent = useRef({ ready, tabs: new Map<string, string | null>() })
  useEffect(() => {
    if (sent.current.ready !== ready) sent.current = { ready, tabs: new Map() }
    for (const chat of Object.keys(state.chats)) {
      const tab = agentTab(state, chat, 'browser')?.id ?? null
      if ((sent.current.tabs.get(chat) ?? null) === tab) continue
      sent.current.tabs.set(chat, tab)
      void desktop()?.web?.activate(chat, tab)
    }
  }, [state, ready])
  return useCallback(() => setReady((count) => count + 1), [])
}
