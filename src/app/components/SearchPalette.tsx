// One search for everything: chats (titles and message text), artifacts,
// projects, plugins, models and settings. Opened from the sidebar's Search,
// Ctrl+K or Ctrl+Shift+K. What it shows comes from lib/searchIndex.ts.

import { Boxes, Cpu, CornerDownLeft, Folder, MessageSquare, Plus, Puzzle, Search, Settings as SettingsIcon, X, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { useConversations, useModels, useProjects, useSearchHistory } from '../lib/api'
import { byComputer } from '../lib/platform'
import { cx } from '../lib/cx'
import { desktop, type ArtifactInfo } from '../lib/desktop'
import { ITEMS as PLUGINS } from '../lib/pluginCatalog'
import { PALETTE_TABS, buildPalette, type PaletteItem, type PaletteTab } from '../lib/searchIndex'
import { useTurns } from '../lib/turn'
import { settingsPages } from '../pages/Settings'
import { useProjectDialogs } from './ProjectDialogs'

const ICONS: Record<PaletteItem['kind'], LucideIcon> = {
  chats: MessageSquare,
  artifacts: Boxes,
  projects: Folder,
  plugins: Puzzle,
  models: Cpu,
  settings: SettingsIcon,
  action: Plus,
}

const ARTIFACT_PREFIX = 'artifact:'
const NEW_PROJECT = 'new-project:'

export function SearchPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <AnimatePresence>{open && <Palette key="palette" onClose={onClose} />}</AnimatePresence>
}

