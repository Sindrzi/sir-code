import { expect, test } from 'bun:test'

import { enter, MOST_SHOWN, newPlace, perTurn, readerActs, share, SMALL, type Place } from '../src/app/lib/shownFormat'

/** Stands lower on the page the higher its number. */
const elementAt = (at: number) => ({ at, compareDocumentPosition: (other: { at: number }) => (other.at > at ? 4 : 2) }) as unknown as Element

function chat(sizes: (number | undefined)[]) {
  const changed: number[] = []
  const places = sizes.map((parts, at) => Object.assign(newPlace(false, () => changed.push(at)), { allowed: true, parts, element: elementAt(at) }))
  const leave = places.map(enter)
  return { places, changed, leave: () => leave.forEach((each) => each()) }
}
const allowed = (places: Place[]) => places.flatMap((place, at) => (place.allowed ? [at] : []))

test('an ordinary chat keeps all of its format', () => {
  const { places, changed, leave } = chat(Array(600).fill(300))
  share()
  expect(allowed(places)).toHaveLength(600)
  expect(changed).toEqual([])
  leave()
})

test('when there is too much, the newest texts and those in view have their format', () => {
  const { places, leave } = chat(Array(10).fill(MOST_SHOWN / 3))
  share()
  expect(allowed(places)).toEqual([7, 8, 9])
  Object.assign(places[2]!, { inView: true, seen: 1 })
  share()
  // Coming into view is not enough: the reader has to scroll it there.
  expect(allowed(places)).toEqual([7, 8, 9])
  places[2]!.allowed = undefined
  share()
  expect(allowed(places)).toEqual([2, 8, 9])
  // It stays when it is scrolled away: what was seen last goes last.
  places[2]!.inView = false
  Object.assign(places[4]!, { inView: true, seen: 2, allowed: undefined })
  share()
  expect(allowed(places)).toEqual([2, 4, 9])
  leave()
})

test('small texts still have room, and a reply that arrives always has it', () => {
  const { places, leave } = chat([SMALL, MOST_SHOWN, MOST_SHOWN, MOST_SHOWN])
  places[1]!.live = true
  share()
  expect(allowed(places)).toEqual([0, 1])
  leave()
})

test('a text of unknown size is not even formatted when there is no room, unless it is in view', () => {
  const { places, leave } = chat([undefined, undefined, MOST_SHOWN, MOST_SHOWN])
  places[1]!.inView = true
  share()
  expect(allowed(places)).toEqual([1, 3])
  // One that comes now waits for the decision instead of saying that there is no room.
  expect(newPlace(false, () => {}).allowed).toBeUndefined()
  leave()
  share()
  expect(newPlace(false, () => {}).allowed).toBe(true)
})

const heard = new Map<string, (event: unknown) => void>()
const event = (type: string, editable = false) => heard.get(type)!({ type, target: { closest: () => (editable ? {} : null) } })

/**
 * A window 900 high with texts in it. A text without its format has another
 * height than one with it, so every decision moves the others, in and out of view.
 */
function windowWith(texts: { parts: number; plain: number; formatted: number }[], atEnd: boolean) {
  let look: (entries: { target: unknown; isIntersecting: boolean }[]) => void = () => {}
  const root = { scrollTop: 0, scrollHeight: 0, parentElement: null }
  const { places, leave } = chat(texts.map(({ parts }) => parts))
  leave()
  Object.assign(globalThis, {
    window: { addEventListener: (type: string, tell: (event: unknown) => void) => void heard.set(type, tell) },
    IntersectionObserver: class {
      constructor(tell: typeof look) {
        look = tell
      }
      observe() {}
      unobserve() {}
    },
  })
  let changes = 0
  for (const place of places) {
    Object.assign(place.element!, { parentElement: { closest: () => root } })
    Object.assign(place, { inView: undefined, changed: () => void changes++ })
  }
  const end = places.map(enter)
  const seen = new Map<unknown, boolean>()
  /** What a browser does for one picture, and then the decision. */
  const picture = () => {
    const heights = places.map((place, at) => texts[at]![place.allowed ? 'formatted' : 'plain'])
    const height = heights.reduce((sum, each) => sum + each, 0)
    const grew = height !== root.scrollHeight
    root.scrollHeight = height
    const last = Math.max(0, height - 900)
    if (grew) root.scrollTop = atEnd ? last : Math.min(root.scrollTop, last)
    let top = -root.scrollTop
    look(
      places.flatMap(({ element }, at) => {
        const isIntersecting = top < 1_350 && top + heights[at]! > -450
        top += heights[at]!
        if (seen.get(element) === isIntersecting) return []
        seen.set(element, isIntersecting)
        return [{ target: element, isIntersecting }]
      }),
    )
    share()
  }
  return {
    places,
    root,
    /** Shows pictures until nothing changes any more. Says how often a text changed. */
    settle: (most = 200) => {
      changes = 0
      for (let quiet = 0, at = 0; quiet < 5 && at < most; at++) {
        const before = changes
        picture()
        quiet = changes === before ? quiet + 1 : 0
      }
      return changes
    },
    /** Something else moves a text to this place in the window. */
    place: (at: number, top: number) => {
      const above = places.slice(0, at).reduce((sum, place, each) => sum + texts[each]![place.allowed ? 'formatted' : 'plain'], 0)
      root.scrollTop = above - top
    },
    /** The reader does something, by default turns the wheel, and the view goes there in one step. */
    scroll: (by: number, act: () => void = () => event('wheel')) => {
      act()
      root.scrollTop = Math.max(0, Math.min(root.scrollTop + by, root.scrollHeight - 900))
      picture()
    },
    press: () => event('pointerdown'),
    leave: () => {
      end.forEach((each) => each())
      Reflect.deleteProperty(globalThis, 'IntersectionObserver')
      Reflect.deleteProperty(globalThis, 'window')
    },
  }
}

