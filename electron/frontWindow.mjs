// Which of the windows that can be captured is the one that was in front.

export const windowKey = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase()

/** The source for the window `active` names, by its number, its title and then by process; null when none is it. */
export function frontSource(sources, active) {
  const wanted = windowKey(active?.title)
  const processName = windowKey(active?.process)
  const named = sources.filter((item) => windowKey(item.name))
  return (
    (active?.id ? sources.find((item) => String(item.id ?? '').startsWith(`window:${active.id}:`)) : null) ??
    (wanted
      ? (named.find((item) => windowKey(item.name) === wanted) ??
        named.find((item) => windowKey(item.name).includes(wanted) || wanted.includes(windowKey(item.name))))
      : null) ??
    (processName ? named.find((item) => windowKey(item.name).includes(processName)) : null) ??
    null
  )
}
