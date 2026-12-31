import { Bell, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { desktop, type PageNotice } from '../lib/desktop'

type Card = Exclude<PageNotice, { kind: 'gone' }>

/** What pages of the browser say and ask, in the corner above them. */
export function PageNotices() {
  const [cards, setCards] = useState<Card[]>([])
  const drop = (key: number) => setCards((old) => old.filter((card) => card.key !== key))

  useEffect(
    () =>
      desktop()?.onWebNotice?.((notice) => {
        if (notice.kind === 'gone') return setCards((old) => old.filter((card) => card.page !== notice.page))
        setCards((old) => [...old, notice])
        // A question waits for its answer; a notification leaves by itself.
        if (notice.kind === 'note') setTimeout(() => drop(notice.key), 10_000)
      }),
    [],
  )

  if (!cards.length) return null
  const answer = (key: number, allow: boolean) => {
    drop(key)
    void desktop()?.answerWebNotice?.(key, allow)
  }
  return (
    // Above the pages that are not in front, which lie over the app.
    <div className="fixed right-3 top-24 z-[10000] flex max-h-[70vh] w-80 flex-col gap-2 overflow-y-auto" aria-live="polite">
      {cards.map((card) => (
        <div key={card.key} className="rounded-card border border-line bg-surface p-3 shadow-dialog">
          {card.kind === 'ask' ? (
            <>
              <p className="break-words text-[13px]">{card.text}</p>
              <div className="mt-2 flex justify-end gap-2">
                <button type="button" onClick={() => answer(card.key, false)} className="rounded-control px-3 py-1 text-[12.5px] text-muted hover:bg-surface-2">
                  Block
                </button>
                <button type="button" onClick={() => answer(card.key, true)} className="rounded-control bg-surface-2 px-3 py-1 text-[12.5px] font-medium hover:bg-line">
                  Allow
                </button>
              </div>
            </>
          ) : (
            <div className="flex items-start gap-2">
              <Bell className="mt-0.5 size-4 shrink-0 text-faint" />
              <button
                type="button"
                onClick={() => {
                  drop(card.key)
                  if (card.n) void desktop()?.clickWebNotice?.(card.page, card.n)
                }}
                className="min-w-0 flex-1 text-left"
              >
                <span className="block break-words text-[13px] font-medium">{card.title}</span>
                {card.body && <span className="mt-0.5 line-clamp-4 block break-words text-[12.5px] text-muted">{card.body}</span>}
                {card.host && <span className="mt-1 block truncate text-[11px] text-faint">{card.host}</span>}
              </button>
              <button type="button" aria-label="Dismiss" onClick={() => drop(card.key)} className="text-faint hover:text-muted">
                <X className="size-3.5" />
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
