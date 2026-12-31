import { AnimatePresence, motion, useDragControls, type HTMLMotionProps } from 'motion/react'
import { Loader2, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'

import { cx } from '../lib/cx'
import { initials } from '../lib/format'
import { isTouch, usePhone } from '../lib/phoneLayout'

// Buttons and inputs share one height per size so controls that sit beside
// each other line up: md = 36px, sm = 32px.

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
type ButtonSize = 'md' | 'sm' | 'icon' | 'icon-sm'

const buttonBase =
  'inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium transition-[background-color,color,box-shadow,transform,opacity] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]'
const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'border border-fg bg-fg text-bg shadow-control hover:bg-fg/90 hover:border-fg/90',
  secondary: 'border border-line-strong bg-surface text-fg shadow-control hover:border-fg/25 hover:bg-surface-2',
  ghost: 'text-muted hover:bg-surface-2 hover:text-fg',
  danger: 'border border-danger-solid bg-danger-solid text-white shadow-control hover:bg-danger-solid-hover',
}
const buttonSizes: Record<ButtonSize, string> = {
  md: 'h-9 px-3.5 text-[13.5px]',
  sm: 'h-8 px-3 text-[13px] rounded-tile',
  icon: 'size-9',
  'icon-sm': 'size-8 rounded-tile',
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  loading,
  children,
  ...rest
}: ComponentPropsWithoutRef<'button'> & { variant?: ButtonVariant; size?: ButtonSize; loading?: boolean }) {
  return (
    <button type="button" className={cx(buttonBase, buttonVariants[variant], buttonSizes[size], className)} {...rest} disabled={loading || rest.disabled}>
      {loading ? <Loader2 className="animate-spin" /> : children}
    </button>
  )
}

export const inputClass =
  'h-9 w-full min-w-0 rounded-control border border-line-strong bg-surface px-3 text-[13.5px] text-fg placeholder:text-faint transition-[border-color,box-shadow] hover:border-fg/25 focus:border-accent/60 focus:outline-none focus:ring-[3px] focus:ring-accent/15 disabled:opacity-60'

export function Input({ className, ...rest }: ComponentPropsWithoutRef<'input'>) {
  return <input className={cx(inputClass, className)} {...rest} />
}

export function Avatar({ name, src, size = 32, className }: { name: string; src?: string | null; size?: number; className?: string }) {
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [src])
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) }
  if (src && !broken) {
    return <img src={src} alt="" onError={() => setBroken(true)} className={cx('round shrink-0 rounded-full object-cover', className)} style={style} />
  }
  return (
    <span className={cx('round grid shrink-0 place-items-center rounded-full bg-raised font-semibold text-fg', className)} style={style} aria-hidden>
      {initials(name)}
    </span>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('size-5 animate-spin text-faint', className)} />
}

type Tone = 'neutral' | 'success' | 'warning' | 'danger'
const toneClasses: Record<Tone, string> = {
  neutral: 'bg-surface-2 text-muted',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
}
export function Badge({ tone = 'neutral', className, children }: { tone?: Tone; className?: string; children: ReactNode }) {
  return <span className={cx('badge-ring inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 text-[12px] font-medium', toneClasses[tone], className)}>{children}</span>
}

/** Pulling a sheet down by its handle closes it. */
function useSheetDrag(phone: boolean, onClose: () => void) {
  const controls = useDragControls()
  if (!phone) return { sheet: {}, handle: null }
  return {
    sheet: {
      drag: 'y',
      dragControls: controls,
      dragListener: false,
      dragConstraints: { top: 0, bottom: 0 },
      dragElastic: { top: 0, bottom: 1 },
      onDragEnd: (_, { offset, velocity }) => (offset.y > 120 || velocity.y > 500) && onClose(),
    } satisfies HTMLMotionProps<'div'>,
    handle: (
      <div aria-hidden className="phone-sheet-handle" onPointerDown={(event) => controls.start(event)}>
        <span />
      </div>
    ),
  }
}

/** Tab goes round in a sheet: the page behind it is covered. */
function keepTab(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  const layer = event.currentTarget as HTMLElement
  const stops = [...layer.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex="0"]')].filter((stop) => stop.tabIndex >= 0 && !stop.matches(':disabled') && stop.getClientRects().length > 0)
  // A dialog around the sheet keeps the focus too, and would take it from here.
  event.stopPropagation()
  const at = stops.indexOf(document.activeElement as HTMLElement)
  if (at >= 0 && stops[at + (event.shiftKey ? -1 : 1)]) return
  event.preventDefault()
  stops.at(event.shiftKey ? -1 : 0)?.focus()
}

