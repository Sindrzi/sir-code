/** Where a new browser tab starts, and where an empty address goes. */
export const BROWSER_START = 'https://www.google.com'

/**
 * What the address bar typed means: a URL to open or words to search for.
 * A scheme or a bare host ("example.com/path") opens; anything with spaces,
 * or a single word without a dot, is searched.
 */
export function addressToUrl(raw: string): string {
  const value = raw.trim()
  if (!value) return BROWSER_START
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:\\/i.test(value) && !/\s/.test(value)) {
    // "localhost:5173" also matches a scheme; give it http below.
    if (!/^(localhost|127\.0\.0\.1)$/i.test(value.split(':')[0])) return value
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(value)) return `http://${value}`
  if (!/\s/.test(value) && /^[^/?#]+\.[a-z]{2,}(:\d+)?([/?#]|$)/i.test(value)) return `https://${value}`
  return `${BROWSER_START}/search?q=${encodeURIComponent(value)}`
}
