import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Minimize2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import type { ContextBreakdown, ContextItem, ContextPart, ContextPartId } from '../../shared/contextTypes'
import { JOINED_NOTE } from '../../shared/projectMemory'
import type { ChatKind } from '../../shared/types'
import { api } from '../lib/api'
import { cx } from '../lib/cx'
import { isPhone } from '../lib/platform'
import { openProjectMemory } from '../lib/projectMemory'
import { Popover } from './ui'

/** One colour per row, from the app's own tile palette, so both themes work. */
const COLORS: Record<ContextPartId, string> = {
  system: 'var(--color-faint)',
  tools: 'var(--site-3-fg)',
  mcp: 'var(--site-6-fg)',
  catalog: 'var(--site-4-fg)',
  memory: 'var(--site-7-fg)',
  instructions: 'var(--site-2-fg)',
  files: 'var(--site-1-fg)',
  skills: 'var(--site-8-fg)',
  summary: 'var(--site-5-fg)',
  messages: 'var(--color-accent)',
  buffer: 'repeating-linear-gradient(135deg, var(--color-line-strong) 0 2px, var(--color-raised) 2px 5px)',
  free: 'var(--color-raised)',
}

const compact = (tokens: number) =>
  tokens >= 1_000_000
    ? `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 ? 1 : 0)}M`
    : tokens >= 10_000
      ? `${Math.round(tokens / 1_000)}k`
      : tokens >= 1_000
        ? `${(tokens / 1_000).toFixed(1)}k`
        : String(tokens)

const share = (tokens: number, limit: number) => {
  const percent = limit ? (tokens / limit) * 100 : 0
  return percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

/**
 * How full the chat's context is: a small ring, and on click everything that
 * fills it. It refreshes after each reply, after a context command and when the
 * model changes, because the query is keyed under the conversation.
 */
export function ContextMeter({
  conversationId,
  projectId,
  folder,
  kind,
  model,
  busy,
  open,
  onOpenChange,
  onCompact,
}: {
  /** Undefined before the chat's first message. */
  conversationId?: string
  /** The project a new chat will start in. */
  projectId?: string | null
  /** The folder a new chat will work in, when it is not the project's. */
  folder?: string | null
  /** Of a chat that has not begun yet. */
  kind?: ChatKind
  model: string
  busy: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The same action as /compact. */
  onCompact: () => Promise<void>
}) {
  const id = conversationId ?? 'new'
  // Once the chat exists, the server knows its folder.
  const draft = (!conversationId && folder) || null
  const query = useQuery({
    queryKey: ['conversation', id, 'context', model, projectId ?? null, draft, conversationId ? null : (kind ?? null)],
    queryFn: () =>
      api<ContextBreakdown>(
        `/conversations/${id}/context?${new URLSearchParams({ model, ...(projectId ? { project: projectId } : {}), ...(draft ? { folder: draft } : {}), ...(!conversationId && kind === 'chat' ? { kind } : {}) }).toString()}`,
      ),
    // Changing the model keeps the last figures on screen; another chat does not.
    placeholderData: (previous, from) => (from?.queryKey[1] === id ? previous : undefined),
    retry: 1,
  })
  const { refetch } = query
  const data = query.data
  const [compacting, setCompacting] = useState(false)
  const [expanded, setExpanded] = useState<ContextPartId | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onOpenChange)
  close.current = onOpenChange

  // The reply that just ended is part of the next request.
  const wasBusy = useRef(busy)
  useEffect(() => {
    if (wasBusy.current && !busy) void refetch()
    wasBusy.current = busy
  }, [busy, refetch])
  useEffect(() => {
    if (!open) return
    // Settings or Memory may have changed since the ring was drawn.
    void refetch()
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close.current(false)
    }
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close.current(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, refetch])

  const ratio = data?.limit ? data.used / data.limit : 0
  const tone = ratio >= 0.95 ? 'text-danger' : ratio >= 0.8 ? 'text-warning' : 'text-muted'
  const label = data
    ? `Context: ${compact(data.used)} of ${compact(data.limit)} tokens used (${share(data.used, data.limit)})`
    : 'Context usage'
  const round = 2 * Math.PI * 6

  const compactNow = async () => {
    setCompacting(true)
    try {
      await onCompact()
    } finally {
      setCompacting(false)
    }
  }

  return (
    // On a phone the ring appears once space runs out; before that it is in the + menu.
    // Not positioned, so the panel hangs from the composer and fits its width.
    <div>
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => onOpenChange(!open)}
        className={cx('grid size-8 shrink-0 place-items-center rounded-full transition-colors hover:bg-surface-2', tone, ratio < 0.8 && 'max-md:hidden')}
      >
        <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" className="stroke-line" />
          {ratio > 0 && (
            <circle
              cx="8"
              cy="8"
              r="6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeDasharray={`${Math.max(1.5, Math.min(1, ratio) * round)} ${round}`}
              className="transition-[stroke-dasharray] duration-500"
            />
          )}
        </svg>
      </button>
      <Popover
        open={open}
        onClose={() => onOpenChange(false)}
        panelRef={panel}
        role="dialog"
        aria-label="Context usage"
        className="absolute bottom-full right-0 z-40 mb-2 flex max-h-[min(70vh,34rem)] w-[380px] max-w-full flex-col rounded-[14px] bg-surface p-3.5 shadow-pop"
      >
        {data ? (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-[13px] font-medium">Context</h2>
              <p className={cx('text-[12.5px] tabular-nums', ratio >= 0.8 ? tone : 'text-muted')}>
                {compact(data.used)} / {compact(data.limit)} tokens ({share(data.used, data.limit)})
              </p>
            </div>
            <div className="mt-2.5 flex h-2 shrink-0 gap-px overflow-hidden rounded-full" aria-hidden="true">
              {data.parts
                .filter((part) => part.tokens > 0)
                .map((part) => (
                  <span key={part.id} className="min-w-[2px]" style={{ flex: `${part.tokens} 1 0`, background: COLORS[part.id] }} />
                ))}
            </div>
            <ul className="scrollbar-thin -mx-1.5 mt-2.5 min-h-0 overflow-y-auto overscroll-contain">
              {data.parts.map((part) => (
                <Row
                  key={part.id}
                  part={part}
                  limit={data.limit}
                  open={expanded === part.id}
                  onToggle={() => setExpanded((current) => (current === part.id ? null : part.id))}
                  onOpenFile={(path) => {
                    onOpenChange(false)
                    openProjectMemory(conversationId ? { conversationId } : { projectId, folder }, path)
                  }}
                />
              ))}
            </ul>
            <div className="mt-2.5 flex items-end justify-between gap-3 border-t border-line/70 pt-2.5">
              <p className="text-[11.5px] leading-snug text-faint">
                Compacts automatically at about {compact(data.compactAt)}.
                {data.window > data.limit && ` The model can hold ${compact(data.window)}; Settings compacts sooner.`}
                {data.measured ? ` Last request measured ${compact(data.measured)}; the split is an estimate.` : ' Sizes are estimates.'}
              </p>
              <button
                type="button"
                onClick={() => void compactNow()}
                disabled={busy || compacting || !conversationId}
                title={busy ? 'Wait for the current reply to finish' : 'Sum up the chat and go on from there (/compact)'}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[9px] border border-line px-2.5 text-[12px] font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-2 disabled:opacity-45"
              >
                <Minimize2 className="size-3.5" />
                {compacting ? 'Compacting…' : 'Compact now'}
              </button>
            </div>
          </>
        ) : (
          <p className="py-2 text-center text-[12.5px] text-faint">
            {query.isError ? 'Could not read the context.' : 'Measuring the context…'}
          </p>
        )}
      </Popover>
    </div>
  )
}

