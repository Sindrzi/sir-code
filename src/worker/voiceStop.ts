// Stopping a recording that is being heard, or a sentence that is being read.
// That the page went away does not reach the Worker, and one request may not
// stop the work of another: like a reply (replyRegistry.ts), the work itself
// looks whether its id was given up.

import { scoped } from './scope'

const LOOK_MS = 100
/** More than can be under way; a stop that came too late is forgotten by then. */
const KEPT = 50

const stopped = scoped(() => new Set<string>())

export function stopVoice(id: string): void {
  stopped.add(id)
  for (const old of stopped) if (stopped.size > KEPT) stopped.delete(old)
}

/** `signal` ends once `id` is given up. `done` has to be called when the work is over. */
export function stoppable(id: string | undefined): { signal: AbortSignal; done(): void } {
  const controller = new AbortController()
  if (!id) return { signal: controller.signal, done: () => {} }
  const timer = setInterval(() => {
    if (!stopped.delete(id)) return
    clearInterval(timer)
    controller.abort()
  }, LOOK_MS)
  return { signal: controller.signal, done: () => clearInterval(timer) }
}
