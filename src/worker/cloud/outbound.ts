// The only way out of the cloud, and of the agent in a phone. Every address is
// looked at first, also each one that a redirect leads to. Names are judged as
// they are written: what one stands for cannot be seen here. Cloudflare itself
// (global_fetch_strictly_public) reaches nothing private through it, and on a
// phone its own side looks (mobile/android, Web.java).

import { ToolError } from '../../shared/tools/toolError.mjs'
import { scopedValue } from '../scope'

export type Outbound = (url: string | URL, init?: RequestInit) => Promise<Response>

/** Said to the model, and to the person who connects a provider, as it stands. */
export class RefusedAddress extends ToolError {
  override name = 'RefusedAddress'
}

const HOPS = 20
const OWN_NAMES = /(?:^|\.)(?:localhost|internal|local|lan|home\.arpa|onion|test|invalid)$/

const isPrivate4 = (host: string) => {
  const [a, b, c] = host.split('.').map(Number)
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b < 128) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  )
}

/** Only 2000::/3 is the public internet, without the parts of it that carry an IPv4 address or are examples. */
const isPublic6 = (host: string) => {
  const [first, second] = host.split(':').map((part) => parseInt(part || '0', 16))
  return first >= 0x2000 && first < 0x4000 && first !== 0x2002 && !(first === 0x2001 && (second < 0x200 || second === 0xdb8))
}

/** Why an address may not be asked, or null. `own` are the service's hosts; `secure` allows https alone. */
export function refusal(address: string | URL, { own = [], secure = false }: { own?: readonly string[]; secure?: boolean } = {}): string | null {
  let url: URL
  try {
    url = new URL(String(address))
  } catch {
    return 'That is not a valid URL.'
  }
  if (secure ? url.protocol !== 'https:' : !/^https?:$/.test(url.protocol)) return secure ? 'The address has to start with https://.' : 'Only http and https URLs can be fetched.'
  if (url.username || url.password) return 'An address with a user name or a password in it is not opened.'
  // The port a protocol has anyway is not in `port`.
  if (url.port && url.port !== '80' && url.port !== '443') return 'Only the ports 80 and 443 can be reached from here.'
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  const refused = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? isPrivate4(host) : host.includes(':') ? !isPublic6(host) : !host.includes('.') || OWN_NAMES.test(host)
  if (refused) return 'That address is on a private network or a computer of its own, which cannot be reached from here.'
  if (own.some((name) => host === name || host.endsWith(`.${name}`))) return "That is Sir Code's own address, which no tool may open."
  return null
}

/**
 * `send` is the real fetch. `before` runs ahead of each request, hops included:
 * it may wait, or throw when there is no more to spend. Redirects are followed
 * here unless the caller does it, and no key goes along to another origin.
 */
export function createOutbound({ send, own, secure = false, before }: { send: Outbound; own: () => readonly string[]; secure?: boolean; before?: () => void | Promise<void> }): Outbound {
  const once: Outbound = async (url, init) => {
    const why = refusal(url, { own: own(), secure })
    if (why) throw new RefusedAddress(why)
    await before?.()
    return send(url, { ...init, redirect: 'manual' })
  }
  return async (address, init = {}) => {
    if (init.redirect === 'manual') return once(address, init)
    let { method = 'GET', body } = init
    const headers = new Headers(init.headers)
    let at = new URL(String(address))
    for (let hops = 0; ; hops++) {
      const response = await once(at, { ...init, method, body, headers })
      const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')
      if (!next) return response
      await response.body?.cancel().catch(() => {})
      if (init.redirect === 'error' || hops >= HOPS) throw new TypeError('The site redirects too many times.')
      const to = new URL(next, at)
      if (to.origin !== at.origin) {
        // A key may be in a header of any name, so only what says nothing about the person goes on.
        for (const name of [...headers.keys()]) if (!['accept', 'accept-language', 'content-type', 'user-agent'].includes(name)) headers.delete(name)
      }
      if ((response.status === 303 && method !== 'HEAD') || (response.status < 303 && method === 'POST')) {
        method = 'GET'
        body = undefined
        headers.delete('content-type')
      }
      at = to
    }
  }
}

const wayOut = scopedValue<Outbound | null>(() => null)
/** The way out for what the account's app itself asks: models, sign-ins, catalogs. */
export const setWayOut = (outbound: Outbound) => wayOut.set(outbound)

/** From now on every `fetch` of this process goes by the way out of the account it is for. Gives the real one. */
export function guardFetch(): Outbound {
  const real = globalThis.fetch.bind(globalThis) as Outbound
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const go = wayOut.get()
    if (!go) throw new Error('This account has no way out yet.')
    if (!(input instanceof Request)) return go(input, init)
    const { method, headers, signal } = input
    return go(input.url, { method, headers, signal, ...(input.body ? { body: await input.arrayBuffer() } : {}), ...init })
  }) as typeof fetch
  return real
}
