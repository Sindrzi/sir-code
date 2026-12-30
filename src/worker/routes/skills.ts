// Skills for the Plugins page and the slash menu: what there is, their text,
// the on/off switches, and packages from GitHub. The desktop service reads and
// writes the folders; installing only saves files, after the person confirmed.

import { Hono, type Context } from 'hono'

import type { SkillList, SkillPackage } from '../../shared/skills'
import { privateJson } from '../auth'
import { now } from '../db'
import type { AppContext } from '../env'
import { askSkillService, loadSkills, parseOff, skillInfo } from '../skills'
import { folderOf } from './projectMemory'

const OFFLINE = { error: 'offline', message: 'Open the Sir Code desktop app to reach the skills on this computer.' }
const GONE = { error: 'not_found', message: 'That chat is gone.' }

export const skills = new Hono<AppContext>()

skills.get('/', async (c) => {
  const root = await folderOf(c)
  if (root === undefined) return c.json(GONE, 404)
  const { skills: entries, service } = await loadSkills(c.env, c.get('db'), c.get('user').sub, root)
  const list: SkillList = {
    skills: entries.map(skillInfo),
    skipped: service?.skipped ?? [],
    root,
    ...(service?.home ? { home: service.home } : {}),
    ...(service ? {} : { offline: true }),
    ...(service?.notOpen ? { notOpen: true } : {}),
  }
  return privateJson(c, list)
})

skills.get('/text', async (c) => {
  const root = await folderOf(c)
  if (root === undefined) return c.json(GONE, 404)
  const { skills: entries, read } = await loadSkills(c.env, c.get('db'), c.get('user').sub, root)
  const entry = entries.find((skill) => skill.id === c.req.query('id'))
  const section = c.req.query('section') || undefined
  if (!entry) return c.json({ error: 'skill', message: 'There is no such skill here any more.' }, 400)
  if (entry.builtin) {
    const part = section ? entry.builtin.sections?.find((item) => item.id === section) : entry.builtin
    return part ? privateJson(c, { content: part.content() }) : c.json({ error: 'skill', message: 'There is no such section.' }, 400)
  }
  try {
    return privateJson(c, { content: (await read!(entry.id, section)).content })
  } catch (error) {
    return c.json({ error: 'skill', message: error instanceof Error ? error.message : 'The skill could not be read.' }, 400)
  }
})

const body = (c: Context<AppContext>) => c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)

async function changeOff(c: Context<AppContext>, change: (off: Set<string>) => void) {
  const db = c.get('db')
  const owner = c.get('user').sub
  const row = await db.prepare(`SELECT skills_off FROM user_settings WHERE owner_sub = ?`).bind(owner).first<{ skills_off: string }>()
  const off = new Set(parseOff(row?.skills_off))
  change(off)
  await db
    .prepare(
      `INSERT INTO user_settings (owner_sub, skills_off, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(owner_sub) DO UPDATE SET skills_off = excluded.skills_off, updated_at = excluded.updated_at`,
    )
    .bind(owner, JSON.stringify([...off].slice(-1_000)), now())
    .run()
}

skills.put('/state', async (c) => {
  const { id, on } = await body(c)
  if (typeof id !== 'string' || !id || id.length > 1_200 || typeof on !== 'boolean') return c.json({ error: 'skill', message: 'Choose a skill.' }, 400)
  await changeOff(c, (off) => void (on ? off.delete(id) : off.add(id)))
  return privateJson(c, { id, on })
})

/** One step of a package; the service's own reason when it refuses. */
async function step<T extends object>(c: Context<AppContext>, action: '/look' | '/install' | '/remove', input: unknown) {
  const answer = await askSkillService<T>(c.env, action, input, 90_000)
  if (!answer) return { failed: c.json(OFFLINE, 503) }
  if (answer.error) return { failed: c.json({ error: 'package', message: answer.error }, 400) }
  return { answer }
}

skills.post('/look', async (c) => {
  const { address } = await body(c)
  const { answer, failed } = await step<SkillPackage>(c, '/look', { address: typeof address === 'string' ? address : '' })
  return failed ?? privateJson(c, answer!)
})

skills.post('/install', async (c) => {
  const { address, commit, names } = await body(c)
  const { answer, failed } = await step(c, '/install', { address, commit, names })
  return failed ?? privateJson(c, answer!)
})

skills.post('/remove', async (c) => {
  const { names } = await body(c)
  const { answer, failed } = await step(c, '/remove', { names })
  if (failed) return failed
  // A skill installed again later starts switched on.
  if (Array.isArray(names)) await changeOff(c, (off) => names.forEach((name) => off.delete(`user:${name}`)))
  return privateJson(c, answer!)
})
