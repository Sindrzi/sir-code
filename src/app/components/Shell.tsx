import { useQueryClient } from '@tanstack/react-query'
import { Archive, Boxes, CalendarClock, ChevronDown, Cpu, Diff, Download, FileUp, Files, Globe, Menu as MenuIcon, MoreHorizontal, PanelRightClose, PanelRightOpen, Plus, Puzzle, Search, Settings as SettingsIcon, Shield, SquarePen, SquareTerminal, Users, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'

import { BRAND } from '../../shared/config'
import type { Conversation } from '../../shared/types'
import { offerAnnotation, screenshotAttachment } from '../lib/annotations'
import { useMe, useProjects } from '../lib/api'
import { useAgentPages } from '../lib/agentPages'
import { openExport, openImport, type ChatName } from '../lib/chatFiles'
import { chatState } from '../lib/chatState'
import { changeChat, changeTabs, chatTabs, livePages, moveTabs, showChat, storeTabs, tabId, useTabsState, type AppId, type AppTab, type ChatTabs } from '../lib/chatTabs'
import { cx } from '../lib/cx'
import { useGoalsWait } from '../lib/goals'
import { desktop, type AppNotice } from '../lib/desktop'
import { DAY_GROUPS, dayGroup } from '../lib/format'
import { draftOf, useChats, useDraftAt, useNewChat, useNewChatReplaces } from '../lib/newChats'
import { isPhone } from '../lib/platform'
import { noComputer } from '../lib/transport'
import { isLoose } from '../lib/projects'
import { ConnectionBar } from '../remote/ConnectionBar'
import { usePhone } from '../lib/phoneLayout'
import { useSyncedChats } from '../lib/sync'
import { readViewport, viewportSize } from '../lib/viewport'
import { onOpenChat, onTurnFinished, turnOf, useTurns, watchReplies } from '../lib/turn'
import { hasWindowBar } from '../lib/windowBar'
import { ConversationRow, MarkedChats } from './ConversationRow'
import { DiffApp } from './DiffApp'
import { Drawer } from './Drawer'
import { ExportChats } from './ExportChats'
import { FilesApp } from './FilesApp'
import { ImportChats } from './ImportChats'
import { MoveToBackgroundShortcut } from './MoveToBackground'
import { PhoneParts } from './PhoneParts'
import { ProjectDialogsProvider } from './ProjectDialogs'
import { ProjectGroups, useMoveChat } from './ProjectGroups'
import { TerminalApp } from './TerminalApp'
import { PageNotices } from './PageNotices'
import { UpdateButton } from './UpdateParts'
import { WebApp } from './WebApp'
import { SearchPalette } from './SearchPalette'
import { Avatar, Button, Menu, useToast } from './ui'

export function Logo({ className, size = 28 }: { className?: string; size?: number }) {
  return (
    <Link to="/" replace={useNewChatReplaces()} className={cx('inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-tight', className)}>
      <Mark size={size} />
      {BRAND}
    </Link>
  )
}

/** The brand mark: a white crown on a dark tile, Sir Code. Same in both themes. */
export function Mark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <span className={cx('grid shrink-0 place-items-center rounded-[9px] bg-[#1b1a17] text-white ring-1 ring-inset ring-white/10', className)} style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 64 64" width={size * 0.8} height={size * 0.8} fill="currentColor" stroke="currentColor" strokeWidth={3} strokeLinejoin="round" strokeLinecap="round">
        <path d="M15 42L11 21l12 9 9-15 9 15 12-9-4 21z" />
        <path d="M16 50h32" fill="none" strokeWidth={5} />
      </svg>
    </span>
  )
}

/** Lets the chat header show and hide the right-hand apps panel. */
const AppsPanel = createContext<{ open: boolean; toggle: () => void } | null>(null)

/** The button that shows or hides the apps panel; renders nothing outside a chat or on narrow screens. */
export function AppsPanelButton() {
  const panel = useContext(AppsPanel)
  if (!panel) return null
  return (
    <span className="hidden md:contents">
      <Button variant="ghost" size="icon-sm" aria-label={panel.open ? 'Hide apps' : 'Show apps'} title={panel.open ? 'Hide apps' : 'Show apps'} onClick={panel.toggle}>
        {panel.open ? <PanelRightClose /> : <PanelRightOpen />}
      </Button>
    </span>
  )
}

