import { useSyncExternalStore } from 'react'

import { desktop, type UpdateState } from './desktop'

export const RELEASES = 'https://github.com/sindrzi/sir-code/releases/latest'

let state: UpdateState | null = null
let started = false
const listeners = new Set<() => void>()
const take = (next: UpdateState | null) => {
  if (!next) return
  state = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const bridge = desktop()?.updates
  if (bridge && !started) {
    started = true
    bridge.onState(take)
    // What comes by itself meanwhile is newer than this answer.
    void bridge.state().then((first) => state ?? take(first))
  }
  return () => listeners.delete(listener)
}

/** The state of the app's updates, or null in a browser and on a phone. */
export const useUpdates = () => useSyncExternalStore(subscribe, () => state, () => null)

/** A newer version is there, whatever is being done with it. */
export const hasUpdate = (update: UpdateState | null): update is UpdateState & { latest: string } =>
  Boolean(update?.latest && update.latest !== update.version && ['available', 'downloading', 'ready', 'error'].includes(update.status))
