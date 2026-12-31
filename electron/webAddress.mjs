// Which addresses the built-in browser opens for an agent, and which links go
// on to a program of the system.

/** `example.com:8080` looks like a scheme too, but a port follows. */
const HOST_AND_PORT = /^[a-z0-9.-]+:\d{1,5}(?:[/?#]|$)/i

/** A typed address or a bare host, as something the webview can load. A file is read with the file tools, which ask where they have to. */
export function pageAddress(raw) {
  const url = String(raw ?? '').trim()
  if (!url) throw new Error('A URL or address is required.')
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(url)) return `http://${url}`
  if (/^https?:\/\//i.test(url) || /^about:blank$/i.test(url)) return url
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !HOST_AND_PORT.test(url)) {
    throw new Error('The browser opens only http and https addresses. Read a file of this computer with read_file, or show it with open_path.')
  }
  return `https://${url}`
}

/** Whether a page is a file of this computer, however the person opened it. */
export const isFilePage = (url) => /^(?:view-source:)?file:/i.test(String(url))

/** Another scheme would start whatever program has claimed it, with words the page chose. */
export const isSystemLink = (url) => URL.canParse(String(url)) && ['http:', 'https:', 'mailto:'].includes(new URL(String(url)).protocol)

/** A link that opens a moment after the click, such as one the server had to be asked for, still counts. */
const RECENT = 10_000

/** Tells whether the person clicked or typed in a page just now; Electron does not say it with the window a page asks for. */
export function watchGestures(contents, now = () => Date.now()) {
  let last = -Infinity
  contents.on('before-mouse-event', (_event, { type }) => {
    if (type === 'mouseDown' || type === 'mouseUp') last = now()
  })
  contents.on('before-input-event', (_event, { type }) => {
    if (type === 'keyDown' || type === 'rawKeyDown') last = now()
  })
  return () => now() - last < RECENT
}
