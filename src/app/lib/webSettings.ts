// How the sidebar browser shows the agent working. Kept in the browser's own
// storage: it is about this window, not the account.

export type WebSettings = {
  /** Draw the agent's cursor at all. */
  cursor: boolean
  /** Glide along a human path; off jumps straight to the spot. */
  movement: boolean
  /** Human-like timing and small corrections for the real click. */
  humanizer: boolean
  /** Animate the cursor flipping when it changes direction. */
  direction: boolean
  /** Shake the cursor on each agent click. */
  shock: boolean
  /** A soft yellow glow on each agent click. */
  glow: boolean
}

export const WEB_SETTINGS_DEFAULT: WebSettings = {
  cursor: true,
  movement: true,
  humanizer: true,
  direction: true,
  shock: true,
  glow: true,
}

const KEY = 'sircode.web.settings'
const EVENT = 'sircode:web-settings'

export function readWebSettings(): WebSettings {
  if (typeof window === 'undefined') return WEB_SETTINGS_DEFAULT
  try {
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Partial<WebSettings>
    const next = { ...WEB_SETTINGS_DEFAULT }
    for (const key of Object.keys(WEB_SETTINGS_DEFAULT) as (keyof WebSettings)[]) {
      if (typeof stored[key] === 'boolean') next[key] = stored[key] as boolean
    }
    return next
  } catch {
    return WEB_SETTINGS_DEFAULT
  }
}

export function writeWebSettings(next: WebSettings) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* private mode, or storage full: the settings still apply for this session */
  }
  window.dispatchEvent(new CustomEvent<WebSettings>(EVENT, { detail: next }))
}

export function subscribeWebSettings(listener: (settings: WebSettings) => void) {
  const changed = (event: Event) => listener((event as CustomEvent<WebSettings>).detail ?? readWebSettings())
  const stored = () => listener(readWebSettings())
  window.addEventListener(EVENT, changed)
  window.addEventListener('storage', stored)
  return () => {
    window.removeEventListener(EVENT, changed)
    window.removeEventListener('storage', stored)
  }
}
