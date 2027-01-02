// Work that goes on after the tool call that started it. Each piece is a row
// in background_tasks; when it ends, whoever started it is told: a chat reads
// the notice in its running reply or is woken for it, a helper gets it in its
// own queue.

import type { AgentMessageMeta } from '../shared/agentMessage'
import type { GoalNoticeMeta } from '../shared/goal'
import type { TaskNoticeMeta } from '../shared/taskNotice'
import type { ChatLaunch } from '../shared/types'
import type { CheckpointRef } from './checkpoints'
import { now, id } from './db'
import type { Env } from './env'
import { askService } from './mcp'
import { opened, pause, replies } from './replyRegistry'
import { scoped, scopedValue } from './scope'
import type { SecretUse } from './secrets'
import { sendToHelper, stopHelper } from './subagents'
import { deliveryPlan, noticeMeta, noticeText, type TaskRecord } from './taskNotice'
import type { AllowOutside, ToolOutcome } from './tools'
import { launchChat, wake, type WakeResult } from './wake'
import { callService } from './service'

/** What delivering needs: the database, the runtime, and a way to outlive the request. */
export type TaskRuntime = { env: Env; db: D1Database; owner: string; waitUntil: (promise: Promise<unknown>) => void }

/** Who starts a task and hears when it ends. */
export type TaskTarget = TaskRuntime & { conversationId: string; subagentId: string | null; replyId: string | null }

const OUTPUT_CHARS = 20_000

// Named on first use: the runtime has no randomness while a module loads.
const boot = scopedValue(() => crypto.randomUUID())
/** Names this run of the app: what carries another name was left by an earlier one. */
export const bootId = (): string => boot.get()

/** Tasks somebody is waiting for right now; their result needs no notice. */
const waiting = scoped(() => new Map<string, number>())
/** Tasks whose result was read a moment before they were marked as ended. */
const collected = scoped(() => new Set<string>())

/**
 * Counts the caller as waiting for a task until the returned function is
 * called, with whether they got the result.
 */
export function waitFor(taskId: string): (got: boolean) => void {
  waiting.set(taskId, (waiting.get(taskId) ?? 0) + 1)
  return (got) => {
    if (got) collected.add(taskId)
    const left = (waiting.get(taskId) ?? 1) - 1
    if (left > 0) waiting.set(taskId, left)
    else waiting.delete(taskId)
  }
}

type Row = Record<string, unknown>
const mapTask = (r: Row): TaskRecord => ({
  id: String(r.id),
  conversationId: String(r.conversation_id),
  subagentId: (r.subagent_id as string | null) ?? null,
  replyId: (r.reply_id as string | null) ?? null,
  kind: r.kind as TaskRecord['kind'],
  title: String(r.title),
  tool: String(r.tool ?? ''),
  status: r.status as TaskRecord['status'],
  output: String(r.output ?? ''),
  exitCode: r.exit_code === null || r.exit_code === undefined ? null : Number(r.exit_code),
  logPath: (r.log_path as string | null) ?? null,
  refId: (r.ref_id as string | null) ?? null,
  startedAt: Number(r.started_at),
  finishedAt: r.finished_at === null || r.finished_at === undefined ? null : Number(r.finished_at),
})

export async function loadTask(db: D1Database, owner: string, taskId: string): Promise<TaskRecord | null> {
  const row = await db.prepare(`SELECT * FROM background_tasks WHERE owner_sub = ? AND id = ?`).bind(owner, taskId).first<Row>()
  return row ? mapTask(row) : null
}

