// The composer's keyboard: ↑/↓ recall earlier prompts from an empty box, Esc
// stops the reply, and Esc twice clears the draft or edits the last message.

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'

import { historyStep } from './composerKeys'

const DOUBLE_ESC_MS = 600

/**
 * What was typed since the app opened, newest last: also commands, saved facts
 * and cleared drafts, which are not messages. Kept in memory only, so a deleted
 * chat leaves nothing behind on disk.
 */
const typed: string[] = []

export function rememberTyped(text: string): void {
  const value = text.trim()
  if (!value) return
  const at = typed.indexOf(value)
  if (at >= 0) typed.splice(at, 1)
  typed.push(value)
  if (typed.length > 100) typed.shift()
}

export function useComposerKeys({
  field,
  value,
  onChange,
  history,
  busy,
  onStop,
  onEditLast,
  popupOpen,
}: {
  field: RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (value: string) => void
  /** This chat's own prompts, oldest first. */
  history: string[]
  busy: boolean
  onStop: () => void
  /** Opens the last message for editing, when there is one to edit. */
  onEditLast?: () => void
  /** Escape closes an open popup before it means anything else. */
  popupOpen: boolean
}) {
  const position = useRef<{ index: number; value: string; list: string[] } | null>(null)
  const lastEscape = useRef(0)
  const [escapeHint, setEscapeHint] = useState<string | null>(null)
  useEffect(() => {
    if (!escapeHint) return
    const timer = window.setTimeout(() => setEscapeHint(null), DOUBLE_ESC_MS * 2)
    return () => window.clearTimeout(timer)
  }, [escapeHint])
  useEffect(() => setEscapeHint(null), [value, busy])

  const walk = (step: -1 | 1): boolean => {
    const el = field.current
    const atEnd = !el || (el.selectionStart === el.value.length && el.selectionEnd === el.value.length)
    // Only an untouched recalled prompt keeps walking; an edited one is a draft.
    const current = position.current?.value === value && atEnd ? position.current : null
    if (value && !current) return false
    const list = current?.list ?? [...history.filter((text) => text && !typed.includes(text)), ...typed]
    const next = historyStep(list, current?.index ?? null, step)
    if (!next) return false
    position.current = next.index === null ? null : { index: next.index, value: next.value, list }
    onChange(next.value)
    requestAnimationFrame(() => el?.setSelectionRange(el.value.length, el.value.length))
    return true
  }

  const escape = (): boolean => {
    if (popupOpen) return false
    if (busy) {
      lastEscape.current = 0
      onStop()
      return true
    }
    const again = Date.now() - lastEscape.current < DOUBLE_ESC_MS
    if (!again) {
      if (!value && !onEditLast) return false
      lastEscape.current = Date.now()
      setEscapeHint(value ? 'Esc again to clear · ↑ brings it back' : 'Esc again to edit your last message')
      return true
    }
    lastEscape.current = 0
    setEscapeHint(null)
    if (value) {
      rememberTyped(value)
      position.current = null
      onChange('')
    } else onEditLast?.()
    return true
  }

  /** True when the key was one of these and has been dealt with. */
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
    const handled =
      event.key === 'ArrowUp' ? walk(-1) : event.key === 'ArrowDown' ? walk(1) : event.key === 'Escape' && !event.repeat ? escape() : false
    if (handled) event.preventDefault()
    return handled
  }

  return { onKey, escapeHint }
}
