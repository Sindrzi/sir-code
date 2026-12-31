// What a right click offers on a page of the built-in browser, and which of the
// windows a page asks for are opened.

const web = (url) => typeof url === 'string' && /^https?:\/\//i.test(url)
const short = (text) => (text.length > 40 ? `${text.slice(0, 40)}…` : text)

/** `page` does the actions; `params` is what Chromium says about the clicked spot. */
export function pageMenu(params, page) {
  const groups = []
  const { linkURL = '', srcURL = '', mediaType, selectionText = '', isEditable, editFlags = {} } = params
  if (linkURL) {
    groups.push([
      ...(web(linkURL)
        ? [
            { label: 'Open link in new tab', click: () => page.openTab(linkURL, false) },
            { label: 'Open link in private tab', click: () => page.openTab(linkURL, true) },
            { label: 'Open link here', click: () => page.load(linkURL) },
            { label: 'Open link in your browser', click: () => page.external(linkURL) },
          ]
        : []),
      { label: 'Copy link address', click: () => page.copy(linkURL) },
    ])
  }
  if (mediaType === 'image') {
    groups.push([
      ...(web(srcURL) ? [{ label: 'Open image in new tab', click: () => page.openTab(srcURL, false) }] : []),
      { label: 'Copy image', click: () => page.copyImage() },
      { label: 'Copy image address', click: () => page.copy(srcURL) },
      { label: 'Save image…', click: () => page.download(srcURL) },
    ])
  }
  const picked = selectionText.trim()
  if (isEditable) {
    groups.push([
      { label: 'Undo', enabled: Boolean(editFlags.canUndo), click: () => page.edit('undo') },
      { label: 'Redo', enabled: Boolean(editFlags.canRedo), click: () => page.edit('redo') },
      { label: 'Cut', enabled: Boolean(editFlags.canCut), click: () => page.edit('cut') },
      { label: 'Copy', enabled: Boolean(editFlags.canCopy), click: () => page.edit('copy') },
      { label: 'Paste', enabled: Boolean(editFlags.canPaste), click: () => page.edit('paste') },
      { label: 'Select all', click: () => page.edit('selectAll') },
    ])
  } else if (picked) {
    groups.push([
      { label: 'Copy', click: () => page.copy(picked) },
      { label: `Search for “${short(picked)}”`, click: () => page.openTab(`https://www.google.com/search?q=${encodeURIComponent(picked.slice(0, 500))}`, false) },
    ])
  }
  groups.push([
    { label: 'Back', enabled: page.canGoBack(), click: () => page.back() },
    { label: 'Forward', enabled: page.canGoForward(), click: () => page.forward() },
    { label: 'Reload', click: () => page.reload() },
  ])
  groups.push([
    { label: 'Copy page address', click: () => page.copy(page.url()) },
    ...(web(page.url()) ? [{ label: 'Open page in your browser', click: () => page.external(page.url()) }] : []),
    { label: 'Inspect', click: () => page.inspect(params.x, params.y) },
  ])
  return groups.flatMap((group, at) => (at ? [{ type: 'separator' }, ...group] : group))
}

/**
 * What to do with a window a page asks for: 'tab' for a new tab, 'here' to load
 * it in the page an agent works in, 'system' for a mail address the person
 * clicked, or 'no'.
 * A page gets a handful of them in ten seconds, so a script cannot flood.
 */
export function createWindowGate(now = () => Date.now()) {
  const recent = []
  return (url, agents, clicked = true) => {
    const mail = /^mailto:/i.test(url)
    if (mail ? agents || !clicked : !web(url)) return 'no'
    while (recent.length && now() - recent[0] > 10_000) recent.shift()
    if (recent.length >= 5) return 'no'
    recent.push(now())
    if (mail) return 'system'
    return agents ? 'here' : 'tab'
  }
}
