import { Quote } from 'lucide-react'
import { useEffect, useState } from 'react'

type Target = { text: string; top: number; left: number }

/**
 * A small Quote button next to a selection inside a prompt or a reply, like
 * the one in ChatGPT and Claude. It hands the selected text to the composer as
 * a Markdown blockquote instead of touching the selection itself.
 */
export function QuoteSelection() {
  const [target, setTarget] = useState<Target | null>(null)

  useEffect(() => {
    const hide = () => setTarget(null)
    const update = () => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return hide()
      const text = selection.toString().trim()
      if (!text) return hide()
      const range = selection.getRangeAt(0)
      const start = (range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement) as Element | null
      const end = (range.endContainer.nodeType === Node.ELEMENT_NODE ? range.endContainer : range.endContainer.parentElement) as Element | null
      const from = start?.closest('[data-quote-message]')
      const to = end?.closest('[data-quote-message]')
      // Only one message at a time: a selection across two replies has no
      // single source to quote.
      if (!from || from !== to) return hide()
      const rect = range.getBoundingClientRect()
      if (!rect.width && !rect.height) return hide()
      // Use the viewport rect rather than the selection box of the whole page.
      const below = rect.bottom + 6
      const top = below + 34 <= window.innerHeight ? below : Math.max(8, rect.top - 38)
      const left = Math.min(Math.max(8, rect.right - 82), window.innerWidth - 90)
      setTarget({ text, top, left })
    }
    const later = () => window.setTimeout(update, 0)
    document.addEventListener('selectionchange', update)
    document.addEventListener('pointerup', later)
    document.addEventListener('keyup', later)
    window.addEventListener('resize', hide)
    window.addEventListener('scroll', hide, true)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('pointerup', later)
      document.removeEventListener('keyup', later)
      window.removeEventListener('resize', hide)
      window.removeEventListener('scroll', hide, true)
    }
  }, [])

  if (!target) return null

  return (
    <button
      type="button"
      // Keep the browser selection while the click lands: releasing it first
      // would empty the text before we can quote it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        window.dispatchEvent(new CustomEvent('sircode:quote', { detail: { text: target.text } }))
        window.getSelection()?.removeAllRanges()
        setTarget(null)
      }}
      style={{ top: target.top, left: target.left }}
      aria-label="Quote selection"
      className="fixed z-[70] inline-flex h-8 items-center gap-1.5 rounded-full border border-fg bg-fg px-3.5 text-[12px] font-semibold text-bg shadow-[0_6px_20px_-6px_rgb(27_26_23/0.55)] transition-colors hover:bg-fg/85"
    >
      <Quote className="size-3.5" />
      Quote
    </button>
  )
}