export async function startTask(
  target: Pick<TaskTarget, 'db' | 'owner' | 'conversationId' | 'subagentId' | 'replyId'>,
  task: { kind: TaskRecord['kind']; title: string; tool?: string; refId?: string | null; logPath?: string | null },
): Promise<TaskRecord> {
  const record: TaskRecord = {
    id: `task-${id().slice(0, 8)}`,
    conversationId: target.conversationId,
    subagentId: target.subagentId,
    replyId: target.replyId,
    kind: task.kind,
    title: task.title,
    tool: task.tool ?? '',
    status: 'running',
    output: '',
    exitCode: null,
    logPath: task.logPath ?? null,
    refId: task.refId ?? null,
    startedAt: now(),
    finishedAt: null,
  }
  await target.db
    .prepare(
      `INSERT INTO background_tasks (id, owner_sub, conversation_id, subagent_id, reply_id, kind, title, tool, ref_id, log_path, boot, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(record.id, target.owner, record.conversationId, record.subagentId, record.replyId, record.kind, record.title, record.tool, record.refId, record.logPath, boot.get(), record.startedAt)
    .run()
  return record
}

export type TaskResult = { status: 'done' | 'error' | 'stopped'; output: string; exitCode?: number | null }

/**
 * Records how a task ended and tells whoever started it, once: a task that
 * already ended is left alone, and one somebody is waiting for hands its
 * result to them instead. `tell` is false when they know already (they
 * stopped it), 'later' leaves the notice for the next reply without waking.
 */
export async function finishTask(runtime: TaskRuntime, taskId: string, result: TaskResult, tell: boolean | 'later' = true): Promise<void> {
  const { db, owner } = runtime
  const done = await db
    .prepare(`UPDATE background_tasks SET status = ?, output = ?, exit_code = ?, finished_at = ? WHERE owner_sub = ? AND id = ? AND status = 'running'`)
    .bind(result.status, result.output.slice(0, OUTPUT_CHARS), result.exitCode ?? null, now(), owner, taskId)
    .run()
  const known = waiting.has(taskId) || collected.delete(taskId)
  if (!done.meta.changes || !tell || known) return
  const task = await loadTask(db, owner, taskId)
  if (task) await deliverNotice(runtime, task, tell !== 'later')
}

export async function deliverNotice(runtime: TaskRuntime, task: TaskRecord, wakes = true): Promise<void> {
  if (task.subagentId) await sendToHelper(runtime, task.subagentId, noticeText(task), 'steer', wakes, { kind: 'task', meta: noticeMeta(task) })
  else await deliverToChat(runtime, task.conversationId, { kind: 'task', content: noticeText(task), meta: noticeMeta(task) }, wakes)
}

/**
 * Puts a row the person did not write into a chat and makes sure the model
 * reads it: in the running reply, or by waking the chat when it is idle. With
 * `joins` false the row is only there to start a reply: when it does not, it
 * is taken back, and the result says why.
 */
export async function deliverToChat(
  runtime: TaskRuntime,
  conversationId: string,
  notice: { kind: 'task' | 'message' | 'goal'; content: string; meta: TaskNoticeMeta | AgentMessageMeta | GoalNoticeMeta },
  wakes = true,
  joins = true,
): Promise<WakeResult> {
  const { db, owner } = runtime
  const chat = await db.prepare(`SELECT id FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first()
  if (!chat) return 'gone'
  const messageId = id()
  await db
    .prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at, aside, kind, meta) VALUES (?, ?, ?, 'user', ?, NULL, ?, 0, ?, ?)`)
    .bind(messageId, owner, conversationId, notice.content, now(), notice.kind, JSON.stringify(notice.meta))
    .run()
  if (joins) {
    await reachModel(runtime, conversationId, messageId, notice.kind, wakes)
    return 'ok'
  }
  const result = replies.current(conversationId) ? 'busy' : await wake(runtime, conversationId, messageId)
  if (result !== 'ok') await db.prepare(`DELETE FROM messages WHERE owner_sub = ? AND id = ?`).bind(owner, messageId).run()
  return result
}

/** Takes one steering row; false when someone else already did. */
export const claimSteer = async (db: D1Database, owner: string, steerId: string): Promise<boolean> => {
  const result = await db.prepare(`UPDATE turn_steering SET taken = 1 WHERE owner_sub = ? AND id = ? AND taken = 0`).bind(owner, steerId).run()
  return Boolean(result.meta.changes)
}

/**
 * Whether the person wrote to this reply while it waits for them. Notices from
 * tasks and agents arrive the same way but answer nothing.
 */
export const personSteered = async (db: D1Database, owner: string, replyId: string): Promise<boolean> =>
  Boolean(await db.prepare(`SELECT 1 FROM turn_steering WHERE owner_sub = ? AND reply_id = ? AND taken = 0 AND kind = '' LIMIT 1`).bind(owner, replyId).first())

/** Gets a saved row in front of the model, whichever way the chat allows. */
async function reachModel(runtime: TaskRuntime, conversationId: string, messageId: string, kind: string, wakes: boolean, since?: number): Promise<void> {
  const { db, owner } = runtime
  for (;;) {
    const reply = replies.current(conversationId)
    if (reply) {
      // One that never begins would take the row with it.
      if (reply.opening) {
        await opened(reply)
        continue
      }
      const steerId = id()
      await db
        .prepare(`INSERT INTO turn_steering (id, owner_sub, conversation_id, reply_id, message_id, images, created_at, taken, kind) VALUES (?, ?, ?, ?, ?, '[]', ?, 0, ?)`)
        .bind(steerId, owner, conversationId, reply.replyId, messageId, now(), kind)
        .run()
      // The reply may have ended while the row was written. It clears the
      // registry before it looks for untaken rows, so one side always sees
      // the other; claiming decides which of them acts.
      const plan = deliveryPlan({ replyAlive: !reply.ended, steerTaken: false, replyEnded: reply.ended })
      if (plan === 'steer') return
      if (!(await claimSteer(db, owner, steerId))) return
    }
    if (!wakes) return
    const result = await wake(runtime, conversationId, messageId, since)
    if (result === 'busy') {
      // Another reply started first; this row joins it.
      await pause(20)
      continue
    }
    if (result !== 'ok' && result !== 'gone') await markUndelivered(db, owner, messageId, result)
    return
  }
}

async function markUndelivered(db: D1Database, owner: string, messageId: string, why: 'limit' | 'error') {
  const row = await db.prepare(`SELECT meta FROM messages WHERE owner_sub = ? AND id = ?`).bind(owner, messageId).first<{ meta: string }>()
  if (!row) return
  const meta = { ...(JSON.parse(row.meta || '{}') as TaskNoticeMeta), undelivered: why }
  await db.prepare(`UPDATE messages SET meta = ? WHERE owner_sub = ? AND id = ?`).bind(JSON.stringify(meta), owner, messageId).run()
}

/**
 * Called when a reply has ended: rows that reached it too late to be read
 * start a new reply, unless a Stop came after `since` (replyRegistry's order).
 * The registry entry must be gone by now.
 */
export async function wakeForLeftovers(runtime: TaskRuntime, conversationId: string, replyId: string, wakes: boolean, since?: number): Promise<void> {
  const { db, owner } = runtime
  const rows = (
    await db
      .prepare(`SELECT id, message_id, kind FROM turn_steering WHERE owner_sub = ? AND reply_id = ? AND taken = 0 ORDER BY created_at ASC, rowid ASC`)
      .bind(owner, replyId)
      .all<{ id: string; message_id: string; kind: string }>()
  ).results
  let last: (typeof rows)[number] | null = null
  const at = now()
  for (const [index, row] of rows.entries()) {
    if (!(await claimSteer(db, owner, row.id))) continue
    // A goal's row may no longer start a reply, an older one least of all; any other does.
    if (!last || last.kind === 'goal' || row.kind !== 'goal') last = row
    // It was not read by the reply that just ended, so it belongs after it.
    await db.prepare(`UPDATE messages SET created_at = ? WHERE owner_sub = ? AND id = ?`).bind(at + index, owner, row.message_id).run()
  }
  // Every row is in the history the new reply reads, so one is enough to
  // answer them all.
  if (last && wakes) await reachModel(runtime, conversationId, last.message_id, last.kind, true, since)
}

// ---------------------------------------------------------------------------
// Commands, which live in the desktop service

const OFFLINE = 'The local file service is not running, so commands cannot run. Open the Sir Code desktop app and try again.'

type CommandState = { id: string; state: 'running' | 'exited' | 'killed' | 'timeout'; exitCode: number | null; tail: string; logPath: string; output?: string }

async function service<T>(env: Env, path: string, body?: unknown): Promise<T | null> {
  try {
    const response = await callService(env, `/tasks/${path}`, {
      json: body,
      signal: AbortSignal.timeout(30_000),
    })
    // 404 is an answer: the service is there and does not know the command.
    if (!response.ok && response.status !== 404) return null
    return (await response.json()) as T
  } catch {
    return null
  }
}

export type StartedCommand = { id: string; logPath: string } | { error: string } | { outside: string; keys?: boolean }

/** `checkpoint` is the reply its file changes are kept for; `reads` says there will be none. */
export async function startCommand(
  env: Env,
  input: unknown,
  root: string | undefined,
  opts: { timeoutMs: number; keep: boolean; allowOutside: AllowOutside; full?: boolean; secretUse?: SecretUse; checkpoint?: CheckpointRef; reads?: boolean; chat?: string },
): Promise<StartedCommand> {
  return (await service<StartedCommand>(env, 'start', { input, ...(root ? { root } : {}), ...opts })) ?? { error: OFFLINE }
}

export const extendCommand = (env: Env, commandId: string, timeoutMs: number) => service(env, `${commandId}/extend`, { timeoutMs })
export const stopCommand = (env: Env, commandId: string) => service(env, `${commandId}/stop`, {})
/** Ends an own tool that runs in the background. */
const stopOwnTool = (env: Env, callId: string) => askService(env, '/own-tools/stop', { callId })
const commandState = (env: Env, commandId: string, waitMs = 0) => service<CommandState & { error?: string }>(env, `${commandId}?wait=${waitMs}`)

/** Follows a command to its end. */
export async function followCommand(env: Env, commandId: string): Promise<TaskResult> {
  let missed = 0
  for (;;) {
    const state = await commandState(env, commandId, 15_000)
    if (state && !state.error && state.state !== 'running') {
      const status = state.state === 'killed' ? 'stopped' : state.state === 'exited' && state.exitCode === 0 ? 'done' : 'error'
      return { status, output: state.output ?? state.tail, exitCode: state.exitCode }
    }
    if (state?.error) return { status: 'stopped', output: 'The command was lost when the desktop app restarted.' }
    // The service may be restarting; a long silence means it is gone.
    missed = state ? 0 : missed + 1
    if (missed > 20) return { status: 'stopped', output: 'The desktop app closed while the command was running.' }
    if (!state) await pause(1_500)
  }
}

/** Lets `work` finish on its own and tells the target when it does. */
export function trackTask(runtime: TaskRuntime, taskId: string, work: Promise<TaskResult>): void {
  runtime.waitUntil(
    work
      .catch((error: unknown): TaskResult => ({ status: 'error', output: error instanceof Error ? error.message : String(error) }))
      .then((result) => finishTask(runtime, taskId, result))
      .catch((error) => console.error('Could not report a background task', error)),
  )
}

export const outcomeResult = (outcome: ToolOutcome): TaskResult =>
  outcome.error ? { status: 'error', output: outcome.error } : { status: 'done', output: outcome.output ?? 'Done.' }

// ---------------------------------------------------------------------------
// After a restart

const revived = scopedValue(() => false)

/** Whether a task of this chat still waits to be settled after a restart. */
export const unsettledTasks = async (db: D1Database, owner: string, conversationId: string): Promise<boolean> =>
  Boolean(await db.prepare(`SELECT 1 FROM background_tasks WHERE owner_sub = ? AND conversation_id = ? AND status = 'running' AND boot != ? LIMIT 1`).bind(owner, conversationId, boot.get()).first())

/** Settles what an earlier Worker run left behind, once per run. */
export async function reviveTasks(runtime: TaskRuntime): Promise<void> {
  if (revived.get()) return
  revived.set(true)
  await settleTasks(runtime)
}

/**
 * Ends or follows again every task an earlier run started. A command may
 * still be going in the desktop service and is followed again; anything else
 * lived in memory and is gone. Its notice waits in the chat: starting the app
 * must not set every chat to work.
 */
export async function settleTasks(runtime: TaskRuntime): Promise<void> {
  const { env, db, owner } = runtime
  const rows = (await db.prepare(`SELECT * FROM background_tasks WHERE owner_sub = ? AND status = 'running' AND boot != ?`).bind(owner, boot.get()).all<Row>()).results
  for (const task of rows.map(mapTask)) {
    if (task.kind === 'command' && task.refId) {
      const state = await commandState(env, task.refId)
      if (state && !state.error && state.state !== 'killed') {
        await db.prepare(`UPDATE background_tasks SET boot = ? WHERE owner_sub = ? AND id = ?`).bind(boot.get(), owner, task.id).run()
        trackTask(runtime, task.id, followCommand(env, task.refId))
        continue
      }
    }
    if (task.kind === 'subagent' && task.refId) {
      await db
        .prepare(`UPDATE subagents SET status = 'stopped', activity = '', error = 'The run was interrupted before it finished.', updated_at = ? WHERE owner_sub = ? AND id = ? AND status = 'running'`)
        .bind(now(), owner, task.refId)
        .run()
    }
    await finishTask(runtime, task.id, { status: 'stopped', output: task.kind === 'wait' ? 'The app restarted, so this wait ended. Look whether it happened meanwhile, and wait again if it is still needed.' : 'Interrupted when the app restarted.' }, 'later')
  }
}

// ---------------------------------------------------------------------------
// The tools

const TASK_TOOLS = new Set(['task_output', 'task_stop', 'list_tasks'])
const field = (input: unknown, key: string) => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined)

const ago = (ms: number) => (ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`)
const describe = (task: TaskRecord) => {
  const state = task.status === 'running' ? `running for ${ago(now() - task.startedAt)}` : `${noticeMeta(task).status}${task.exitCode === null ? '' : `, exit code ${task.exitCode}`}`
  return `${task.id} — ${task.kind} — ${task.title.replace(/\s+/g, ' ').slice(0, 120)} — ${state}${task.logPath ? ` — output: ${task.logPath}` : ''}`
}