/**
 * What a button opens beside itself; on a phone, a sheet from the bottom edge.
 * `className` places and sizes it on the desktop only.
 */
export function Popover({
  open,
  onClose,
  className,
  children,
  from = 'bottom',
  panelRef,
  within,
  style,
  ...rest
}: {
  open: boolean
  onClose: () => void
  className: string
  children: ReactNode
  /** Which way it slides in on the desktop. */
  from?: 'top' | 'bottom'
  panelRef?: Ref<HTMLDivElement>
  /** The dialog it is opened from, which keeps the focus inside and would cover a sheet beside it. */
  within?: HTMLElement | null
  /** For the desktop only, like `className`. */
  style?: CSSProperties
  role: string
  id?: string
  'aria-label'?: string
}) {
  const phone = usePhone()
  const { sheet, handle } = useSheetDrag(phone, onClose)
  // The openers close on a press outside of them, and the sheet is outside.
  const close = useRef(onClose)
  close.current = onClose
  const layer = useCallback((node: HTMLElement | null) => {
    if (!node) return
    const stop = (event: Event) => event.stopPropagation()
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close.current()
    document.addEventListener('keydown', onKey)
    const before = document.activeElement as HTMLElement | null
    node.addEventListener('mousedown', stop)
    node.addEventListener('keydown', keepTab)
    node.querySelector<HTMLElement>('.phone-sheet-body')?.focus({ preventScroll: true })
    return () => {
      node.removeEventListener('keydown', keepTab)
      node.removeEventListener('mousedown', stop)
      document.removeEventListener('keydown', onKey)
      // Unless a dialog opened from the sheet has taken the focus.
      if (document.activeElement === document.body || node.contains(document.activeElement)) before?.focus?.({ preventScroll: true })
    }
  }, [])
  if (phone) {
    return createPortal(
      <AnimatePresence>
        {open && (
          <motion.div
            key="sheet"
            ref={layer}
            data-sheet
            className="phone-sheet-layer fixed inset-0 z-50 bg-black/35"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={(event) => {
              event.stopPropagation()
              if (event.target === event.currentTarget) onClose()
            }}
          >
            <motion.div className="phone-sheet" initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }} {...sheet}>
              {handle}
              <div ref={panelRef} tabIndex={-1} className="phone-sheet-body scrollbar-thin outline-none" {...rest}>
                {children}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>,
      within ?? document.body,
    )
  }
  const away = from === 'bottom' ? 4 : -4
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={panelRef}
          initial={{ opacity: 0, y: away, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: away, scale: 0.98 }}
          transition={{ duration: 0.14 }}
          className={className}
          style={style}
          {...rest}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

// Dialog: Escape or backdrop closes, focus moves to the first field.
function useOverlay(open: boolean, onClose: () => void, focus = 'input, textarea, button:not([data-close])') {
  const ref = useRef<HTMLDivElement>(null)
  // The callers pass a new function on every render; running again for it would
  // take the focus out of the field someone types in.
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current()
    document.addEventListener('keydown', onKey)
    const previous = document.activeElement as HTMLElement | null
    // By touch, focusing a field would raise the keyboard over the dialog.
    const timer = window.setTimeout(() => (isTouch() ? ref.current : ref.current?.querySelector<HTMLElement>(focus))?.focus(), 30)
    return () => {
      document.removeEventListener('keydown', onKey)
      window.clearTimeout(timer)
      previous?.focus?.()
    }
  }, [open, focus])
  return ref
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 440,
  bare,
  focus,
}: {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  width?: number
  /** The children lay themselves out, with their own scrolling part and footer. */
  bare?: boolean
  /** Finds the field that gets the caret, if not the first one. */
  focus?: string
}) {
  const ref = useOverlay(open, onClose, focus)
  const phone = usePhone()
  const { sheet, handle } = useSheetDrag(phone, onClose)
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="overlay"
          className="phone-dialog-layer fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-4 backdrop-blur-[2px] sm:items-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            ref={ref}
            role="dialog"
            aria-modal
            aria-label={title}
            tabIndex={-1}
            className="phone-sheet flex max-h-[90vh] w-full outline-none flex-col overflow-hidden rounded-dialog bg-surface shadow-dialog"
            style={{ maxWidth: width }}
            initial={phone ? { y: '100%' } : { opacity: 0, y: 16, scale: 0.98 }}
            animate={phone ? { y: 0 } : { opacity: 1, y: 0, scale: 1 }}
            exit={phone ? { y: '100%' } : { opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: phone ? 0.26 : 0.22, ease: [0.22, 1, 0.36, 1] }}
            {...sheet}
          >
            {handle}
            <header className="flex items-start justify-between gap-4 px-6 pt-5 max-md:px-5 max-md:pt-1">
              <div className="max-md:min-w-0 max-md:break-words max-md:pt-2.5">
                <h2 className="text-[16px] font-semibold">{title}</h2>
                {description && <p className="mt-1 text-[13px] text-muted">{description}</p>}
              </div>
              <Button data-close variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose} className="-mr-2 -mt-1">
                <X />
              </Button>
            </header>
            {bare && children}
            {!bare && children && <div className="scrollbar-thin overflow-y-auto px-6 py-5 max-md:px-5 max-md:py-4">{children}</div>}
            {footer && <footer className={cx('flex items-center justify-end gap-2 px-6 py-4 max-md:px-5 max-md:py-3 max-md:[&>button]:flex-1', children ? 'border-t border-line' : 'pt-5')}>{footer}</footer>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Delete',
  tone = 'danger',
  loading,
}: {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  title: string
  description: string
  confirmLabel?: string
  tone?: 'danger' | 'primary'
  loading?: boolean
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      width={400}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={tone} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    />
  )
}

