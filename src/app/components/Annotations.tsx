import { Crop, LassoSelect, ScanSearch, X } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

import { cx } from '../lib/cx'

export type PickRect = { x: number; y: number; width: number; height: number }
export type Selection = { rect: PickRect; target: string; context: string; kind: 'element' | 'region' }

/** The comment box shown after an element or a region has been chosen. */
export function SelectionCard({
  selection,
  onSubmit,
  onCancel,
  busy,
  error,
}: {
  selection: Selection
  onSubmit: (note: string) => void
  onCancel: () => void
  busy?: boolean
  error?: string | null
}) {
  const [note, setNote] = useState('')
  const width = 320
  const gap = 10
  const left = Math.min(Math.max(8, selection.rect.x), Math.max(8, window.innerWidth - width - 8))
  const below = selection.rect.y + selection.rect.height + gap
  const top = below + 220 < window.innerHeight ? below : Math.max(8, selection.rect.y - 218)
  const Icon = selection.kind === 'element' ? ScanSearch : Crop

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  return (
    <div
      className="fixed z-[60] rounded-[14px] border border-line bg-surface p-2.5 shadow-dialog"
      style={{ left, top, width }}
      role="dialog"
      aria-label="Comment on this selection"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[12.5px] font-semibold">Comment</h3>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          aria-label="Cancel comment"
          className="grid size-5 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40"
        >
          <X className="size-3" />
        </button>
      </div>
      <textarea
        autoFocus
        rows={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !busy) {
            event.preventDefault()
            onSubmit(note)
          }
        }}
        placeholder="Add context for this selection…"
        aria-label="Comment"
        className="scrollbar-thin block w-full resize-none rounded-[9px] border border-line bg-bg px-2.5 py-2 text-[12.5px] leading-relaxed text-fg placeholder:text-faint transition-[border-color,box-shadow] focus:border-accent/60 focus:outline-none focus:ring-[3px] focus:ring-accent/15"
      />
      {error && <p className="mt-1.5 text-[11.5px] text-danger">{error}</p>}
      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-faint" title={selection.target}>
          <Icon className="size-3 shrink-0" />
          <span className="truncate font-mono">{selection.target}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="h-7 rounded-[8px] px-2.5 text-[12px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onSubmit(note)}
            disabled={busy}
            className="h-7 rounded-[8px] bg-fg px-2.5 text-[12px] font-medium text-bg transition-opacity disabled:opacity-40"
          >
            {busy ? 'Capturing…' : 'Comment'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Draw a rectangle or a loop over whatever is under it. */
export function RegionOverlay({
  shape,
  onDone,
  onCancel,
}: {
  shape: 'region' | 'lasso'
  onDone: (rect: PickRect, points: { x: number; y: number }[]) => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [start, setStart] = useState<{ x: number; y: number } | null>(null)
  const [points, setPoints] = useState<{ x: number; y: number }[]>([])
  const drawing = useRef(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const local = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = ref.current?.getBoundingClientRect()
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) }
  }

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    try {
      ref.current?.setPointerCapture(event.pointerId)
    } catch {
      /* a synthetic pointer has no capture */
    }
    const point = local(event)
    setStart(point)
    setPoints([point])
    drawing.current = true
  }
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drawing.current) return
    setPoints((current) => [...current, local(event)])
  }
  const up = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drawing.current) return
    drawing.current = false
    const point = local(event)
    const all = [...points, point]
    const xs = all.map((entry) => entry.x)
    const ys = all.map((entry) => entry.y)
    const left = Math.max(0, Math.min(...xs))
    const top = Math.max(0, Math.min(...ys))
    const width = Math.max(...xs) - left
    const height = Math.max(...ys) - top
    setStart(null)
    setPoints([])
    if (width < 6 || height < 6) {
      onCancel()
      return
    }
    onDone({ x: left, y: top, width, height }, all)
  }

  const last = points[points.length - 1]
  const box =
    start && last
      ? {
          left: Math.min(start.x, last.x),
          top: Math.min(start.y, last.y),
          width: Math.abs(last.x - start.x),
          height: Math.abs(last.y - start.y),
        }
      : null
  const path = points.map((point, index) => `${index ? 'L' : 'M'}${point.x} ${point.y}`).join(' ')

  return (
    <div
      ref={ref}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        drawing.current = false
        setStart(null)
        setPoints([])
        onCancel()
      }}
      className="absolute inset-0 z-30 cursor-crosshair touch-none select-none bg-[rgba(77,140,255,0.04)]"
      role="application"
      aria-label={shape === 'lasso' ? 'Draw around a part of the preview' : 'Drag a box over a part of the preview'}
    >
      {shape === 'region' && box && (
        <span
          className="pointer-events-none absolute border-[1.5px] border-[#4d8cff] bg-[rgba(77,140,255,0.18)]"
          style={box}
        />
      )}
      {shape === 'lasso' && points.length > 1 && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
          <path d={`${path} Z`} fill="rgba(77,140,255,0.18)" stroke="#4d8cff" strokeWidth={1.5} strokeDasharray="5 3" />
        </svg>
      )}
      <span
        className={cx(
          'pointer-events-none absolute left-2 top-2 rounded-[6px] bg-[#171614] px-2 py-1 text-[10.5px] font-medium text-[#f4efe5] shadow',
        )}
      >
        {shape === 'lasso' ? 'Draw around a part' : 'Drag a box'} · Esc to cancel
      </span>
    </div>
  )
}

/** The small square shown in a toolbar for each annotation mode. */
export function AnnotationIcon({ mode }: { mode: 'element' | 'region' | 'lasso' }) {
  const Icon = mode === 'element' ? ScanSearch : mode === 'lasso' ? LassoSelect : Crop
  return <Icon className="size-3.5" />
}
