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

/**
 * Takes the picture of that window. The system now and then hands out the right
 * window with an empty picture, so then it is asked again.
 *
 * @returns `{ source, image, looks }`; source is null when no window is it, image when it stayed empty
 */
export async function captureFront({ look, active, tries = 4, pauseMs = 250 }) {
  let source = null
  for (let looks = 1; looks <= tries; looks++) {
    if (looks > 1) await new Promise((resolve) => setTimeout(resolve, pauseMs))
    source = frontSource(await look(), active) ?? source
    if (!source) return { source: null, image: null, looks }
    if (!source.thumbnail.isEmpty()) return { source, image: source.thumbnail, looks }
  }
  return { source, image: null, looks: tries }
}
