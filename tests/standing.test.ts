import { afterEach, beforeEach, expect, test } from 'bun:test'

import { standing, takeMoved } from '../src/app/lib/standing'

/** Messages below each other in a view that begins at 0 and is 800 high. */
function chat(heights: number[], scrollTop: number) {
  const scroller = { style: {}, scrollTop, getBoundingClientRect: () => ({ top: 0, bottom: 800 }) }
  const messages: { getBoundingClientRect: () => { top: number }; text: Element }[] = heights.map((_, at) => {
    const rect = () => {
      const top = heights.slice(0, at).reduce((sum, height) => sum + height, 0) - scroller.scrollTop
      return { top, bottom: top + heights[at]!, height: heights[at]! }
    }
    const message = {
      getBoundingClientRect: rect,
      closest: () => scroller,
      get nextElementSibling() {
        return messages[at + 1] ?? null
      },
    }
    const text = { getBoundingClientRect: rect, closest: () => message, firstElementChild: {} }
    return Object.assign(message, { text: text as never as Element })
  })
  const topOf = (at: number) => messages[at]!.getBoundingClientRect().top
  /** Changes the height of a message; says how far another one moved. */
  const change = (at: number, height: number, other: number, replaced = true) => {
    const before = topOf(other)
    const settle = standing(messages[at]!.text)
    heights[at] = height
    if (replaced) Object.assign(messages[at]!.text, { firstElementChild: {} })
    settle?.()
    return topOf(other) - before
  }
  return { change, scroller, texts: messages.map(({ text }) => text) }
}

const { requestAnimationFrame } = globalThis
beforeEach(() => void Object.assign(globalThis, { requestAnimationFrame: (go: () => void) => go() }))
afterEach(() => void Object.assign(globalThis, { requestAnimationFrame }))

test('what stands below a text stays when that text gets its format', () => {
  // Partly above the view, all above it, and all in view.
  expect(chat([1_000, 600, 300, 300], 1_200).change(1, 90, 2)).toBe(0)
  expect(chat([1_000, 600, 300, 300], 1_700).change(1, 90, 2)).toBe(0)
  expect(chat([1_000, 600, 300, 300], 950).change(1, 90, 2)).toBe(0)
  // One that grows, and the last one.
  expect(chat([1_000, 90, 300, 300], 1_050).change(1, 600, 2)).toBe(0)
  const last = chat([1_000, 600], 800)
  last.change(1, 90, 0)
  expect(last.scroller.scrollTop).toBe(290)
})

test('a text that begins in view and ends below it keeps its beginning', () => {
  expect(chat([1_000, 2_000, 300], 700).change(1, 90, 1)).toBe(0)
  expect(chat([1_000, 300, 300, 300], 0).change(2, 900, 0)).toBe(0)
})

test('says how far the view was moved, once, also when two parts of a text change together', () => {
  const heights = [1_000, 600, 300, 300]
  const { scroller, texts } = chat(heights, 1_200)
  const [inner, outer] = [standing(texts[1]!), standing(texts[1]!)]
  heights[1] = 90
  inner!()
  outer!()
  expect(scroller.scrollTop).toBe(690)
  expect([takeMoved(scroller), takeMoved(scroller)]).toEqual([-510, 0])
})

test('in a text that fills the view, the reader stays at the same part', () => {
  const { change, scroller } = chat([1_000, 4_000, 300], 2_200)
  change(1, 2_000, 0)
  // Half of it was above the end of the view, and still is.
  expect(1_000 + 2_000 / 2 - scroller.scrollTop).toBe(800)
  // More of it further down moves nothing.
  expect(change(1, 9_000, 1, false)).toBe(0)
})
