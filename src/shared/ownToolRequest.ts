// The request an API tool makes for some input. The desktop service sends it,
// and the question before it shows the same address.

import { type ApiTool, leavesPath, type OwnAction, OwnToolError, readInput } from './ownTools.ts'

export type OwnRequest = { url: string; method: string; headers: Headers; body?: string }

const refuse = (field: string, message: string): never => {
  throw new OwnToolError(field, message)
}

const written = (value: unknown): string => (typeof value === 'object' ? JSON.stringify(value) : String(value))

/** Whether an address is the tool's own or lies below it. */
export const isBelow = (url: URL, base: URL): boolean => url.origin === base.origin && (base.pathname === '/' || url.pathname === base.pathname || url.pathname.startsWith(`${base.pathname}/`))

/** The request for some input, or an OwnToolError that says what does not fit. */
export function buildRequest(tool: ApiTool, action: OwnAction, input: unknown): OwnRequest {
  const values = readInput(action.parameters, input)
  const place = new Map(action.parameters.map(({ name, in: where }) => [name, where]))
  const [route, query] = action.path.split('?')
  const path = route.replace(/\{([^{}]*)\}/g, (_, name: string) => {
    const text = written(values[name])
    // eslint-disable-next-line no-control-regex
    if (!text.trim() || /[\u0000-\u001f\u007f]/.test(text) || leavesPath(text)) return refuse(name, `${name} cannot be part of an address: it is empty, or has line breaks or dots that lead to another place.`)
    try {
      return encodeURIComponent(text)
    } catch {
      return refuse(name, `${name} has a character that cannot be sent.`)
    }
  })
  const base = new URL(tool.address)
  const url = new URL(tool.address + path + (query ? `?${query}` : ''))
  const headers = new Headers({ 'user-agent': 'sir-code/1.0', accept: 'application/json, text/*;q=0.9, */*;q=0.5' })
  const body: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(values)) {
    const where = place.get(name)
    if (where === 'query') for (const one of Array.isArray(value) ? value : [value]) url.searchParams.append(name, written(one))
    else if (where === 'header') {
      const text = written(value)
      if (!/^[\x20-\x7e]*$/.test(text)) refuse(name, `${name} goes into a header: one line of plain letters, digits and signs.`)
      headers.set(name, text)
    } else if (where === 'body') body[name] = value
  }
  // The definition was checked already; this holds even if that check has a gap.
  if (!isBelow(url, base) || url.username || url.password || url.hash) refuse('', 'This input leads out of the tool\'s address.')
  const hasBody = [...place.values()].includes('body')
  if (hasBody) headers.set('content-type', 'application/json')
  return { url: url.href, method: action.method, headers, ...(hasBody ? { body: JSON.stringify(body) } : {}) }
}
