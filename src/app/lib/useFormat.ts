// The tree a message is drawn from. A short text has it at once; a long one
// keeps what it showed last until the worker has read the new text.

import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'

import { ask, known, quick, type Outcome } from './formatPool'
import type { How, Tree } from './formatText'
import { decide, enter, newPlace, SMALL, type Place } from './shownFormat'

/** What replies that were arriving showed last, for the same reply once it is saved and drawn anew. Null for one that was too slow. */
const arriving: { text: string; tree: Tree | null }[] = []
/** Trees that stood on the screen as a whole, and are not drawn slice by slice again. */
export const stood = new WeakSet<Tree>()

const watching = new Set<() => void>()
let told = 0
/** Tells, once before the next picture, that a text got its format or a further part of it, and may have grown. */
export function onFormatted(tell: () => void): () => void {
  watching.add(tell)
  return () => void watching.delete(tell)
}
export function formatted() {
  if (told) return
  told = requestAnimationFrame(() => {
    told = 0
    for (const tell of watching) tell()
  })
}

/** How long a reply that is still arriving may take: less than a saved one, for the next words are on their way. */
const ARRIVING_LIMIT = [2_000]

/** The tree of a text, null when it is to be shown as it is, and undefined while neither is known. The notice stays while one that was plain waits for its format. */
export function useFormat(text: string, how: How, streaming: boolean): { outcome: Outcome | undefined; notice: boolean; place: Place } {
  const { outcome, place } = useOutcome(text, how, streaming)
  const plain = useRef(false)
  const notice = outcome === null || plain.current
  if (outcome !== undefined) plain.current = outcome === null
  return { outcome, notice, place }
}

function useOutcome(text: string, { breaks, colours }: How, streaming: boolean): { outcome: Outcome | undefined; place: Place } {
  const [, draw] = useReducer((count: number) => count + 1, 0)
  const [place] = useState(() => newPlace(streaming || arriving.some((each) => text.startsWith(each.text) && each.text.length > text.length / 2), draw))
  useLayoutEffect(() => enter(place), [place])
  const now = useMemo(() => quick(text, { breaks, colours }), [text, breaks, colours])
  const last = useRef<{ text: string; colours: boolean; tree: Tree } | null>(null)
  /** What the worker reads for this message, if it reads. Words that arrive meanwhile wait for the next turn. */
  const reading = useRef<{ text: string; cancel: () => void } | null>(null)
  /** A reply that was too slow once stays text until it is complete, and does not change back and forth. */
  const gaveUp = useRef(false)
  /** No worker can be loaded now: shown plain, and formatted when one comes after all. */
  const without = useRef(false)

  const same = last.current?.text === text && last.current.colours === colours ? last.current.tree : undefined
  const found = now !== undefined ? now : (same ?? (place.allowed ? known(text, { breaks, colours }) : undefined))
  if (!streaming) gaveUp.current = false
  if (found) last.current = { text, colours, tree: found }
  // What is not drawn is not held either.
  if (place.allowed === false) last.current = null
  /** Unknown again when the text is replaced. */
  const measured = useRef(text)
  useEffect(() => {
    const parts = found ? found.parts : found === null ? 1 : streaming || measured.current === text ? place.parts : undefined
    measured.current = text
    if (place.live === streaming && place.parts === parts) return
    place.live = streaming
    place.parts = parts
    decide()
  })

  useEffect(() => {
    if (!place.allowed) {
      reading.current?.cancel()
      reading.current = null
      return
    }
    if (found !== undefined || reading.current || gaveUp.current) return
    const cancel = ask(
      text,
      { breaks, colours },
      (outcome, final) => {
        without.current = !final
        if (!final) return draw()
        reading.current = null
        if (outcome) last.current = { text, colours, tree: outcome }
        if (streaming) {
          if (outcome) stood.add(outcome)
          else gaveUp.current = true
          arriving.unshift({ text, tree: outcome })
          arriving.length = Math.min(arriving.length, 3)
        }
        draw()
      },
      // What is only shown until the next words come is not kept.
      streaming ? { limits: ARRIVING_LIMIT, keep: false, place } : { place },
    )
    reading.current = { text, cancel }
  })
  // A text that is replaced, not continued, does not wait for the old one.
  useEffect(() => {
    const running = reading.current
    if (!running || (streaming && text.startsWith(running.text))) return
    if (running.text !== text) {
      running.cancel()
      reading.current = null
      draw()
    }
  }, [text, streaming])
  useEffect(
    () => () => {
      reading.current?.cancel()
      reading.current = null
    },
    [],
  )

  if (place.allowed === false) return { outcome: null, place }
  if (found !== undefined) return { outcome: place.allowed || !found || found.parts <= SMALL ? found : undefined, place }
  if (gaveUp.current || without.current) return { outcome: null, place }
  const before = last.current && text.startsWith(last.current.text) ? last.current : arriving.find((each) => text.startsWith(each.text) && (!each.tree || each.text.length > text.length / 2))
  return { outcome: before?.tree, place }
}
