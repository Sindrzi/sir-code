// Wakes the app's scheduled tasks. Only this process is there all the time, so
// it calls the app once a minute; the app decides what is due and makes sure
// that nothing runs twice.

import { KEY_HEADER } from './local-key.mjs'

const MINUTE = 60_000
/** While the app does not answer yet, it is asked again this soon. */
const RETRY = 5_000

/**
 * @param appUrl the app's address, or a function that returns it, or null while it is not known
 * @returns a function that stops it
 */
export function startScheduleTicker({ appUrl, key, log = () => {}, fetch: call = fetch, retry = RETRY }) {
  let timer = null
  let stopped = false
  let failing = false
  let unanswered = 0

  const tick = async () => {
    let ok = false
    const url = typeof appUrl === 'function' ? appUrl() : appUrl
    try {
      if (url) {
        const { origin } = new URL(url)
        const response = await call(`${origin}/api/schedules/tick`, {
          method: 'POST',
          headers: { [KEY_HEADER]: key, origin },
          signal: AbortSignal.timeout(30_000),
        })
        await response.body?.cancel()
        ok = response.ok
        unanswered = 0
        if (!ok && !failing) log(`scheduled tasks: the app answered ${response.status}`)
        failing = !ok
      }
    } catch {
      // The first few are the app starting.
      if (++unanswered === 5) log('scheduled tasks: the app does not answer')
    }
    if (stopped) return
    // Just after the minute begins, so a task for 08:00 starts at 08:00.
    timer = setTimeout(tick, ok ? MINUTE - (Date.now() % MINUTE) + 200 : retry)
    timer.unref?.()
  }
  void tick()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
