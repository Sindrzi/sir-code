import { ChevronDown, Target } from 'lucide-react'
import { useEffect, useState } from 'react'

import { goalLine, type Goal } from '../../shared/goal'
import { cx } from '../lib/cx'
import { isLive } from '../lib/goals'
import { Button } from './ui'

const short = (tokens: number) => (tokens >= 1_000 ? `${(tokens / 1_000).toFixed(tokens >= 100_000 ? 0 : 1)}k` : String(tokens))

/** The goal of the open chat, above the message box. */
export function GoalBar({ goal, open, onOpen, onEnd }: { goal: Goal; open: boolean; onOpen: (open: boolean) => void; onEnd: () => Promise<unknown> }) {
  const [now, setNow] = useState(Date.now)
  const [ending, setEnding] = useState(false)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [goal])
  const end = () => {
    setEnding(true)
    void onEnd().finally(() => setEnding(false))
  }
  return <GoalView goal={goal} now={now} open={open} onOpen={onOpen} onEnd={end} ending={ending} />
}

/** One line, so it never pushes the conversation away; a click opens the rest. */
export function GoalView({ goal, now, open, onOpen, onEnd, ending }: { goal: Goal; now: number; open: boolean; onOpen: (open: boolean) => void; onEnd: () => void; ending: boolean }) {
  if (!isLive(goal)) return null
  const paused = goal.status === 'paused'
  return (
    <div className="mb-2 overflow-hidden rounded-card border border-line bg-surface shadow-card">
      <button type="button" onClick={() => onOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 px-3.5 py-2 text-left transition-colors hover:bg-surface-2">
        <Target className={cx('size-4 shrink-0', paused ? 'text-warning' : 'text-muted')} />
        <span className="shrink-0 text-[12.5px] font-medium tabular-nums">{goalLine(goal, now)}</span>
        {!open && <span className="min-w-0 truncate text-[12.5px] text-muted">· {paused ? goal.reason : goal.condition}</span>}
        <span className="min-w-0 flex-1" />
        <ChevronDown className={cx('size-3.5 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-2.5 border-t border-line px-3.5 py-2.5">
          <p className="scrollbar-thin max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-fg">{goal.condition}</p>
          {goal.reason && (
            <p className="scrollbar-thin max-h-24 overflow-y-auto break-words text-[12.5px] leading-relaxed text-muted">
              <span className="font-medium">{paused ? 'Paused: ' : 'Last check: '}</span>
              {goal.reason}
              {paused && ' Your next message goes on with it.'}
            </p>
          )}
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12px] tabular-nums text-faint">{short(goal.tokens)} tokens</span>
            <Button size="sm" onClick={onEnd} loading={ending}>
              End goal
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
