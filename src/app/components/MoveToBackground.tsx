import { ArrowDownToLine } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { ToolCall } from '../../shared/types'
import type { BatchStep } from '../lib/batch'
import { cx } from '../lib/cx'
import { canMoveToBackground, isMac, isMoveShortcut, isMoving, moveToBackground, newestRunningCall, useIsMoving } from '../lib/moveToBackground'
import { turnOf, useTurns } from '../lib/turn'
import { useToast } from './ui'

/** Most calls end sooner than this; a button that flashes past helps no one. */
const SHOW_AFTER_MS = 1_000

function useMove() {
  const toast = useToast()
  return useCallback(
    (replyId: string, callId: string, batch = false) => {
      moveToBackground(replyId, callId, batch).catch((error) => toast(error instanceof Error ? error.message : 'Could not move this to the background.', 'danger'))
    },
    [toast],
  )
}

/** Shows the button once the work has lasted long enough to be worth it. */
function useDue(possible: boolean, startedAt: number) {
  const [due, setDue] = useState(() => Date.now() - startedAt >= SHOW_AFTER_MS)
  useEffect(() => {
    if (!possible || due) return
    const timer = window.setTimeout(() => setDue(true), Math.max(0, startedAt + SHOW_AFTER_MS - Date.now()))
    return () => window.clearTimeout(timer)
  }, [possible, due, startedAt])
  return possible && due
}

function MoveButton({ label, title, moving, onClick, className }: { label: string; title: string; moving: boolean; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      disabled={moving}
      onClick={onClick}
      aria-label={label}
      title={title}
      className={cx(
        'inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] px-1.5 text-[11px] text-faint transition-colors hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-60',
        className,
      )}
    >
      <ArrowDownToLine className="size-3 shrink-0" />
      <span className="max-sm:hidden">{moving ? 'Moving…' : label}</span>
    </button>
  )
}

/** The small button on a running call of a live reply; nothing on any other. */
export function MoveToBackgroundButton({ tool, replyId, startedAt = 0, className }: { tool: ToolCall; replyId?: string | null; startedAt?: number; className?: string }) {
  const move = useMove()
  const moving = useIsMoving(replyId, tool.id)
  const show = useDue(Boolean(replyId) && canMoveToBackground(tool), startedAt)
  if (!show || !replyId) return null
  return <MoveButton label="Move to background" title={`Move to background (${isMac() ? 'Cmd' : 'Ctrl'}+B)`} moving={moving} onClick={() => move(replyId, tool.id)} className={className} />
}

/** The same for calls made together: those running and those still to start. */
export function MoveBatchButton({ batch, replyId, className }: { batch: BatchStep; replyId?: string | null; className?: string }) {
  const move = useMove()
  const moving = useIsMoving(replyId, batch.id)
  const more = batch.steps.length < batch.size || batch.steps.some((step) => step.tool.status === 'pending' || canMoveToBackground(step.tool))
  const show = useDue(Boolean(replyId) && more, batch.steps[0]?.startedAt ?? 0)
  if (!show || !replyId) return null
  return <MoveButton label="Move all to background" title="Every task of this group goes on by itself" moving={moving} onClick={() => move(replyId, batch.id, true)} className={className} />
}

/** Ctrl+B (Cmd+B on a Mac) moves the newest running call of the open chat. */
export function MoveToBackgroundShortcut({ conversationId }: { conversationId: string }) {
  const move = useMove()
  const turn = turnOf(useTurns(), conversationId)
  const latest = useRef(turn)
  latest.current = turn
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isMoveShortcut(event, isMac())) return
      const current = latest.current
      const replyId = current?.assistantMessageId
      if (!current || !replyId) return
      const call = newestRunningCall(current, (tool) => isMoving(replyId, tool.id))
      if (!call) return
      event.preventDefault()
      move(replyId, call.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [move])
  return null
}
