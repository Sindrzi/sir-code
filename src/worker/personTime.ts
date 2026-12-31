// How long a question waits for the person. While the app's window is closed
// nobody can see the card, only a notification, so that time does not count:
// the question is still there when they come back.

import { callService, type ServiceEnv } from './service'

const LOOK_EVERY = 10_000

/** Whether the app's window is closed and only the tray icon is left. No answer means no. */
export async function windowClosed(env: ServiceEnv): Promise<boolean> {
  try {
    const response = await callService(env, '/window', { signal: AbortSignal.timeout(1_500) })
    if (!response.ok) {
      await response.body?.cancel()
      return false
    }
    return ((await response.json()) as { closed?: unknown }).closed === true
  } catch {
    return false
  }
}

/** Counts `ms` down while the window is there; the answer is whether they are over. */
export function personTime(env: ServiceEnv, ms: number, { look = windowClosed, now = Date.now }: { look?: (env: ServiceEnv) => Promise<boolean>; now?: () => number } = {}): () => Promise<boolean> {
  let left = ms
  let last = now()
  let lookedAt = Number.NEGATIVE_INFINITY
  let closed = false
  return async () => {
    if (now() - lookedAt >= LOOK_EVERY) {
      lookedAt = now()
      closed = await look(env)
    }
    const at = now()
    if (!closed) left -= at - last
    last = at
    return left <= 0
  }
}

export const WINDOW_CLOSED = `The person closed Sir Code's window; the app goes on in the background. Questions, forms and approvals reach them only as a notification and wait until they come back. Do first what needs nothing from them, and keep what you must ask for the end.`
export const WINDOW_OPEN = `The person opened Sir Code's window again, so they can see and answer questions.`
