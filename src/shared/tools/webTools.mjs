// The tools that ask an address on the web. The computer and the cloud open
// connections in their own ways, each with its own list of refused addresses.

import { size } from './fileTools.mjs'
import { formatFetchedPage, htmlToText } from './pages.mjs'
import { ToolError } from './toolError.mjs'

export function webUrl(raw) {
  let url
  try {
    url = new URL(String(raw))
  } catch {
    throw new ToolError('That is not a valid URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ToolError('Only http and https URLs can be fetched.')
  return url
}

/** Largest answer that is read as text, and largest file that is downloaded. */
const MAX_BODY = 10 * 1024 * 1024
export const MAX_DOWNLOAD = 100 * 1024 * 1024

/** The bytes of an answer as they come. It ends with an error above `limit`, whatever size the server named. */
export async function* bodyOf(response, limit) {
  let bytes = 0
  // Leaving the loop closes the connection.
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length
    if (bytes > limit) throw new ToolError(`The answer is larger than ${size(limit)}, the limit here.`)
    yield chunk
  }
}

/** `response.text()` with that limit. */
export async function bodyText(response) {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of bodyOf(response, MAX_BODY)) text += decoder.decode(chunk, { stream: true })
  return text + decoder.decode()
}

const flavour = (contentType) => (contentType || '').split(';')[0].trim() || 'unknown'

/**
 * open(url, init): an answer after its redirects, every step checked
 * send(url, init): one request, checked, redirects not followed
 * Both throw a ToolError for an address that is refused.
 * headersFor(url): [name, value] pairs of secrets saved for a host
 */
export function webTools({ open, send, headersFor, cut }) {
  async function fetchUrl(root, input) {
    const url = webUrl(input.url)
    let response
    try {
      response = await open(url, { signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'sir-code/1.0' } })
    } catch (error) {
      if (error instanceof ToolError) throw error
      throw new ToolError(error?.name === 'TimeoutError' ? 'The site took too long to answer.' : 'The site could not be reached.')
    }
    const type = flavour(response.headers.get('content-type'))
    const body = await bodyText(response).catch((error) => {
      if (error instanceof ToolError) throw new ToolError(`${error.message} Save it with download_file instead.`)
      throw new ToolError('The answer broke off before it was complete.')
    })
    const isHtml = type.includes('html')
    const title = isHtml ? (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim() : ''
    const text = isHtml ? htmlToText(body) : body
    return formatFetchedPage({
      url: response.url,
      title,
      text: cut(text, 30_000),
      status: `${response.status} ${response.statusText}`.trim(),
      type,
      size: size(new TextEncoder().encode(body).length),
    })
  }

  async function httpRequest(root, input) {
    const url = webUrl(input.url)
    let method = String(input.method || 'GET').toUpperCase()
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) throw new ToolError(`${method} is not a method this tool sends.`)
    const headers = { 'user-agent': 'sir-code/1.0', ...(input.headers && typeof input.headers === 'object' ? input.headers : {}) }
    let body
    if (input.json !== undefined) {
      body = JSON.stringify(input.json)
      headers['content-type'] ??= 'application/json'
    } else if (typeof input.body === 'string') body = input.body
    const given = new Headers()
    try {
      for (const [name, value] of Object.entries(headers)) given.set(name, String(value))
    } catch {
      throw new ToolError('One of the headers has a name or a value that cannot be sent.')
    }
    const own = await headersFor(url.href)
    for (const [name, value] of own) given.set(name, value)
    let response
    let at = url
    const signal = AbortSignal.timeout(30_000)
    try {
      // Redirects are followed here, one by one, so a key never goes along to another host.
      for (let hops = 0; ; hops++) {
        response = await send(at, { method, headers: given, body: method === 'GET' || method === 'HEAD' ? undefined : body, redirect: 'manual', signal })
        const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')
        if (!next) break
        if (hops >= 20) throw new ToolError('The site redirects too many times.')
        const to = webUrl(new URL(next, at))
        await response.body?.cancel().catch(() => {})
        if (to.origin !== at.origin) for (const name of ['authorization', 'cookie', 'proxy-authorization', ...own.map(([header]) => header)]) given.delete(name)
        if ((response.status === 303 && method !== 'HEAD') || (response.status < 303 && method === 'POST')) {
          method = 'GET'
          for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) given.delete(name)
        }
        at = to
      }
    } catch (error) {
      if (error instanceof ToolError) throw error
      throw new ToolError(error?.name === 'TimeoutError' ? 'The request timed out.' : 'The request could not be made.')
    }
    const text = await bodyText(response).catch((error) => {
      if (error instanceof ToolError) throw new ToolError(`${error.message} Save it with download_file instead.`)
      throw new ToolError('The answer broke off before it was complete.')
    })
    const picked = ['content-type', 'date', 'server', 'location', 'cache-control'].map((name) => [name, response.headers.get(name)]).filter(([, value]) => value)
    return [
      `${method} ${at.href}`,
      ...(own.length ? [at.origin === url.origin ? 'Sent with the secret saved for this host.' : 'The secret saved for the first host was not sent on to this one.'] : []),
      `Status: ${response.status} ${response.statusText}`.trim(),
      ...picked.map(([name, value]) => `${name}: ${value}`),
      '',
      text ? cut(text, 30_000) : '(empty body)',
    ].join('\n')
  }

  return { fetch_url: fetchUrl, http_request: httpRequest }
}
