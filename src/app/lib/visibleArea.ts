// The part of the screen the person can see. An on-screen keyboard covers the
// page without resizing it (always on iOS), so the phone layout takes its
// height from here; see phone.css.

type Viewport = { width: number; height: number; offsetTop: number; scale: number }

/** Null while the page is zoomed: the layout must not follow a pinch. */
export function visibleArea(viewport: Viewport, windowHeight: number): { top: number; height: number; keyboard: boolean } | null {
  if (Math.abs(viewport.scale - 1) > 0.01) return null
  const height = Math.round(viewport.height)
  return { top: Math.round(viewport.offsetTop), height, keyboard: windowHeight - height > 120 }
}

/** Keeps the page's measures in step with the keyboard. */
export function followVisibleArea() {
  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement
  let tallest = window.innerHeight
  let width = window.innerWidth
  const update = () => {
    // Where the keyboard resizes the page too, compare with the page before it.
    tallest = width === window.innerWidth ? Math.max(tallest, window.innerHeight) : window.innerHeight
    width = window.innerWidth
    const area = visibleArea(viewport, tallest)
    if (!area) return
    root.style.setProperty('--area-top', `${area.top}px`)
    root.style.setProperty('--area-height', `${area.height}px`)
    root.toggleAttribute('data-keyboard', area.keyboard)
  }
  update()
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
}
