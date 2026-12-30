// The goal of a chat: what it is, setting one, and ending it.

import { Hono, type Context } from 'hono'

import { goalError } from '../../shared/goal'
import { plainMentions } from '../../shared/mentions'
import { privateJson } from '../auth'
import { saveMode } from '../chatMode'
import type { AppContext } from '../env'
import { announceGoal, clearGoal, getGoal, personSpeaks, setGoal } from '../goals'
import { replies } from '../replyRegistry'

export const goals = new Hono<AppContext>()

const ownChat = async (c: Context<AppContext>, chat: string) =>
  Boolean(await c.get('db').prepare(`SELECT 1 FROM conversations WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, chat).first())
const missing = (c: Context<AppContext>) => c.json({ error: 'not_found', message: 'That chat is gone.' }, 404)
const shown = async (c: Context<AppContext>, chat: string) => privateJson(c, { goal: await getGoal(c.get('db'), c.get('user').sub, chat) })

goals.get('/:id/goal', async (c) => shown(c, c.req.param('id')))

/** Sets a goal in a chat that is there. A running reply is told; an idle chat starts one. */
goals.put('/:id/goal', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const chat = c.req.param('id')
  const input = await c.req.json<{ condition?: unknown; approvals?: unknown; startedBy?: unknown }>().catch(() => ({}) as Record<string, never>)
  const condition = typeof input.condition === 'string' ? plainMentions(input.condition.replace(/\r\n?/g, '\n')).trim() : ''
  const wrong = goalError(condition)
  if (wrong) return c.json({ error: 'goal', message: wrong }, 400)
  const startedBy = typeof input.startedBy === 'string' ? input.startedBy.slice(0, 200) : ''
  if (startedBy && replies.isBarred(startedBy)) return c.json({ error: 'removed', message: 'This phone was removed.' }, 403)
  if (!(await ownChat(c, chat))) return missing(c)
  if (input.approvals === 'ask') {
    replies.noAuto(chat)
    await saveMode(c.env, db, owner, chat)
  }
  await setGoal(db, owner, chat, condition, startedBy)
  await announceGoal({ env: c.env, db, owner, waitUntil: (promise) => c.executionCtx.waitUntil(promise) }, chat)
  return shown(c, chat)
})

goals.delete('/:id/goal', async (c) => {
  await clearGoal(c.get('db'), c.get('user').sub, c.req.param('id'))
  return shown(c, c.req.param('id'))
})

/** An open window says, again and again, that the person is dictating a message. */
goals.post('/:id/goal/speaking', async (c) => {
  if (!(await ownChat(c, c.req.param('id')))) return missing(c)
  personSpeaks(c.req.param('id'))
  return c.json({ ok: true })
})