const OpenMenu = createContext<() => void>(() => {})

/** The phone's top bar: the menu, what is open, and a new chat. */
export function PhoneBar({ children, aside }: { children?: ReactNode; aside?: ReactNode }) {
  const openMenu = useContext(OpenMenu)
  const phone = usePhone()
  return (
    <>
    <header className="phone-bar flex shrink-0 items-center border-b border-line/60 bg-bg px-1 md:hidden">
      <Button variant="ghost" size="icon" aria-label="Open menu" onClick={openMenu}>
        <MenuIcon />
      </Button>
      <div className="min-w-0 flex-1 px-1.5">{children}</div>
      {aside}
      <Link to="/" replace={useNewChatReplaces()} aria-label="New chat" className="grid size-11 shrink-0 place-items-center rounded-control text-muted">
        <SquarePen className="size-[18px]" />
      </Link>
    </header>
    {phone && <ConnectionBar />}
    </>
  )
}

const APPS: { id: AppId; name: string; description: string; Icon: typeof Files }[] = [
  { id: 'files', name: 'Files', description: 'The workspace folder', Icon: Files },
  { id: 'terminal', name: 'Terminal', description: 'A live shell', Icon: SquareTerminal },
  { id: 'browser', name: 'Browser', description: 'Pages and sites', Icon: Globe },
  { id: 'diff', name: 'Diff', description: 'What changed', Icon: Diff },
]

