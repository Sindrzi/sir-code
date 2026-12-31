import { animate, motion, useMotionValue, useTransform } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

import { swipeAxis, swipeEnd } from '../lib/swipe'

const EASE = { duration: 0.26, ease: [0.22, 1, 0.36, 1] } as const
const OPEN_LAYER = '[aria-modal=true]:not([data-drawer]), [data-sheet]'

/** Whether a sideways move there belongs to something else: a wide table, a slider, selected text. */
function hasOwnSwipe(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true
  if (target.closest(`input, textarea, [role=slider], [draggable=true], ${OPEN_LAYER}`)) return true
  if (window.getSelection()?.isCollapsed === false) return true
  for (let element: Element | null = target; element; element = element.parentElement) {
    if (element.scrollWidth > element.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(element).overflowX)) return true
  }
  return false
}

/**
 * The phone's menu. It follows the finger: a swipe to the right anywhere in
 * `surface` pulls it in, a swipe to the left, a tap beside it or Escape puts
 * it away.
 */
export function Drawer({
  open,
  onOpenChange,
  surface,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  surface: RefObject<HTMLElement | null>
  children: ReactNode
}) {
  // Drawn only while some of it shows, so the closed menu costs nothing.
  const [shown, setShown] = useState(open)
  const [released, setReleased] = useState(0)
  const panel = useRef<HTMLElement>(null)
  const x = useMotionValue(-320)
  const shade = useTransform(x, (at) => Math.max(0, 1 + at / (panel.current?.offsetWidth || 320)))
  const latest = useRef({ open, onOpenChange })
  latest.current = { open, onOpenChange }
  const width = () => panel.current?.offsetWidth || Math.min(320, window.innerWidth * 0.86)

  const settle = useRef((to: boolean) => {
    const goal = to ? 0 : -width()
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      x.set(goal)
      if (!to) setShown(false)
      return
    }
    void animate(x, goal, EASE).then(() => {
      if (!to && !latest.current.open && x.get() <= -width() + 1) setShown(false)
    })
  }).current

  useEffect(() => {
    // Closing does not ask whether it is `shown`: a drag's own update may still
    // be on its way, and would then leave a closed menu lying over the page.
    if (open) setShown(true)
    const frame = requestAnimationFrame(() => settle(open))
    return () => cancelAnimationFrame(frame)
  }, [open, released, settle])

  // The page behind cannot be reached while the menu is open, and the focus
  // returns to where it was.
  useEffect(() => {
    if (!open) return
    const behind = surface.current
    const before = document.activeElement as HTMLElement | null
    behind?.setAttribute('inert', '')
    const frame = requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }))
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector(OPEN_LAYER)) latest.current.onOpenChange(false)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKey)
      behind?.removeAttribute('inert')
      // A field would bring the keyboard back; a button does not mind.
      if (before?.tagName === 'BUTTON') before.focus({ preventScroll: true })
    }
  }, [open, surface])

  useEffect(() => {
    let from: { x: number; y: number; at: number } | null = null
    let dragging = false
    let last = { x: 0, time: 0 }
    let speed = 0
    const start = (event: TouchEvent) => {
      from = null
      dragging = false
      if (event.touches.length !== 1 || window.matchMedia('(width >= 48rem)').matches) return
      const inPanel = panel.current?.contains(event.target as Node)
      if (!inPanel && !surface.current?.contains(event.target as Node)) return
      if (hasOwnSwipe(event.target)) return
      const touch = event.touches[0]
      from = { x: touch.clientX, y: touch.clientY, at: latest.current.open ? 0 : -width() }
      last = { x: touch.clientX, time: event.timeStamp }
      speed = 0
      // When the page redraws what is under the finger, the end of the touch
      // reaches only that removed element.
      event.target?.addEventListener('touchend', end as EventListener, { once: true })
      event.target?.addEventListener('touchcancel', end as EventListener, { once: true })
    }
    const move = (event: TouchEvent) => {
      if (!from) return
      const touch = event.touches[0]
      const dx = touch.clientX - from.x
      if (!dragging) {
        const axis = swipeAxis(dx, touch.clientY - from.y)
        if (!axis) return
        if (axis === 'y' || (latest.current.open ? dx > 0 : dx < 0)) {
          from = null
          return
        }
        dragging = true
        x.stop()
        setShown(true)
      }
      if (event.cancelable) event.preventDefault()
      const passed = event.timeStamp - last.time
      if (passed > 0) speed = (touch.clientX - last.x) / passed
      last = { x: touch.clientX, time: event.timeStamp }
      x.set(Math.min(0, Math.max(-width(), from.at + dx)))
    }
    const end = (event: TouchEvent) => {
      if (from && dragging) {
        // A finger that rested before it lifted did not flick.
        const flick = event.timeStamp - last.time > 80 ? 0 : speed
        const to = swipeEnd({ open: width() + x.get(), width: width(), speed: flick })
        // Moved by the effect, not here: a page change in the same moment may
        // close the menu again, and the drawer has to follow what came of it.
        setReleased((count) => count + 1)
        if (to !== latest.current.open) latest.current.onOpenChange(to)
      }
      from = null
      dragging = false
    }
    document.addEventListener('touchstart', start, { passive: true })
    document.addEventListener('touchmove', move, { passive: false })
    document.addEventListener('touchend', end)
    document.addEventListener('touchcancel', end)
    return () => {
      document.removeEventListener('touchstart', start)
      document.removeEventListener('touchmove', move)
      document.removeEventListener('touchend', end)
      document.removeEventListener('touchcancel', end)
    }
  }, [surface, x])

  if (!shown) return null
  return (
    <div className="below-bar phone-area fixed inset-0 z-40 md:hidden" role="dialog" aria-modal={open} aria-label="Menu" data-drawer>
      <motion.div className="absolute inset-0 bg-black/40" style={{ opacity: shade }} onClick={() => onOpenChange(false)} />
      <motion.aside ref={panel} tabIndex={-1} className="phone-drawer absolute inset-y-0 left-0 flex w-[min(320px,86vw)] flex-col bg-bg shadow-dialog outline-none" style={{ x }}>
        {children}
      </motion.aside>
    </div>
  )
}