/** Runs one of the task tools; null for any other name. */
export async function runTaskTool(target: TaskTarget, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (!TASK_TOOLS.has(name)) return null
  const { env, db, owner } = target
  if (name === 'list_tasks') {
    const rows = await db
      .prepare(
        `SELECT * FROM background_tasks WHERE owner_sub = ? AND conversation_id = ? AND subagent_id IS ?
         ORDER BY (status = 'running') DESC, started_at DESC LIMIT 30`,
      )
      .bind(owner, target.conversationId, target.subagentId)
      .all<Row>()
    return { output: rows.results.length ? rows.results.map((row) => `- ${describe(mapTask(row))}`).join('\n') : 'There are no background tasks yet.' }
  }

  const taskId = typeof field(input, 'task_id') === 'string' ? String(field(input, 'task_id')).trim() : ''
  let task = taskId ? await loadTask(db, owner, taskId) : null
  if (!task || task.conversationId !== target.conversationId) return { error: `There is no background task "${taskId}" in this chat. Use list_tasks to see the ids.` }

  if (name === 'task_stop') {
    if (task.status !== 'running') return { output: `Nothing to stop: ${describe(task)}` }
    // Recorded first, so the end this causes is not reported as news.
    await finishTask(target, task.id, { status: 'stopped', output: 'Stopped with task_stop.' }, false)
    if (task.kind === 'command' && task.refId) await stopCommand(env, task.refId)
    if (task.kind === 'tool' && task.refId) await stopOwnTool(env, task.refId)
    if (task.kind === 'subagent' && task.refId) await stopHelper(target, task.refId)
    if (task.kind === 'chat' && task.refId) replies.stop(task.refId)
    return { output: `Stopped ${task.kind} "${task.title}" (${task.id}).` }
  }

  const asked = Number(field(input, 'timeout_seconds'))
  const deadline = Date.now() + (Number.isFinite(asked) && asked > 0 ? Math.min(600, asked) : 30) * 1_000
  if (field(input, 'block') !== false && task.status === 'running') {
    const release = waitFor(task.id)
    try {
      while (task && task.status === 'running' && Date.now() < deadline) {
        await pause(500)
        if (target.replyId && replies.current(target.conversationId)?.stopRequested) break
        task = await loadTask(db, owner, taskId)
      }
    } finally {
      release(false)
    }
    // Ended between the last look and letting go: nobody else was told.
    task = await loadTask(db, owner, taskId)
  }
  if (!task) return { error: 'That task is gone.' }
  let output = task.output
  if (task.status === 'running' && task.kind === 'command' && task.refId) output = (await commandState(env, task.refId))?.tail ?? ''
  const heading = task.status === 'running' ? `${describe(task)}\nIt is still running; you will be notified when it finishes.${output.trim() ? ' Output so far:' : ''}` : describe(task)
  return { output: output.trim() ? `${heading}\n\n${output}` : heading }
}

