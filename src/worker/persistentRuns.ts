// Persistent work in the database, where a later run of the app finds what this
// one left. Apart from persistent.ts, which ai.ts needs: waking a chat reaches
// every tool, and those need ai.ts.

import { requestHeaders, resolveModel, type ModelTarget } from './ai'
import { bootId, deliverToChat, type TaskRuntime } from './backgroundTasks'
import { cancelResponse, newRun, type PersistentRun } from './persistent'
import { scopedValue } from './scope'

type Row = { reply_id: string; conversation_id: string; model: string; run: string }

export const saveRun = (db: D1Database, owner: string, at: { reply: string; chat: string; model: string }, run: PersistentRun) =>
  db
    .prepare(
      `INSERT INTO persistent_runs (reply_id, owner_sub, conversation_id, model, boot, run) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(reply_id) DO UPDATE SET run = excluded.run, boot = excluded.boot`,
    )
    .bind(at.reply, owner, at.chat, at.model, bootId(), JSON.stringify(run))

const readRun = (json: string): PersistentRun | null => {
  try {
    return { ...newRun(), ...(JSON.parse(json) as PersistentRun) }
  } catch {
    return null
  }
}

/** Takes over the run of a reply that the end of the app cut off; null when there is none. Only one can have it. */
export async function takeRun(db: D1Database, owner: string, reply: string, model: string): Promise<PersistentRun | null> {
  const row = await db.prepare(`DELETE FROM persistent_runs WHERE owner_sub = ? AND reply_id = ? AND model = ? AND boot != ? RETURNING *`).bind(owner, reply, model, bootId()).first<Row>()
  return row ? readRun(row.run) : null
}

/** The work is over: what OpenAI kept of it for the next step is deleted there. */
export async function endRun(db: D1Database, owner: string, reply: string, target: ModelTarget | null, run: PersistentRun): Promise<void> {
  await db.prepare(`DELETE FROM persistent_runs WHERE owner_sub = ? AND reply_id = ?`).bind(owner, reply).run()
  if (!target) return
  // One that still works there has to be stopped before it can go.
  const last = run.responses.at(-1)
  if (run.open && last) await cancelResponse(target, last)
  const base = target.baseUrl.replace(/\/$/, '')
  for (const id of run.responses) await fetch(`${base}/responses/${id}`, { method: 'DELETE', headers: requestHeaders(target), signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
}

const WENT_ON = 'Sir Code was closed while you worked on this task in persistent mode, and is open again. Your work went on meanwhile as far as it needed nothing from this computer. Go on with the task from where it stands: a tool that was cut off may have done part of its work, so look before you repeat it.'

const revived = scopedValue(() => false)
/** Sets the persistent work to go on that an earlier run of the app left, once per run. */
export async function revivePersistent(runtime: TaskRuntime): Promise<void> {
  if (revived.get()) return
  revived.set(true)
  const { env, db, owner } = runtime
  const rows = (await db.prepare(`SELECT * FROM persistent_runs WHERE owner_sub = ? AND boot != ?`).bind(owner, bootId()).all<Row>()).results
  for (const row of rows) {
    const run = readRun(row.run)
    const over = !run || (run.deadline > 0 && run.deadline <= Date.now() && !run.open)
    const chat = await db.prepare(`SELECT 1 FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, row.conversation_id).first()
    if (over || !chat) {
      await endRun(db, owner, row.reply_id, await resolveModel(env, owner, row.model), run ?? newRun())
      continue
    }
    await deliverToChat(runtime, row.conversation_id, { kind: 'task', content: `# Note from the app, not from the person\n${WENT_ON}`, meta: { taskId: row.reply_id, kind: 'persistent', title: 'Persistent work', status: 'completed', summary: '' } })
  }
}
