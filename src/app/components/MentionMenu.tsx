import { useEffect, useRef } from 'react'

import type { MentionItem, MentionResults } from '../../shared/mentions'
import { cx } from '../lib/cx'
import { MentionIcon } from './MentionChip'

const GROUPS = [
  ['files', 'Files'],
  ['attachments', 'Attachments'],
  ['artifacts', 'Artifacts'],
  ['chats', 'Chats'],
] as const

export const flatMentions = (results: MentionResults | null): MentionItem[] => (results ? GROUPS.flatMap(([key]) => results[key]) : [])

/** The list above the composer while an @ is being typed; it looks like the slash menu. */
export function MentionMenu({
  results,
  index,
  onIndex,
  onPick,
}: {
  /** Null while the first answer is on its way. */
  results: MentionResults | null
  index: number
  onIndex: (index: number) => void
  onPick: (item: MentionItem) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (index === 0) list.current?.scrollTo({ top: 0 })
    else list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [index, results])
  let at = 0
  return (
    <div className="absolute bottom-full left-0 right-0 z-40 mb-2 overflow-hidden rounded-[14px] bg-surface p-1 shadow-pop">
      {!results ? (
        <p className="px-2.5 py-2 text-[12px] text-faint">Searching…</p>
      ) : (
        <div ref={list} role="listbox" aria-label="Mention" className="scrollbar-thin max-h-[min(50vh,24rem)] overflow-y-auto overscroll-contain">
          {GROUPS.map(([key, title]) =>
            results[key].length ? (
              <div key={key} role="group" aria-label={title}>
                <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-[0.05em] text-faint">{title}</div>
                {results[key].map((item) => {
                  const place = at++
                  const active = place === index
                  return (
                    <button
                      key={`${item.kind}:${item.ref}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => active || onIndex(place)}
                      onClick={() => onPick(item)}
                      className={cx('flex w-full items-center gap-2.5 rounded-tile px-2.5 py-1.5 text-left transition-colors', active && 'bg-surface-2')}
                    >
                      <MentionIcon kind={item.kind} name={item.label} className="size-4 shrink-0 text-faint" />
                      <span className="min-w-0 max-w-[70%] shrink-0 truncate text-[13px] font-medium text-fg">{item.label}</span>
                      <span className="min-w-0 flex-1 truncate text-[11.5px] text-faint">{item.detail}</span>
                      {active && <span className="shrink-0 pr-0.5 font-mono text-[11px] text-faint">↵</span>}
                    </button>
                  )
                })}
              </div>
            ) : null,
          )}
          {results.truncated && <p className="px-2.5 py-1.5 text-[11.5px] text-faint">This folder is very large, so only part of it was searched.</p>}
        </div>
      )}
    </div>
  )
}