test('a change of height never gives a format or takes it: whatever the sizes, it ends', () => {
  let seed = 7
  const random = (most: number) => (seed = (seed * 48_271) % 2_147_483_647) % most
  const mixes = [Array.from({ length: 5 }, () => ({ parts: 40_022, plain: 1_848, formatted: 131 }))]
  for (let n = 0; n < 300; n++) mixes.push(Array.from({ length: 3 + random(20) }, () => ({ parts: 500 + random(90_000), plain: 50 + random(3_000), formatted: 50 + random(3_000) })))
  for (const texts of mixes)
    for (const atEnd of [true, false]) {
      const page = windowWith(texts, atEnd)
      // Each text is decided once, and once more when it came into view: given and taken each time at most.
      const most = texts.length * 4
      expect(page.settle()).toBeLessThanOrEqual(most)
      // The wheel, the scroll bar, a search result that is opened, and a scroll that nobody announced.
      for (const act of [undefined, undefined, page.press, page.press, readerActs, readerActs, () => {}, () => {}]) {
        page.scroll(random(4_000) - 2_500, act)
        expect(page.settle()).toBeLessThanOrEqual(most)
        const shown = page.places.map(({ allowed }) => allowed)
        expect(page.settle()).toBe(0)
        expect(page.places.map(({ allowed }) => allowed)).toEqual(shown)
      }
      page.leave()
    }
})

test('a text that had no room gets its format when the reader scrolls it out of view and back', () => {
  const page = windowWith(Array.from({ length: 8 }, () => ({ parts: MOST_SHOWN / 4, plain: 1_000, formatted: 400 })), false)
  page.settle()
  // There is only room for what was in view first.
  expect(allowed(page.places)).toEqual([0, 1, 2, 3])
  page.scroll(700)
  page.settle()
  page.scroll(9_000)
  page.settle()
  expect(allowed(page.places)).toEqual([4, 5, 6, 7])
  page.scroll(-9_000)
  page.settle()
  expect(allowed(page.places)).toContain(0)
  page.leave()
})

test('one jump is enough, also right after a change of height, and whatever moved the view', () => {
  for (const act of ['press', 'open', 'none']) {
    const texts = Array.from({ length: 12 }, () => ({ parts: MOST_SHOWN / 6, plain: 1_000, formatted: 400 }))
    const page = windowWith(texts, false)
    page.settle()
    // Something below grows, and the view stays: no scroll tells of that.
    texts[11]!.plain += 50
    page.settle()
    page.scroll(9_000, act === 'press' ? page.press : act === 'open' ? readerActs : () => {})
    page.settle()
    expect(allowed(page.places)).toEqual(expect.arrayContaining([10, 11]))
    page.leave()
  }
})

test('a text that others move in and out of view is asked for once, until the reader acts again', () => {
  const page = windowWith(Array.from({ length: 8 }, () => ({ parts: MOST_SHOWN / 4, plain: 1_000, formatted: 400 })), false)
  const go = (at: number) => {
    page.place(at, 0)
    page.settle()
    return allowed(page.places)
  }
  page.settle()
  expect(go(6)).toContain(6)
  expect(go(0)).toContain(0)
  expect(go(6)).not.toContain(6)
  event('keydown', true)
  page.settle()
  expect(allowed(page.places)).not.toContain(6)
  event('keydown')
  page.settle()
  expect(allowed(page.places)).toContain(6)
  page.leave()
})

test('a turn has one limit for all that is done in it', async () => {
  const turn = perTurn(100)
  expect([turn.add(60), turn.add(40), turn.add(1)]).toEqual([true, true, false])
  expect(turn.left()).toBe(false)
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(turn.left()).toBe(true)
})
