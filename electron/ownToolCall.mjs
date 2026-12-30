// One request of an API tool the person allowed. Values can only fill the
// places the tool's definition gives them, and its secret and headers go to the
// tool's own address alone, whatever a redirect says.

import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

import { leadsToOwn, OWN_ADDRESS } from './ownAddress.mjs'
import { buildRequest, isBelow } from '../src/shared/ownToolRequest.ts'
import { isLocalHost, OwnToolError } from '../src/shared/ownTools.ts'

const REDIRECTS = [301, 302, 303, 307, 308]
const MAX_REDIRECTS = 5
/** Kept of an answer before it is cut for the model. */
const MAX_BYTES = 8_000_000

const refuse = (field, message) => {
  throw new OwnToolError(field, message)
}

const INNER = new BlockList()
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]]) INNER.addSubnet(address, bits)
for (const [address, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) INNER.addSubnet(address, bits, 'ipv6')
/** Whether an address leads to this computer or its network. */
async function isInner({ hostname }) {
  const host = hostname.replace(/^\[|\]$/g, '')
  const found = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((entry) => entry.address)
  return found.some((address) => INNER.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4'))
}

/** The beginning of an answer as bytes; the rest is not waited for. */
async function readSome(response) {
  const parts = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    parts.push(chunk)
    size += chunk.length
    if (size >= MAX_BYTES) break
  }
  return Buffer.concat(parts)
}

const isText = (type, bytes) => /^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml|x-ndjson|javascript|x-www-form-urlencoded|graphql))|\+(?:json|xml)/i.test(type) || (!/^(?:image|audio|video|font)\/|zip|octet-stream|pdf/i.test(type) && !bytes.subarray(0, 8_000).includes(0))

/**
 * Sends it. `secret` is the `[name, value]` of its header or null. Returns `{ output }` or `{ error }`.
 */
export async function callApi({ tool, action, input, secret = null, signal }) {
  const request = buildRequest(tool, action, input)
  const base = new URL(tool.address)
  let { method, body, headers } = request
  let url = new URL(request.url)
  if (secret) {
    if (headers.has(secret[0])) refuse('', `The header ${secret[0]} belongs to the secret, so no parameter can set it.`)
    headers.set(...secret)
  }
  const notes = []
  let response
  let bytes
  try {
    for (let hops = 0; ; hops++) {
      if (await leadsToOwn(url)) return { error: OWN_ADDRESS }
      response = await fetch(url, { method, headers, body, redirect: 'manual', signal })
      const to = REDIRECTS.includes(response.status) && response.headers.get('location')
      if (!to) break
      await response.body?.cancel().catch(() => {})
      let next
      try {
        next = new URL(to, url)
      } catch {
        return { error: 'The API sent the request on to an address that cannot be read.' }
      }
      if (hops >= MAX_REDIRECTS) return { error: 'The API redirects too many times.' }
      if (next.protocol !== 'https:' && !(next.protocol === 'http:' && isLocalHost(next.hostname) && isLocalHost(base.hostname))) return { error: 'The API sent the request on to an address without https, so it was not followed.' }
      if (response.status === 303 || (response.status < 303 && method === 'POST')) {
        method = 'GET'
        body = undefined
        headers.delete('content-type')
      }
      if (!isBelow(next, base)) {
        // What the person sends somewhere is theirs to decide, not the API's.
        if (method !== 'GET') return { error: `The API sent this ${method} on to ${next.origin}, outside the tool's address, so it was not followed.` }
        if (next.origin !== base.origin && (await isInner(next)) && !(await isInner(base))) return { error: `The API sent the request on to ${next.origin}, a private address, so it was not followed.` }
        headers = new Headers({ 'user-agent': 'sir-code/1.0' })
        notes.push(`(It was sent on to ${next.origin}, without the tool's secret and headers.)`)
      }
      next.username = ''
      next.password = ''
      url = next
    }
    bytes = await readSome(response)
  } catch (error) {
    if (signal?.aborted) return { error: signal.reason?.name === 'TimeoutError' ? 'The API took too long to answer.' : 'The call was stopped.' }
    return { error: response && !bytes ? 'The answer broke off before it was complete.' : `${base.host} could not be reached.` }
  }
  const type = response.headers.get('content-type') ?? ''
  const text = !bytes.length ? '(empty answer)' : isText(type, bytes) ? bytes.toString('utf8') : `(${bytes.length} bytes of ${type.split(';')[0] || 'data'}, which is not text)`
  const status = `${response.status} ${response.statusText}`.trim()
  return response.ok ? { output: [...notes, text].join('\n') } : { error: [`The API answered ${status}.`, ...notes, text].join('\n') }
}
