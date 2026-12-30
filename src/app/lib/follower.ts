// Keeps the end of a chat in sight while text arrives. Only new text and a text
// that gets its format move the view; what the reader unfolds stays where it is.

import { takeMoved } from './standing'

type Scroller = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>

const NEAR = 80

/** Buttons that unfold something in place, not those that open a menu. */
const TOGGLE = '[aria-expanded]:not([aria-haspopup]), [aria-pressed], summary'
/** Those of them that are unfolded now. */
const UNFOLDED = '[aria-expanded="true"], [aria-pressed="true"], details[open] > summary'

export class Follower {
  scroller: Scroller | null = null
  /** The view stays at the end. */
  stick = true
  /** Where the page itself put the text last. Only a reader goes above that. */
  #placed = 0
  /** What the reader unfolded while the view was at the end. Until they go back there, or fold it and are there again, nothing moves it. */
  #held: Pick<Element, 'isConnected' | 'matches'> | null = null

  near(): boolean {
    const el = this.scroller
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < NEAR
  }

  /** Goes to the end when the view follows it. Says whether the end is in sight. */
  follow(): boolean {
    // A reply that is saved is drawn anew, folded.
    if (this.#held && !this.#held.isConnected) {
      this.#held = null
      this.stick = this.near()
    } else if (this.#held && !this.#held.matches(UNFOLDED) && this.near()) this.#held = null
    if (this.scroller && this.stick && !this.#held) {
      this.scroller.scrollTop = this.scroller.scrollHeight
      takeMoved(this.scroller)
      this.#placed = this.scroller.scrollTop
    }
    return this.near()
  }

  /** The view was scrolled, by the reader or by the browser. Says whether the end is in sight. */
  scrolled(): boolean {
    const near = this.near()
    if (this.scroller) this.#placed += takeMoved(this.scroller)
    // A text that grew moved the end away, not the reader.
    if (!near && this.stick && !this.#held && this.scroller!.scrollTop > this.#placed - 1) return true
    this.#placed = this.scroller?.scrollTop ?? 0
    this.stick = near
    this.#held = null
    return near
  }

  /** A click in the chat, before it does anything. Says whether it unfolds or folds something. */
  clicked(target: Element): boolean {
    const toggle = target.closest(TOGGLE)
    if (!toggle) return false
    if (this.stick) this.#held = toggle
    return true
  }

  /** From now on the end is followed again: a message was sent, or another chat opened. */
  restart() {
    this.stick = true
    this.#held = null
  }

  /** As before the last thing was unfolded; a reader who had scrolled up stays there. */
  release() {
    this.#held = null
  }
}
