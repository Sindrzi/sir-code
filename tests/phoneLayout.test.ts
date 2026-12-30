import { expect, test } from 'bun:test'

import { swipeAxis, swipeEnd } from '../src/app/lib/swipe'
import { visibleArea } from '../src/app/lib/visibleArea'

test('a swipe is told from a scroll by its first move', () => {
  expect(swipeAxis(3, 2)).toBeNull()
  expect(swipeAxis(14, 3)).toBe('x')
  expect(swipeAxis(-14, 3)).toBe('x')
  expect(swipeAxis(4, 20)).toBe('y')
  // A slanted move is a scroll: the chat must not slide away under the thumb.
  expect(swipeAxis(14, 12)).toBe('y')
})

test('the menu settles where the finger was going', () => {
  // open = how much of the menu shows, speed in px per ms, right is positive.
  expect(swipeEnd({ open: 200, width: 300, speed: 0 })).toBe(true)
  expect(swipeEnd({ open: 100, width: 300, speed: 0 })).toBe(false)
  expect(swipeEnd({ open: 40, width: 300, speed: 0.8 })).toBe(true)
  expect(swipeEnd({ open: 260, width: 300, speed: -0.8 })).toBe(false)
})

test('an open keyboard leaves the app the part above it', () => {
  expect(visibleArea({ width: 390, height: 844, offsetTop: 0, scale: 1 }, 844)).toEqual({ top: 0, height: 844, keyboard: false })
  expect(visibleArea({ width: 390, height: 508, offsetTop: 0, scale: 1 }, 844)).toEqual({ top: 0, height: 508, keyboard: true })
  // iOS moves the page up as well.
  expect(visibleArea({ width: 390, height: 508.4, offsetTop: 120, scale: 1 }, 844)).toEqual({ top: 120, height: 508, keyboard: true })
  // The browser's own bars are not a keyboard.
  expect(visibleArea({ width: 390, height: 760, offsetTop: 0, scale: 1 }, 844)?.keyboard).toBe(false)
  // Zoomed in by pinching: the layout stays.
  expect(visibleArea({ width: 195, height: 422, offsetTop: 90, scale: 2 }, 844)).toBeNull()
})
