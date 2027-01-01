import { motion } from 'motion/react'
import { Brain } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { DEFAULT_EFFORT, effortLabel, effortShortLabel, type ModelMode } from '../../shared/config'
import { useModels } from '../lib/api'
import { cx } from '../lib/cx'
import { effortStops } from '../lib/modelGroups'
import { ModelModes, ModeMark, PersistentButton } from './ModelModes'
import { Popover } from './ui'

/**
 * Thinking effort as a slider. The stops are not ours: they are the levels the
 * model's provider names, from Off where the model can answer without thinking
 * to its strongest, so a model without a choice gets no slider at all. Default
 * stands apart at the end: it sends nothing and leaves it to the model. Under
 * it is Fast, and beside it persistent work, for the models that have them.
 */
export function EffortPicker({
  model,
  value,
  onChange,
  mode = '',
  costLimit = 0,
  onModeChange,
  asking = false,
  onAsk,
  disabled,
  open: openProp,
  onOpenChange,
}: {
  model: string
  value: string
  onChange: (id: string) => void
  mode?: ModelMode | ''
  costLimit?: number
  /** Without it there is only the slider. */
  onModeChange?: (mode: ModelMode | '', costLimit?: number) => void
  /** The question before persistent work is open. */
  asking?: boolean
  onAsk?: (open: boolean) => void
  disabled?: boolean
  /** Controlled open state, so a slash command can open the slider. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const { data } = useModels()
  const info = data?.items.find((item) => item.id === model)
  const options = effortStops(info)
  const selected = options.includes(value) ? value : DEFAULT_EFFORT
  const index = options.indexOf(selected)
  const byDefault = selected === DEFAULT_EFFORT
  const label = !byDefault ? effortLabel(selected) : info?.defaultEffort ? `Default · ${effortLabel(info.defaultEffort)}` : 'Default'
  const always = info?.alwaysThinks ? `${info.name} always thinks, so there is no Off.` : ''
  const last = options.length - 1
  const percent = last > 0 ? (index / last) * 100 : 0

  const [ownOpen, setOwnOpen] = useState(false)
  const open = openProp ?? ownOpen
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOwnOpen(next)
    if (!next) onAsk?.(false)
    onOpenChange?.(next)
  }
  const root = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const modes = Boolean(onModeChange && info && (info.fast || info.persistent || info.persistentByKey))
  const leveled = options.length > 0
  // A model with no reasoning control and one way to work has nothing to choose.
  if (!leveled && !modes) return null
  const persistent = mode === 'persistent'
  const question = asking && Boolean(info?.persistent)
  const heading = leveled ? 'Thinking effort' : 'Speed'
  const modeName = persistent ? 'Persistent' : mode === 'fast' ? 'Fast' : ''

  const pickAt = (clientX: number) => {
    const box = track.current?.getBoundingClientRect()
    if (!box || last === 0 || box.width === 0) return
    const ratio = Math.min(1, Math.max(0, (clientX - box.left) / box.width))
    const next = options[Math.round(ratio * last)]
    if (next !== selected) onChange(next)
  }

  const nudge = (step: number) => {
    const next = options[Math.min(last, Math.max(0, index + step))]
    if (next !== selected) onChange(next)
  }

  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${heading}: ${persistent ? modeName : [leveled ? label : '', modeName].filter(Boolean).join(', ') || 'Usual'}`}
        title={always || undefined}
        onClick={() => setOpen(!open)}
        className={cx(
          'inline-flex h-8 items-center gap-1.5 rounded-tile px-2 text-[12.5px] max-md:hidden font-medium transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50',
          byDefault && !mode ? 'text-faint' : 'text-muted',
        )}
      >
        {mode ? <ModeMark mode={mode} /> : <Brain className="size-3.5 shrink-0" />}
        <span>{persistent || !leveled ? modeName || 'Usual speed' : byDefault ? 'Default' : label}</span>
      </button>

      <Popover
        open={open}
        onClose={() => setOpen(false)}
        from="top"
        role="dialog"
        aria-label={heading}
        className="absolute bottom-full right-0 z-40 mb-1 w-[320px] rounded-[14px] bg-surface px-3 pb-2.5 pt-2 shadow-pop"
      >
        {!question && (
        <>
        <div className="flex items-center justify-between gap-2 pb-2.5">
          <span className="text-[11.5px] font-medium uppercase tracking-[0.04em] text-faint">{heading}</span>
          <span className="ml-auto truncate text-[11.5px] text-faint">{info?.name ?? model}</span>
          {modes && info?.persistent && <PersistentButton on={persistent} onClick={() => (persistent ? onModeChange?.('') : onAsk?.(true))} />}
        </div>

        {leveled && (
        <div inert={persistent} className={cx('transition-opacity', persistent && 'opacity-40')}>
        <div
          ref={track}
          role="slider"
          tabIndex={0}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={index}
          aria-valuetext={label}
          aria-label="Thinking effort level"
          onPointerDown={(e) => {
            dragging.current = true
            e.currentTarget.setPointerCapture(e.pointerId)
            pickAt(e.clientX)
          }}
          onPointerMove={(e) => dragging.current && pickAt(e.clientX)}
          onPointerUp={() => (dragging.current = false)}
          onPointerCancel={() => (dragging.current = false)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
              e.preventDefault()
              nudge(1)
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
              e.preventDefault()
              nudge(-1)
            }
          }}
          className="relative mx-5 h-5 cursor-pointer max-md:mx-7 max-md:h-11 touch-none select-none rounded outline-none focus-visible:ring-2 focus-visible:ring-line-strong"
        >
          <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-line" />
          {!byDefault && <div className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-fg" style={{ width: `${percent}%` }} />}
          {options.map((option, i) => (
            <span
              key={option}
              className={cx('absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full', !byDefault && i <= index ? 'bg-fg' : 'bg-line-strong')}
              style={{ left: `${last > 0 ? (i / last) * 100 : 0}%` }}
            />
          ))}
          <motion.span
            layout
            transition={{ type: 'spring', stiffness: 500, damping: 34 }}
            className={cx('pointer-events-none absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-surface shadow-sm', byDefault ? 'border-faint' : 'border-fg')}
            style={{ left: `${percent}%` }}
          />
        </div>

        <div className="relative mx-5 h-6 max-md:mx-7 max-md:h-11">
          {options.map((option, i) => (
            <button
              key={option}
              type="button"
              onClick={() => onChange(option)}
              aria-pressed={i === index}
              style={{ left: `${last > 0 ? (i / last) * 100 : 0}%` }}
              className={cx(
                'absolute top-0 h-full -translate-x-1/2 whitespace-nowrap text-[11px] transition-colors max-md:text-[13px]',
                i === index ? 'font-medium text-fg' : 'text-faint hover:text-muted',
              )}
            >
              {option === DEFAULT_EFFORT ? 'Default' : effortShortLabel(option)}
            </button>
          ))}
        </div>
        </div>
        )}
        {leveled && !persistent && (always || info?.defaultEffort) && (
          <p className="pt-1 text-[11.5px] leading-snug text-faint max-md:text-[13px]">
            {[always, info?.defaultEffort ? `Its default is ${effortLabel(info.defaultEffort)}.` : ''].filter(Boolean).join(' ')}
          </p>
        )}
        </>
        )}
        {modes && info && onModeChange && onAsk && (
          <div className={cx(!question && leveled && 'mt-2.5 border-t border-line/70 pt-2.5')}>
            <ModelModes info={info} mode={mode} costLimit={costLimit} onChange={onModeChange} asking={question} onAsk={onAsk} />
          </div>
        )}
      </Popover>
    </div>
  )
}
