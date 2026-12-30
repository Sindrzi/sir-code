// The person's own tools for the Plugins page. The desktop service keeps the
// files and checks every change; a tool saved or allowed here was seen here.

import { Hono, type Context } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { askOwnTools, forgetAllowed } from '../ownTools'
import { folderOf } from './projectMemory'

const OFFLINE = { error: 'offline', message: 'Open the Sir Code desktop app to reach the tools on this computer.' }
const LONGEST = 610_000

const placeOf = (c: Context<AppContext>) => ({ chat: '', project: c.req.query('projectId')?.trim() || null })

export const ownTools = new Hono<AppContext>()

ownTools.get('/', async (c) => {
  const answer = await askOwnTools<Record<string, unknown>>(c.env, 'list', { root: await folderOf(c), place: placeOf(c) })
  if (!answer) return c.json(OFFLINE, 503)
  return answer.error ? c.json({ error: 'own_tools', message: answer.error }, 400) : privateJson(c, answer)
})

/** What the page may ask for, with the fields each takes. */
const ACTIONS: Record<string, string[]> = {
  save: ['name', 'source', 'tool', 'script', 'previous'],
  allow: ['id', 'digest'],
  enable: ['id', 'on'],
  trust: ['id', 'on'],
  remove: ['id', 'digest'],
  copy: ['id'],
  show: ['id'],
  test: ['id', 'digest', 'action', 'input'],
}

ownTools.post('/:action', async (c) => {
  const action = c.req.param('action')
  const fields = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null
  if (!fields) return c.json({ error: 'Not found.' }, 404)
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const input = Object.fromEntries(fields.map((field) => [field, body?.[field]]))
  const root = await folderOf(c)
  if (action === 'test') {
    // Pressing Test is the person's yes to the secret the page names beside it.
    const answer = await askOwnTools<{ output?: string }>(c.env, 'call', { ...input, root, place: placeOf(c), approved: 'all' }, LONGEST, c.req.raw.signal)
    return answer ? privateJson(c, answer) : c.json(OFFLINE, 503)
  }
  const answer = await askOwnTools<Record<string, unknown>>(c.env, action, { ...input, root })
  if (!answer) return c.json(OFFLINE, 503)
  if (answer.error) return c.json({ error: answer.field || 'own_tools', message: answer.error }, 400)
  if (['save', 'allow', 'remove'].includes(action)) {
    const old = (input.previous as { id?: unknown } | undefined)?.id ?? input.id
    if (typeof old === 'string') await forgetAllowed(c.get('db'), c.get('user').sub, old.split(':')[1] ?? '')
  }
  return privateJson(c, answer)
})
