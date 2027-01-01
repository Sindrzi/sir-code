/** The address of the service, as it was given at build time; null when this copy has none. */
export function serviceAddress(value) {
  const text = String(value ?? '').trim()
  const url = URL.canParse(text) ? new URL(text) : null
  return url && (url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname)) ? url.origin : null
}
