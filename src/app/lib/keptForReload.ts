// What a window must still have after it is loaded again. It belongs to that
// window, but a duplicated tab starts with a copy of it. Whatever is read back
// may be broken, so each reader checks its own.

export type Kept = Record<string, unknown>
export const isKept = (value: unknown): value is Kept => typeof value === 'object' && value !== null && !Array.isArray(value)

export function readKept(name: string): unknown {
  if (typeof sessionStorage === 'undefined') return null
  try {
    return JSON.parse(sessionStorage.getItem(name) ?? 'null')
  } catch {
    return null
  }
}
/** The same for a list; anything else counts as an empty one. */
export const readKeptList = (name: string): unknown[] => {
  const value = readKept(name)
  return Array.isArray(value) ? value : []
}

/** `whole` is for what misleads when it is out of date: then nothing is better. */
export function keepForReload(name: string, value: unknown, { whole = false } = {}): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(name, JSON.stringify(value))
  } catch {
    // Storage full or unavailable: it lives as long as the page.
    if (!whole) return
    try {
      sessionStorage.removeItem(name)
    } catch {
      /* unavailable */
    }
  }
}

const forgetting = new Set<(id: string | null) => void>()
export const onForgetChats = (listener: (id: string | null) => void): void => void forgetting.add(listener)
/** A chat was deleted, or with null every chat the server had: nothing written there stays here. */
export const forgetChats = (id: string | null): void => forgetting.forEach((listener) => listener(id))
