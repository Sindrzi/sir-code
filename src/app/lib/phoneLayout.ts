// Where the phone layout applies in code. The same width is Tailwind's `md`
// and the query in phone.css.

import { useSyncExternalStore } from 'react'

const PHONE = '(width < 48rem)'

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(query)
      media.addEventListener('change', changed)
      return () => media.removeEventListener('change', changed)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

export const usePhone = (): boolean => useMedia(PHONE)

/** A finger and an on-screen keyboard, not a mouse in a narrow window. */
export const isTouch = (): boolean => window.matchMedia('(pointer: coarse)').matches
