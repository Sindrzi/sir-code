// The arithmetic of swiping the menu in and out; Drawer.tsx applies it.

/** What a finger started: a swipe, a scroll, or nothing clear yet. */
export function swipeAxis(dx: number, dy: number): 'x' | 'y' | null {
  if (Math.hypot(dx, dy) < 10) return null
  return Math.abs(dx) > Math.abs(dy) * 1.5 ? 'x' : 'y'
}

/** Whether the menu ends up open. A flick decides by itself, a slow move by how far it got. */
export function swipeEnd({ open, width, speed }: { open: number; width: number; speed: number }): boolean {
  if (Math.abs(speed) > 0.4) return speed > 0
  return open > width / 2
}
