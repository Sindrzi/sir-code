// The SIR.md and AGENTS.md files of a chat, for /memory and Settings: which are
// loaded, and a small editor for them. The desktop service decides which files
// may be read or written; this only finds the folder.

import { Hono, type Context } from 'hono'

import type { ProjectMemoryInfo } from '../../shared/projectMemory'
import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { askMemoryService, loadProjectMemory, openChatFolders, type ChatFolders } from '../projectMemory'

const OFFLINE = { error: 'offline', message: 'Open the Sir Code desktop app to reach the files on this computer.' }

const clean = (value: string | undefined) => (value && value.length <= 1_000 && !value.includes('\0') ? value.trim() : '')

/** A folder named in a request, or '' when it cannot be one. */
export const folderParam = clean

/** The folders of a chat, and of its project. One that has not started yet names them instead. Undefined: no such chat. */
async function foldersOf(c: Context<AppContext>): Promise<ChatFolders | undefined> {
  const db = c.get('db')
  const owner = c.get('user').sub
  let projectId: string | null = clean(c.req.query('projectId')) || null
  let own: string | null = null
  let draft: string | null = clean(c.req.query('folder')) || null
  const conversationId = clean(c.req.query('conversationId'))
  if (conversationId) {
    const chat = await db
      .prepare(`SELECT workdir, project_id, kind FROM conversations WHERE owner_sub = ? AND id = ?`)
      .bind(owner, conversationId)
      .first<{ workdir: string | null; project_id: string | null; kind: string }>()
    if (!chat) return undefined
    if (chat.kind === 'chat') return { project: null, own: null, draft: null }
    own = chat.workdir?.trim() || null
    draft = null
    projectId = chat.project_id
  } else if (c.req.query('kind') === 'chat') return { project: null, own: null, draft: null }
  const project = projectId ? await db.prepare(`SELECT path FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, projectId).first<{ path: string }>() : null
  return { project: project?.path?.trim() || null, own, draft }
}

const workingFolder = ({ project, own, draft }: ChatFolders) => own ?? draft ?? project

/** The folder the chat works in: its own, else its project's. Undefined: no such chat. */
export async function folderOf(c: Context<AppContext>): Promise<string | null | undefined> {
  const folders = await foldersOf(c)
  return folders && workingFolder(folders)
}

export const projectMemory = new Hono<AppContext>()

projectMemory.get('/', async (c) => {
  const folders = await foldersOf(c)
  if (!folders) return c.json({ error: 'not_found', message: 'That chat is gone.' }, 404)
  const open = await openChatFolders(c.env, folders)
  const memory = await loadProjectMemory(c.env, open.root, open)
  const info: ProjectMemoryInfo = { ...memory, root: workingFolder(folders), project: folders.project, draft: folders.draft, files: memory.files.map(({ content: _, ...file }) => file) }
  return privateJson(c, info)
})

projectMemory.get('/file', async (c) => {
  const folders = await foldersOf(c)
  if (!folders) return c.json({ error: 'not_found', message: 'That chat is gone.' }, 404)
  const { root, project } = await openChatFolders(c.env, folders)
  const answer = await askMemoryService<{ path?: string; content?: string; error?: string }>(c.env, '/read', { root, project, path: clean(c.req.query('path')) }, AbortSignal.timeout(10_000))
  if (!answer) return c.json(OFFLINE, 503)
  if (answer.error) return c.json({ error: 'file', message: answer.error }, 400)
  return privateJson(c, answer)
})

projectMemory.put('/file', async (c) => {
  const folders = await foldersOf(c)
  if (!folders) return c.json({ error: 'not_found', message: 'That chat is gone.' }, 404)
  const { root, project } = await openChatFolders(c.env, folders)
  const input = await c.req.json<{ content?: unknown; previous?: unknown }>().catch(() => ({}) as { content?: unknown; previous?: unknown })
  if (typeof input.content !== 'string') return c.json({ error: 'content', message: 'There is no text to save.' }, 400)
  const answer = await askMemoryService<{ path?: string; error?: string }>(
    c.env,
    '/save',
    { root, project, path: clean(c.req.query('path')), content: input.content, previous: typeof input.previous === 'string' ? input.previous : null },
    AbortSignal.timeout(10_000),
  )
  if (!answer) return c.json(OFFLINE, 503)
  if (answer.error) return c.json({ error: 'file', message: answer.error }, 400)
  return privateJson(c, answer)
})
