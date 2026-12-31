// What a page of the built-in browser wants to tell or ask the person: shown as
// cards inside the app, not as windows of the system.

const clip = (text, length) => String(text ?? '').slice(0, length)
const hostOf = (origin) => (URL.canParse(origin) ? new URL(origin).host : origin)

/** `send` puts a message to the app window; false when there is none. */
export function createPageNotices({ send, agents, now = () => Date.now() }) {
  const waiting = new Map()
  /** What was said about notifications, per browser profile and site. */
  const said = new WeakMap()
  const asking = new WeakMap()
  const shown = new Map()
  const of = (map, session) => map.get(session) ?? map.set(session, new Map()).get(session)
  let seq = 0

  /** A yes or no from the person. `page` is the asking page's id. */
  const ask = (text, page) =>
    new Promise((resolve) => {
      const key = ++seq
      waiting.set(key, { page, resolve })
      if (!send({ kind: 'ask', key, page, text })) {
        waiting.delete(key)
        resolve(false)
      }
    })

  return {
    ask,
    answer(key, allow) {
      const entry = waiting.get(key)
      waiting.delete(key)
      entry?.resolve(Boolean(allow))
    },
    state: (contents, origin) => said.get(contents.session)?.get(origin) ?? 'default',
    /** `Notification.requestPermission()` of a page. */
    async request(contents, origin) {
      const known = this.state(contents, origin)
      if (known !== 'default') return known
      if (agents(contents.id) || !/^https?:/.test(origin)) return 'denied'
      const open = of(asking, contents.session)
      if (!open.has(origin))
        open.set(
          origin,
          ask(`${hostOf(origin)} wants to show notifications.`, contents.id).then((allow) => {
            open.delete(origin)
            const state = allow ? 'granted' : 'denied'
            of(said, contents.session).set(origin, state)
            return state
          }),
        )
      return open.get(origin)
    },
    /** A line of the app itself about a page, such as what it refused. */
    say: (page, text) => send({ kind: 'note', key: ++seq, page, n: 0, host: '', title: clip(text, 200), body: '' }),
    /** A notification of a page. A page gets five in ten seconds. */
    show(contents, origin, { n, title, body } = {}) {
      if (this.state(contents, origin) !== 'granted') return false
      const times = (shown.get(contents.id) ?? []).filter((time) => now() - time < 10_000)
      if (times.length >= 5) return false
      shown.set(contents.id, [...times, now()])
      return send({ kind: 'note', key: ++seq, page: contents.id, n: Number(n), host: hostOf(origin), title: clip(title, 200), body: clip(body, 500) })
    },
    /** The page is gone: nothing of it waits any more. */
    drop(page) {
      shown.delete(page)
      for (const [key, entry] of waiting) if (entry.page === page) this.answer(key, false)
      send({ kind: 'gone', page })
    },
  }
}
