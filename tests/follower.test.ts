import { expect, test } from 'bun:test'

import { Follower } from '../src/app/lib/follower'
import { standing } from '../src/app/lib/standing'

/** A scroller 500 high; `scrollTop` stops at its end as in a browser. */
function chat(height: number) {
  let top = 0
  const scroller = {
    clientHeight: 500,
    scrollHeight: height,
    get scrollTop() {
      return top
    },
    set scrollTop(to: number) {
      top = Math.max(0, Math.min(to, this.scrollHeight - 500))
    },
  }
  const follower = new Follower()
  follower.scroller = scroller
  follower.follow()
  return { scroller, follower }
}
const button = (found = true) => {
  const it = { isConnected: true, open: false, closest: () => (found ? it : null), matches: () => it.open }
  return it as unknown as Element & { isConnected: boolean; open: boolean }
}

test('new text and a text that gets its format keep the end in sight', () => {
  const { scroller, follower } = chat(2_000)
  expect(scroller.scrollTop).toBe(1_500)
  scroller.scrollHeight = 5_000
  // The browser may tell of a scroll of its own before the text is followed.
  expect(follower.scrolled()).toBe(true)
  expect(follower.follow()).toBe(true)
  expect(scroller.scrollTop).toBe(4_500)
})

test('when the page itself moves the view for a text above, the end is still followed, unless the reader scrolls too', () => {
  const { requestAnimationFrame } = globalThis
  Object.assign(globalThis, { requestAnimationFrame: () => 0 })
  for (const reader of [0, 60]) {
    const { scroller, follower } = chat(5_000)
    Object.assign(scroller, { style: {}, getBoundingClientRect: () => ({ top: 0, bottom: 500 }) })
    let end = 4_400
    const message = { closest: () => scroller, getBoundingClientRect: () => ({ bottom: end - scroller.scrollTop }) }
    const settle = standing({ closest: () => message } as unknown as Element)
    // A text above gets 1,000 lower, while 300 of new text arrive.
    end -= 1_000
    scroller.scrollHeight -= 700
    // The browser does this by itself.
    scroller.scrollTop = 4_500
    expect(scroller.scrollTop).toBe(3_800)
    settle!()
    expect(scroller.scrollTop).toBe(3_500)
    scroller.scrollTop -= reader
    follower.scrolled()
    expect(follower.stick).toBe(!reader)
  }
  Object.assign(globalThis, { requestAnimationFrame })
})

test('what the reader unfolds stays where it is, also while text arrives', () => {
  const { scroller, follower } = chat(2_000)
  expect(follower.clicked(button())).toBe(true)
  scroller.scrollHeight = 3_000
  expect(follower.follow()).toBe(false)
  scroller.scrollHeight = 3_200
  expect(follower.follow()).toBe(false)
  expect(scroller.scrollTop).toBe(1_500)
  // Back at the end, it is followed again.
  scroller.scrollTop = 9_999
  expect(follower.scrolled()).toBe(true)
  scroller.scrollHeight = 4_000
  follower.follow()
  expect(scroller.scrollTop).toBe(3_500)
})

test('after unfolding and folding again, text that arrives is followed as before', () => {
  const { scroller, follower } = chat(2_000)
  const card = button()
  follower.clicked(card)
  card.open = true
  scroller.scrollHeight = 3_000
  follower.follow()
  follower.clicked(card)
  card.open = false
  // It closes over a few pictures.
  scroller.scrollHeight = 2_600
  expect(follower.follow()).toBe(false)
  expect(scroller.scrollTop).toBe(1_500)
  scroller.scrollHeight = 2_020
  expect(follower.follow()).toBe(true)
  scroller.scrollHeight = 2_400
  expect(follower.follow()).toBe(true)
  expect(scroller.scrollTop).toBe(1_900)
})

test('a small part that is unfolded stays where it is although the end is near', () => {
  const { scroller, follower } = chat(2_000)
  const card = button()
  follower.clicked(card)
  card.open = true
  scroller.scrollHeight = 2_050
  follower.follow()
  expect(scroller.scrollTop).toBe(1_500)
})

test('a click that unfolds nothing changes nothing', () => {
  const { scroller, follower } = chat(2_000)
  expect(follower.clicked(button(false))).toBe(false)
  scroller.scrollHeight = 3_000
  follower.follow()
  expect(scroller.scrollTop).toBe(2_500)
})

test('a message that is sent is followed, but not for a reader who had scrolled up', () => {
  const { scroller, follower } = chat(2_000)
  follower.clicked(button())
  scroller.scrollHeight = 3_000
  follower.release()
  follower.follow()
  expect(scroller.scrollTop).toBe(2_500)
  scroller.scrollTop = 100
  expect(follower.scrolled()).toBe(false)
  follower.clicked(button())
  follower.release()
  scroller.scrollHeight = 4_000
  expect(follower.follow()).toBe(false)
  expect(scroller.scrollTop).toBe(100)
  follower.restart()
  expect(follower.follow()).toBe(true)
})

test('when the unfolded part is gone, the end is followed only if it is in sight', () => {
  const { scroller, follower } = chat(2_000)
  const part = button()
  follower.clicked(part)
  scroller.scrollHeight = 3_000
  part.isConnected = false
  expect(follower.follow()).toBe(false)
  expect(scroller.scrollTop).toBe(1_500)
  scroller.scrollHeight = 2_050
  scroller.scrollTop = 1_550
  follower.scrolled()
  scroller.scrollHeight = 2_500
  follower.follow()
  expect(scroller.scrollTop).toBe(2_000)
})
