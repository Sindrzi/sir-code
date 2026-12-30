// Keeps what the reader sees in place when a message above it or in view gets
// another height, as when a plain text gets its format: what stands below it
// stays. The browser does this for many messages, but it cannot hold on to one
// that is replaced.

/** Where a message ends: where the next one begins, for a margin can reach out of it. */
const endOf = (message: Element) => message.nextElementSibling?.getBoundingClientRect().top ?? message.getBoundingClientRect().bottom

/** Where each view was when it was looked at last, and how far it moved in changes since it was asked. */
const views = new WeakMap<object, { at: number; moved: number }>()
/** How far a view was moved by changes of texts since this was asked last. The reader did not scroll that. */
export function takeMoved(scroller: object): number {
  const view = views.get(scroller)
  const moved = view?.moved ?? 0
  if (view) view.moved = 0
  return moved
}

/** Says how far the view has to go after the change, so that what stands below the message is where it was. */
function distance(message: Element, text: Element, view: DOMRect): () => number {
  const end = endOf(message)
  if (end <= view.bottom) return () => endOf(message) - end
  const { top, bottom, height } = text.getBoundingClientRect()
  // It begins in view and ends below it: its beginning stays by itself.
  if (top >= view.top || bottom <= view.bottom) return () => 0
  // It fills the view: the part of it at the end of the view stays there. Slices that are added further down move nothing.
  const first = text.firstElementChild
  const share = (view.bottom - top) / height
  return () => {
    if (text.firstElementChild === first) return 0
    const now = text.getBoundingClientRect()
    return now.top + now.height * share - view.bottom
  }
}

/** Notes where things stand before the text of a message changes. Call what it returns after the change. */
export function standing(text: Element): (() => void) | null {
  const message = text.closest('[id^="message-"]')
  const scroller = message?.closest<HTMLElement>('.overflow-y-auto')
  if (!message || !scroller) return null
  const view = views.get(scroller) ?? { at: 0, moved: 0 }
  views.set(scroller, view)
  view.at = scroller.scrollTop
  const left = distance(message, text, scroller.getBoundingClientRect())
  return () => {
    const by = left()
    if (Math.abs(by) >= 1) {
      // The browser would move it too, for some of the messages. Not for this picture.
      scroller.style.overflowAnchor = 'none'
      scroller.scrollTop += by
      requestAnimationFrame(() => setTimeout(() => (scroller.style.overflowAnchor = '')))
    }
    // The browser may have moved it already, when the page got shorter.
    view.moved += scroller.scrollTop - view.at
    view.at = scroller.scrollTop
  }
}
