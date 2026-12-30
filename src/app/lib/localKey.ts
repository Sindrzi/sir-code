// In a browser tab the key comes from the link that `bun run dev` prints. It
// stands after the "#", which a browser never sends, and is kept for this tab
// only: a cookie would also go to every other server on localhost. In the
// desktop app the window adds the key itself and this stays empty.

const NAME = 'sircode.localKey'
const KEY = /^[0-9a-f]{64}$/

export function localKey(): string {
  try {
    return sessionStorage.getItem(NAME) ?? ''
  } catch {
    return ''
  }
}

/** Keeps the key from the address and takes it out of there. True when one came. */
export function takeKeyFromAddress(): boolean {
  const key = new URLSearchParams(location.hash.slice(1)).get('key') ?? ''
  if (!KEY.test(key)) return false
  sessionStorage.setItem(NAME, key)
  history.replaceState(history.state, '', location.pathname + location.search)
  return true
}
