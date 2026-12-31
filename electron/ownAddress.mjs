// Sir Code's own service and server listen on this computer, and their answers
// decide what the agent may do. No tool of the agent talks to them itself,
// however the address is spelled.

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import os from 'node:os'

export const OWN_ADDRESS = "That is Sir Code's own address, which no tool may open. Use the tools themselves."

/** Each gives a port, or an address, or nothing while it is not known. */
const owned = new Set()

/**
 * Adds an address of the app; the answer takes it back. `source` is a port, an
 * address, or a function that gives one. `pages` is how the path of what may be
 * looked at in a browser begins, or a function that knows such a path: previews
 * of files and artifacts.
 */
export function ownAddress(source, { pages } = {}) {
  const entry = { source, pages }
  owned.add(entry)
  return () => owned.delete(entry)
}

const portOf = (url) => Number(url.port || (/^(?:https|wss):$/.test(url.protocol) ? 443 : 80))
/** The app's ports, each with the `pages` it has, if any. */
function ownPorts() {
  const ports = new Map()
  for (const { source, pages } of owned) {
    const value = typeof source === 'function' ? source() : source
    const port = typeof value === 'number' ? value : typeof value === 'string' && URL.canParse(value) && isHere(new URL(value).hostname) ? portOf(new URL(value)) : null
    if (port !== null) ports.set(port, pages ?? ports.get(port))
  }
  return ports
}
const isPage = (url) => {
  const pages = ownPorts().get(portOf(url))
  return pages !== undefined && url.protocol === 'http:' && (typeof pages === 'function' ? pages(url.pathname) : url.pathname.startsWith(pages))
}

/** Whether a host, as `new URL` writes it, is this computer. */
function isHere(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::' || host === '::1') return true
  // ::ffff:127.0.0.1 is written with its last part in hex.
  const mapped = /^::(?:ffff:(?:0:)?)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  const plain = mapped ? [mapped[1], mapped[2]].flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255]).join('.') : host
  if (/^(?:127|0)\.\d+\.\d+\.\d+$/.test(plain)) return true
  return Object.values(os.networkInterfaces()).some((list) => list?.some(({ address }) => address === plain))
}

const parsed = (address) => {
  try {
    return address instanceof URL ? address : new URL(String(address))
  } catch {
    return null
  }
}

/** Whether an address is the app's own, by its spelling alone. With `look`, for a browser, a preview is not. */
export function isOwnAddress(address, { look = false } = {}) {
  const url = parsed(address)
  if (!url) return false
  // view-source:http://… and blob:http://… carry another address inside.
  if (!url.host && url.pathname && url.pathname !== url.href) return isOwnAddress(url.pathname, { look })
  return ownPorts().has(portOf(url)) && isHere(url.hostname) && !(look && isPage(url))
}

/** The same, also for a name that only leads here. */
export async function leadsToOwn(address, { look = false } = {}) {
  const url = parsed(address)
  if (!url) return false
  if (isOwnAddress(url)) return isOwnAddress(url, { look })
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host || isIP(host) || !ownPorts().has(portOf(url))) return false
  const found = await lookup(host, { all: true }).catch(() => [])
  return found.some((entry) => isHere(entry.address))
}

/** `fetch` that follows redirects itself and never reaches the app's own address. */
export async function outerFetch(address, init = {}) {
  let url = new URL(address)
  for (let hops = 0; ; hops++) {
    if (await leadsToOwn(url)) throw Object.assign(new Error(OWN_ADDRESS), { name: 'OwnAddress' })
    const response = await fetch(url, { ...init, redirect: 'manual' })
    const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')
    if (!next || hops >= 20) return response
    await response.body?.cancel().catch(() => {})
    url = new URL(next, url)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The site redirects to something that is no web page.')
  }
}
