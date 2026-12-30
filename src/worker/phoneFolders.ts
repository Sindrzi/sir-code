// The folders a phone may name for a new chat, a project or a task: those the
// computer knows, and what is below them. The rest is refused when it is named,
// because what is saved is opened later, by a message or by the window.

import { callService, type ServiceEnv } from './service'

type Refusal = { status: 403 | 503; body: { error: string; message: string } }

const refusal = (status: Refusal['status'], message: string): Refusal => ({ status, body: { error: 'folder', message } })

/** Null when the phone may name these folders, else what to answer it. Without the desktop app nothing can be checked. */
export async function refusePhoneFolders(env: ServiceEnv, db: D1Database, owner: string, folders: (string | null | undefined)[]): Promise<Refusal | null> {
  const wanted = [...new Set(folders.map((folder) => folder?.trim()).filter((folder): folder is string => Boolean(folder)))]
  if (!wanted.length) return null
  const rows = await db
    .prepare(`SELECT path AS folder FROM projects WHERE owner_sub = ? AND path != '' UNION SELECT workdir FROM conversations WHERE owner_sub = ? AND workdir != ''`)
    .bind(owner, owner)
    .all<{ folder: string }>()
  const saved = rows.results.map((row) => row.folder.trim())
  for (const folder of wanted) {
    let named: unknown
    try {
      const response = await callService(env, '/workspace/named', { json: { folder, saved }, signal: AbortSignal.timeout(10_000) })
      named = ((await response.json()) as { named?: unknown }).named
    } catch {
      named = undefined
    }
    if (named === 'known') continue
    if (named === 'own') return refusal(403, 'Sir Code keeps its own files there, so a phone cannot use this folder.')
    if (named === 'unknown') return refusal(403, `The computer does not know the folder ${folder} yet. Choose it on the computer first.`)
    return refusal(503, 'The desktop app did not answer, so the folder could not be checked. Try again in a moment.')
  }
  return null
}
