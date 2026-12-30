// MCP servers for the Plugins page. The desktop service keeps the settings and
// runs the servers; it masks every secret before it answers.

import { Hono, type Context } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { askMcpService } from '../mcp'
import { folderOf } from './projectMemory'

const OFFLINE = { error: 'offline', message: 'Open the Sir Code desktop app to reach the MCP servers on this computer.' }

/** Passes a request on, with the project's folder; the service's own reason when it refuses. */
async function pass(c: Context<AppContext>, action: string, input: object = {}) {
  const root = await folderOf(c)
  const answer = await askMcpService<Record<string, unknown>>(c.env, action, { ...input, root })
  if (!answer) return c.json(OFFLINE, 503)
  if (answer.error && action !== '/test') return c.json({ error: 'mcp', message: answer.error }, 400)
  return privateJson(c, answer)
}

export const mcp = new Hono<AppContext>()

mcp.get('/', (c) => pass(c, ''))

/** What the page may ask for, with the fields each takes. */
const ACTIONS: Record<string, string[]> = {
  save: ['name', 'previous', 'settings'],
  paste: ['text'],
  remove: ['id'],
  enable: ['id', 'on'],
  trust: ['id', 'on'],
  allow: ['id', 'digest'],
  test: ['id'],
}

mcp.post('/:action', async (c) => {
  const action = c.req.param('action')
  const fields = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null
  if (!fields) return c.json({ error: 'Not found.' }, 404)
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  return pass(c, `/${action}`, Object.fromEntries(fields.map((field) => [field, body?.[field]])))
})