// Menu: a small popover anchored to its trigger.
export function Menu({
  trigger,
  items,
  align = 'end',
}: {
  trigger: ReactNode
  items: { label: string; onSelect: () => void; danger?: boolean; icon?: ReactNode }[]
  align?: 'start' | 'end'
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div ref={ref} className="relative inline-flex">
      <span
        onClick={(e) => {
          e.stopPropagation()
          e.preventDefault()
          setOpen((v) => !v)
        }}
        className="inline-flex"
      >
        {trigger}
      </span>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        role="menu"
        className={cx('absolute top-full z-40 mt-1 min-w-[160px] rounded-[14px] bg-surface p-1 shadow-pop', align === 'end' ? 'right-0' : 'left-0')}
      >
        <ul role="none">
          {items.map((item) => (
            <li key={item.label} role="none">
              <button
                type="button"
                role="menuitem"
                onClick={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  setOpen(false)
                  item.onSelect()
                }}
                className={cx(
                  'flex h-9 w-full items-center gap-2 rounded-tile px-2.5 text-left text-[13.5px] transition-colors [&_svg]:size-4',
                  item.danger ? 'text-danger hover:bg-danger-soft' : 'text-fg hover:bg-surface-2',
                )}
              >
                {item.icon}
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      </Popover>
    </div>
  )
}

// Toasts
type ToastAction = { label: string; onClick: () => void }
type ToastOptions = { ms?: number; onClick?: () => void; action?: ToastAction }
type Toast = { id: number; message: string; tone: 'neutral' | 'danger'; onClick?: () => void; action?: ToastAction }
const ToastContext = createContext<(message: string, tone?: Toast['tone'], options?: ToastOptions) => void>(() => {})
export const useToast = () => useContext(ToastContext)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const push = useCallback((message: string, tone: Toast['tone'] = 'neutral', { ms = 3200, onClick, action }: ToastOptions = {}) => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, message, tone, onClick, action }])
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms)
  }, [])
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none phone-toasts fixed inset-x-0 top-14 z-[60] flex flex-col items-center gap-2">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: -12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.96 }}
              className={cx('pointer-events-auto rounded-control px-4 py-2.5 text-[13.5px] font-medium shadow-pop', t.tone === 'danger' ? 'bg-danger-solid text-white' : 'bg-fg text-bg')}
            >
              {t.onClick ? (
                <button
                  type="button"
                  className="line-clamp-3 max-w-[480px] text-left"
                  onClick={() => {
                    t.onClick?.()
                    setToasts((list) => list.filter((x) => x.id !== t.id))
                  }}
                >
                  {t.message}
                </button>
              ) : t.action ? (
                <span className="flex max-w-[min(520px,90vw)] items-center gap-3">
                  <span className="line-clamp-4 min-w-0 break-words">{t.message}</span>
                  <button
                    type="button"
                    className="-my-1 h-8 shrink-0 rounded-tile px-2 font-semibold underline underline-offset-[3px]"
                    onClick={() => {
                      t.action?.onClick()
                      setToasts((list) => list.filter((x) => x.id !== t.id))
                    }}
                  >
                    {t.action.label}
                  </button>
                </span>
              ) : (
                t.message
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  )
}
