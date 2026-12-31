import { ListChecks } from 'lucide-react'
import { useCallback, useState } from 'react'

import type { PlanDecision, PlanRequest } from '../../shared/types'
import { PlanReader } from './PlanAttachment'
import { inputClass } from './ui'
import { cx } from '../lib/cx'
import { useNeverAuto } from '../remote/session'

/**
 * Shown above the composer while plan mode waits: the plan is written, and the
 * person chooses the mode it is carried out in, or to stay in plan mode.
 */
export function PlanCard({
  request,
  onDecide,
}: {
  request: PlanRequest
  onDecide: (decision: PlanDecision, feedback?: string) => Promise<void>
}) {
  const neverAuto = useNeverAuto()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState('')
  const [reading, setReading] = useState(false)
  const close = useCallback(() => setReading(false), [])
  const note = feedback.trim()

  const act = async (decision: PlanDecision) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await onDecide(decision, note || undefined)
    } catch {
      setError('That decision did not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const quiet =
    'h-8 rounded-control border border-line px-2.5 sm:px-3 text-[12.5px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50'
  return (
    <section aria-label="Plan ready" className="mb-2 rounded-card border border-line bg-surface p-3 shadow-card">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-surface-2">
          <ListChecks className="size-4 text-muted" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-[13.5px] font-medium">Plan ready: {request.title}</p>
          <p className="mt-0.5 text-[12.5px] leading-snug text-muted">Carry it out? Nothing has been changed yet.</p>
        </div>
        <button
          type="button"
          onClick={() => setReading(true)}
          className="h-7 shrink-0 rounded-[8px] border border-line px-2.5 text-[12px] font-medium text-fg transition-colors hover:bg-surface-2"
        >
          Read plan
        </button>
      </div>
      <input
        value={feedback}
        onChange={(event) => setFeedback(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (note) void act('keep')
        }}
        disabled={busy}
        maxLength={4000}
        aria-label="What should change in the plan"
        placeholder="What should change? (optional)"
        className={cx(inputClass, 'mt-2.5')}
      />
      {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}
      <div className="mt-2.5 flex flex-wrap justify-end gap-1.5 sm:gap-2">
        <button type="button" disabled={busy} onClick={() => void act('keep')} title={note ? 'Stay in plan mode and rework the plan' : 'Stay in plan mode'} className={quiet}>
          {note ? 'Revise plan' : 'Not now'}
        </button>
        <button type="button" disabled={busy} onClick={() => void act('ask')} title="Carry out the plan, but ask before each dangerous action" className={quiet}>
          Ask before changes
        </button>
        {!neverAuto && (
          <>
            <button type="button" disabled={busy} onClick={() => void act('auto')} title="Carry out the plan now: tools run, a few things are still asked" className={quiet}>
              Guarded mode
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act('all')}
              title="Carry out the plan now: nothing is asked"
              className="h-8 rounded-control bg-fg px-3 text-[12.5px] font-medium text-bg transition-colors hover:bg-fg/90 disabled:opacity-50"
            >
              Auto mode
            </button>
          </>
        )}
      </div>
      <PlanReader title={request.title} plan={request.plan} open={reading} onClose={close} />
    </section>
  )
}