function Palette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const { create } = useProjectDialogs()
  const [text, setText] = useState('')
  const [tab, setTab] = useState<PaletteTab>('all')
  const [cursor, setCursor] = useState(0)
  const query = useDeferredValue(text.trim())
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const conversations = useConversations().data?.items ?? []
  const projects = useProjects().data?.items ?? []
  const models = useModels().data?.items ?? []
  const hits = useSearchHistory(query).data?.items ?? []
  const turns = useTurns()
  const artifactsApi = desktop()?.artifacts
  const [artifacts, setArtifacts] = useState<ArtifactInfo[]>([])
  useEffect(() => {
    if (!artifactsApi) return
    let live = true
    artifactsApi.list().then((items) => live && setArtifacts(items), () => undefined)
    return () => {
      live = false
    }
  }, [artifactsApi])

  const groups = useMemo(() => {
    const chat = (c: { id: string; title: string; updatedAt: number }): PaletteItem => ({ kind: 'chats', id: c.id, title: c.title, href: `/c/${c.id}`, updatedAt: c.updatedAt })
    const liveChats = conversations.filter((c) => !c.archived)
    const running = new Set(turns.map((t) => t.conversationId ?? t.draftId))
    const artifactItems: PaletteItem[] = artifacts.map((a) => ({
      kind: 'artifacts',
      id: a.id,
      title: a.title,
      subtitle: a.entryName,
      href: `${ARTIFACT_PREFIX}${a.id}`,
      updatedAt: a.updatedAt,
    }))
    const recent = [...liveChats.filter((c) => !running.has(c.id)).map(chat), ...artifactItems]
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 6)
    const messageHits: PaletteItem[] = hits.map((hit) => ({
      kind: 'chats',
      id: `${hit.conversationId}:${hit.messageId}`,
      title: hit.title,
      subtitle: hit.snippet,
      href: `/c/${hit.conversationId}?m=${hit.messageId}`,
    }))
    const sources: PaletteItem[] = [
      ...liveChats.map(chat),
      ...artifactItems,
      ...projects.map((p): PaletteItem => ({ kind: 'projects', id: p.id, title: p.name, subtitle: p.path || undefined, href: `/projects/${p.id}` })),
      ...PLUGINS.map((p): PaletteItem => ({ kind: 'plugins', id: p.id, title: p.name, subtitle: p.description, href: `/plugins?q=${encodeURIComponent(p.name)}` })),
      ...models.map((m): PaletteItem => ({ kind: 'models', id: m.id, title: m.name, subtitle: m.description, href: '/models' })),
      ...settingsPages().map((s, at): PaletteItem => ({ kind: 'settings', id: s.id, title: s.label, href: at === 0 ? '/settings' : `/settings?tab=${s.id}` })),
    ]
    const actions: PaletteItem[] = [
      { kind: 'action', id: 'new-chat', title: 'New chat', href: '/' },
      { kind: 'action', id: 'new-project', title: 'New project', href: NEW_PROJECT },
      { kind: 'action', id: 'projects', title: 'All projects', href: '/projects' },
      { kind: 'action', id: 'settings', title: 'Open settings', href: '/settings' },
      ...(byComputer() ? [] : [{ kind: 'action' as const, id: 'providers', title: 'Connect a provider', href: '/settings?tab=providers' }]),
    ]
    const grouped = buildPalette({
      query,
      tab,
      active: liveChats.filter((c) => running.has(c.id)).map(chat),
      recent,
      actions,
      sources,
      // A message match counts even when the words are not in the title.
      found: messageHits,
    })
    // A chat can match by title and by message: keep the first of each.
    const seen = new Set<string>()
    return grouped
      .map((g) => ({ ...g, items: g.items.filter((item) => (seen.has(item.href) ? false : (seen.add(item.href), true))) }))
      .filter((g) => g.items.length)
  }, [conversations, projects, models, hits, turns, artifacts, query, tab])

  const flat = groups.flatMap((g) => g.items)
  useEffect(() => setCursor(0), [query, tab])
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${cursor}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])
  // Before the next key arrives, or it lands in the message box behind. The
  // place the person came from has the focus again afterwards.
  useLayoutEffect(() => {
    const before = document.activeElement
    const input = inputRef.current
    input?.focus()
    return () => {
      const lost = document.activeElement === document.body || input?.closest('[role=dialog]')?.contains(document.activeElement)
      if (lost && before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])

  const tabs = PALETTE_TABS.filter((t) => t.id !== 'artifacts' || artifactsApi)
  const go = (item: PaletteItem | undefined) => {
    if (!item) return
    onClose()
    if (item.href.startsWith(ARTIFACT_PREFIX)) void artifactsApi?.open(item.href.slice(ARTIFACT_PREFIX.length))
    else if (item.href === NEW_PROJECT) create()
    else navigate(item.href)
  }
  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      setCursor((c) => (flat.length ? (c + 1) % flat.length : 0))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setCursor((c) => (flat.length ? (c - 1 + flat.length) % flat.length : 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      go(flat[cursor])
    } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && (event.altKey || !text)) {
      // With text in the field the arrows move the caret; Alt (or an empty
      // field) switches the tab instead.
      event.preventDefault()
      const at = tabs.findIndex((t) => t.id === tab)
      const next = (at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
      setTab(tabs[next]!.id)
    }
  }

  let index = -1
  return (
    <motion.div
      className="phone-full fixed inset-0 z-50 flex justify-center bg-black/30 backdrop-blur-[2px] max-sm:bg-surface sm:items-start sm:p-4 sm:pt-[12vh]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        role="dialog"
        aria-modal
        aria-label="Search"
        onKeyDown={onKey}
        className="flex h-full w-full flex-col overflow-hidden bg-surface shadow-dialog sm:h-auto sm:max-h-[70vh] sm:max-w-[640px] sm:rounded-dialog"
        initial={{ opacity: 0, y: -8, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -4, scale: 0.98 }}
        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="flex items-center gap-3 px-5 pt-4">
          <Search className="size-4 shrink-0 text-faint" aria-hidden />
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Search"
            aria-label="Search chats, artifacts, projects, plugins, models and settings"
            className="h-9 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
          />
          <button type="button" aria-label="Close search" onClick={onClose} className="grid size-7 place-items-center rounded-control text-faint transition-colors hover:bg-surface-2 hover:text-fg">
            <X className="size-4" />
          </button>
        </div>
        <div role="tablist" aria-label="Kind" className="scrollbar-thin flex gap-1 overflow-x-auto px-4 pb-3 pt-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => {
                setTab(t.id)
                inputRef.current?.focus()
              }}
              className={cx(
                'h-7 shrink-0 rounded-control px-2.5 text-[13px] font-medium transition-colors',
                tab === t.id ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-surface-2/60 hover:text-fg',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div ref={listRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto border-t border-line px-2 py-2">
          {groups.length === 0 ? (
            <p className="px-3 py-8 text-center text-[13px] text-faint">{query ? `Nothing matches “${query}”.` : 'Nothing here yet.'}</p>
          ) : (
            groups.map((group) => (
              <section key={group.label} className="pb-1">
                <h3 className="px-3 pb-1 pt-2 text-[11.5px] font-medium text-faint">{group.label}</h3>
                <ul>
                  {group.items.map((item) => {
                    index++
                    const at = index
                    const Icon = ICONS[item.kind]
                    const selected = at === cursor
                    return (
                      <li key={`${item.kind}:${item.id}`}>
                        <button
                          type="button"
                          data-index={at}
                          onMouseMove={() => setCursor(at)}
                          onClick={() => go(item)}
                          className={cx('flex w-full items-center gap-3 rounded-control px-3 py-2 text-left transition-colors', selected ? 'bg-surface-2' : '')}
                        >
                          <Icon className="size-4 shrink-0 text-muted" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13.5px]">{item.title}</span>
                            {item.subtitle && <span className="block truncate text-[12px] text-faint">{item.subtitle}</span>}
                          </span>
                          {selected && <CornerDownLeft className="size-3.5 shrink-0 text-faint" aria-hidden />}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))
          )}
        </div>
        <footer className="hidden items-center gap-4 border-t border-line px-5 py-2.5 text-[11.5px] text-faint sm:flex">
          <Hint keys={['Esc']} label="Close" />
          <Hint keys={['Alt', '←', '→']} label="Change type" />
          <Hint keys={['↑', '↓']} label="Move" />
          <Hint keys={['↵']} label="Open" />
        </footer>
      </motion.div>
    </motion.div>
  )
}

function Hint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      {label}
      {keys.map((k) => (
        <kbd key={k} className="rounded-[5px] border border-line px-1.5 py-px font-sans text-[10.5px] text-muted">
          {k}
        </kbd>
      ))}
    </span>
  )
}
