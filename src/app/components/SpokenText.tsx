import { useEffect, useLayoutEffect, useReducer, useRef, type MouseEvent, type RefObject } from 'react'

import { cx } from '../lib/cx'
import type { LiveText } from '../lib/liveDictation'
import { spokenPieces, type Place } from '../lib/voiceText'

/** The words still being heard. */
export const provisionalText = 'italic text-muted'

/** The place in the draft under a point. */
function draftOffset(x: number, y: number): { node: Element; offset: number } | null {
  const position = document.caretPositionFromPoint?.(x, y)
  // Safari before 18.4 only has the other one.
  const range = position ? null : (document as { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(x, y)
  const node = position?.offsetNode ?? range?.startContainer
  const element = node instanceof Element ? node : node?.parentElement
  return element ? { node: element, offset: node instanceof Element ? 0 : (position?.offset ?? range?.startOffset ?? 0) } : null
}

/**
 * The message box as it looks while someone dictates: the draft with the
 * spoken words in their place. It lies over the real box, which keeps the
 * draft, the focus and the keys, and shows that box's caret and selection.
 */
export function SpokenText({ field, value, text, className }: { field: RefObject<HTMLTextAreaElement | null>; value: string; text: LiveText & { place: Place }; className: string }) {
  const { place, settled, provisional } = text
  const box = useRef<HTMLDivElement>(null)
  const spokenEnd = useRef<HTMLSpanElement>(null)
  const caretMark = useRef<HTMLSpanElement>(null)
  const dragFrom = useRef<number | null>(null)
  const finger = useRef(false)
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const placeNow = useRef(place)
  placeNow.current = place

  useEffect(() => {
    const el = field.current
    if (!el) return
    // The caret stands behind the spoken words. There Backspace would take a letter from in front of them.
    const keepDraft = (event: Event) => {
      const back = event instanceof KeyboardEvent ? event.key === 'Backspace' : event instanceof InputEvent && /^delete.*Backward$/.test(event.inputType)
      if (!back || (event as InputEvent | KeyboardEvent).isComposing || el.selectionStart !== el.selectionEnd || el.selectionEnd !== placeNow.current.end) return
      event.preventDefault()
      event.stopPropagation()
    }
    const events = ['select', 'input', 'focus', 'blur', 'keyup'] as const
    for (const name of events) el.addEventListener(name, redraw)
    document.addEventListener('selectionchange', redraw)
    el.addEventListener('keydown', keepDraft)
    el.addEventListener('beforeinput', keepDraft)
    redraw()
    return () => {
      for (const name of events) el.removeEventListener(name, redraw)
      document.removeEventListener('selectionchange', redraw)
      el.removeEventListener('keydown', keepDraft)
      el.removeEventListener('beforeinput', keepDraft)
    }
  }, [field])

  // Keeps the newest words in view, and the caret when the draft was edited. Only this box scrolls.
  const reveal = (mark: HTMLElement | null) => {
    const outer = box.current
    if (!outer || !mark) return
    const { top, bottom } = outer.getBoundingClientRect()
    const line = mark.getBoundingClientRect()
    if (line.bottom > bottom) outer.scrollTop += line.bottom - bottom + 4
    else if (line.top < top) outer.scrollTop -= top - line.top + 4
  }
  useLayoutEffect(() => reveal(spokenEnd.current), [settled, provisional])
  useLayoutEffect(() => reveal(caretMark.current), [value])

  const offsetAt = (event: MouseEvent) => {
    const found = draftOffset(event.clientX, event.clientY)
    if (!found || !box.current?.contains(found.node)) return value.length
    const piece = found.node.closest<HTMLElement>('[data-from]')
    if (piece) return Math.min(value.length, Number(piece.dataset.from) + found.offset)
    return found.node === box.current ? value.length : place.end
  }

  const el = field.current
  const focused = el !== null && document.activeElement === el
  const [from, to] = el ? [el.selectionStart, el.selectionEnd] : [0, 0]
  const caret = focused && from === to ? (from > place.start && from < place.end ? place.end : from) : null
  const mark = <span ref={caretMark} className="spoken-caret" />
  /** A piece of the draft with the selection and the caret in it. */
  const draft = (start: number, end: number) => {
    const cuts = [...new Set([start, ...(focused ? [from, to] : []).filter((at) => at > start && at < end), end])]
    return cuts.slice(1).map((cut, i) => (
      <span key={cuts[i]}>
        {caret === cuts[i] && caret !== place.end && mark}
        <span data-from={cuts[i]} className={cx(focused && from <= cuts[i]! && to >= cut && 'bg-accent/25')}>
          {value.slice(cuts[i], cut)}
        </span>
      </span>
    ))
  }
  const { lead, tail } = spokenPieces(value, place, settled || provisional)

  return (
    <div
      ref={box}
      aria-hidden
      onPointerDown={(event) => {
        finger.current = event.pointerType === 'touch'
        if (event.button !== 0 || !el || finger.current) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        const at = offsetAt(event)
        el.focus()
        dragFrom.current = event.shiftKey ? el.selectionStart : at
        el.setSelectionRange(Math.min(dragFrom.current, at), Math.max(dragFrom.current, at))
      }}
      onPointerMove={(event) => {
        if (dragFrom.current === null || !el) return
        const at = offsetAt(event)
        el.setSelectionRange(Math.min(dragFrom.current, at), Math.max(dragFrom.current, at))
      }}
      onPointerUp={() => (dragFrom.current = null)}
      onPointerCancel={() => (dragFrom.current = null)}
      // A finger scrolls with a drag, so only a tap moves the caret.
      onClick={(event) => {
        if (!el || !finger.current) return
        const at = offsetAt(event)
        el.focus()
        el.setSelectionRange(at, at)
      }}
      className={cx(className, 'relative max-h-[220px] cursor-text select-none overflow-y-auto whitespace-pre-wrap break-words')}
    >
      {draft(0, place.start)}
      {caret === place.start && caret < place.end && mark}
      {lead}
      {settled}
      {settled && provisional && ' '}
      {provisional && <span className={provisionalText}>{provisional}</span>}
      <span ref={spokenEnd} />
      {caret === place.end && mark}
      {tail}
      {draft(place.end, value.length)}
      {caret !== null && caret === value.length && caret > place.end && mark}
      {/* A line that is still empty has a height too. */}
      {value.endsWith('\n') && '\u200b'}
    </div>
  )
}
