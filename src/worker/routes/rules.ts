// The person's permission rules: made in the approval card, kept in Settings →
// Security. Only the app calls this; the agent has no tool for it.

import { Hono, type Context } from 'hono'

import { FILES, isRuleEffect, isRuleScope, type RuleEffect, type RuleScope } from '../../shared/rules'
import { privateJson } from '../auth'
import { id, now } from '../db'
import type { AppContext } from '../env'
import { asRule, chatPlace, checkRule, projectPlace, type StoredRule } from '../rules'

export const rules = new Hono<AppContext>()

const MAX_RULES = 500

rules.get('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const [rows, chats, projects] = await Promise.all([
    db.prepare(`SELECT id, effect, tool, match, scope, place, created_at FROM permission_rules WHERE owner_sub = ? ORDER BY created_at DESC, rowid DESC`).bind(owner).all<StoredRule>(),
    db.prepare(`SELECT id, title AS name FROM conversations WHERE owner_sub = ? AND id IN (SELECT place FROM permission_rules WHERE owner_sub = ? AND scope = 'chat')`).bind(owner, owner).all<{ id: string; name: string }>(),
    db.prepare(`SELECT id, name, path FROM projects WHERE owner_sub = ?`).bind(owner).all<{ id: string; name: string; path: string }>(),
  ])
  const names = new Map([...(chats.results ?? []).map((chat) => [chat.id, chat.name] as const), ...(projects.results ?? []).flatMap((project) => [[`project:${project.id}`, project.name] as const, [project.path, project.name] as const])])
  return privateJson(c, { items: (rows.results ?? []).map((row) => asRule(row, row.place ? (names.get(row.place) ?? row.place) : '')) })
})

type Wanted = { effect: RuleEffect; tool: string; matches: string[]; scope: RuleScope; place: string }

/** The rule in a request, checked; or the message that says what is wrong. */
async function readRule(c: Context<AppContext>, current?: StoredRule): Promise<Wanted | string> {
  const input = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const { effect, tool, scope } = input
  if (!isRuleEffect(effect) || !isRuleScope(scope) || typeof tool !== 'string' || !(tool === FILES || /^\w[\w-]{0,199}$/.test(tool))) return 'Choose what the rule is about.'
  const given = Array.isArray(input.matches) ? input.matches : [input.match ?? '']
  if (!given.length || given.length > 8 || !given.every((match) => typeof match === 'string')) return 'Choose what the rule is about.'
  let place = ''
  if (scope !== 'all') {
    const db = c.get('db')
    const owner = c.get('user').sub
    if (typeof input.conversationId === 'string') {
      const known = await db.prepare(`SELECT id FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, input.conversationId).first()
      if (!known) return 'That chat is gone.'
      place = scope === 'chat' ? input.conversationId : (projectPlace(await chatPlace(db, owner, input.conversationId)) ?? '')
    } else if (scope === 'project' && typeof input.projectId === 'string') {
      const project = await db.prepare(`SELECT path FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, input.projectId).first<{ path: string }>()
      place = project ? (projectPlace({ folder: project.path.trim() || null, projectId: input.projectId }) ?? '') : ''
    } else if (current?.scope === scope) place = current.place
    if (!place) return scope === 'chat' ? 'Make a rule for one chat from its approval card.' : 'Choose a project.'
  }
  const matches: string[] = []
  for (const match of given as string[]) {
    const checked = await checkRule(c.env, { effect, tool, match, scope })
    if ('problem' in checked) return checked.problem
    matches.push(checked.match)
  }
  return { effect, tool, matches, scope, place }
}

rules.post('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const rule = await readRule(c)
  if (typeof rule === 'string') return c.json({ error: 'rule', message: rule }, 400)
  const count = await db.prepare(`SELECT COUNT(*) AS n FROM permission_rules WHERE owner_sub = ?`).bind(owner).first<{ n: number }>()
  if (Number(count?.n ?? 0) + rule.matches.length > MAX_RULES) return c.json({ error: 'rule', message: `There can be ${MAX_RULES} rules. Remove some first.` }, 400)
  await db.batch(
    rule.matches.flatMap((match) => [
      // The newest answer about the same thing replaces the earlier one.
      db.prepare(`DELETE FROM permission_rules WHERE owner_sub = ? AND tool = ? AND match = ? AND scope = ? AND place = ?`).bind(owner, rule.tool, match, rule.scope, rule.place),
      db.prepare(`INSERT INTO permission_rules (id, owner_sub, effect, tool, match, scope, place, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id(), owner, rule.effect, rule.tool, match, rule.scope, rule.place, now()),
    ]),
  )
  return privateJson(c, { ok: true })
})

rules.put('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const current = await db.prepare(`SELECT id, effect, tool, match, scope, place, created_at FROM permission_rules WHERE owner_sub = ? AND id = ?`).bind(owner, c.req.param('id')).first<StoredRule>()
  if (!current) return c.json({ error: 'not_found', message: 'That rule is not there any more.' }, 404)
  const rule = await readRule(c, current)
  if (typeof rule === 'string') return c.json({ error: 'rule', message: rule }, 400)
  await db
    .prepare(`UPDATE permission_rules SET effect = ?, tool = ?, match = ?, scope = ?, place = ? WHERE owner_sub = ? AND id = ?`)
    .bind(rule.effect, rule.tool, rule.matches[0], rule.scope, rule.place, owner, current.id)
    .run()
  return privateJson(c, { ok: true })
})

rules.delete('/:id', async (c) => {
  await c.get('db').prepare(`DELETE FROM permission_rules WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, c.req.param('id')).run()
  return privateJson(c, { ok: true })
})
