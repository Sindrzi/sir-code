// Recent pages are shared by every Browser tab. localStorage holds them, but
// the browser's "storage" event never fires in the document that wrote it, so
// tabs in the same window also announce changes through a custom event.

export type RecentPage = { url: string; title: string }

const KEY = 'sircode.browser.recent'
const EVENT = 'sircode:browser-recent'
const LIMIT = 8

export function readRecent(): RecentPage[] {
  if (typeof window === 'undefined') return []
  try {
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as unknown
    if (!Array.isArray(stored)) return []
    const seen = new Set<string>()
    return stored
      .filter((page): page is RecentPage => Boolean(page) && typeof (page as RecentPage).url === 'string' && /^https?:/i.test((page as RecentPage).url))
      .map((page) => ({ url: page.url, title: typeof page.title === 'string' ? page.title : page.url }))
      .filter((page) => {
        if (seen.has(page.url)) return false
        seen.add(page.url)
        return true
      })
      .slice(0, LIMIT)
  } catch {
    return []
  }
}

function write(pages: RecentPage[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(pages))
  } catch {
    /* recents still work for this session */
  }
  window.dispatchEvent(new CustomEvent<RecentPage[]>(EVENT, { detail: pages }))
}

/** Puts a page at the front of the shared list, from what is stored right now. */
export function addRecent(page: RecentPage): RecentPage[] {
  const next = [page, ...readRecent().filter((entry) => entry.url !== page.url)].slice(0, LIMIT)
  write(next)
  return next
}

export function clearRecent() {
  try {
    window.localStorage.removeItem(KEY)
  } catch {
    /* cleared for this session */
  }
  window.dispatchEvent(new CustomEvent<RecentPage[]>(EVENT, { detail: [] }))
}

/** Calls `listener` whenever any Browser tab changes the shared list. */
export function subscribeRecent(listener: (pages: RecentPage[]) => void) {
  const changed = () => listener(readRecent())
  const stored = (event: StorageEvent) => {
    if (event.key === KEY) listener(readRecent())
  }
  window.addEventListener(EVENT, changed)
  window.addEventListener('storage', stored)
  return () => {
    window.removeEventListener(EVENT, changed)
    window.removeEventListener('storage', stored)
  }
}
