// Every formatted text on the screen has a place here. Together they may have
// only so many elements, and only so many are drawn at a time: many small
// messages that ask for very much each would hold the window as one large does.

import { flushSync } from 'react-dom'

/** The most parts, elements and pieces of text, of all texts that are shown formatted. */
export const MOST_SHOWN = 200_000
/** A text with fewer parts than this still has room when large ones took all of it. */
export const SMALL = 1_000
const ROOM_FOR_SMALL = 50_000
/** How many parts are drawn before the window can answer again. A slice that has more by itself is drawn alone. */
const AT_ONCE = 6_000

export type Place = {
  element: Element | null
  /** On the screen or close to it. Undefined: the browser has not looked yet. */
  inView: boolean | undefined
  /** When it was last in view: a count, 0 for never. */
  seen: number
  /** A reply that is arriving always has its format. */
  live: boolean
  /** Unknown until the text was formatted once. */
  parts: number | undefined
  /** False: shown plain, for the others need the room, until it comes into view again. Undefined: not decided yet. */
  allowed: boolean | undefined
  /** After which act of the reader it was asked for last, once it had been refused. */
  asked: number
  /** It came into view and was not asked for, so the next act does. */
  missed: boolean
  /** It has room of its own, which nothing takes from it while it is in view. */
  held: boolean
  /** Draws it again after `allowed` changed. */
  changed: () => void
}

const places = new Set<Place>()
let full = false
let count = 0
let undecided = false
/** Counts what the reader does. */
let act = 0

export const newPlace = (certain: boolean, changed: () => void): Place => ({ element: null, inView: undefined, seen: 0, live: false, parts: undefined, allowed: certain || !full ? true : undefined, asked: -1, missed: false, held: certain, changed })

/** Below 0 when `a` comes first: what is in view, then what was last, then the newest, which stands lowest. */
export function compare(a: Place | undefined, b: Place | undefined): number {
  if (!a || !b) return 0
  if (a.live !== b.live) return a.live ? -1 : 1
  if (!a.inView !== !b.inView) return a.inView ? -1 : 1
  if (a.seen !== b.seen) return b.seen - a.seen
  if (!a.element || !b.element) return 0
  return a.element.compareDocumentPosition(b.element) & 4 ? 1 : -1
}

/**
 * Gives the room to those that come first. A text in view keeps its format, and
 * one that was refused is not asked for again here, but when it comes into
 * view, once for each act of the reader. So a text that changes its height, and
 * moves others in or out of view, cannot start an endless exchange of formats.
 */
export function share() {
  undecided = false
  let all = 0
  let used = 0
  let refused = false
  const keeps = (place: Place) => place.live || (place.held && place.inView !== false)
  for (const place of places) {
    const parts = place.parts ?? 0
    all += parts
    if (keeps(place)) used += parts
    if (place.allowed === false) refused = true
  }
  full = all > MOST_SHOWN
  for (const place of full ? [...places].sort(compare) : places) {
    const { parts } = place
    let allowed = true
    if (!keeps(place)) {
      if (place.allowed === false) continue
      if (parts === undefined) allowed = !full || Boolean(place.inView) || !refused
      else allowed = used + parts <= MOST_SHOWN + (parts <= SMALL ? ROOM_FOR_SMALL : 0)
      if (allowed) used += parts ?? 0
      else refused = true
    }
    place.held = allowed && parts !== undefined
    if (place.allowed === allowed) continue
    place.allowed = allowed
    place.changed()
  }
}
/** Decides again, soon: something came, went or moved. */
export function decide() {
  undecided = true
  nextTurn()
}

/** Asks again for a text that came into view, but not a second time before the reader does something. */
function ask(place: Place) {
  place.missed = place.allowed === false && place.asked === act
  if (place.allowed !== false || place.missed) return
  place.asked = act
  place.allowed = undefined
}

