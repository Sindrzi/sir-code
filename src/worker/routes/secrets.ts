// /api/secrets: the person's keys and passwords. Only `reveal` answers with a
// value, and the desktop service gives it only for the token of a PIN.

import { Hono, type Context } from 'hono'

import type { Secret, SecretList } from '../../shared/secrets'
import { privateJson } from '../auth'
import { now } from '../db'
import type { AppContext } from '../env'
import { askSecrets, DECLINED, savedAnswer, type SecretAnswer } from '../secrets'

export const secrets = new Hono<AppContext>()

type Body = Record<string, unknown>

/** The body, or {}. A broken one is not quoted anywhere: it may hold a value. */
const bodyOf = async (c: Context<AppContext>): Promise<Body> => {
  const body = await c.req.json<unknown>().catch(() => null)
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : {}
}

const STATUS: Record<string, number> = { offline: 503, unreadable: 503, store: 503, locked: 403, wait: 429, gone: 404 }
const reply = <T>(c: Context<AppContext>, answer: SecretAnswer<T>) =>
  answer.error === undefined
    ? privateJson(c, answer)
    : privateJson(c, { error: answer.code, message: answer.error, ...(answer.waitMs ? { waitMs: answer.waitMs } : {}) }, STATUS[answer.code] ?? 400)

/** The names of chats and projects; null for one that is gone. */
async function withPlaces(c: Context<AppContext>, items: Secret[]): Promise<Secret[]> {
  const db = c.get('db')
  const owner = c.get('user').sub
  const names = new Map<string, string>()
  for (const [scope, table, column] of [['project', 'projects', 'name'], ['chat', 'conversations', 'title']] as const) {
    const ids = [...new Set(items.filter((item) => item.scope === scope).map((item) => item.scopeId))]
    for (let at = 0; at < ids.length; at += 80) {
      const some = ids.slice(at, at + 80)
      const rows = await db.prepare(`SELECT id, ${column} AS name FROM ${table} WHERE owner_sub = ? AND id IN (${some.map(() => '?').join(', ')})`).bind(owner, ...some).all<{ id: string; name: string }>()
      for (const row of rows.results) names.set(`${scope}:${row.id}`, row.name)
    }
  }
  return items.map((item) => (item.scope === 'all' ? item : { ...item, placeName: names.get(`${item.scope}:${item.scopeId}`) ?? null }))
}

const placeExists = async (c: Context<AppContext>, scope: unknown, scopeId: unknown): Promise<boolean> => {
  if (scope !== 'project' && scope !== 'chat') return true
  if (typeof scopeId !== 'string') return false
  const table = scope === 'project' ? 'projects' : 'conversations'
  return Boolean(await c.get('db').prepare(`SELECT id FROM ${table} WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, scopeId).first())
}
const NO_PLACE = { error: 'scope', message: 'That chat or project no longer exists. Choose another place.' }

/** Notes that a project may have a secret from now on, before the service is asked: then nothing is missed. */
const mayHave = (c: Context<AppContext>, scope: unknown, scopeId: unknown) =>
  scope === 'project' && typeof scopeId === 'string' ? c.get('db').prepare(`UPDATE projects SET had_secrets = 1 WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, scopeId).run() : null

/** Tells the reply that waits for this form. */
const tell = (c: Context<AppContext>, requestId: unknown, answer: string) =>
  typeof requestId === 'string' && requestId && requestId.length <= 200
    ? c
        .get('db')
        .prepare(`INSERT INTO question_answers (id, owner_sub, answers, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET answers = excluded.answers, created_at = excluded.created_at`)
        .bind(requestId, c.get('user').sub, answer, now())
        .run()
    : null

secrets.get('/', async (c) => {
  const projectId = c.req.query('projectId')
  const answer = await askSecrets<SecretList>(c.env, 'list', projectId === undefined ? {} : { scope: 'project', scopeId: projectId })
  // An older project is known from here on, unless a form noted something meanwhile.
  if (projectId && answer.error === undefined && !answer.items.length) await c.get('db').prepare(`UPDATE projects SET had_secrets = 0 WHERE owner_sub = ? AND id = ? AND had_secrets IS NULL`).bind(c.get('user').sub, projectId).run()
  return reply(c, answer.error === undefined ? { ...answer, items: await withPlaces(c, answer.items) } : answer)
})

secrets.post('/', async (c) => {
  const { requestId, ...item } = await bodyOf(c)
  if (!(await placeExists(c, item.scope, item.scopeId))) return privateJson(c, NO_PLACE, 400)
  await mayHave(c, item.scope, item.scopeId)
  const answer = await askSecrets<{ item: Secret }>(c.env, 'add', { item })
  if (answer.error === undefined) await tell(c, requestId, savedAnswer(answer.item))
  return reply(c, answer)
})

// "Decline" in the form of a waiting reply.
secrets.post('/decline', async (c) => {
  await tell(c, (await bodyOf(c)).requestId, DECLINED)
  return privateJson(c, { ok: true })
})

secrets.post('/unlock', async (c) => reply(c, await askSecrets<{ token: string; until: number }>(c.env, 'unlock', { pin: (await bodyOf(c)).pin })))

// A forgotten PIN: all secrets go, and the next one chooses a new PIN.
secrets.post('/reset', async (c) => reply(c, await askSecrets<{ ok: true }>(c.env, 'reset', {})))

// Values that were replaced or deleted, kept sealed only to hide them in what the agent reads.
secrets.post('/forget', async (c) => reply(c, await askSecrets<{ ok: true }>(c.env, 'forget', { token: (await bodyOf(c)).token })))

secrets.post('/:id/reveal', async (c) => reply(c, await askSecrets<{ value: string }>(c.env, 'reveal', { id: c.req.param('id'), token: (await bodyOf(c)).token })))

secrets.patch('/:id', async (c) => {
  const { token, ...changes } = await bodyOf(c)
  if (!(await placeExists(c, changes.scope, changes.scopeId))) return privateJson(c, NO_PLACE, 400)
  await mayHave(c, changes.scope, changes.scopeId)
  return reply(c, await askSecrets<{ item: Secret }>(c.env, 'change', { id: c.req.param('id'), changes, token }))
})

secrets.post('/:id/delete', async (c) => reply(c, await askSecrets<{ ok: true }>(c.env, 'remove', { id: c.req.param('id'), token: (await bodyOf(c)).token })))