export function Shell() {
  const [drawer, setDrawer] = useState(false)
  const page = useRef<HTMLDivElement>(null)
  const phone = usePhone()
  useGoalsWait()
  useEffect(() => {
    if (!phone) setDrawer(false)
  }, [phone])
  const closeDrawer = useCallback(() => setDrawer(false), [])
  const [searching, setSearching] = useState(false)
  useEffect(() => {
    const open = () => setSearching(true)
    window.addEventListener('sircode:open-search', open)
    return () => window.removeEventListener('sircode:open-search', open)
  }, [])
  const tabsState = useTabsState()
  const location = useLocation()
  const navigate = useNavigate()
  const onChat = /^\/(?:c\/[^/]+)?\/?$/.test(location.pathname)
  // A new chat has its own tabs too, and takes them along to its address.
  const draftId = useDraftAt(location.state)
  const chatKey = /^\/c\/([^/]+)/.exec(location.pathname)?.[1] ?? draftId
  const sent = useNewChat(chatKey)?.state !== 'unsent'
  const group = chatTabs(tabsState, chatKey)
  // The panel is part of one chat's state: opening it in one never opens it
  // in another, and Settings has no right sidebar at all.
  const apps = onChat && group.open && !isPhone()
  const tabs = [...group.tabs, ...tabsState.shared.map((tab) => ({ ...tab, shared: true }))]
  const activeTab = group.active && tabs.some((tab) => tab.id === group.active) ? group.active : null
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number; y: number; shared: boolean } | null>(null)
  useEffect(storeTabs, [sent])
  // An older computer gives a new chat an id of its own.
  useEffect(() => {
    const from = draftOf(chatKey)
    if (from) changeTabs((state) => moveTabs(state, from, chatKey))
  }, [chatKey])
  useEffect(() => showChat(onChat ? chatKey : null), [onChat, chatKey])
  // A preview or browser can ask for a real test size; the panel widens to it.
  const [stageSize, setStageSize] = useState<{ width: number; height: number } | null>(null)
  const [windowWidth, setWindowWidth] = useState(() => (typeof window === 'undefined' ? 1280 : window.innerWidth))
  const setStage = useCallback((size: { width: number; height: number } | null) => setStageSize(size), [])
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  useEffect(() => setStageSize(null), [activeTab])
  // The panel's edge can be dragged; the width is remembered between runs.
  const [appsWidth, setAppsWidth] = useState(() => {
    if (typeof window === 'undefined') return 280
    const stored = Number(window.localStorage.getItem('sircode.apps.width'))
    return Number.isFinite(stored) && stored >= 240 ? stored : 280
  })
  // Too narrow for the panel, it is not there at all.
  const panel = apps && windowWidth >= 768
  const pageReady = useAgentPages(panel ? tabs.filter((tab) => tab.app === 'browser').map((tab) => tab.id) : [])
  const pages = livePages(tabsState)
  const widthLimit = Math.max(240, windowWidth - 300)
  const widthFloor = stageSize ? Math.max(240, stageSize.width + 24) : 240
  const appWidth = Math.max(widthFloor, Math.min(appsWidth, Math.max(widthFloor, widthLimit)))
  // A page nobody looks at has the size it would have in the panel.
  const hiddenWidth = Math.max(240, Math.min(appsWidth, widthLimit), (viewportSize(readViewport('web'))?.width ?? 0) + 24)
  const resizeApps = (event: React.PointerEvent) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = appWidth
    let last = startWidth
    const onMove = (move: PointerEvent) => {
      last = Math.max(widthFloor, Math.min(Math.max(widthFloor, widthLimit), startWidth + (startX - move.clientX)))
      setAppsWidth(last)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      try {
        window.localStorage.setItem('sircode.apps.width', String(last))
      } catch {
        /* the width still applies for this session */
      }
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  const tabsRef = useRef<AppTab[]>([])
  useEffect(() => {
    tabsRef.current = tabs
  }, [tabs])
  const updateChat = (change: (current: ChatTabs) => ChatTabs) =>
    changeTabs((state) => changeChat(state, chatKey, change))
  // App-wide keyboard shortcuts. The global one (the screenshot) lives in Electron and is
  // listed alongside these in Settings → Shortcuts.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.repeat) return
      const key = event.key.toLowerCase()
      const onChat = /^\/(?:c\/[^/]+)?\/?$/.test(location.pathname)
      const focusComposer = () => {
        if (onChat) window.dispatchEvent(new Event('sircode:focus-composer'))
        else {
          navigate('/')
          window.setTimeout(() => window.dispatchEvent(new Event('sircode:focus-composer')), 160)
        }
      }
      if (key === 'k') {
        event.preventDefault()
        setSearching(true)
      } else if (key === 'l' && !event.shiftKey) {
        event.preventDefault()
        focusComposer()
      } else if (key === ',' && !event.shiftKey) {
        event.preventDefault()
        navigate('/settings')
      } else if (key === 'o' && event.shiftKey) {
        event.preventDefault()
        navigate('/')
        window.setTimeout(() => window.dispatchEvent(new Event('sircode:focus-composer')), 160)
      } else if (key === 'b' && event.shiftKey && onChat) {
        event.preventDefault()
        updateChat((current) => ({ ...current, open: !current.open }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [location.pathname, navigate])
  // The global screenshot shortcut lands in the open chat's composer. If the
  // person is elsewhere (Settings), go back to a chat first.
  useEffect(() => {
    const bridge = desktop()
    if (!bridge?.onAppScreenshot) return
    return bridge.onAppScreenshot((shot) => {
      if (!/^\/(?:c\/[^/]+)?\/?$/.test(location.pathname)) navigate('/')
      offerAnnotation(screenshotAttachment({ dataUrl: shot.dataUrl, target: shot.target, summary: shot.summary, context: shot.context, note: '' }))
    })
  }, [location.pathname, navigate])
  const active = tabs.find((tab) => tab.id === activeTab)
  const activeApp = APPS.find((app) => app.id === active?.app)
  const openApp = (id: AppId, options?: { private?: boolean; url?: string }) => {
    const tab: AppTab = { id: tabId(), app: id, ...(options?.private ? { private: true } : {}), ...(options?.url ? { url: options.url } : {}) }
    updateChat((current) => ({ ...current, tabs: [...current.tabs, tab], active: tab.id, open: true }))
  }
  const setActiveTab = (id: string | null) => updateChat((current) => ({ ...current, active: id, open: true }))
  const closeTab = (id: string) => {
    changeTabs((state) => {
      const current = chatTabs(state, chatKey)
      const combined = [...current.tabs, ...state.shared]
      const index = combined.findIndex((tab) => tab.id === id)
      const rest = combined.filter((tab) => tab.id !== id)
      // The tab to the left takes over, as in a browser.
      const activeNext = current.active === id ? (rest[Math.max(0, index - 1)]?.id ?? null) : current.active
      const tabs = current.tabs.filter((tab) => tab.id !== id)
      return changeChat({ ...state, shared: state.shared.filter((tab) => tab.id !== id), live: state.live.filter((tab) => tab !== id) }, chatKey, () => ({ ...current, tabs, active: activeNext }))
    })
  }
  // Sharing moves a tab into every chat; unsharing keeps it where it is used.
  const setShared = (id: string, shared: boolean) => {
    changeTabs((state) => {
      const current = chatTabs(state, chatKey)
      if (shared) {
        const tab = current.tabs.find((entry) => entry.id === id)
        if (!tab) return state
        const tabs = current.tabs.filter((entry) => entry.id !== id)
        return changeChat({ ...state, shared: [...state.shared, { ...tab }] }, chatKey, () => ({ ...current, tabs }))
      }
      const tab = state.shared.find((entry) => entry.id === id)
      if (!tab) return state
      const tabs = [...current.tabs, { ...tab, shared: false }]
      return changeChat({ ...state, shared: state.shared.filter((entry) => entry.id !== id) }, chatKey, () => ({ ...current, tabs }))
    })
  }
  useEffect(() => {
    if (!tabMenu) return
    const close = () => setTabMenu(null)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [tabMenu])
  const client = useQueryClient()
  const { data: projects } = useProjects()
  const toast = useToast()
  const here = useRef(location.pathname)
  useEffect(() => setDrawer(false), [location.key])
  useEffect(() => {
    here.current = location.pathname
  }, [location.pathname])
  // A reply can finish while another chat is open: say so, instead of letting
  // it land silently in a sidebar row. The desktop app announces the same reply,
  // so whichever comes second within a few seconds stays quiet.
  const announced = useRef(new Map<string, number>())
  const firstToSay = useCallback((conversationId: string, status: 'done' | 'error') => {
    const key = `${conversationId}:${status}`
    const last = announced.current.get(key) ?? 0
    announced.current.set(key, Date.now())
    return Date.now() - last > 5_000
  }, [])
  useEffect(
    () =>
      onTurnFinished(({ conversationId, title, status }) => {
        if (here.current === `/c/${conversationId}`) return
        // Nobody would see it in a window that is not in front.
        if (desktop()?.notifications && !document.hasFocus()) return
        if (!firstToSay(conversationId, status)) return
        toast(status === 'error' ? `“${title}” hit an error.` : `“${title}” is ready.`, status === 'error' ? 'danger' : 'neutral')
      }),
    [toast, firstToSay],
  )
  // Chats work on with no window open; this keeps the list and the open chat
  // in step with them.
  useEffect(() => watchReplies(client), [client])
  // Notices the desktop app shows here instead of as a system notification.
  // While the window is in the background they wait until it is looked at.
  useEffect(() => {
    const bridge = desktop()
    if (!bridge?.onNotice) return
    const waiting: AppNotice[] = []
    const show = ({ kind, conversationId, title, body }: AppNotice) => {
      if (conversationId && here.current === `/c/${conversationId}`) return
      if (conversationId && (kind === 'done' || kind === 'error') && !firstToSay(conversationId, kind)) return
      toast(body ? `${title} — ${body}` : title, kind === 'error' ? 'danger' : 'neutral', {
        ms: 8_000,
        onClick: () => {
          if (conversationId) navigate(`/c/${conversationId}`)
        },
      })
    }
    const onFocus = () => waiting.splice(0).forEach(show)
    window.addEventListener('focus', onFocus)
    const off = bridge.onNotice((notice) => {
      if (document.hasFocus()) show(notice)
      else waiting.push(notice)
    })
    return () => {
      window.removeEventListener('focus', onFocus)
      off()
    }
  }, [toast, navigate, firstToSay])
  // A clicked notification opens its chat.
  useEffect(() => desktop()?.onOpenChat?.((conversationId) => navigate(`/c/${conversationId}`)), [navigate])
  useEffect(() => desktop()?.onNewChat?.(() => navigate('/')), [navigate])
  useSyncedChats()
  // open_chat from the agent brings the requested chat on screen.
  useEffect(() => onOpenChat((conversationId) => navigate(`/c/${conversationId}`)), [navigate])
  // The tools only reach folders the desktop app has opened; every project's
  // folder is opened here, so a chat in it can use its files.
  useEffect(() => {
    const bridge = desktop()
    if (!bridge) return
    for (const project of projects?.items ?? []) if (project.path) void bridge.allowWorkspace(project.path)
  }, [projects])
  return (
    <ProjectDialogsProvider>
    <div className="phone-area flex h-dvh overflow-hidden">
      <MoveToBackgroundShortcut conversationId={chatKey} />
      {isPhone() && <PhoneParts drawer={drawer} onCloseDrawer={closeDrawer} />}
      <ExportChats />
      <ImportChats />
      <SearchPalette open={searching} onClose={() => setSearching(false)} />
      <aside className="app-sidebar hidden w-[264px] shrink-0 flex-col border-r border-line md:flex">
        <Sidebar />
      </aside>
      <Drawer open={drawer} onOpenChange={setDrawer} surface={page}>
        <Sidebar onClose={() => setDrawer(false)} />
      </Drawer>
      <OpenMenu.Provider value={() => setDrawer(true)}>
      <div ref={page} className="flex min-w-0 flex-1 flex-col">
        {/* A chat has its own bar, with its title in it. */}
        {!onChat && (
          <PhoneBar>
            {!hasWindowBar() && <Logo size={24} />}
          </PhoneBar>
        )}
        {!phone && <ConnectionBar />}
        <AppsPanel.Provider value={onChat && !isPhone() ? { open: Boolean(apps), toggle: () => updateChat((current) => ({ ...current, open: !current.open })) } : null}>
          <Outlet />
        </AppsPanel.Provider>
      </div>
      </OpenMenu.Provider>
      {(panel || pages.length > 0) && (
          <aside className={panel ? 'relative flex shrink-0 flex-col border-l border-line/70 bg-bg' : 'contents'} style={panel ? { width: appWidth } : undefined}>
            {panel && (
            <>
            {/* The edge between the chat and the panel. Drag it to resize. */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize apps panel"
              title="Drag to resize"
              onPointerDown={resizeApps}
              onDoubleClick={() => {
                setAppsWidth(280)
                try {
                  window.localStorage.setItem('sircode.apps.width', '280')
                } catch {
                  /* ignore */
                }
              }}
              className="group absolute inset-y-0 left-0 z-20 w-2 -translate-x-1/2 cursor-col-resize touch-none select-none"
            >
              <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-transparent transition-colors group-hover:bg-line-strong" />
            </div>
            <div className="flex h-11 shrink-0 items-center justify-between pl-4 pr-2">
              <h2 className="text-[11.5px] font-medium uppercase tracking-[0.05em] text-faint">Apps</h2>
              <Button variant="ghost" size="icon-sm" aria-label="Close apps" onClick={() => updateChat((current) => ({ ...current, open: false }))}>
                <X />
              </Button>
            </div>
            {tabs.length > 0 && (
              <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 pb-1.5" role="tablist" aria-label="Open apps">
                <div className="scrollbar-thin flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                  {tabs.map((tab) => {
                    const app = APPS.find((entry) => entry.id === tab.app)
                    if (!app) return null
                    const selected = tab.id === activeTab
                    return (
                      <div
                        key={tab.id}
                        className={cx(
                          'flex shrink-0 items-center rounded-tile transition-colors',
                          selected ? 'bg-surface shadow-card' : 'text-muted hover:bg-surface',
                          tab.shared && !selected && 'bg-surface/50',
                        )}
                        onContextMenu={(event) => {
                          event.preventDefault()
                          setTabMenu({ id: tab.id, x: event.clientX, y: event.clientY, shared: Boolean(tab.shared) })
                        }}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          title={tab.shared ? 'Shared across chats' : 'Right-click to share this tab across chats'}
                          onClick={() => setActiveTab(tab.id)}
                          className="flex h-7 max-w-[140px] items-center gap-1.5 pl-2 pr-1 text-[12px] font-medium"
                        >
                          <app.Icon className="size-3.5 shrink-0 text-faint" />
                          <span className="truncate">{app.name}</span>
                          {tab.private && <Shield className="size-3 shrink-0 text-faint" aria-label="Private tab" />}
                          {tab.shared && <Users className="size-3 shrink-0 text-warning" aria-label="Shared across chats" />}
                        </button>
                        <button
                          type="button"
                          aria-label={`Close ${app.name} tab`}
                          onClick={() => closeTab(tab.id)}
                          className="mr-1 grid size-5 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                    )
                  })}
                </div>
                <Button variant="ghost" size="icon-sm" aria-label="New tab" title="New tab" onClick={() => setActiveTab(null)}>
                  <Plus />
                </Button>
              </div>
            )}
            {activeApp ? (
              // Every tab stays mounted, so a terminal keeps its session while
              // another tab is shown.
              tabs.map((tab) => {
                const app = APPS.find((entry) => entry.id === tab.app)
                // Pages are below, because they outlive the panel.
                if (!app || tab.app === 'browser') return null
                return (
                  <div key={tab.id} className={cx('min-h-0 flex-1 flex-col', tab.id === activeTab ? 'flex' : 'hidden')}>
                    {tab.app === 'terminal' ? (
                      <TerminalApp />
                    ) : tab.app === 'files' ? (
                      <FilesApp initialPath={tab.folder ? undefined : tab.path} initialFolder={tab.folder ? tab.path : undefined} line={tab.line} shown={tab.shown} reloaded={tab.reloaded} active={tab.id === activeTab} onViewportChange={setStage} />
                    ) : tab.app === 'diff' ? (
                      <DiffApp />
                    ) : (
                      <div className="grid flex-1 place-items-center p-6 text-center">
                        <div>
                          <span className="mx-auto grid size-11 place-items-center rounded-card bg-surface-2 text-muted">
                            <app.Icon className="size-5" />
                          </span>
                          <p className="mt-3 text-[13.5px] font-medium">{app.name}</p>
                          <p className="mt-1 text-[12px] leading-relaxed text-faint">This app will open here.</p>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })
            ) : (
              <nav className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Apps">
                <p className="px-2 pb-1.5 pt-1 text-[11.5px] text-faint">Choose an app to open in a tab.</p>
                <ul className="space-y-1">
                  {APPS.map(({ id, name, description, Icon }) => (
                    <li key={id}>
                      <button
                        type="button"
                        onClick={() => openApp(id)}
                        className="flex w-full items-center gap-3 rounded-control px-2 py-2 text-left transition-colors hover:bg-surface"
                      >
                        <span className="grid size-8 shrink-0 place-items-center rounded-tile bg-surface-2 text-muted">
                          <Icon className="size-4" />
                        </span>
                        <span className="min-w-0">
                          <span className="block text-[13.5px] font-medium">{name}</span>
                          <span className="block truncate text-[11.5px] text-faint">{description}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            )}
            </>
            )}
            {pages.map(({ tab, chat }) => {
              const front = panel && tab.id === activeTab
              return (
                // One that is not in front stays drawn, so an agent can look at it
                // and use it. It lies over the app where nobody sees it: a page
                // under the app is covered, and Chromium does not draw it then.
                <div key={tab.id} inert={!front} className={cx('flex flex-col', front ? 'min-h-0 flex-1' : 'pointer-events-none fixed bottom-0 right-0 top-20 z-[9999] opacity-[0.001]')} style={front ? undefined : { width: hiddenWidth }}>
                  <WebApp
                    tab={tab.id}
                    chat={chat}
                    onReady={pageReady}
                    initialUrl={tab.at ?? tab.url}
                    active={front}
                    privateTab={tab.private}
                    onNewTab={(url) => openApp('browser', { url })}
                    onNewPrivateTab={(url) => openApp('browser', { private: true, url })}
                    onViewportChange={setStage}
                  />
                </div>
              )
            })}
          </aside>
      )}
      <PageNotices />
      {tabMenu && (
        <div
          className="fixed z-50 min-w-[200px] rounded-card border border-line bg-surface p-1 shadow-dialog"
          style={{ left: Math.min(tabMenu.x, Math.max(8, windowWidth - 210)), top: Math.min(tabMenu.y, Math.max(8, window.innerHeight - 56)) }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              setShared(tabMenu.id, !tabMenu.shared)
              setTabMenu(null)
            }}
            className="flex w-full items-center gap-2 rounded-tile px-2 py-1.5 text-left text-[12.5px] transition-colors hover:bg-surface-2"
          >
            <Users className="size-3.5 text-faint" />
            {tabMenu.shared ? 'Make private to this chat' : 'Share across chats'}
          </button>
        </div>
      )}
    </div>
    </ProjectDialogsProvider>
  )
}

export function Sidebar({ onClose }: { onClose?: () => void }) {
  const { data: me } = useMe()
  const { data, items } = useChats()
  const turns = useTurns()
  const stateOf = (conversation: Conversation) => chatState(conversation, turnOf(turns, conversation.id))
  const replaces = useNewChatReplaces()
  const projects = useProjects().data?.items
  const loose = useMoveChat(null)
  const [showArchived, setShowArchived] = useState(false)
  // Marking several chats, to export them at once.
  const [marked, setMarked] = useState<Map<string, ChatName> | null>(null)
  const marking = useMemo(
    () =>
      marked && {
        has: (id: string) => marked.has(id),
        toggle: ({ id, title }: ChatName) =>
          setMarked((current) => {
            const next = new Map(current)
            if (!next.delete(id)) next.set(id, { id, title })
            return next
          }),
      },
    [marked],
  )
  const activeItems = items.filter((conversation) => !conversation.archived)
  const archivedItems = items.filter((conversation) => conversation.archived)
  const pinned = activeItems.filter((c) => c.pinned)
  // A pinned chat lives in Pinned only; project sections hold the rest.
  const groups = DAY_GROUPS.map((group) => ({ group, items: activeItems.filter((c) => !c.pinned && isLoose(c, projects) && dayGroup(c.updatedAt) === group) })).filter(
    (g) => g.items.length,
  )
  return (
    <>
      <div className={cx('phone-drawer-top flex h-14 items-center justify-between px-4', hasWindowBar() && (onClose ? 'justify-end' : 'hidden'))}>
        {!hasWindowBar() && <Logo />}
        {onClose && (
          <Button variant="ghost" size="icon-sm" aria-label="Close menu" onClick={onClose}>
            <X />
          </Button>
        )}
      </div>
      <div className="space-y-0.5 px-3 pb-1">
        <NavLink
          to="/"
          end
          replace={replaces}
          onClick={() => onClose?.()}
          className={({ isActive }) =>
            cx(
              'group/new flex h-9 items-center gap-2.5 rounded-control px-2 text-[13.5px] font-medium transition-colors',
              isActive && replaces !== false
                ? 'bg-surface text-fg shadow-card'
                : 'text-muted hover:bg-surface hover:text-fg',
            )
          }
        >
          <Plus className="size-4 shrink-0 text-accent" />
          New chat
        </NavLink>
        <button
          type="button"
          onClick={() => {
            onClose?.()
            window.dispatchEvent(new Event('sircode:open-search'))
          }}
          className="flex h-9 w-full items-center gap-2.5 rounded-control px-2 text-left text-[13.5px] font-medium text-muted transition-colors hover:bg-surface hover:text-fg"
        >
          <Search className="size-4 shrink-0" />
          Search
        </button>
        {!noComputer() && <NavLink
          to="/artifacts"
          onClick={() => onClose?.()}
          className={({ isActive }) =>
            cx(
              'flex h-9 items-center gap-2.5 rounded-control px-2 text-[13.5px] font-medium transition-colors',
              isActive ? 'bg-surface text-fg shadow-card' : 'text-muted hover:bg-surface hover:text-fg',
            )
          }
        >
          <Boxes className="size-4 shrink-0" />
          Artifacts
        </NavLink>}
        {!noComputer() && <NavLink
          to="/scheduled"
          onClick={() => onClose?.()}
          className={({ isActive }) =>
            cx(
              'flex h-9 items-center gap-2.5 rounded-control px-2 text-[13.5px] font-medium transition-colors',
              isActive ? 'bg-surface text-fg shadow-card' : 'text-muted hover:bg-surface hover:text-fg',
            )
          }
        >
          <CalendarClock className="size-4 shrink-0" />
          Scheduled
        </NavLink>}
        <NavLink
          to="/plugins"
          onClick={() => onClose?.()}
          className={({ isActive }) =>
            cx(
              'flex h-9 items-center gap-2.5 rounded-control px-2 text-[13.5px] font-medium transition-colors',
              isActive ? 'bg-surface text-fg shadow-card' : 'text-muted hover:bg-surface hover:text-fg',
            )
          }
        >
          <Puzzle className="size-4 shrink-0" />
          Plugins
        </NavLink>
        <NavLink
          to="/models"
          onClick={() => onClose?.()}
          className={({ isActive }) =>
            cx(
              'flex h-9 items-center gap-2.5 rounded-control px-2 text-[13.5px] font-medium transition-colors',
              isActive ? 'bg-surface text-fg shadow-card' : 'text-muted hover:bg-surface hover:text-fg',
            )
          }
        >
          <Cpu className="size-4 shrink-0" />
          Models
        </NavLink>
      </div>
      {/* A chat of a project let go anywhere here, outside the projects, leaves its project. */}
      <nav {...loose.handlers} className={cx('scrollbar-thin mt-2 flex-1 overflow-y-auto px-3 pb-3', loose.over && 'bg-surface/60 ring-1 ring-inset ring-accent')} aria-label="Chats">
        <header className="flex items-center pb-1 pl-3 pr-1 max-md:pr-0">
          <h2 className="min-w-0 flex-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-faint max-md:text-[12px]!">{marking ? 'Mark chats' : 'Chats'}</h2>
          <Menu
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label="Options for all chats" title="Import and export" className="size-7">
                <MoreHorizontal />
              </Button>
            }
            items={[
              { label: 'Import chats…', icon: <FileUp />, onSelect: () => openImport() },
              ...(items.length ? [{ label: 'Export several…', icon: <Download />, onSelect: () => setMarked(new Map()) }] : []),
            ]}
          />
        </header>
        <MarkedChats.Provider value={marking}>
        {pinned.length > 0 && (
          <section className="mb-4">
            <h2 className="px-3 pb-1.5 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-faint">Pinned</h2>
            <ul className="space-y-0.5">
              {pinned.map((conversation) => (
                <ConversationRow key={conversation.id} conversation={conversation} state={stateOf(conversation)} />
              ))}
            </ul>
          </section>
        )}
        <ProjectGroups projects={projects} conversations={activeItems} stateOf={stateOf} />
        {groups.map(({ group, items: chats }) => (
          <section key={group} className="mb-4">
            <h2 className="px-3 pb-1.5 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-faint">{group}</h2>
            <ul className="space-y-0.5">
              {chats.map((conversation) => (
                <ConversationRow key={conversation.id} conversation={conversation} state={stateOf(conversation)} />
              ))}
            </ul>
          </section>
        ))}
        {archivedItems.length > 0 && (
          <section className="mb-4 mt-2 border-t border-line pt-2">
            <button
              type="button"
              aria-expanded={showArchived}
              onClick={() => setShowArchived((open) => !open)}
              className="flex w-full items-center gap-1.5 rounded-control px-3 py-1.5 text-left text-[11.5px] font-medium text-faint transition-colors hover:bg-surface hover:text-muted"
            >
              <Archive className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">Archived</span>
              <span className="text-[10.5px] tabular-nums">{archivedItems.length}</span>
              <ChevronDown className={cx('size-3.5 transition-transform', showArchived && 'rotate-180')} />
            </button>
            {showArchived && (
              <ul className="mt-1 space-y-0.5">
                {archivedItems.map((conversation) => (
                  <ConversationRow key={conversation.id} conversation={conversation} state={stateOf(conversation)} archived />
                ))}
              </ul>
            )}
          </section>
        )}
        {data && activeItems.length === 0 && archivedItems.length === 0 && <p className="px-3 pt-6 text-center text-[13px] text-faint">Your chats will appear here.</p>}
        </MarkedChats.Provider>
      </nav>
      {marked && (
        <div className="flex items-center gap-2 border-t border-line p-3" role="group" aria-label="Export several chats">
          <span className="min-w-0 flex-1 text-[12.5px] tabular-nums text-muted" aria-live="polite">
            {marked.size} marked
          </span>
          <Button size="sm" onClick={() => setMarked(null)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!marked.size}
            onClick={() => {
              openExport([...marked.values()])
              setMarked(null)
            }}
          >
            Export…
          </Button>
        </div>
      )}
      <div className="phone-drawer-end border-t border-line p-3">
        <div className="flex items-center gap-1">
          <NavLink to="/settings" className={({ isActive }) => cx('flex h-11 min-w-0 flex-1 items-center gap-3 rounded-control px-2 transition-colors', isActive ? 'bg-surface shadow-card' : 'hover:bg-surface')}>
            {me && <Avatar name={me.user.name ?? me.user.email ?? 'You'} src={me.user.picture} size={28} />}
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{me?.user.name ?? 'Account'}</span>
            <SettingsIcon className="size-4 text-faint" />
          </NavLink>
          <UpdateButton />
        </div>
      </div>
    </>
  )
}