/** The reader did something that moves the view, or is about to: each text that comes into view is asked for once more. */
export function readerActs() {
  act++
  if (!full) return
  for (const place of places) if (place.missed && place.inView) ask(place)
  decide()
}

/** Of the scroll bar only the press and the release are told. */
const ACTS = ['wheel', 'touchmove', 'pointerdown', 'pointerup', 'keydown']
let listening = false
function listen() {
  if (listening) return
  listening = true
  // Typing moves nothing.
  const heard = ({ type, target }: Event) => type === 'keydown' && (target as Element).closest?.('input, textarea, [contenteditable]') ? undefined : readerActs()
  for (const each of ACTS) window.addEventListener(each, heard, { passive: true, capture: true })
}

const watchers = new WeakMap<Element, IntersectionObserver>()
const placeOf = new WeakMap<Element, Place>()
function watcherFor(element: Element): IntersectionObserver {
  let root: Element | null = null
  for (let up = element.parentElement?.closest('.overflow-y-auto'); up; up = up.parentElement?.closest('.overflow-y-auto')) root = up
  const key = root ?? document.documentElement
  let watcher = watchers.get(key)
  if (!watcher) {
    listen()
    watcher = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const place = placeOf.get(target)
          if (!place || place.inView === isIntersecting) continue
          const first = place.inView === undefined
          place.inView = isIntersecting
          if (first && !isIntersecting) continue
          place.seen = ++count
          if (isIntersecting) ask(place)
        }
        if (full) decide()
      },
      { root, rootMargin: '50% 0px' },
    )
    watchers.set(key, watcher)
  }
  return watcher
}

/** Counts a text in, from when it is on the page until the returned function is called. */
export function enter(place: Place): () => void {
  places.add(place)
  const { element } = place
  let watcher: IntersectionObserver | undefined
  if (element && typeof IntersectionObserver !== 'undefined') {
    placeOf.set(element, place)
    watcher = watcherFor(element)
    watcher.observe(element)
  } else place.inView = false
  decide()
  return () => {
    places.delete(place)
    if (element) watcher?.unobserve(element)
    decide()
  }
}

/** Something that is only so large until the window has had its turn. */
export function perTurn(most: number): { add: (size: number) => boolean; left: () => boolean } {
  let sum = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    /** Whether it still fits, together with what came before it in this turn. */
    add: (size) => {
      timer ??= setTimeout(() => {
        timer = undefined
        sum = 0
      })
      sum += size
      return sum <= most
    },
    left: () => sum < most,
  }
}

/** Parts that are drawn along with the rest of the page. */
export const drawnNow = perTurn(AT_ONCE)

const queue = new Map<Place, { parts: number; draw: () => void }>()
let turn = false
function takeTurn() {
  // First, so that nothing is drawn that has no room.
  if (undecided) flushSync(share)
  flushSync(() => {
    for (let sum = 0; queue.size && sum < AT_ONCE; ) {
      let best: Place | undefined
      for (const place of queue.keys()) if (!best || compare(place, best) < 0) best = place
      const { parts, draw } = queue.get(best!)!
      if (sum && sum + parts > AT_ONCE) break
      sum += parts
      queue.delete(best!)
      draw()
    }
  })
  turn = false
  if (queue.size || undecided) nextTurn()
}
/** After the next picture, so that what was drawn is laid out by itself; a hidden window makes no pictures. */
function nextTurn() {
  if (turn) return
  turn = true
  let done = false
  const go = () => {
    if (!done) takeTurn()
    done = true
  }
  if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(() => setTimeout(go))
  setTimeout(go, 200)
}
/** Draws a slice when it is its turn. The returned function takes it back. */
export function inTurn(place: Place, parts: number, draw: () => void): () => void {
  const mine = { parts, draw }
  queue.set(place, mine)
  nextTurn()
  return () => {
    if (queue.get(place) === mine) queue.delete(place)
  }
}
