// The MCP servers over the local service, for the Worker. Every body is JSON
// and may name the chat's folder; a folder the app has not opened is ignored.

import path from 'node:path'

import { McpConfigError } from './mcpConfig.mjs'

const MAX_BODY = 6_000_000

export function createMcpRoutes({ mcp, allowed, respond }) {
  const actions = {
    '/mcp': (_, at) => mcp.list(at),
    '/mcp/save': ({ name, previous, settings }) => mcp.save({ name, previous, settings }),
    '/mcp/paste': ({ text }) => mcp.paste(text),
    '/mcp/remove': ({ id }, at) => mcp.remove(id, at),
    '/mcp/enable': ({ id, on }, at) => mcp.setEnabled(id, on === true, at),
    '/mcp/trust': ({ id, on }, at) => mcp.setTrusted(id, on === true, at),
    '/mcp/allow': ({ id, digest }, at) => mcp.allow(id, digest, at),
    '/mcp/test': ({ id }, at) => mcp.test(id, at),
    '/mcp/tools': async ({ wait }, at) => ({ servers: await mcp.tools({ ...at, wait: Array.isArray(wait) ? wait : [] }) }),
  }

  return async (req, res, address) => {
    if (req.method !== 'POST') return respond(res, 404, { error: 'Not found.' })
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > MAX_BODY) return respond(res, 413, { error: 'Too large.' })
    }
    let input
    try {
      input = JSON.parse(raw)
    } catch {
      return respond(res, 400, { error: 'Invalid JSON.' })
    }
    const folder = typeof input?.root === 'string' && input.root.trim() ? path.resolve(input.root.trim()) : undefined
    const at = { root: folder && allowed.has(folder) ? folder : undefined }
    if (address.pathname === '/mcp/call') {
      // A reply that was stopped hangs up, and the server hears of it.
      const gone = new AbortController()
      res.once('close', () => !res.writableEnded && gone.abort())
      const timeoutMs = Number.isFinite(input?.timeoutMs) ? Math.min(7_200_000, Math.max(1_000, input.timeoutMs)) : undefined
      const answer = await mcp.call(input?.id, input?.tool, input?.input, { ...at, signal: gone.signal, timeoutMs, full: input?.full === true, plan: input?.plan === true })
      return res.destroyed ? undefined : respond(res, 200, answer)
    }
    const action = Object.hasOwn(actions, address.pathname) ? actions[address.pathname] : null
    if (!action) return respond(res, 404, { error: 'Not found.' })
    try {
      return respond(res, 200, { ...(folder && !at.root ? { notOpen: true } : {}), ...(await action(input ?? {}, at)) })
    } catch (error) {
      if (error instanceof McpConfigError) return respond(res, 200, { error: error.message })
      throw error
    }
  }
}