/** Stops and forgets a chat's tasks, when the chat is deleted. */
export async function dropTasks(env: Env, db: D1Database, owner: string, conversationId: string | null): Promise<void> {
  const where = conversationId ? 'AND conversation_id = ?' : ''
  const bind = conversationId ? [owner, conversationId] : [owner]
  const rows = (await db.prepare(`SELECT kind, ref_id FROM background_tasks WHERE owner_sub = ? ${where} AND status = 'running' AND kind IN ('command', 'tool') AND ref_id IS NOT NULL`).bind(...bind).all<{ kind: string; ref_id: string }>()).results
  await db.batch([
    db.prepare(`DELETE FROM background_tasks WHERE owner_sub = ? ${where}`).bind(...bind),
    db.prepare(`DELETE FROM turn_steering WHERE owner_sub = ? ${where}`).bind(...bind),
  ])
  for (const row of rows) await (row.kind === 'tool' ? stopOwnTool : stopCommand)(env, row.ref_id)
}

// ---------------------------------------------------------------------------
// Other chats

/** Starts the replies of chats the agent created or gave work, and follows each as a task. */
export async function launchChats(target: TaskTarget, launches: ChatLaunch[]): Promise<string[]> {
  const { db, owner } = target
  const lines: string[] = []
  for (const launch of launches) {
    const chat = await db.prepare(`SELECT title FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, launch.conversationId).first<{ title: string }>()
    const title = chat?.title ?? 'Chat'
    const task = await startTask(target, { kind: 'chat', title, refId: launch.conversationId })
    let result = await launchChat(target, launch)
    if (result === 'busy') {
      // It is already replying: the new work joins that reply.
      const messageId = id()
      await db
        .prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at, aside) VALUES (?, ?, ?, 'user', ?, NULL, ?, 0)`)
        .bind(messageId, owner, launch.conversationId, launch.content, now())
        .run()
      await reachModel(target, launch.conversationId, messageId, '', true)
      result = 'ok'
    }
    if (result === 'ok') lines.push(`“${title}”: task id ${task.id}. You will be notified when it finishes.`)
    else {
      const why = result === 'limit' ? "today's reply limit is reached" : 'the reply could not start'
      await finishTask(target, task.id, { status: 'error', output: why }, false)
      lines.push(`“${title}” did not start: ${why}.`)
    }
  }
  return lines
}

/** A reply ended: whoever gave this chat the work hears about it. */
export async function reportChat(runtime: TaskRuntime, conversationId: string, result: TaskResult): Promise<void> {
  const rows = await runtime.db
    .prepare(`SELECT id FROM background_tasks WHERE owner_sub = ? AND kind = 'chat' AND ref_id = ? AND status = 'running'`)
    .bind(runtime.owner, conversationId)
    .all<{ id: string }>()
  for (const row of rows.results) await finishTask(runtime, row.id, result)
}