type RowProps = { part: ContextPart; limit: number; open: boolean; onToggle: () => void; onOpenFile: (path: string) => void }

function Row({ part, limit, open, onToggle, onOpenFile }: RowProps) {
  const { items = [], joined = [], problems = [] } = part
  const mono = part.id === 'tools' || part.id === 'catalog' || part.id === 'mcp'
  const line = (
    <>
      <span className="size-2 shrink-0 rounded-[3px]" style={{ background: COLORS[part.id] }} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{part.label}</span>
      <span className="shrink-0 tabular-nums text-muted">{compact(part.tokens)}</span>
      <span className="w-9 shrink-0 text-right tabular-nums text-faint">{share(part.tokens, limit)}</span>
    </>
  )
  const layout = 'flex w-full items-center gap-2 rounded-[8px] px-1.5 py-[5px] text-left text-[12.5px] max-md:min-h-9 max-md:text-[14px]'
  // Said without a click: files that should count do not.
  const notes = problems.map((problem) => (
    <p key={problem} className="pb-1.5 pl-[34px] pr-1.5 text-[11.5px] leading-snug text-warning [overflow-wrap:anywhere]">
      {problem}
    </p>
  ))
  if (!items.length && !joined.length) {
    return (
      <li>
        <div className={layout}>
          <span className="size-3 shrink-0" />
          {line}
        </div>
        {notes}
      </li>
    )
  }
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={onToggle} className={cx(layout, 'transition-colors hover:bg-surface-2')}>
        <ChevronRight className={cx('size-3 shrink-0 text-faint transition-transform', open && 'rotate-90')} />
        {line}
      </button>
      {notes}
      {open && (
        <ul className="mb-1 pl-[34px] pr-1.5">
          {items.map((item) => (
            <Item key={item.path ?? item.label} item={item} share={share(item.tokens, limit)} mono={mono} onOpenFile={onOpenFile} />
          ))}
          {joined.length > 0 && (
            <li className="pt-1.5 text-[11.5px] leading-snug text-faint">{JOINED_NOTE}</li>
          )}
          {joined.map((item) => (
            <Item key={item.path} item={item} share="" mono={mono} onOpenFile={onOpenFile} />
          ))}
        </ul>
      )}
    </li>
  )
}

function Item({ item, share, mono, onOpenFile }: { item: ContextItem; share: string; mono: boolean; onOpenFile: (path: string) => void }) {
  const { path, editable } = item
  const line = (
    <>
      <span className={cx('min-w-0 flex-1 truncate', (mono || path) && 'font-mono text-[11px]')}>{item.label}</span>
      {item.cut && <span className="shrink-0 text-warning">too long, cut</span>}
      <span className="shrink-0 tabular-nums">{compact(item.tokens)}</span>
      <span className="w-9 shrink-0 text-right tabular-nums text-faint">{share}</span>
    </>
  )
  const layout = 'flex w-full items-center gap-2 py-[3px] text-left text-[11.5px] text-muted'
  // The text of these files is only opened on the computer itself.
  if (!path || !editable || isPhone()) {
    return (
      <li className={layout} title={path && !editable ? `${path}\nImported by another file. Use your own editor for it.` : path}>
        {line}
      </li>
    )
  }
  return (
    <li>
      <button type="button" title={path} aria-label={`Edit ${item.label}`} onClick={() => onOpenFile(path)} className={cx(layout, 'rounded-[6px] transition-colors hover:text-fg hover:underline max-md:min-h-11')}>
        {line}
      </button>
    </li>
  )
}
