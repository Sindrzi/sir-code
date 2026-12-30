// Projects: a name, a folder and instructions, shared by the chats inside it.
// The folder is what the chat's tools work in; the instructions are added to
// the system prompt, like a repository's AGENTS.md.

import { Hono } from 'hono'

import { MAX_INSTRUCTIONS_CHARS } from '../../shared/config'
import type { Project } from '../../shared/types'
import { privateJson } from '../auth'
import { id, now } from '../db'
import type { AppContext } from '../env'
import { refusePhoneFolders } from '../phoneFolders'
import { dropSecrets } from '../secrets'

export const projects = new Hono<AppContext>()

type Row = Record<string, unknown>

const mapProject = (r: Row): Project => ({
  id: r.id as string,
  name: r.name as string,
  path: (r.path as string) ?? '',
  instructions: (r.instructions as string) ?? '',
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  ...(r.had_secrets === 0 ? { noSecrets: true as const } : {}),
})

/** A cleaned-up name, or an error message. */
function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.replace(/\s+/g, ' ').trim().slice(0, 80)
  return name || null
}

/** An absolute folder path, or an empty string when the project has none. */
function cleanPath(value: unknown): string | null {
  if (value === undefined) return ''
  if (typeof value !== 'string') return null
  const path = value.trim().slice(0, 500)
  return path
}

projects.get('/', async (c) => {
  const rows = await c.get('db').prepare(`SELECT * FROM projects WHERE owner_sub = ? ORDER BY updated_at DESC LIMIT 200`).bind(c.get('user').sub).all()
  return privateJson(c, { items: (rows.results as Row[]).map(mapProject) })
})

projects.post('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const input = await c.req.json<{ name?: unknown; path?: unknown; instructions?: unknown; startedBy?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  const name = cleanName(input.name)
  if (!name) return c.json({ error: 'name', message: 'Give the project a name.' }, 400)
  const folder = cleanPath(input.path)
  if (folder === null) return c.json({ error: 'path', message: 'The folder must be a path.' }, 400)
  const refused = input.startedBy ? await refusePhoneFolders(c.env, db, owner, [folder]) : null
  if (refused) return c.json(refused.body, refused.status)
  const instructions = typeof input.instructions === 'string' ? input.instructions.slice(0, MAX_INSTRUCTIONS_CHARS) : ''
  const t = now()
  const projectId = id()
  await db
    .prepare(`INSERT INTO projects (id, owner_sub, name, path, instructions, created_at, updated_at, had_secrets) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`)
    .bind(projectId, owner, name, folder, instructions, t, t)
    .run()
  return privateJson(c, { project: mapProject({ id: projectId, name, path: folder, instructions, created_at: t, updated_at: t, had_secrets: 0 }) })
})

projects.patch('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const projectId = c.req.param('id')
  const existing = await db.prepare(`SELECT * FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, projectId).first<Row>()
  if (!existing) return c.json({ error: 'not_found', message: 'This project no longer exists.' }, 404)
  const input = await c.req.json<{ name?: unknown; path?: unknown; instructions?: unknown }>().catch(() => ({}) as Record<string, unknown>)

  let name = existing.name as string
  if (input.name !== undefined) {
    const next = cleanName(input.name)
    if (!next) return c.json({ error: 'name', message: 'Give the project a name.' }, 400)
    name = next
  }
  let folder = (existing.path as string) ?? ''
  if (input.path !== undefined) {
    const next = cleanPath(input.path)
    if (next === null) return c.json({ error: 'path', message: 'The folder must be a path.' }, 400)
    folder = next
  }
  let instructions = (existing.instructions as string) ?? ''
  if (input.instructions !== undefined) {
    if (typeof input.instructions !== 'string') return c.json({ error: 'instructions', message: 'Instructions must be text.' }, 400)
    instructions = input.instructions.slice(0, MAX_INSTRUCTIONS_CHARS)
  }
  await db.prepare(`UPDATE projects SET name = ?, path = ?, instructions = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(name, folder, instructions, now(), owner, projectId).run()
  const row = await db.prepare(`SELECT * FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, projectId).first<Row>()
  return privateJson(c, { project: mapProject(row!) })
})

projects.delete('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const projectId = c.req.param('id')
  // Its secrets go first. While they cannot be removed the project stays:
  // without it nobody would find them, and they would work on.
  const dropped = await dropSecrets(c.env, 'project', projectId)
  if (dropped.error !== undefined) {
    const row = await db.prepare(`SELECT had_secrets FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, projectId).first<{ had_secrets: number | null }>()
    if (row?.had_secrets !== 0) return privateJson(c, { error: 'secrets', message: `The project was not deleted, because its secrets could not be. ${dropped.error}` }, 503)
  }
  // The chats are kept, just no longer inside the project.
  await db.batch([
    db.prepare(`UPDATE conversations SET project_id = NULL WHERE owner_sub = ? AND project_id = ?`).bind(owner, projectId),
    db.prepare(`DELETE FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, projectId),
  ])
  return privateJson(c, { ok: true, at: now(), secrets: dropped.error === undefined ? dropped.removed : 0 })
})
