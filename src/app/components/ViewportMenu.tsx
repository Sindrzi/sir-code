import { Monitor } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { cx } from '../lib/cx'
import { VIEWPORT_OPTIONS, viewportLabel, viewportSize, type Viewport, type ViewportPreset } from '../lib/viewport'

/** Picks the size the preview or browser lays its page out at. */
export function ViewportMenu({ value, onChange, labelClassName }: { value: Viewport; onChange: (next: Viewport) => void; labelClassName?: string }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const size = viewportSize(value)
  const pick = (preset: ViewportPreset) => {
    const next: Viewport = { ...value, preset }
    onChange(next)
    if (preset !== 'custom') setOpen(false)
  }
  const resize = (width: number, height: number) => {
    onChange({ preset: 'custom', width, height })
  }
  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((shown) => !shown)}
        aria-label="Preview size"
        aria-expanded={open}
        title="Preview size"
        className="flex h-6 items-center gap-1 rounded-[6px] px-1.5 font-mono text-[10px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
      >
        <Monitor className="size-3" />
        <span className={labelClassName}>{viewportLabel(value)}</span>
      </button>
      {open && (
        <div className="absolute right-0 top-7 z-30 w-[188px] rounded-card border border-line bg-surface p-1.5 shadow-dialog">
          {VIEWPORT_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => pick(option.id)}
              className={cx(
                'flex w-full items-center gap-2 rounded-tile px-2 py-1.5 text-left text-[11.5px] transition-colors hover:bg-surface-2',
                value.preset === option.id ? 'font-medium text-fg' : 'text-muted',
              )}
            >
              <span className={cx('size-1.5 shrink-0 rounded-full', value.preset === option.id ? 'bg-fg' : 'bg-transparent')} />
              {option.label}
            </button>
          ))}
          {value.preset === 'custom' && (
            <div className="mt-1 border-t border-line px-1 pb-1 pt-2">
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={160}
                  max={3840}
                  value={value.width}
                  onChange={(event) => resize(Number(event.target.value) || 0, value.height)}
                  aria-label="Viewport width"
                  className="h-6 min-w-0 flex-1 rounded-[6px] border border-line bg-surface-2 px-1.5 font-mono text-[10.5px] focus:border-line-strong"
                />
                <span className="text-[10px] text-faint">×</span>
                <input
                  type="number"
                  min={160}
                  max={2160}
                  value={value.height}
                  onChange={(event) => resize(value.width, Number(event.target.value) || 0)}
                  aria-label="Viewport height"
                  className="h-6 min-w-0 flex-1 rounded-[6px] border border-line bg-surface-2 px-1.5 font-mono text-[10.5px] focus:border-line-strong"
                />
              </div>
              <p className="mt-1 text-[10px] text-faint">Width × height in pixels.</p>
            </div>
          )}
          {size && (
            <p className="mt-1 border-t border-line px-1.5 pt-1.5 text-[10px] leading-relaxed text-faint">
              The page is laid out at {size.width}×{size.height}; the panel widens to fit, and scrolls when the size is taller.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
