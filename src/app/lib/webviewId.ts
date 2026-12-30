/**
 * Tells the number of a webview's page as soon as it has one, once. The webview
 * takes it from an answer of the main process, which can come just after
 * `did-attach`, and has no event for that. The next event is `dom-ready`, and a
 * server that never answers brings none. So it is asked again, for about ten
 * seconds at most. Call the answer to stop.
 */
export function askForId(ask: () => number | null, tell: (id: number) => void, every = 50, times = 200): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const next = () => {
    const id = ask()
    if (id) tell(id)
    else if (--times > 0) timer = setTimeout(next, every)
  }
  next()
  return () => clearTimeout(timer)
}
