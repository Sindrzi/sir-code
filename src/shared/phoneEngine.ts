// The words between the page and the worker with the agent of a guest in it
// (src/worker/phone/engine.ts).

export type ToEngine =
  | { start: { secret: string } }
  | { ask: number; path: string; method?: string; headers?: Record<string, string>; body?: string | Blob }
  | { stop: number }
  /** The app is on the screen, or it is not and may be ended at any moment. */
  | { shown: boolean }
  /** What the phone's own side answered. */
  | { told: number; value?: unknown; error?: string }
  | { clear: true }

export type FromEngine =
  | { ready: true }
  | { failed: string }
  /** The phone slept in the middle of the work: a new engine has to go on with it. */
  | { again: true }
  | { cleared: true }
  | { head: number; status: number; headers: [string, string][] }
  | { part: number; data: Uint8Array }
  | { end: number }
  | { broken: number }
  | { tell: number; what: string; options: object }
