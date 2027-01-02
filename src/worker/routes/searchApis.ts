// The person's own search APIs, for Settings. Only where there is no computer:
// on one the app window asks the desktop itself, and the keys never come here.
//
// GET  /api/search-apis            {entries, max}, without the keys
// PUT  /api/search-apis            {entries}: the whole list in its new order
// POST /api/search-apis/:id/test   a small search with one of them

import { Hono, type Context } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { callService, type ServiceRequest } from '../service'

export const searchApis = new Hono<AppContext>()

const ask = async (c: Context<AppContext>, path: string, request: ServiceRequest = {}) => {
  if (!c.env.CLOUD) return c.json({ error: 'on_computer', message: 'Search APIs are set in the Sir Code app on the computer.' }, 404)
  const said = (await (await callService(c.env, path, request)).json()) as { error?: string; ok?: boolean }
  // A test that did not work is an answer too.
  return said.error && said.ok === undefined ? c.json({ error: 'invalid', message: said.error }, 400) : privateJson(c, said)
}

searchApis.get('/', (c) => ask(c, '/search-apis'))
searchApis.put('/', async (c) => ask(c, '/search-apis/save', { json: await c.req.json().catch(() => ({})) }))
searchApis.post('/:id/test', (c) => ask(c, '/search-apis/test', { json: { id: c.req.param('id') } }))
