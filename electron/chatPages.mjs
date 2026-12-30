// Which page of the sidebar browser belongs to which chat, so an agent only
// ever works with its own. The pages themselves live in the app's window; here
// they are the ids of their web contents. Knows nothing of Electron.

/** How many pages stay alive while nobody looks at them. */
export const HIDDEN_PAGES = 4

/** Gives every browser and preview function of the host the calling chat as its last argument. */
export const hostOfChat = (host, chat) =>
  Object.fromEntries(Object.entries(host).map(([name, run]) => [name, /^(preview|web(?!Search))/.test(name) && typeof run === 'function' ? (...args) => run(...args, chat) : run]))

const DELETED = 'This chat was deleted.'
const SLOW = 'The browser did not finish this in time. The page may be stuck: web_reload, web_navigate or web_open start it again.'
/** A turn whose end nobody told, such as one begun on a phone, is over after this. */
const TURN_ENDS = 60_000

/** `callTime` is how long one call may take, `patience` how long one that starts the page again waits for an earlier one. */
export function createChatPages({ limit = HIDDEN_PAGES, callTime = 45_000, patience = 5_000 } = {}) {
  /** By contents id. `chat` is null for a tab shared with every chat; `used` is 0 until an agent worked with it. */
  const pages = new Map()
  /** The page each chat's agent works with. */
  const current = new Map()
  const gone = new Set()
  /** The last call of each chat that is not over. */
  const calls = new Map()
  /** The chats whose agent is at work, with the time of its last call. */
  const working = new Map()
  /** Ends the running calls of a chat that is deleted. */
  const enders = new Map()
  let shown = new Set()
  let clock = 0

  const active = (chat) => current.get(chat) ?? null
  const unregister = (id) => {
    pages.delete(id)
    for (const [chat, page] of current) if (page === id) current.delete(chat)
  }

  const timed = async (chat, call) => {
    let timer
    let end
    const over = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(SLOW)), callTime)
      end = () => reject(new Error(DELETED))
    })
    const ends = enders.get(chat) ?? enders.set(chat, new Set()).get(chat)
    ends.add(end)
    try {
      return await Promise.race([call(), over])
    } finally {
      clearTimeout(timer)
      ends.delete(end)
      if (!ends.size) enders.delete(chat)
    }
  }

  return {
    /** A page is ready, or its tab belongs to someone else now. */
    register(chat, tab, id) {
      if (gone.has(chat)) return false
      const known = pages.get(id)
      if (known && known.chat !== chat) unregister(id)
      pages.set(id, { chat, tab, used: known?.used ?? 0 })
      if (chat !== null && !current.has(chat)) current.set(chat, id)
      return true
    },
    unregister,
    /** Makes a page the one of a chat: one of its own, or a shared one it has in front. Null when it has none. */
    activate(chat, id) {
      if (id === null) return current.delete(chat)
      const page = pages.get(id)
      if (!page || gone.has(chat) || (page.chat !== null && page.chat !== chat)) return false
      current.set(chat, id)
      return true
    },
    active,
    /** The page of a tab, once it is ready. */
    contents: (tab) => [...pages].find(([, page]) => page.tab === tab)?.[0] ?? null,
    /** The chat was deleted. */
    drop(chat) {
      gone.add(chat)
      current.delete(chat)
      working.delete(chat)
      for (const [id, page] of pages) if (page.chat === chat) unregister(id)
      for (const end of enders.get(chat) ?? []) end()
    },
    dropped: (chat) => gone.has(chat),
    /** The tabs of the open panel; every other page is hidden. */
    show(tabs) {
      shown = new Set(tabs)
    },
    /** The turn of the chat's agent is over: a page on screen is the person's again. */
    rest: (chat) => void working.delete(chat),
    /** Whether an agent works in the page: one that nobody sees, or that of a turn going on. */
    agents(id) {
      const page = pages.get(id)
      if (!page) return false
      if (calls.has(page.chat)) return true
      if (!shown.has(page.tab)) return page.used > 0
      return [...working].some(([chat, at]) => active(chat) === id && (calls.has(chat) || Date.now() - at < TURN_ENDS))
    },
    /** A page that is not in the open panel. One that is not known yet may be on screen. */
    hidden: (id) => pages.has(id) && !shown.has(pages.get(id).tab),
    ids: () => [...pages.keys()],
    /**
     * Runs a call after the chat's earlier ones. Other chats do not wait. No
     * call takes longer than its time; one that `restarts` the page does not
     * wait that long for a stuck one.
     */
    async inOrder(chat, call, { restarts = false } = {}) {
      const before = calls.get(chat)
      const run = (async () => {
        if (before) await (restarts ? Promise.race([before, new Promise((resolve) => setTimeout(resolve, patience))]) : before).catch(() => {})
        if (gone.has(chat)) throw new Error(DELETED)
        working.set(chat, Date.now())
        try {
          return await timed(chat, call)
        } catch (error) {
          // Whatever went wrong when its page went away.
          throw gone.has(chat) ? new Error(DELETED) : error
        } finally {
          if (working.has(chat)) working.set(chat, Date.now())
          const page = pages.get(active(chat))
          if (page) page.used = ++clock
        }
      })()
      calls.set(chat, run)
      try {
        return await run
      } finally {
        if (calls.get(chat) === run) calls.delete(chat)
      }
    },
    /** The tabs of hidden pages to close: those no agent used, and the ones unused longest above the limit. */
    unneeded() {
      const busy = new Set([...calls.keys()].map(active))
      const hidden = [...pages].filter(([, page]) => !shown.has(page.tab))
      // A page that just opened for a call is not the active one of its chat yet; a shared one could be any chat's.
      const waited = ({ chat }) => (chat === null ? calls.size > 0 : calls.has(chat))
      const idle = hidden.filter(([id, page]) => !busy.has(id) && !waited(page)).sort(([, a], [, b]) => a.used - b.used)
      const tooMany = hidden.filter(([, page]) => page.used).length - limit
      const unused = idle.filter(([, page]) => !page.used)
      return [...unused, ...idle.slice(unused.length).slice(0, Math.max(0, tooMany))].map(([, page]) => page.tab)
    },
  }
}
