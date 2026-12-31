// Light, dark or follow the operating system. The choice is local to this app
// window, like the other appearance preferences, and applied to <html> so every
// component picks it up from the CSS variables.

import { desktop } from './desktop'

export type Theme = 'light' | 'dark' | 'system'

const KEY = 'sircode.theme'
const DARK_BG = '#201e1a'
const LIGHT_BG = '#f8f7f3'

const systemPrefersDark = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches

const isTheme = (value: unknown): value is Theme => value === 'light' || value === 'dark' || value === 'system'

export const readTheme = (): Theme => {
  if (typeof window === 'undefined') return 'system'
  try {
    const stored = window.localStorage.getItem(KEY)
    return isTheme(stored) ? stored : 'system'
  } catch {
    return 'system'
  }
}

export const resolvedTheme = (theme: Theme): 'light' | 'dark' =>
  theme === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : theme

export const applyTheme = (theme: Theme) => {
  if (typeof document === 'undefined') return
  const resolved = resolvedTheme(theme)
  document.documentElement.dataset.theme = resolved
  document.documentElement.style.colorScheme = resolved
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? DARK_BG : LIGHT_BG)
  // Seen for a moment at the edge while the window grows.
  void desktop()?.window?.color(resolved === 'dark' ? DARK_BG : LIGHT_BG)
}

export const writeTheme = (theme: Theme) => {
  try {
    window.localStorage.setItem(KEY, theme)
  } catch {
    /* the theme still applies for this session */
  }
  applyTheme(theme)
}

/** Keeps a "system" choice in step with the operating system while the app runs. */
export const startThemeSync = () => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const sync = () => {
    if (readTheme() === 'system') applyTheme('system')
  }
  media.addEventListener?.('change', sync)
  return () => media.removeEventListener?.('change', sync)
}
