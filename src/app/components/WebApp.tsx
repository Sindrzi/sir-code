import { ArrowLeft, ArrowRight, ChevronDown, Code2, Cookie, Database, Eraser, Globe, History, Loader2, MoreHorizontal, Plus, RefreshCw, RotateCcw, Shield, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { offerAnnotation, screenshotAttachment } from '../lib/annotations'
import { addRecent, clearRecent, readRecent, subscribeRecent, type RecentPage } from '../lib/browserRecent'
import { changeTabs, pageMoved } from '../lib/chatTabs'
import { desktop, type AnnotationPick } from '../lib/desktop'
import { addressToUrl, BROWSER_START } from '../lib/browserAddress'
import { cx } from '../lib/cx'
import { readViewport, viewportSize, writeViewport, type Viewport } from '../lib/viewport'
import { readWebSettings, subscribeWebSettings, type WebSettings } from '../lib/webSettings'
import { askForId } from '../lib/webviewId'
import { AnnotationIcon, SelectionCard, type PickRect, type Selection } from './Annotations'
import { ConfirmDialog, useToast } from './ui'
import { ViewportMenu } from './ViewportMenu'


const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', 'zx'])

const canonicalUrl = (url: string) => {
  try {
    const parsed = new URL(url)
    for (const name of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(name.toLowerCase()) || name.toLowerCase().startsWith('utm_')) parsed.searchParams.delete(name)
    }
    parsed.hash = ''
    const path = parsed.pathname.replace(/\/+$/, '')
    const query = parsed.searchParams.toString()
    return `${parsed.origin}${path}${query ? `?${query}` : ''}`
  } catch {
    return url
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

const pageLocation = (url: string) => {
  try {
    const parsed = new URL(url)
    return `${hostOf(url)}${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}`
  } catch {
    return url
  }
}

// A webview is an Electron element, not part of React's HTML types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Webview: any = 'webview'

const normalize = addressToUrl

// Kept from before the rename to Sir Code: Electron stores sign-ins under the
// partition's name, so a new name would sign the person out of every site.
const BROWSER_PARTITION = 'persist:quill-browser'

const describePick = (pick: AnnotationPick): { target: string; context: string } => {
  const page = pick.page ? `Page: ${pick.page.title ? `${pick.page.title} — ` : ''}${pick.page.url}` : ''
  if (pick.kind === 'element') {
    const size = `${Math.round(pick.rect.width)}×${Math.round(pick.rect.height)}`
    return {
      target: pick.selector || pick.tag || 'Element',
      context: [
        page,
        `Element: ${pick.selector || pick.tag} (${pick.tag}, ${size})`,
        pick.accessibility
          ? `Accessibility: name ${JSON.stringify(pick.accessibility.name || '')}, role ${pick.accessibility.role}, keyboard ${pick.accessibility.focusable ? 'focusable' : 'not focusable'}`
          : '',
        pick.parent ? `Parent: ${pick.parent}` : '',
        pick.box && (pick.box.margin !== '0px 0px 0px 0px' || pick.box.padding !== '0px 0px 0px 0px')
          ? `Box: margin ${pick.box.margin}; padding ${pick.box.padding}`
          : '',
        pick.text ? `Text: ${pick.text}` : '',
        pick.html ? `HTML: ${pick.html.slice(0, 1_200)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }
  const size = `${Math.round(pick.rect.width)}×${Math.round(pick.rect.height)}`
  return {
    target: `Region ${size}`,
    context: [
      page,
      `Marked ${pick.shape === 'lasso' ? 'around' : 'inside a box on'} a ${size} region at ${Math.round(pick.rect.x)}, ${Math.round(pick.rect.y)} in the page viewport.`,
      pick.nearby ? `Nearby element: ${pick.nearby.selector}${pick.nearby.text ? ` — ${pick.nearby.text}` : ''}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

const padded = (rect: PickRect, bounds: DOMRect, pad = 26): PickRect => {
  const left = Math.max(bounds.left, rect.x - pad)
  const top = Math.max(bounds.top, rect.y - pad)
  const right = Math.min(bounds.right, rect.x + rect.width + pad)
  const bottom = Math.min(bounds.bottom, rect.y + rect.height + pad)
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
}

/** The Browser app: a real page the person and the agent share. */
export function WebApp({
  tab,
  chat,
  onReady,
  initialUrl,
  active,
  privateTab,
  onNewTab,
  onNewPrivateTab,
  onViewportChange,
}: {
  tab: string
  /** Whose tab it is; null when it is shared with every chat. */
  chat: string | null
  /** The main process knows the page now. */
  onReady?: () => void
  /** Where the page starts. Later the main process loads what the agent opens. */
  initialUrl?: string
  active?: boolean
  privateTab?: boolean
  /** Opens a tab, at `url` if one is given. */
  onNewTab?: (url?: string) => void
  onNewPrivateTab?: (url?: string) => void
  onViewportChange?: (size: { width: number; height: number } | null) => void
}) {
  const bridge = desktop()
  const toast = useToast()
  const [src] = useState(() => normalize(initialUrl ?? BROWSER_START))
  const [viewport, setViewport] = useState<Viewport>(() => readViewport('web'))
  const [draft, setDraft] = useState(() => normalize(initialUrl ?? BROWSER_START))
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [canBack, setCanBack] = useState(false)
  const [canForward, setCanForward] = useState(false)
  const [settings, setSettings] = useState<WebSettings>(readWebSettings)
  const stage = useRef<HTMLDivElement>(null)
  const pageFrame = useRef<HTMLDivElement>(null)
  const webview = useRef<any>(null)
  /** How often the page closed itself. Nothing is left of it then: an empty one takes its place. */
  const [closed, setClosed] = useState(0)
  const webContentsId = useRef<number | null>(null)
  const [contentsId, setContentsId] = useState<number | null>(null)
  const [annotating, setAnnotating] = useState<'element' | 'region' | 'lasso' | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [annotationBusy, setAnnotationBusy] = useState(false)
  const [annotationError, setAnnotationError] = useState<string | null>(null)
  const [refused, setRefused] = useState<{ text: string } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuSection, setMenuSection] = useState<'recent' | 'data' | null>(null)
  const [recent, setRecent] = useState<RecentPage[]>(readRecent)
  // Other Browser tabs change the same list; follow them live.
  useEffect(() => subscribeRecent(setRecent), [])
  const [confirmClear, setConfirmClear] = useState<'cookies' | 'all' | null>(null)
  const [clearing, setClearing] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const remember = useCallback(
    (url: string, title: string) => {
      if (privateTab || !/^https?:/i.test(url)) return
      const clean = canonicalUrl(url)
      addRecent({ url: clean, title: title || clean })
    },
    [privateTab],
  )

  useEffect(() => {
    if (!menuOpen) return
    const down = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [menuOpen])

  const testSize = viewportSize(viewport)
  useEffect(() => {
    if (active) onViewportChange?.(testSize)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, testSize?.width, testSize?.height, onViewportChange])

  // The cursor is drawn inside the page by the main process, so it needs to
  // know how the person wants it to look and move.
  useEffect(() => subscribeWebSettings(setSettings), [])
  useEffect(() => {
    void bridge?.web?.settings({
      cursor: settings.cursor,
      movement: settings.movement,
      humanizer: settings.humanizer,
      direction: settings.direction,
      shock: settings.shock,
      glow: settings.glow,
    })
  }, [bridge, settings])

  const takeSelection = useCallback((pick: AnnotationPick | null) => {
    setAnnotating(null)
    if (!pick || pick.cancelled) return
    const host = pageFrame.current?.getBoundingClientRect()
    if (!host) return
    const described = describePick(pick)
    setSelection({
      rect: {
        x: host.left + pick.rect.x,
        y: host.top + pick.rect.y,
        width: pick.rect.width,
        height: pick.rect.height,
      },
      target: described.target,
      context: described.context,
      kind: pick.kind,
    })
    setAnnotationError(null)
  }, [])

  // Read the page's selection while the tab is visible. The page picker also
  // starts on Ctrl+Shift+C, so polling catches that as well as the toolbar.
  useEffect(() => {
    if (!active || !ready || !bridge?.annotate) return
    const id = webContentsId.current
    if (!id) return
    let alive = true
    let reading = false
    const timer = setInterval(() => {
      if (reading) return
      reading = true
      void bridge
        .annotate!.readWeb(id)
        .then(async (pick) => {
          if (!alive || !pick) return
          await bridge.annotate!.stopWeb(id)
          takeSelection(pick)
        })
        .finally(() => {
          reading = false
        })
    }, 220)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [active, ready, bridge, takeSelection])

  const startAnnotation = async (mode: 'element' | 'region' | 'lasso') => {
    const id = webContentsId.current
    if (!id || !bridge?.annotate) {
      setAnnotationError('Open the desktop app to annotate a page.')
      return
    }
    setSelection(null)
    setAnnotationError(null)
    const started = await bridge.annotate.startWeb(id, mode)
    if (!started) {
      setAnnotationError('This page cannot be annotated.')
      return
    }
    setAnnotating(mode)
  }

  const submitSelection = async (note: string) => {
    if (!selection || !bridge?.annotate) return
    setAnnotationBusy(true)
    setAnnotationError(null)
    try {
      // Let the comment box disappear before the window is captured. A timer,
      // not animation frames: an occluded window does not run them.
      await new Promise((resolve) => setTimeout(resolve, 90))
      const bounds = stage.current?.getBoundingClientRect() ?? pageFrame.current?.getBoundingClientRect()
      if (!bounds) throw new Error('The page is not visible.')
      const shot = await bridge.annotate.capture(padded(selection.rect, bounds))
      if (!shot) throw new Error('The selected area could not be captured.')
      offerAnnotation(screenshotAttachment({ dataUrl: shot, target: selection.target, context: selection.context, note }))
      setSelection(null)
    } catch (error) {
      setAnnotationError(error instanceof Error ? error.message : 'Could not capture this selection.')
    } finally {
      setAnnotationBusy(false)
    }
  }

  useEffect(() => {
    const element = webview.current
    if (!element) return
    const id = () => {
      try {
        return Number(element.getWebContentsId())
      } catch {
        return null
      }
    }
    // Until dom-ready, every webview method throws; keep the calls guarded.
    const safe = (fn: () => unknown) => {
      try {
        return fn()
      } catch {
        return null
      }
    }
    // Known before the page loads, so one that never finishes can be reached too.
    let stopAsking = () => {}
    const attached = () => {
      stopAsking()
      stopAsking = askForId(id, setContentsId)
    }
    const register = () => {
      const known = id()
      if (!known) return
      stopAsking()
      webContentsId.current = known
      setContentsId(known)
      setReady(true)
    }
    const sync = () => {
      const url = safe(() => element.getURL?.())
      setDraft(typeof url === 'string' ? url : '')
      setCanBack(Boolean(safe(() => element.canGoBack?.())))
      setCanForward(Boolean(safe(() => element.canGoForward?.())))
    }
    const moved = ({ url, isMainFrame = true }: { url: string; isMainFrame?: boolean }) => {
      if (isMainFrame) changeTabs((old) => pageMoved(old, tab, url))
    }
    const started = () => setLoading(true)
    const stopped = () => {
      setLoading(false)
      sync()
      const url = safe(() => element.getURL?.())
      const title = safe(() => element.getTitle?.())
      if (typeof url === 'string') remember(url, typeof title === 'string' ? title : '')
    }
    const gone = () => setClosed((times) => times + 1)
    element.addEventListener('close', gone)
    element.addEventListener('did-attach', attached)
    element.addEventListener('dom-ready', register)
    element.addEventListener('dom-ready', sync)
    element.addEventListener('did-navigate', sync)
    element.addEventListener('did-navigate-in-page', sync)
    element.addEventListener('did-navigate', moved)
    element.addEventListener('did-navigate-in-page', moved)
    element.addEventListener('did-start-loading', started)
    element.addEventListener('did-stop-loading', stopped)
    element.addEventListener('page-title-updated', sync)
    return () => {
      stopAsking()
      element.removeEventListener('close', gone)
      element.removeEventListener('did-attach', attached)
      element.removeEventListener('dom-ready', register)
      element.removeEventListener('dom-ready', sync)
      element.removeEventListener('did-navigate', sync)
      element.removeEventListener('did-navigate-in-page', sync)
      element.removeEventListener('did-navigate', moved)
      element.removeEventListener('did-navigate-in-page', moved)
      element.removeEventListener('did-start-loading', started)
      element.removeEventListener('did-stop-loading', stopped)
      element.removeEventListener('page-title-updated', sync)
    }
  }, [bridge, remember, tab, closed])

  // The agent's tools find the page of a chat by this. A tab can change hands:
  // it is shared, or a new chat gets its address.
  useEffect(() => {
    if (contentsId) void bridge?.web?.register(contentsId, chat, tab).then(onReady)
  }, [bridge, contentsId, chat, tab, onReady])
  useEffect(() => {
    if (contentsId) return () => void bridge?.web?.unregister(contentsId)
  }, [bridge, contentsId])

  const openers = useRef({ onNewTab, onNewPrivateTab })
  openers.current = { onNewTab, onNewPrivateTab }
  useEffect(
    () =>
      bridge?.onWebNewTab?.((asked) => {
        if (asked.id !== contentsId) return
        const { onNewTab: open, onNewPrivateTab: openPrivate } = openers.current
        // A private page's links stay private.
        ;(asked.private || privateTab ? openPrivate : open)?.(asked.url)
      }),
    [bridge, contentsId, privateTab],
  )
  useEffect(() => bridge?.onWebRefused?.(({ id, text }) => id === contentsId && setRefused({ text })), [bridge, contentsId])
  useEffect(() => {
    if (!refused) return
    const timer = setTimeout(() => setRefused(null), 8000)
    return () => clearTimeout(timer)
  }, [refused])

  const go = (raw?: string) => {
    const target = normalize(raw ?? draft)
    try {
      webview.current?.loadURL?.(target)
    } catch {
      /* not attached yet */
    }
  }

  const openDevTools = () => {
    try {
      webview.current?.openDevTools?.()
    } catch {
      toast('DevTools could not open for this page.', 'danger')
    }
  }

  const hardReload = () => {
    try {
      if (typeof webview.current?.reloadIgnoringCache === 'function') webview.current.reloadIgnoringCache()
      else webview.current?.reload?.()
    } catch {
      /* not attached yet */
    }
  }

  const clearBrowserData = async (mode: 'cache' | 'cookies' | 'all') => {
    const id = webContentsId.current
    if (!id || !bridge?.web?.clearData) {
      setConfirmClear(null)
      toast('Browser data can only be cleared in the desktop app.', 'danger')
      return
    }
    setClearing(true)
    try {
      const cleared = await bridge.web.clearData(id, mode)
      const label = mode === 'cache' ? 'Cache' : mode === 'cookies' ? 'Cookies and site data' : 'Browser data'
      toast(cleared ? `${label} cleared.` : `${label} could not be cleared.`, cleared ? 'neutral' : 'danger')
      if (cleared) setConfirmClear(null)
    } catch {
      toast('Browser data could not be cleared.', 'danger')
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="@container shrink-0 border-b border-line">
      <div className="flex flex-wrap items-center gap-0.5 px-1.5 py-1">
        <button
          type="button"
          aria-label="Back"
          disabled={!canBack}
          onClick={() => {
            try {
              webview.current?.goBack?.()
            } catch {
              /* not attached yet */
            }
          }}
          className="grid size-6 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40"
        >
          <ArrowLeft className="size-3.5" />
        </button>
        <button
          type="button"
          aria-label="Forward"
          disabled={!canForward}
          onClick={() => {
            try {
              webview.current?.goForward?.()
            } catch {
              /* not attached yet */
            }
          }}
          className="grid size-6 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40"
        >
          <ArrowRight className="size-3.5" />
        </button>
        <button
          type="button"
          aria-label="Reload"
          onClick={() => {
            try {
              webview.current?.reload?.()
            } catch {
              /* not attached yet */
            }
          }}
          className="grid size-6 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
        >
          {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
        </button>
        <form
          className="order-last min-w-0 basis-full pt-1 @[440px]:order-none @[440px]:basis-0 @[440px]:flex-1 @[440px]:pt-0"
          onSubmit={(event) => {
            event.preventDefault()
            go()
          }}
        >
          <div className="flex h-7 items-center gap-1.5 rounded-[7px] border border-line bg-surface px-2 focus-within:border-line-strong">
            {privateTab ? (
              <Shield className="size-3 shrink-0 text-faint" aria-label="Private tab" />
            ) : (
              <Globe className="size-3 shrink-0 text-faint" />
            )}
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onFocus={(event) => event.target.select()}
              aria-label="Address"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none placeholder:text-faint"
              placeholder="Search or enter address"
            />
          </div>
        </form>
        <span className="flex-1 @[440px]:hidden" />
        {(['element', 'region', 'lasso'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            aria-label={
              mode === 'element' ? 'Select an element to comment on' : mode === 'lasso' ? 'Draw around a part to comment on' : 'Draw a box to comment on'
            }
            title={
              mode === 'element'
                ? 'Select an element to comment on · Ctrl+Shift+C'
                : mode === 'lasso'
                  ? 'Draw around a part of the page to comment on'
                  : 'Draw a box over a part of the page to comment on'
            }
            disabled={!ready}
            onClick={() => void startAnnotation(mode)}
            className={cx(
              'grid size-6 shrink-0 place-items-center rounded-[6px] transition-colors disabled:opacity-40',
              annotating === mode ? 'bg-surface-2 text-fg' : 'text-faint hover:bg-surface-2 hover:text-fg',
            )}
          >
            <AnnotationIcon mode={mode} />
          </button>
        ))}
        <ViewportMenu
          labelClassName="hidden @[440px]:inline"
          value={viewport}
          onChange={(next) => {
            setViewport(next)
            writeViewport('web', next)
          }}
        />
        <div ref={menuRef} className="relative shrink-0">
          <button
            type="button"
            aria-label="Browser settings"
            title="Browser settings"
            aria-expanded={menuOpen}
            onClick={() => {
              setMenuOpen((open) => !open)
              setMenuSection(null)
            }}
            className={cx(
              'grid size-6 place-items-center rounded-[6px] transition-colors',
              menuOpen ? 'bg-surface-2 text-fg' : 'text-faint hover:bg-surface-2 hover:text-fg',
            )}
          >
            <MoreHorizontal className="size-3.5" />
          </button>
          {menuOpen && (
            <div
              className="scrollbar-thin absolute right-0 top-7 z-50 max-h-[calc(100vh-88px)] w-[252px] overflow-y-auto rounded-[13px] border border-line bg-surface p-1 shadow-dialog"
              role="menu"
              aria-label="Browser settings"
            >
              <p className="px-2.5 pb-1.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-faint">Browser settings</p>
              <BrowserMenuItem
                icon={Plus}
                label="New browser page"
                onClick={() => {
                  setMenuOpen(false)
                  onNewTab?.()
                }}
              />
              <BrowserMenuItem
                icon={Shield}
                label="Private tab"
                onClick={() => {
                  setMenuOpen(false)
                  onNewPrivateTab?.()
                }}
              />
              <BrowserMenuItem
                icon={Code2}
                label="Open DevTools"
                onClick={() => {
                  setMenuOpen(false)
                  openDevTools()
                }}
              />
              <BrowserMenuItem
                icon={RotateCcw}
                label="Hard reload"
                onClick={() => {
                  setMenuOpen(false)
                  hardReload()
                }}
              />

              {!privateTab && (
                <>
                  <div className="my-1 h-px bg-line" />
                  <button
                    type="button"
                    role="menuitem"
                    aria-expanded={menuSection === 'recent'}
                    onClick={() => setMenuSection((section) => (section === 'recent' ? null : 'recent'))}
                className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[12px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                    <History className="size-3.5 shrink-0 text-faint" />
                    <span className="flex-1">Recent pages</span>
                    {recent.length > 0 && <span className="font-mono text-[10px] text-faint">{recent.length}</span>}
                    <ChevronDown className={cx('size-3 text-faint transition-transform', menuSection === 'recent' && 'rotate-180')} />
                  </button>
                  {menuSection === 'recent' && (
                    <div className="pb-1">
                      {recent.length ? (
                        recent.slice(0, 8).map((page) => (
                      <button
                        key={page.url}
                        type="button"
                        role="menuitem"
                        title={page.url}
                        onClick={() => {
                          go(page.url)
                          setMenuOpen(false)
                        }}
                          className="flex w-full items-start gap-2 py-1.5 pl-9 pr-2.5 text-left transition-colors hover:bg-surface-2"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[11.5px] text-fg">{page.title || page.url}</span>
                            <span className="block truncate text-[10.5px] text-faint">{pageLocation(page.url)}</span>
                          </span>
                        </button>
                      ))
                    ) : (
                      <p className="py-1.5 pl-9 pr-2.5 text-[11px] text-faint">No recent pages yet.</p>
                    )}
                    {recent.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          clearRecent()
                        }}
                        className="py-1.5 pl-9 pr-2.5 text-left text-[11px] text-faint transition-colors hover:text-fg"
                      >
                        Clear recent pages
                      </button>
                    )}
                  </div>
                )}
                </>
              )}

              <div className="my-1 h-px bg-line" />
              <button
                type="button"
                role="menuitem"
                aria-expanded={menuSection === 'data'}
                onClick={() => setMenuSection((section) => (section === 'data' ? null : 'data'))}
                className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[12px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <Database className="size-3.5 shrink-0 text-faint" />
                <span className="flex-1">Browser data</span>
                <ChevronDown className={cx('size-3 text-faint transition-transform', menuSection === 'data' && 'rotate-180')} />
              </button>
              {menuSection === 'data' && (
                <div className="pb-1">
                  <BrowserMenuItem
                    icon={Eraser}
                    label="Clear cache"
                    submenu
                    onClick={() => {
                      setMenuOpen(false)
                      void clearBrowserData('cache')
                    }}
                  />
                  <BrowserMenuItem
                    icon={Cookie}
                    label="Clear cookies and site data…"
                    submenu
                    onClick={() => {
                      setMenuOpen(false)
                      setConfirmClear('cookies')
                    }}
                  />
                  <BrowserMenuItem
                    icon={Trash2}
                    label="Clear all browser data…"
                    submenu
                    danger
                    onClick={() => {
                      setMenuOpen(false)
                      setConfirmClear('all')
                    }}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      </div>
      {annotationError && !selection && <p className="px-2 py-1.5 text-[11.5px] text-danger">{annotationError}</p>}
      {refused && (
        <p role="status" className="shrink-0 border-b border-line bg-surface-2 px-2 py-1 text-[11px] text-muted">
          {refused.text}
        </p>
      )}
      {annotating && (
        <div className="flex h-6 shrink-0 items-center justify-center border-b border-line bg-surface-2 text-[10.5px] text-muted">
          {annotating === 'element'
            ? 'Click the element to comment on'
            : annotating === 'lasso'
              ? 'Draw around the part to comment on'
              : 'Drag a box over the part to comment on'}{' '}
          · Esc to cancel
        </div>
      )}
      <div className={cx('relative flex min-h-0 flex-1 flex-col', testSize ? 'bg-[#121110] p-2' : 'bg-white')}>
        <div ref={stage} className="relative min-h-0 flex-1 overflow-auto">
          <div
            ref={pageFrame}
            className="relative overflow-hidden bg-white"
            style={testSize ? { width: testSize.width, height: testSize.height } : { width: '100%', height: '100%' }}
          >
            <Webview
              key={closed}
              ref={webview}
              src={closed ? 'about:blank' : src}
              partition={privateTab ? 'sircode-browser-private' : BROWSER_PARTITION}
              // Without this a link that asks for a new window does nothing at all. The app decides where it goes.
              allowpopups="true"
              className="absolute inset-0 h-full w-full border-0"
            />
          </div>
        </div>
      </div>
      {selection && (
        <div style={{ visibility: annotationBusy ? 'hidden' : undefined }}>
          <SelectionCard
            selection={selection}
            busy={annotationBusy}
            error={annotationError}
            onCancel={() => {
              setSelection(null)
              setAnnotationError(null)
            }}
            onSubmit={(note) => void submitSelection(note)}
          />
        </div>
      )}
      <ConfirmDialog
        open={confirmClear !== null}
        onClose={() => setConfirmClear(null)}
        onConfirm={() => {
          if (confirmClear) void clearBrowserData(confirmClear)
        }}
        title={confirmClear === 'cookies' ? 'Clear cookies and site data?' : 'Clear all browser data?'}
        description={
          confirmClear === 'cookies'
            ? `Cookies, local storage and other site data for ${privateTab ? 'this private session' : 'all Browser tabs in this profile'} will be removed. Open pages stay open; reload them to apply.`
            : `Cookies, site storage and cache for ${privateTab ? 'this private session' : 'all Browser tabs in this profile'} will be removed. Open pages stay open; reload them to apply.`
        }
        confirmLabel="Clear data"
        loading={clearing}
      />
    </div>
  )
}

function BrowserMenuItem({
  icon: Icon,
  label,
  onClick,
  danger,
  submenu,
}: {
  icon: typeof Plus
  label: string
  onClick: () => void
  danger?: boolean
  submenu?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cx(
        'flex w-full items-center gap-2.5 text-left transition-colors',
        submenu ? 'h-7 pl-9 pr-2.5 text-[11.5px]' : 'h-8 rounded-[7px] px-2.5 text-[12px]',
        danger ? 'text-danger hover:bg-danger-soft' : 'text-muted hover:bg-surface-2 hover:text-fg',
      )}
    >
      <Icon className={submenu ? 'size-3 shrink-0' : 'size-3.5 shrink-0'} />
      {label}
    </button>
  )
}
