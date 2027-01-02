import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'

import type { ConversationUsage } from '../../shared/types'
import { api, useModels } from '../lib/api'
import { cx } from '../lib/cx'
import { tokenCount } from '../lib/format'
import { between } from '../lib/transport'
import { onTurnFinished, onTurnStopped } from '../lib/turn'
import { contextShare, meterLabel, meterTitle, usageSections } from '../lib/usageMeter'
import { hottestLimit, shareLabel } from '../lib/usageReport'
import { usePlanLimits } from './UsageDialog'
import { Popover } from './ui'

/**
 * What the open chat has spent, in the corner of its header. The button shows
 * tokens and cost; it opens the full account. Nothing appears before the
 * chat's first reply.
 */
export function ChatUsage({
  id,
  streaming,
  version,
  onExplain,
}: {
  id: string
  streaming: boolean
  /** Changes when messages or context marks do. */
  version: string
  /** Opens the full report (/usage). */
  onExplain: () => void
}) {
  const client = useQueryClient()
  const { data: usage } = useQuery({
    queryKey: ['conversation-usage', id],
    queryFn: () => api<ConversationUsage>(`/conversations/${id}/usage`),
    staleTime: 0,
    refetchInterval: streaming ? between(4_000) : false,
  })
  const models = useModels().data?.items
  const hot = hottestLimit(usePlanLimits().data ?? null)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panelId = useId()

  const seen = useRef(version)
  useEffect(() => {
    if (seen.current === version) return
    seen.current = version
    void client.invalidateQueries({ queryKey: ['conversation-usage', id] })
  }, [client, id, version])
  useEffect(() => {
    let timer: number | undefined
    const refresh = () => void client.invalidateQueries({ queryKey: ['conversation-usage', id] })
    const offFinished = onTurnFinished((result) => result.conversationId === id && refresh())
    // The server saves a stopped reply a moment after the app lets go of it.
    const offStopped = onTurnStopped((result) => {
      if (result.conversationId !== id) return
      refresh()
      window.clearTimeout(timer)
      timer = window.setTimeout(refresh, 1_500)
    })
    return () => {
      offFinished()
      offStopped()
      window.clearTimeout(timer)
    }
  }, [client, id])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const label = usage && meterLabel(usage)
  if (!usage || !label) return null
  const title = `${meterTitle(usage)}${hot ? `. ${hot.label} ${shareLabel(hot.percent)} used` : ''}`
  const share = contextShare(usage.context)
  const nameOf = (model: string) => models?.find((item) => item.id === model)?.name ?? (model || 'Unknown model')

  return (
    <div ref={ref} className="relative ml-auto shrink-0 pr-2 max-md:pr-0 md:pr-3">
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={title}
        title={title}
        onClick={() => setOpen((value) => !value)}
        className={cx(
          'flex h-7 items-center whitespace-nowrap rounded-control px-2 text-[11.5px] tabular-nums text-muted transition-colors hover:bg-surface-2 hover:text-fg',
          open && 'bg-surface-2 text-fg',
          hot && 'max-md:text-warning',
        )}
      >
        {label.tokens}
        {/* A narrow chat keeps room for its title; the cost is still in the popover. */}
        {label.cost && <span className="whitespace-pre max-md:hidden @max-[400px]:hidden">{` · ${label.cost}`}</span>}
        {hot && <span className="whitespace-pre text-warning max-md:hidden">{` · ${hot.label.replace(' limit', '')} ${shareLabel(hot.percent)}`}</span>}
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        from="top"
        id={panelId}
        role="dialog"
        aria-label="Chat usage"
        className="scrollbar-thin absolute right-2 top-full z-40 mt-1 max-h-[calc(100dvh-160px-var(--bar,0px))] w-[272px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-[14px] bg-surface p-3.5 text-[12.5px] shadow-pop md:right-3"
      >
        <div className="flex items-baseline justify-between gap-3">
          <span className="font-medium text-fg">Context now</span>
          <span className="tabular-nums text-muted">
            {usage.context.used > 0 && '~'}
            {tokenCount(usage.context.used)} of {tokenCount(usage.context.limit)}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={share}
          className="mt-2 h-1 overflow-hidden rounded-full bg-raised"
        >
          <div className={cx('h-full rounded-full', share >= 90 ? 'bg-warning' : 'bg-accent')} style={{ width: `${share}%` }} />
        </div>
        <p className="mt-1.5 text-[11.5px] leading-snug text-faint">Messages only, estimated. Older ones are summarized at the limit.</p>
        {usageSections(usage, nameOf).map((section) => (
          <section key={section.title} className="mt-3 border-t border-line/60 pt-2.5">
            <h2 className="mb-1 text-[11.5px] text-faint">{section.title}</h2>
            <dl className="space-y-1">
              {section.rows.map((row, index) => (
                <div key={index} className="flex items-baseline justify-between gap-3">
                  <dt className={cx('min-w-0 truncate', row.part ? 'pl-3 text-faint' : row.strong ? 'font-medium text-fg' : 'text-muted')} title={row.label}>
                    {row.label}
                  </dt>
                  <dd className={cx('shrink-0 tabular-nums', row.part ? 'text-faint' : row.strong ? 'font-medium text-fg' : 'text-fg')}>{row.value}</dd>
                </div>
              ))}
            </dl>
            {section.title === 'Estimated cost' && usage.unpriced && (
              <p className="mt-1.5 text-[11.5px] leading-snug text-faint">Replies from models without a known price are not included.</p>
            )}
          </section>
        ))}
        {usage.uncertain && <p className="mt-3 text-[11.5px] leading-snug text-faint">Older replies in this chat may be counted too high.</p>}
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            onExplain()
          }}
          className="mt-3 flex h-8 w-full items-center justify-between rounded-[9px] border border-line px-2.5 text-[12px] font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-2"
        >
          What uses the most
          <span className="font-normal text-faint">/usage</span>
        </button>
      </Popover>
    </div>
  )
}
