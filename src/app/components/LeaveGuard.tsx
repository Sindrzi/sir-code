// Asks before the person leaves a page with unsaved text. The app's router has
// no blocker of its own, so the moves are held here, before it hears of them.

import { useContext, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { UNSAFE_NavigationContext as NavigationContext } from 'react-router'

import { ConfirmDialog } from './ui'

let pageOnPop: ((event: PopStateEvent) => void) | null = null
// Listening since the app was loaded, so before the router: the first listener is asked first.
if (typeof window !== 'undefined') window.addEventListener('popstate', (event) => pageOnPop?.(event), true)

let letGo = () => {}
/** For when there is nothing left to save the text to. */
export const leaveFreely = (): void => letGo()

/** Mounted while there is something to lose. */
export function LeaveGuard({ onDiscard }: { onDiscard: () => void }) {
  const { navigator } = useContext(NavigationContext)
  const [held, setHeld] = useState<{ go: () => void } | null>(null)
  useEffect(() => {
    const { push, replace } = navigator
    navigator.push = (...move) => setHeld({ go: () => push(...move) })
    navigator.replace = (...move) => setHeld({ go: () => replace(...move) })
    // Back and forward have already moved when they are heard of: step back
    // onto this page, and take the step again after a yes.
    const here = Number(window.history.state?.idx) || 0
    let returning = false
    pageOnPop = (event) => {
      const steps = (Number(window.history.state?.idx) || 0) - here
      if (!returning && !steps) return
      event.stopImmediatePropagation()
      if (returning) return void (returning = false)
      returning = true
      window.history.go(-steps)
      setHeld({ go: () => window.history.go(steps) })
    }
    const stop = () => {
      navigator.push = push
      navigator.replace = replace
      pageOnPop = null
    }
    letGo = stop
    return stop
  }, [navigator])
  // Over the phone's menu too, where the way out may have been chosen.
  return createPortal(
    <ConfirmDialog
      open={held !== null}
      onClose={() => setHeld(null)}
      title="Leave without saving?"
      description="The changes to the instructions are not saved yet."
      confirmLabel="Discard changes"
      onConfirm={() => {
        const move = held
        leaveFreely()
        setHeld(null)
        onDiscard()
        move?.go()
      }}
    />,
    document.body,
  )
}
