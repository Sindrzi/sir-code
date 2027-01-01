// POST /api/shell: a command the person typed themselves with "!". It runs
// through the same local service as the agent's run_command, in the chat's
// folder. There is no approval step: typing the command was the approval.

import { Hono } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { refusePhoneFolders } from '../phoneFolders'
import { callService } from '../service'
import { runTool } from '../tools'

export const shell = new Hono<AppContext>()

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

shell.post('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const input = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const command = text(input.command)
  if (!command || command.length > 4_000) return c.json({ error: 'command', message: 'Type a command after "!".' }, 400)

  // Set by the phone connection, so removing the phone can end it.
  const startedBy = text(input.startedBy).slice(0, 200)
  let folder = text(input.workdir)
  let projectId = text(input.projectId)
  if (text(input.conversationId)) {
    const row = await db
      .prepare(`SELECT workdir, project_id, kind FROM conversations WHERE owner_sub = ? AND id = ?`)
      .bind(owner, text(input.conversationId))
      .first<{ workdir: string | null; project_id: string | null; kind: string }>()
    if (!row) return c.json({ error: 'not_found', message: 'This chat no longer exists.' }, 404)
    if (row.kind === 'chat') return c.json({ error: 'command', message: 'This chat is in Chat mode, without commands. Start a new chat in Code mode for them.' }, 400)
    folder = text(row.workdir)
    projectId = text(row.project_id)
  }
  if (!folder && projectId) {
    const project = await db.prepare(`SELECT path FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, projectId).first<{ path: string }>()
    folder = text(project?.path)
  }
  // A chat has the folder it was given; any other must be one the computer knows.
  if (startedBy && !text(input.conversationId)) {
    const refused = await refusePhoneFolders(c.env, db, owner, [folder])
    if (refused) return c.json(refused.body, refused.status)
  }
  const result = await runTool(c.env, 'run_command', { command, timeout_seconds: 120 }, folder || undefined, owner, { fullAccess: !folder, allowOutside: true, ...(startedBy ? { startedBy } : {}) })
  // A failed command is still an answer; only its text matters here.
  if (result.error) return privateJson(c, { output: result.error, failed: true })
  return privateJson(c, { output: result.output ?? '', failed: false })
})

// POST /api/shell/stop: ends the commands a removed phone started.
shell.post('/stop', async (c) => {
  const input = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const startedBy = text(input.startedBy).slice(0, 200)
  if (!startedBy) return c.json({ error: 'input', message: 'Say whose commands to stop.' }, 400)
  try {
    const response = await callService(c.env, '/tasks/bar', {
      json: { startedBy },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`The file service answered ${response.status}.`)
    return privateJson(c, { ok: true })
  } catch {
    return c.json({ error: 'offline', message: 'The local file service is not running.' }, 503)
  }
})
