// Subagents: helpers a reply can start to work on part of the task.
//
// A subagent is not a throwaway call. It has a row, a transcript, a status and
// a task, and it stays on the chat's list when it goes idle. The reply that
// started it can stop it, resume it, give it another task, queue work or steer
// the run that is in progress, and delete it for good. Its dangerous tools ask
// the person exactly like the parent reply's do, through their own approval
// rows so the app can show which helper is asking.
//
// The run itself is the same model loop as a normal reply: rounds of text and
// tool calls, with the same tools, in the same project. The difference is where
// its output goes: back into its own transcript, and its last answer into the
// parent's hands.

import { DEFAULT_COMPACT_TOKENS,
  CLAUDE_AGENT_ONLY_CHATS,
  DEFAULT_MODEL,
  DEFAULT_SUBAGENT_LIMIT,
  UNLIMITED_SUBAGENTS,
  isSubagentLimit,
  isApprovalMode,
  DEFAULT_EFFORT,
  effortLabel,
  effortNamed,
  isEffortLevel,
  parseClaudeAgentModelId,
  type ApprovalMode,
  type ModelId,
  worksAlone,
} from '../shared/config'
import type { RuleOffer } from '../shared/rules'
import type { Subagent, SubagentDetail, SubagentMessage, SubagentStatus, TokenUsage, ToolCall } from '../shared/types'
import { availableModels, capabilitiesOf, complete, isModelId, missingChatgptModel, resolveModel, type ChatMessage, type ModelTarget } from './ai'
import { AiError, rejection, toldAgent, unusableCalls } from './modelStream'
import { compactPoint, contextSize, longestSummary, rebuilt, reserveOf, sizeOf, squeezed, worthwhile, writeSummary } from './compact'
import { messageNeedsApproval, runMessageTool } from './agentMessages'
import { whyInAuto } from './chatMode'
import { levelsOf, takesLevel } from './modelCatalog'
import { envFor, kindOf, kindOfChat } from './chatTools'
import { chatPlace, judgeCall } from './rules'
import { checkSecrets, planSecrets, USES_SECRETS, type SecretUse } from './secrets'
import { loadProjectMemory, openChatFolders, projectMemoryPrompt } from './projectMemory'
import { finishTask, runTaskTool, startTask, waitFor, type TaskRuntime, type TaskTarget } from './backgroundTasks'
import { runCall, type CallHost } from './callRunner'
import { helperCheckpoint, type CheckpointRef } from './checkpoints'
import { runChatSearchTool } from './chatSearch'
import { id, now } from './db'
import type { Env } from './env'
import { noticeFor, notifyPerson } from './notify'
import { personTime } from './personTime'
import { runHistoryTool } from './history'
import { runUsageTool } from './usage'
import { sideMeter } from './sideUsage'
import { createSpeedMeter, readSpeed, type SpeedMeter } from './speed'
import { runMemoryTool } from './memory'
import { isOwnMaker, loadConnected, NO_CONNECTED, type Connected } from './ownTools'
import { loadSkills, runSkillTool, skillDocs, type SkillContext } from './skills'
import { buildSubagentPrompt, importedPrompt, importedTask } from './prompt'
import { planAllows, planRefusal, planTools, withoutPlanTool } from './planMode'
import { isScheduleTool } from './scheduleTools'
import { toolImageParts } from './mentions'
import { runTool, type ToolImage, type ToolOutcome } from './tools'
import { defaultTimeoutMs } from './callOptions'
import { runPhoneTool } from './phoneJobs'
import { parseToolQuery, toolSearchSemantic } from './toolSearch'
import { availableTools, notHere } from './available'
import { catalogPrompt, META_TOOLS, openToolsResult, searchToolsResult } from './catalogPrompt'
import { scoped } from './scope'
import { waitedCall } from './waitCall'
import {
  activeTools,
  enableTools,
  HELPER_BLOCKED,
  helperAfterCall,
  helperPinned,
  inputOf,
  normalizePinned,
  noteSkills,
  openCategories,
  parseToolState,
  serializeToolState,
  subagentToolState,
  type ToolState,
} from './toolState'

/** How many model rounds one subagent run may take before it reports back. */
const MAX_ROUNDS = 40
/** A tool approval waits this long before it counts as a no. */
const APPROVAL_TIMEOUT = 10 * 60_000
const APPROVAL_POLL = 400
/** How often a run checks whether it was stopped or given a direction. */
const CONTROL_POLL = 250
/** How much of a subagent's transcript goes back into its next round. */
const CONTEXT_MESSAGES = 60
/** How much of it the app shows, newest first. */
const SHOWN_MESSAGES = 500
const MAX_TASK_CHARS = 8_000
const MAX_TITLE_CHARS = 80
const HELPER_PLAN_PROMPT =
  'The chat that started you is in plan mode, so you only read: no edits, no new files, no commands with effects. This overrides every other instruction. Investigate and report your findings as your answer; the chat writes the plan and shows it to the person.'

const SUBAGENT_TOOLS = new Set([
  'spawn_subagent',
  'spawn_history_researcher',
  'list_subagents',
  'send_subagent_message',
  'stop_subagent',
  'resume_subagent',
  'delete_subagent',
  'wait_subagent',
])

export const isSubagentTool = (name: string) => SUBAGENT_TOOLS.has(name)

type SubagentRow = {
  id: string
  owner_sub: string
  conversation_id: string
  parent_id: string | null
  depth: number
  title: string
  task: string
  model: string
  effort: string
  approvals: string
  project_id: string | null
  status: string
  result: string
  error: string
  activity: string
  tool_state?: string
  created_at: number
  updated_at: number
}

type ApprovalRow = { id: string; subagent_id: string; tool: string; input: string; always?: string; secrets?: string; detail?: string; auto?: string; created_at: number }

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')
const field = (input: unknown, key: string) => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined)

const statusOf = (value: string): SubagentStatus =>
  value === 'idle' || value === 'stopped' || value === 'error' || value === 'running' ? value : 'idle'

const parseInput = (value: string): unknown => {
  try {
    return value ? JSON.parse(value) : {}
  } catch {
    return {}
  }
}

const asSubagent = (row: SubagentRow, pending: ApprovalRow | null, queued = 0): Subagent => ({
  id: row.id,
  conversationId: row.conversation_id,
  parentId: row.parent_id ?? null,
  depth: Number(row.depth) || 1,
  title: row.title,
  task: row.task,
  status: statusOf(row.status),
  result: row.result,
  error: row.error,
  model: row.model,
  effort: row.effort ?? '',
  activity: row.activity ?? '',
  queued,
  approvals: isApprovalMode(row.approvals) ? row.approvals : 'ask',
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
  pendingApproval: pending
    ? { id: pending.id, tool: pending.tool, input: parseInput(pending.input), ...(pending.detail ? { detail: pending.detail } : {}), ...(pending.auto ? { auto: pending.auto } : {}), createdAt: Number(pending.created_at), ...(pending.always ? { always: parseInput(pending.always) as RuleOffer } : {}), ...(pending.secrets ? { secrets: parseInput(pending.secrets) as string[] } : {}) }
    : null,
})

const loadRow = (db: D1Database, owner: string, subagentId: string) =>
  db
    .prepare(`SELECT * FROM subagents WHERE owner_sub = ? AND id = ?`)
    .bind(owner, subagentId)
    .first<SubagentRow>()

/** A helper of the chat that calls; one of another chat may reach further, so it stays out of reach. */
const ownRow = async (ctx: ToolContext, subagentId: string) => {
  const row = await loadRow(ctx.db, ctx.owner, subagentId)
  return row?.conversation_id === ctx.conversationId ? row : null
}

/** The open approvals for a set of subagents, newest first, one per subagent. */
const openApprovals = async (db: D1Database, owner: string, ids: string[]) => {
  if (!ids.length) return new Map<string, ApprovalRow>()
  const rows = await db
    .prepare(
      `SELECT id, subagent_id, tool, input, always, secrets, detail, auto, created_at FROM subagent_approvals
       WHERE owner_sub = ? AND decision IS NULL AND subagent_id IN (SELECT value FROM json_each(?))
       ORDER BY created_at ASC`,
    )
    // One value: D1 takes at most 100 of them.
    .bind(owner, JSON.stringify(ids))
    .all<ApprovalRow>()
  const map = new Map<string, ApprovalRow>()
  for (const row of rows.results ?? []) if (!map.has(row.subagent_id)) map.set(row.subagent_id, row)
  return map
}

export async function listSubagents(db: D1Database, owner: string, conversationId: string): Promise<Subagent[]> {
  // A run whose worker died has no way to report back. After a long silence it
  // is shown as stopped rather than working forever.
  await db
    .prepare(
      `UPDATE subagents SET status = 'stopped', error = 'The run was interrupted before it finished.', updated_at = ?
       WHERE owner_sub = ? AND conversation_id = ? AND status = 'running' AND updated_at < ?`,
    )
    .bind(now(), owner, conversationId, now() - 15 * 60_000)
    .run()
  const rows = await db
    .prepare(`SELECT * FROM subagents WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at ASC LIMIT 200`)
    .bind(owner, conversationId)
    .all<SubagentRow>()
  const list = rows.results ?? []
  if (!list.length) return []
  const ids = list.map((row) => row.id)
  const [pending, queued] = await Promise.all([
    openApprovals(db, owner, ids),
    db
      .prepare(`SELECT subagent_id, COUNT(*) AS count FROM subagent_queue WHERE owner_sub = ? AND subagent_id IN (SELECT value FROM json_each(?)) GROUP BY subagent_id`)
      .bind(owner, JSON.stringify(ids))
      .all<{ subagent_id: string; count: number }>(),
  ])
  const waiting = new Map((queued.results ?? []).map((row) => [row.subagent_id, Number(row.count)]))
  return list.map((row) => asSubagent(row, pending.get(row.id) ?? null, waiting.get(row.id) ?? 0))
}

export async function getSubagent(db: D1Database, owner: string, subagentId: string): Promise<SubagentDetail | null> {
  const row = await loadRow(db, owner, subagentId)
  if (!row) return null
  const [pending, messages] = await Promise.all([
    openApprovals(db, owner, [row.id]),
    db
      .prepare(`SELECT id, role, content, meta, created_at FROM subagent_messages WHERE owner_sub = ? AND subagent_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .bind(owner, row.id, SHOWN_MESSAGES + 1)
      .all<{ id: string; role: string; content: string; meta: string; created_at: number }>(),
  ])
  const newest = messages.results ?? []
  const transcript: SubagentMessage[] = newest.slice(0, SHOWN_MESSAGES).reverse().map((message) => {
    const meta = parseInput(message.meta) as Pick<SubagentMessage, 'tools' | 'usage' | 'model'> & { speed?: unknown; interrupted?: boolean; note?: string; notice?: Pick<SubagentMessage, 'kind' | 'meta'> }
    // Notices saved before their card was kept beside them only have the text.
    const speed = readSpeed(meta.speed)
    const notice = meta.notice ?? (message.role === 'user' && isNotice(message.content) ? { kind: message.content.startsWith('# Message') ? ('message' as const) : ('task' as const) } : {})
    return {
      id: message.id,
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: message.content,
      createdAt: Number(message.created_at),
      ...(Array.isArray(meta.tools) && meta.tools.length ? { tools: meta.tools } : {}),
      ...(meta.interrupted ? { interrupted: true } : {}),
      ...(meta.note ? { note: meta.note } : {}),
      ...(speed ? { speed, ...(meta.usage ? { usage: meta.usage } : {}), ...(meta.model ? { model: meta.model } : {}) } : {}),
      ...notice,
    }
  })
  return { subagent: asSubagent(row, pending.get(row.id) ?? null), messages: transcript, ...(newest.length > SHOWN_MESSAGES ? { older: true as const } : {}) }
}

/** The controllers of runs in this isolate, so a stop takes effect at once. */
const controllers = scoped(() => new Map<string, AbortController>())

/** Stops the runs in this isolate, e.g. when their chat is deleted. */
export const abortSubagentRun = (subagentId: string) => controllers.get(subagentId)?.abort()
export const abortAllSubagents = () => {
  for (const controller of controllers.values()) controller.abort()
}

class RunStopped extends Error {}

const halt = async (db: D1Database, owner: string, subagentId: string) => {
  const row = await db.prepare(`SELECT status FROM subagents WHERE owner_sub = ? AND id = ?`).bind(owner, subagentId).first<{ status: string }>()
  if (!row || row.status !== 'running') throw new RunStopped()
}

const setStatus = (db: D1Database, owner: string, subagentId: string, status: SubagentStatus, extra?: { result?: string; error?: string }) =>
  db
    .prepare(`UPDATE subagents SET status = ?, result = COALESCE(?, result), error = COALESCE(?, error), updated_at = ? WHERE owner_sub = ? AND id = ?`)
    .bind(status, extra?.result ?? null, extra?.error ?? null, now(), owner, subagentId)
    .run()

/** Lets a run rest with its answer, unless a message is waiting: looked at in one step, so none arrives in between. */
const rest = async (db: D1Database, owner: string, subagentId: string, result: string): Promise<boolean> =>
  (
    await db
      .prepare(
        `UPDATE subagents SET status = 'idle', result = ?, error = '', activity = '', updated_at = ?
         WHERE owner_sub = ? AND id = ? AND NOT EXISTS (SELECT 1 FROM subagent_queue WHERE owner_sub = subagents.owner_sub AND subagent_id = subagents.id)`,
      )
      .bind(result, now(), owner, subagentId)
      .run()
  ).meta.changes > 0

/**
 * The same for a run that cannot go on itself. With a message waiting the
 * helper stays at work, and the next run starts as this one is cleared away.
 * That run reads the transcript, so the message goes after what was said
 * before anyone read it.
 */
const handOver = (db: D1Database, owner: string, subagentId: string, result: string, error = '') =>
  db.batch([
    db
      .prepare(
        `UPDATE subagent_messages SET created_at = (SELECT MAX(created_at) + 1 FROM subagent_messages WHERE owner_sub = ? AND subagent_id = ?)
         WHERE id IN (SELECT message_id FROM subagent_queue WHERE owner_sub = ? AND subagent_id = ?)`,
      )
      .bind(owner, subagentId, owner, subagentId),
    db
      .prepare(
        `UPDATE subagents SET result = ?, error = ?, activity = '', updated_at = ?,
           status = CASE WHEN EXISTS (SELECT 1 FROM subagent_queue WHERE owner_sub = subagents.owner_sub AND subagent_id = subagents.id) THEN status ELSE 'idle' END
         WHERE owner_sub = ? AND id = ?`,
      )
      .bind(result, error, now(), owner, subagentId),
  ])

/** What the helper is doing now, shown in the app's list. */
const setActivity = (db: D1Database, owner: string, subagentId: string, activity: string) =>
  db.prepare(`UPDATE subagents SET activity = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(activity, now(), owner, subagentId).run()

/** The most helpers this chat may have working at once; -1 is unlimited. */
async function activeLimit(db: D1Database, owner: string): Promise<number> {
  const row = await db.prepare(`SELECT subagent_limit FROM user_settings WHERE owner_sub = ?`).bind(owner).first<{ subagent_limit: number }>()
  const stored = row?.subagent_limit
  return isSubagentLimit(stored) ? stored : DEFAULT_SUBAGENT_LIMIT
}

const runningCount = async (db: D1Database, owner: string, conversationId: string) => {
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM subagents WHERE owner_sub = ? AND conversation_id = ? AND status = 'running'`)
    .bind(owner, conversationId)
    .first<{ count: number }>()
  return Number(row?.count ?? 0)
}

/** The limit reached, or null when a helper may start. 0 means subagents are off. */
const atLimit = async (db: D1Database, owner: string, conversationId: string) => {
  const limit = await activeLimit(db, owner)
  if (limit === UNLIMITED_SUBAGENTS) return null
  return (await runningCount(db, owner, conversationId)) >= limit ? limit : null
}

/** A start refused either because subagents are off or because this chat is full. */
const limitError = (full: number, action: string) =>
  full === 0
    ? 'Subagents are turned off because "Working at once" is 0 in Settings → General → Subagents. Raise it before starting one.'
    : `This chat already has ${full} subagent${full === 1 ? '' : 's'} working, the limit in Settings → General → Subagents. ${action}`

/**
 * Starts a run if there is not one already. `schedule` is the Worker's
 * waitUntil, so the run survives the reply that started it. A nested run has no
 * request of its own and keeps going with the parent run's lifetime.
 */
export function scheduleRun(env: Env, db: D1Database, owner: string, subagentId: string, waitUntil: (promise: Promise<unknown>) => void) {
  if (controllers.has(subagentId)) return
  waitUntil(runSubagent(env, db, owner, subagentId, waitUntil))
}

/** The background task of each run in progress: one row per run, not per helper. */
const runTasks = scoped(() => new Map<string, string>())

/** A row the person did not write says so itself; it is not a direction from them. */
const isNotice = (content: string) => /^# (Background task finished|Message from )/.test(content)

/**
 * Puts a message in a helper's transcript and gets it read: at its next step
 * while it works, or by starting a run when it is idle.
 */
export async function sendToHelper(
  runtime: TaskRuntime,
  subagentId: string,
  content: string,
  mode: 'queue' | 'steer',
  wakes = true,
  notice?: Pick<SubagentMessage, 'kind' | 'meta'>,
): Promise<'sent' | 'started' | 'gone'> {
  const { env, db, owner, waitUntil } = runtime
  const at = now()
  const messageId = id()
  // Each statement looks at the helper itself, in one batch: a run that ends
  // meanwhile either finds the message, or is over and a new one starts.
  const [saved, , woken] = await db.batch([
    db
      .prepare(
        `INSERT INTO subagent_messages (id, owner_sub, subagent_id, role, content, meta, created_at)
         SELECT ?, owner_sub, id, 'user', ?, ?, ? FROM subagents WHERE owner_sub = ? AND id = ? RETURNING id`,
      )
      .bind(messageId, content, notice ? JSON.stringify({ notice }) : '', at, owner, subagentId),
    // It only needs a queue row while a run is going: an idle helper starts a
    // fresh run that reads the transcript, so queueing it too would make it
    // say the same thing twice.
    db
      .prepare(
        `INSERT INTO subagent_queue (id, owner_sub, subagent_id, message_id, content, mode, created_at)
         SELECT ?, owner_sub, id, ?, ?, ?, ? FROM subagents WHERE owner_sub = ? AND id = ? AND status = 'running'`,
      )
      .bind(id(), messageId, content, mode, at, owner, subagentId),
    ...(wakes
      ? [
          db
            .prepare(`UPDATE subagents SET status = 'running', error = '', activity = 'Thinking…', updated_at = ? WHERE owner_sub = ? AND id = ? AND status != 'running' RETURNING id`)
            .bind(at, owner, subagentId),
        ]
      : []),
  ])
  if (!saved.results.length) return 'gone'
  if (!woken?.results.length) return 'sent'
  scheduleRun(env, db, owner, subagentId, waitUntil)
  return 'started'
}

/** Stops a helper's run; whoever asked knows, so nobody is told. */
export async function stopHelper(runtime: TaskRuntime, subagentId: string): Promise<void> {
  const { db, owner } = runtime
  const task = runTasks.get(subagentId)
  if (task) await finishTask(runtime, task, { status: 'stopped', output: '' }, false)
  await setActivity(db, owner, subagentId, '')
  await setStatus(db, owner, subagentId, 'stopped', { error: '' })
  controllers.get(subagentId)?.abort()
}

type RunContext = {
  db: D1Database
  env: Env
  owner: string
  row: SubagentRow
  controller: AbortController
  toolsUsed: { name: string; status: string; error?: string }[]
  /** Text of the round in progress, kept if a stop cuts it off. */
  partial: string
  /** What this helper has opened from the tool catalog; it only grows. */
  toolState: ToolState
  pinned: string[]
  /** Categories the helper's catalog leaves out. */
  hidden: string[]
  smartToolSearch: boolean
  /** The skills of the chat's folder; found when the prompt is built. */
  skills: SkillContext
  /** The chat's reply this run works for; its file changes are undone with it. */
  checkpoint?: CheckpointRef
  /** The tools of the MCP servers this chat's folder has. */
  mcp: Connected
  /** Messages this run has sent to other agents. */
  messages: { sent: number }
  /** Counts what each of this run's requests spent. */
  /** null: a request that was stopped before its API said what it used. */
  spent: (usage: TokenUsage | null) => Promise<void>
  /** Measures the answer being worked on. */
  speed: SpeedMeter
  waitUntil: (promise: Promise<unknown>) => void
}

/** What a helper's catalog leaves out: chats and schedules always, helpers at the deepest level. */
const hiddenFor = (depth: number, max: number) => ['chats', 'schedules', 'own-tools', ...(depth < max ? [] : ['subagents'])]

const saveToolState = async (ctx: RunContext, next: ToolState) => {
  if (serializeToolState(next) === serializeToolState(ctx.toolState)) return
  ctx.toolState = next
  await ctx.db.prepare(`UPDATE subagents SET tool_state = ? WHERE owner_sub = ? AND id = ?`).bind(serializeToolState(next), ctx.owner, ctx.row.id).run()
}

/** Runs open_tools or search_tools for a helper; null for any other tool. */
const runCatalogTool = async (ctx: RunContext, name: string, input: unknown): Promise<ToolOutcome | null> => {
  if (name === 'search_tools') {
    const parsed = parseToolQuery(input)
    await ctx.mcp.prepare()
    const semantic = 'error' in parsed ? null : await toolSearchSemantic(ctx.env, parsed, ctx.smartToolSearch, [...skillDocs(ctx.skills.skills), ...ctx.mcp.docs])
    const found = searchToolsResult(input, ctx.toolState.order, { hidden: ctx.hidden, semantic, skills: ctx.skills.skills, mcp: ctx.mcp, env: ctx.env })
    await saveToolState(ctx, enableTools(ctx.toolState, found.tools, ctx.mcp.categories))
    return found.error ? { error: found.error } : { output: found.output }
  }
  if (name !== 'open_tools') return null
  const requested = field(input, 'categories')
  const asked = Array.isArray(requested) ? requested.filter((id): id is string => typeof id === 'string').map((id) => id.trim().toLowerCase()) : []
  let chromeWhy: string | null = null
  if (asked.includes('chrome')) {
    const status = await runTool(ctx.env, 'browser_status', {}, undefined, ctx.owner).catch((error: unknown) => ({ error: String(error) }) as ToolOutcome)
    if (status.error) chromeWhy = status.error
    else if (/not connected/i.test(status.output ?? '')) chromeWhy = status.output ?? 'The browser extension is not connected.'
  }
  await ctx.mcp.prepare(requested)
  const opened = openToolsResult(requested, {
    skills: ctx.skills.skills,
    mcp: ctx.mcp,
    env: ctx.env,
    unavailable: (id) =>
      HELPER_BLOCKED(id)
        ? 'Helpers cannot manage chats or scheduled tasks.'
        : ctx.hidden.includes(id)
          ? 'This helper is at the deepest level allowed and cannot start more helpers.'
          : id === 'chrome'
            ? chromeWhy
            : ctx.mcp.unavailable(id),
  })
  await saveToolState(ctx, noteSkills(openCategories(ctx.toolState, opened.open, ctx.mcp.categories), { open: opened.skills }))
  return opened.error ? { error: opened.error } : { output: opened.output }
}

const addMessage = (db: D1Database, owner: string, subagentId: string, role: 'user' | 'assistant', content: string, meta?: unknown) =>
  db
    .prepare(`INSERT INTO subagent_messages (id, owner_sub, subagent_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(id(), owner, subagentId, role, content, meta ? JSON.stringify(meta) : '', now())
    .run()

/** Reads and removes the follow-ups of one kind, oldest first. */
const takeQueue = async (db: D1Database, owner: string, subagentId: string, mode: 'queue' | 'steer') => {
  const rows = await db
    .prepare(`SELECT id, content FROM subagent_queue WHERE owner_sub = ? AND subagent_id = ? AND mode = ? ORDER BY created_at ASC, rowid ASC`)
    .bind(owner, subagentId, mode)
    .all<{ id: string; content: string }>()
  const list = rows.results ?? []
  for (const row of list) {
    await db.prepare(`DELETE FROM subagent_queue WHERE owner_sub = ? AND id = ?`).bind(owner, row.id).run()
  }
  return list.map((row) => row.content)
}

/** What is kept beside an answer. The next one is measured from here on. */
const answerMeta = (ctx: RunContext, model: string) => {
  const [speed, usage] = [ctx.speed.result(), ctx.speed.spent()]
  ctx.speed = createSpeedMeter()
  return { ...(ctx.toolsUsed.length ? { tools: ctx.toolsUsed } : {}), model, speed, ...(usage ? { usage } : {}) }
}

const directionMessage = (content: string): ChatMessage => ({
  role: 'user',
  content: isNotice(content)
    ? content
    : [
        '# Direction change from the person',
        'While you were working, the person changed the direction of this task. Apply it from now on. Do not restart work that is already finished, and do not mention this note.',
        '',
        content,
      ].join('\n'),
})

/**
 * Takes the mode the person chose for the chat since the last look. A helper
 * that plans stays in Plan: its tools and its task were chosen for that.
 */
const takeMode = async (ctx: RunContext): Promise<ApprovalMode> => {
  if (ctx.row.approvals !== 'plan') {
    const row = await ctx.db.prepare(`SELECT approvals FROM subagents WHERE owner_sub = ? AND id = ?`).bind(ctx.owner, ctx.row.id).first<{ approvals: string }>()
    ctx.row.approvals = row?.approvals === 'auto' || row?.approvals === 'all' ? row.approvals : 'ask'
  }
  return ctx.row.approvals as ApprovalMode
}

/** A helper's card may be in a chat that is not on the screen. */
const tellPerson = async (ctx: RunContext, tool: string) => {
  const chat = await ctx.db.prepare(`SELECT title FROM conversations WHERE owner_sub = ? AND id = ?`).bind(ctx.owner, ctx.row.conversation_id).first<{ title: string }>()
  await notifyPerson(ctx.env, { kind: 'approval', conversationId: ctx.row.conversation_id, ...noticeFor('approval', chat?.title ?? '', `${tool} (helper)`) })
}

/** Waits for the person's answer to one dangerous tool call; 'mode' when they changed the mode it was asked in. */
const waitForApproval = async (ctx: RunContext, approvalId: string, asked: ApprovalMode): Promise<'approve' | 'deny' | 'mode'> => {
  const over = personTime(ctx.env, APPROVAL_TIMEOUT)
  while (!(await over())) {
    if (ctx.controller.signal.aborted) return 'deny'
    await halt(ctx.db, ctx.owner, ctx.row.id)
    const row = await ctx.db
      .prepare(`SELECT decision FROM subagent_approvals WHERE owner_sub = ? AND id = ?`)
      .bind(ctx.owner, approvalId)
      .first<{ decision: string | null }>()
    if (row?.decision === 'approve') return 'approve'
    if (row?.decision === 'deny') return 'deny'
    if ((await takeMode(ctx)) !== asked) return 'mode'
    await new Promise((resolve) => setTimeout(resolve, APPROVAL_POLL))
  }
  return 'deny'
}

const runOneTool = async (ctx: RunContext, name: string, input: unknown, secretUse: SecretUse): Promise<ToolOutcome> => {
  // The popup and the plan belong to the chat's reply; a helper can hold
  // neither open.
  if (name === 'ask_questions') {
    return { error: 'A subagent cannot ask the person questions. Decide with what you have, or say which assumption you made.' }
  }
  if (name === 'request_secret') {
    return { error: 'A subagent cannot ask the person for a secret. Report which one is missing, with its name and what it is for; the chat that started you can ask.' }
  }
  if (name === 'present_plan') {
    return { error: 'A subagent cannot present a plan. Report your findings; the chat that started you writes the plan.' }
  }
  if (name === 'todo_write') {
    return { error: 'A subagent cannot write the chat plan. Keep your steps in your own reasoning and report the result.' }
  }
  const [project, chat] = await Promise.all([
    ctx.row.project_id
      ? ctx.db
          .prepare(`SELECT path FROM projects WHERE owner_sub = ? AND id = ?`)
          .bind(ctx.owner, ctx.row.project_id)
          .first<{ path: string }>()
      : null,
    ctx.db
      .prepare(`SELECT workdir, kind FROM conversations WHERE owner_sub = ? AND id = ?`)
      .bind(ctx.owner, ctx.row.conversation_id)
      .first<{ workdir: string | null; kind: string }>(),
  ])
  // The same folder rule as the chat: its own, else the project's, else the
  // whole computer. A helper cannot ask the person, so outside Auto a path beyond it is a
  // refusal it has to report.
  const workdir = kindOf(chat?.kind) === 'chat' ? null : (typeof chat?.workdir === 'string' && chat.workdir.trim() ? chat.workdir.trim() : '') || project?.path?.trim() || null
  const depths = await maxDepth(ctx.db, ctx.owner)
  const target: TaskTarget = {
    env: ctx.env,
    db: ctx.db,
    owner: ctx.owner,
    conversationId: ctx.row.conversation_id,
    subagentId: ctx.row.id,
    replyId: null,
    waitUntil: ctx.waitUntil,
  }
  const auto = !secretUse.asks
    const everywhere = ctx.row.approvals === 'all'
  const refused = (path: string, keys = false) => keys
    ? `${path} is outside this chat's folder, where Sir Code keeps its own keys and settings. A subagent cannot ask the person for permission, so leave it alone, or report what you need.`
    : `${path} is outside this chat's folder, and a subagent cannot ask the person for permission. Work inside the folder, or report what you need.`
  const exec: CallHost['exec'] = async (name, input, { timeoutMs, released, full, saving, callId }) => {
    if (isScheduleTool(name)) return { error: 'Helpers cannot manage scheduled tasks. Put it in your report; the chat can do it.' }
    const local =
      (await ctx.mcp.run(name, input, { timeoutMs, full, plan: ctx.row.approvals === 'plan', released, signal: ctx.controller.signal, secretUse, callId })) ??
      (await runSkillTool(ctx.skills, name, input)) ??
      (await runMemoryTool(ctx.db, ctx.owner, name, input)) ??
      (await runTaskTool(target, name, input)) ??
      (await runMessageTool(target, { kind: 'subagent', id: ctx.row.id, conversationId: ctx.row.conversation_id, approvals: ctx.row.approvals }, ctx.messages, name, input)) ??
      (await runHistoryTool(ctx.db, ctx.owner, ctx.row.conversation_id, name, input)) ??
      (await runChatSearchTool(ctx.db, ctx.owner, ctx.row.conversation_id, name, input)) ??
      (await runUsageTool(ctx.db, ctx.owner, name, input, { env: ctx.env, conversationId: ctx.row.conversation_id })) ??
      (await runSubagentTool({ ...nested, released }, name, input)) ??
      (await runPhoneTool(ctx.env, name, input, { chat: ctx.row.conversation_id, timeoutMs: timeoutMs ?? defaultTimeoutMs(name), signal: ctx.controller.signal }))
    if (local) return local
    const outcome = await runTool(ctx.env, name, input, workdir ?? undefined, ctx.owner, { chat: ctx.row.conversation_id, fullAccess: !workdir, ...(auto ? { allowOutside: everywhere ? true : ('auto' as const), auto } : {}), full, timeoutMs, memoryKey: ctx.row.id, checkpoint: ctx.checkpoint, saving, ...(USES_SECRETS.has(name) ? { secretUse } : {}) })
    return outcome.outside ? { error: refused(outcome.outside, outcome.outsideKeys) } : outcome
  }
  const nested: ToolContext = {
    db: ctx.db,
    env: ctx.env,
    owner: ctx.owner,
    conversationId: ctx.row.conversation_id,
    depth: Number(ctx.row.depth) || 1,
    maxDepth: depths,
    model: ctx.row.model || DEFAULT_MODEL,
    effort: ctx.row.effort,
    approvals: isApprovalMode(ctx.row.approvals) ? ctx.row.approvals : 'ask',
    projectId: ctx.row.project_id,
    parentId: ctx.row.id,
    waitUntil: ctx.waitUntil,
  }
  const outcome = await runCall(
    {
      target,
      folder: workdir,
      secretUse,
      checkpoint: ctx.checkpoint,
      stopped: () => ctx.controller.signal.aborted,
      paused: () => false,
      detached: () => false,
      setDetachable: () => {},
      exec,
      auto,
      askOutside: async (path, _input, keys) => ({ refusal: refused(path, keys) }),
    },
    name,
    input,
  )
  if (outcome.backgrounded) await saveToolState(ctx, openCategories(ctx.toolState, ['tasks']))
  if (outcome.skillRead) await saveToolState(ctx, noteSkills(ctx.toolState, { read: [outcome.skillRead] }))
  return outcome
}

async function maxDepth(db: D1Database, owner: string): Promise<number> {
  const row = await db.prepare(`SELECT subagent_depth FROM user_settings WHERE owner_sub = ?`).bind(owner).first<{ subagent_depth: number }>()
  return Math.max(0, Math.min(4, Number(row?.subagent_depth ?? 1) || 0))
}

/** When the chat of a helper was imported, if the helper came with it; 0 for one that was started here. */
async function importOf(db: D1Database, owner: string, row: Pick<SubagentRow, 'conversation_id' | 'created_at'>): Promise<number> {
  const chat = await db.prepare(`SELECT imported_at FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, row.conversation_id).first<{ imported_at: number }>()
  const importedAt = Number(chat?.imported_at ?? 0)
  return row.created_at < importedAt ? importedAt : 0
}

/** The system prompt a subagent starts with: shared behavior and tools, its task. */
async function systemPrompt(env: Env, db: D1Database, owner: string, row: SubagentRow, max: number, order: string[], importedAt: number): Promise<{ text: string; skills: SkillContext; mcp: Connected }> {
  // The person's own directions (language, tone, tool habits) apply here too.
  const settings = await db.prepare(`SELECT instructions FROM user_settings WHERE owner_sub = ?`).bind(owner).first<{ instructions: string }>()
  const [project, chat] = await Promise.all([
    row.project_id
      ? db
          .prepare(`SELECT name, path, instructions FROM projects WHERE owner_sub = ? AND id = ?`)
          .bind(owner, row.project_id)
          .first<{ name: string; path: string; instructions: string }>()
      : null,
    db.prepare(`SELECT workdir, kind FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, row.conversation_id).first<{ workdir: string | null; kind: string }>(),
  ])
  const chatOnly = kindOf(chat?.kind) === 'chat'
  const own = !chatOnly && typeof chat?.workdir === 'string' && chat.workdir.trim() ? chat.workdir.trim() : ''
  const folder = own || (chatOnly ? '' : project?.path?.trim()) || ''
  const open = await openChatFolders(env, { project: (!chatOnly && project?.path?.trim()) || null, own: own || null })
  const [memory, skills, mcp] = await Promise.all([loadProjectMemory(env, open.root, { ...open, reply: row.id }), loadSkills(env, db, owner, folder || null), loadConnected(env, folder || null)])
  const target = row.model ? await resolveModel(env, owner, row.model) : null
  const text = buildSubagentPrompt({
    model: target?.name ?? target?.model,
    task: importedAt ? null : row.task,
    depth: Number(row.depth) || 1,
    maxDepth: max,
    instructions: settings?.instructions ?? '',
    project: project ? { name: project.name, path: project.path, instructions: project.instructions } : null,
    projectMemory: projectMemoryPrompt(memory),
    chat: row.conversation_id,
    workdir: folder ? { path: folder, source: own ? 'chat' : 'project' } : null,
    catalog: catalogPrompt(order, { hidden: hiddenFor(Number(row.depth) || 1, max), mcp: mcp.categories, env }),
    env,
    skills: skills.skills,
  })
  return { text, skills, mcp }
}

/**
 * Runs one subagent until it answers, is stopped, or fails. Its transcript is
 * saved as it goes, so the app can show the session while it works.
 */
export async function runSubagent(env: Env, db: D1Database, owner: string, subagentId: string, waitUntil: (promise: Promise<unknown>) => void): Promise<void> {
  if (controllers.has(subagentId)) return
  // Registered before the first await, so two schedules of the same helper
  // cannot both start it.
  const controller = new AbortController()
  controllers.set(subagentId, controller)
  // A message that arrived as the run ended set the helper to work, and could not start it while this one was here.
  const goOn = async () => {
    if (!controllers.has(subagentId) && (await loadRow(db, owner, subagentId))?.status === 'running') scheduleRun(env, db, owner, subagentId, waitUntil)
  }
  try {
    await runToEnd(env, db, owner, subagentId, waitUntil, controller)
    await goOn()
  } catch (error) {
    // Once a run is under way it clears up after itself.
    if (controllers.get(subagentId) !== controller) {
      await goOn()
      throw error
    }
    await startFailed({ env, db, owner, waitUntil }, subagentId, error).catch((failure) => console.error('Could not report a helper that did not start', failure))
  }
}

/** Ends a run that broke before its work began, so the helper can be started again. */
async function startFailed(runtime: TaskRuntime, subagentId: string, error: unknown): Promise<void> {
  const { db, owner } = runtime
  const taskId = runTasks.get(subagentId)
  controllers.delete(subagentId)
  runTasks.delete(subagentId)
  console.error('A helper could not start', error)
  const said = `It could not start: ${error instanceof Error ? error.message : String(error)}`
  const row = await loadRow(db, owner, subagentId)
  if (row?.status !== 'running') {
    // Stopped or deleted meanwhile: whoever did that knows.
    if (taskId) await finishTask(runtime, taskId, { status: 'stopped', output: '' }, false)
    return
  }
  await setActivity(db, owner, subagentId, '')
  await setStatus(db, owner, subagentId, 'error', { error: said })
  // Whoever started it waits for news, also when the task was not even written down.
  const task = taskId ?? (await startTask({ db, owner, conversationId: row.conversation_id, subagentId: row.parent_id, replyId: null }, { kind: 'subagent', title: row.title, refId: subagentId })).id
  await finishTask(runtime, task, { status: 'error', output: said })
}

async function runToEnd(app: Env, db: D1Database, owner: string, subagentId: string, waitUntil: (promise: Promise<unknown>) => void, controller: AbortController): Promise<void> {
  const row = await loadRow(db, owner, subagentId)
  if (!row || row.status !== 'running') {
    controllers.delete(subagentId)
    return
  }
  const env = envFor(app, await kindOfChat(db, owner, row.conversation_id), row.conversation_id)
  const pinnedRow = await db
    .prepare(`SELECT pinned_tools, smart_tool_search, compact_at FROM user_settings WHERE owner_sub = ?`)
    .bind(owner)
    .first<{ pinned_tools: string; smart_tool_search: number; compact_at: number }>()
  const ctx: RunContext = {
    db,
    env,
    owner,
    row,
    controller,
    toolsUsed: [],
    partial: '',
    toolState: parseToolState(row.tool_state ?? ''),
    skills: { skills: [] },
    mcp: NO_CONNECTED,
    pinned: normalizePinned(pinnedRow?.pinned_tools ?? '[]'),
    hidden: [],
    smartToolSearch: Number(pinnedRow?.smart_tool_search ?? 1) !== 0,
    checkpoint: await helperCheckpoint(db, owner, row),
    messages: { sent: 0 },
    spent: async () => {},
    speed: createSpeedMeter(),
    waitUntil,
  }
  // This run, as a task: its end is news for the chat, or for the helper that
  // started this one.
  const runtime: TaskRuntime = { env, db, owner, waitUntil }
  const task = await startTask(
    { db, owner, conversationId: row.conversation_id, subagentId: row.parent_id, replyId: null },
    { kind: 'subagent', title: row.title, refId: subagentId },
  )
  runTasks.set(subagentId, task.id)
  // A helper may run on a model from a connected API, not only a built-in one.
  const gone = await missingChatgptModel(env, owner, row.model)
  const model = gone ? null : ((await resolveModel(env, owner, row.model)) ?? (await resolveModel(env, owner, DEFAULT_MODEL)))
  if (!model) {
    const error = gone ?? 'The model this helper uses is no longer connected.'
    await setStatus(db, owner, subagentId, 'error', { error })
    controllers.delete(subagentId)
    runTasks.delete(subagentId)
    await finishTask(runtime, task.id, { status: 'error', output: error })
    return
  }
  ctx.spent = sideMeter(env, db, owner, { conversationId: row.conversation_id, kind: 'helper', refId: subagentId, title: row.title, model: model.id, effort: row.effort })
  ctx.row.approvals = isApprovalMode(row.approvals) ? row.approvals : 'ask'
  let answer = ''
  /** It was told something since that answer. */
  let behind = false
  const keepAnswer = async (text: string) => {
    answer = text
    behind = false
    await addMessage(db, owner, subagentId, 'assistant', text, answerMeta(ctx, model.id))
    // It is saved, so a stop from here on has nothing left to keep.
    ctx.partial = ''
  }

  try {
    await setActivity(db, owner, subagentId, 'Thinking…')
    const max = await maxDepth(db, owner)
    ctx.hidden = hiddenFor(Number(row.depth) || 1, max)
    ctx.pinned = helperPinned(ctx.pinned, ctx.hidden)
    // A row without text is a note for the person.
    const history = await db
      .prepare(`SELECT id, role, content, created_at FROM subagent_messages WHERE owner_sub = ? AND subagent_id = ? AND content != '' ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .bind(owner, subagentId, CONTEXT_MESSAGES)
      .all<{ id: string; role: string; content: string; created_at: number }>()
    const recent = history.results ?? []
    // A queued message is in the transcript already, so a run that starts now
    // has it in its history. Its queue row is only a signal for the run that
    // was going when it arrived; dropping the covered rows stops the same
    // message from being said twice.
    if (recent.length) {
      const marks = recent.map(() => '?').join(', ')
      await db
        .prepare(`DELETE FROM subagent_queue WHERE owner_sub = ? AND subagent_id = ? AND message_id IN (${marks})`)
        .bind(owner, subagentId, ...recent.map((item) => item.id))
        .run()
    }
    const abilities = await capabilitiesOf(env, model)
    const seesImages = abilities?.images ?? false
    const importedAt = await importOf(db, owner, row)
    const system = await systemPrompt(env, db, owner, row, max, ctx.toolState.order, importedAt)
    ctx.skills = system.skills
    ctx.mcp = system.mcp
    const messages: ChatMessage[] = [
      { role: 'system', content: system.text },
      ...(ctx.row.approvals === 'plan' ? [{ role: 'system', content: HELPER_PLAN_PROMPT } as ChatMessage] : []),
      ...(importedAt ? [{ role: 'system', content: importedPrompt(importedAt) } as ChatMessage] : []),
      ...(importedAt && row.task && !recent.some((item) => item.role === 'user' && item.content === row.task) ? [{ role: 'user', content: importedTask(row.task) } as ChatMessage] : []),
      ...recent
        .reverse()
        .map((item): ChatMessage => (item.role === 'assistant' ? { role: 'assistant', content: item.content } : { role: 'user', content: item.created_at < importedAt ? importedTask(item.content) : item.content })),
    ]

    const unusable = unusableCalls(abilities?.name ?? model.model)
    // As in a chat: before the window is full, the helper's model sums up its own work and goes on from there.
    const window = abilities?.context ?? 0
    const limit = compactPoint(Number(pinnedRow?.compact_at) || DEFAULT_COMPACT_TOKENS, window)
    const size = contextSize(() => helperTools(ctx))
    /** The newest message with work for it, which stays word for word, as directions do. */
    let task = messages.findLast((message) => message.role === 'user')
    const said = new Set<ChatMessage>()
    let compactAgainAt = 0
    let refusedFull = false
    const compact = async (full = false): Promise<boolean> => {
      const tokens = size.now(messages)
      if (!full && (tokens <= limit || tokens < compactAgainAt)) return false
      const front = messages.slice(0, messages.findIndex((message) => message.role !== 'system'))
      const turn = task && messages.includes(task) ? [task] : []
      if (!turn.length || sizeOf(messages) - sizeOf(front) - sizeOf(turn) < (full ? 200 : worthwhile(limit))) return false
      await setActivity(db, owner, subagentId, 'Compacting its context…')
      try {
        const text = await writeSummary(env, {
          model, messages, tools: helperTools(ctx), effort: ctx.row.effort || undefined, session: subagentId, signal: controller.signal,
          room: window && Math.round((window - Math.min(20_000, Math.round(reserveOf(window) * 0.6))) * (full ? 0.8 : 1)),
          longest: longestSummary(limit),
          inputOf: (name) => inputOf(name, [...availableTools(ctx.env), ...META_TOOLS], ctx.mcp),
          spent: ctx.spent,
        })
        messages.splice(0, Infinity, ...rebuilt({ messages, lead: front, summary: { role: 'user', content: `# Your work so far\nA summary of what was said and done before the messages below.\n\n${text}` }, turn, said, room: Math.round(limit / 4) }))
      } catch (error) {
        await halt(db, owner, subagentId)
        compactAgainAt = tokens + worthwhile(limit)
        if (!full && !(window && tokens > window - 2_000)) return false
        const less = squeezed(messages, Math.round(Math.min(tokens, window || tokens) * 0.6))
        if (sizeOf(less) >= sizeOf(messages)) return false
        messages.splice(0, Infinity, ...less, ...(less.some((message) => message.content === task!.content) ? [] : turn))
        size.reset()
        return true
      }
      size.reset()
      compactAgainAt = size.now(messages) + worthwhile(limit)
      return true
    }
    for (let round = 0; round < MAX_ROUNDS; round++) {
      await halt(db, owner, subagentId)
      await setActivity(db, owner, subagentId, 'Thinking…')
      for (const content of await takeQueue(db, owner, subagentId, 'steer')) {
        const direction = directionMessage(content)
        said.add(direction)
        messages.push(direction)
      }
      await compact()
      await halt(db, owner, subagentId)

      ctx.partial = ''
      let text = ''
      let calls: Awaited<ReturnType<typeof collectRound>>['calls'] = []
      let result: Awaited<ReturnType<typeof collectRound>>
      try {
        result = await collectRound(ctx, model, messages)
      } catch (error) {
        if (!(error instanceof AiError && error.code === 'context_full') || ctx.partial.trim() || refusedFull) throw error
        refusedFull = true
        if (!(await compact(true))) throw error
        continue
      }
      refusedFull = false
      if (result.usage) size.counted(result.usage, messages)
      text = result.text
      calls = result.calls
      const { wire } = result
      await halt(db, owner, subagentId)

      if (calls.length) {
        messages.push({
          role: 'assistant',
          content: text,
          ...(wire ? { wire } : {}),
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.name, arguments: typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {}) },
          })),
        })
        const roundImages: ToolImage[] = []
        for (const asked of calls) {
          if (asked.status === 'error') {
            ctx.toolsUsed.push({ name: asked.name, status: 'error', error: asked.error })
            messages.push({ role: 'tool', tool_call_id: asked.id, content: rejection(asked), failed: true })
            continue
          }
          const call = { ...asked, input: ctx.mcp.callInput(asked.name, asked.input) }
          await halt(db, owner, subagentId)
          const offLimits = isOwnMaker(call.name) || call.name === 'test_own_tool' || call.name === 'list_own_tools'
          const missing = notHere(env, call.name)
          if (missing || offLimits || (ctx.row.approvals === 'plan' && !planAllows(call.name, call.input, ctx.mcp.readers))) {
            const error = missing ?? (offLimits ? "Helpers use the person's own tools but do not make, test or list them. Report what is needed; the chat that started you can do it." : planRefusal(call.name, call.input, ctx.mcp.readers))
            ctx.toolsUsed.push({ name: call.name, status: 'error', error })
            messages.push({ role: 'tool', tool_call_id: call.id, content: `Error: ${error}`, failed: true })
            continue
          }
          const place = await chatPlace(db, owner, row.conversation_id)
          const secretPlace = { chat: row.conversation_id, project: place.projectId }
          const waited = waitedCall(call.name, call.input)
          const own = ctx.mcp.ownAction(waited?.name ?? call.name, waited?.input ?? call.input)
          const me = { kind: 'subagent' as const, id: subagentId, conversationId: ctx.row.conversation_id }
          const judge = async () => {
            const mode = await takeMode(ctx)
            const wanted = await checkSecrets(env, call.name, call.input, secretPlace, mode, own?.secrets, place.folder)
            if (wanted && 'refusal' in wanted) return { mode, refusal: wanted.refusal }
            if (wanted && mode === 'plan') return { mode, refusal: planSecrets(wanted) }
            const verdict = await judgeCall({
              env, db, owner, conversationId: row.conversation_id, ...place, mode, name: call.name, input: call.input,
              toAgent: mode === 'ask' && (await messageNeedsApproval(db, owner, me, call.name, call.input)),
              ...(own ? { version: own.version } : {}),
            })
            if (verdict.answer === 'block') return { mode, refusal: verdict.reason }
            if (verdict.answer !== 'ask' && !wanted?.ask) return { mode, ids: [], card: null }
            const always = verdict.answer === 'ask' && !wanted?.ask ? verdict.always : undefined
            return {
              mode,
              ids: wanted?.ids ?? [],
              keys: wanted?.keys === true,
              card: {
                always: always ? JSON.stringify(always) : '',
                secrets: wanted?.names.length ? JSON.stringify(wanted.names) : '',
                auto: mode === 'auto' ? whyInAuto({ name: waited?.name ?? call.name, secrets: wanted }) : '',
              },
            }
          }
          /** Closes an open card with this answer, unless the person gave one or changed the mode again. */
          const close = (decision: 'approve' | 'deny', mode: ApprovalMode) =>
            db
              .prepare(`UPDATE subagent_approvals SET decision = ?, decided_at = ? WHERE owner_sub = ? AND id = ? AND decision IS NULL AND EXISTS (SELECT 1 FROM subagents WHERE id = ? AND approvals = ?) RETURNING id`)
              .bind(decision, now(), owner, approvalId, subagentId, mode)
              .first()
          // Looked at again whenever the mode changed meanwhile, also while its card is open.
          let approvalId = ''
          let answer: 'approve' | 'deny' | null = null
          let judged = await judge()
          while (!answer) {
            // Auto mode is a yes to everything that would be asked.
            if (judged.mode === 'all' && judged.refusal === undefined) {
              if (approvalId) await close('approve', judged.mode)
              answer = 'approve'
              break
            }
            if (judged.card) {
              const { always, secrets, auto } = judged.card
              if (approvalId) {
                await db.prepare(`UPDATE subagent_approvals SET always = ?, secrets = ?, auto = ? WHERE owner_sub = ? AND id = ?`).bind(always, secrets, auto, owner, approvalId).run()
              } else {
                approvalId = id()
                await db
                  .prepare(`INSERT INTO subagent_approvals (id, owner_sub, subagent_id, tool, input, always, secrets, detail, auto, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                  .bind(approvalId, owner, subagentId, call.name, JSON.stringify(call.input ?? {}), always, secrets, own?.detail ?? '', auto, now())
                  .run()
                await setActivity(db, owner, subagentId, `Waiting for approval: ${call.name}`)
                ctx.waitUntil(tellPerson(ctx, call.name))
              }
            } else if (!approvalId || (await close(judged.refusal === undefined ? 'approve' : 'deny', judged.mode))) {
              if ((await takeMode(ctx)) === judged.mode) break
              if (approvalId) {
                // Closed for a mode that is over: ask anew.
                approvalId = ''
              }
              judged = await judge()
              continue
            }
            // Also reached when the card could not be closed: the person's own answer is there, or the mode is another one.
            const given = await waitForApproval(ctx, approvalId, judged.mode)
            if (given === 'mode') judged = await judge()
            else {
              answer = given
              await db.prepare(`UPDATE subagent_approvals SET decision = ?, decided_at = ? WHERE owner_sub = ? AND id = ?`).bind(given, now(), owner, approvalId).run()
            }
          }
          if (judged.refusal !== undefined) {
            ctx.toolsUsed.push({ name: call.name, status: 'error', error: judged.refusal })
            messages.push({ role: 'tool', tool_call_id: call.id, content: `Error: ${judged.refusal}`, failed: true })
            continue
          }
          if (answer === 'deny') {
            ctx.toolsUsed.push({ name: call.name, status: 'declined' })
            messages.push({ role: 'tool', tool_call_id: call.id, content: 'The person declined this action. Do not retry it unless they ask you to.' })
            continue
          }
          // Only the person's yes allows a secret that is asked about.
          const approved = answer === 'approve' ? judged.ids : []
          await setActivity(db, owner, subagentId, `Running ${call.name}…`)
          const outcome = (await runCatalogTool(ctx, call.name, call.input)) ?? (await runOneTool(ctx, call.name, call.input, { place: secretPlace, approved, asks: !worksAlone(judged.mode), keys: judged.mode === 'all' || (answer === 'approve' && judged.keys === true) }))
          await saveToolState(ctx, helperAfterCall(ctx.toolState, call.name, ctx.hidden, ctx.mcp.categories))
          ctx.toolsUsed.push({ name: call.name, status: outcome.error ? 'error' : 'completed', ...(outcome.error ? { error: outcome.error } : {}) })
          messages.push({ role: 'tool', tool_call_id: call.id, content: outcome.error ? `Error: ${outcome.error}` : (outcome.output ?? 'Done.'), ...(outcome.error ? { failed: true as const } : {}) })
          if (seesImages && outcome.images?.length) roundImages.push(...outcome.images.map((image) => ({ ...image, from: call.name })))
          await setActivity(db, owner, subagentId, 'Thinking…')
        }
        const ended = unusable(calls)
        if (ended) throw ended
        if (roundImages.length) {
          messages.push({
            role: 'user',
            content: toolImageParts(roundImages),
          })
        }
        continue
      }

      if (!text.trim()) {
        // A round with neither an answer nor a tool is not progress. Report it
        // rather than spinning the model.
        throw new Error('The model returned an empty answer.')
      }
      await keepAnswer(text)
      messages.push({ role: 'assistant', content: text })
      // With no round left to read it, what arrived is for the next run.
      if (round === MAX_ROUNDS - 1) break
      for (;;) {
        // A direction that arrived while the model was writing means this text
        // was a draft of the old direction: keep it as work and answer again.
        const late = (await takeQueue(db, owner, subagentId, 'steer')).map(directionMessage)
        // Work queued for later starts a new stretch of the same session.
        if (!late.length) for (const content of await takeQueue(db, owner, subagentId, 'queue')) late.push((task = { role: 'user', content }))
        for (const message of late) said.add(message)
        messages.push(...late)
        behind = late.length > 0
        if (behind) break
        if (await rest(db, owner, subagentId, text)) return
        // A message came just now, unless the helper is gone or was stopped.
        await halt(db, owner, subagentId)
      }
    }
    // It used every round it had. Its last answer is saved already and still counts.
    const out = 'It ran out of rounds before answering.'
    await handOver(db, owner, subagentId, answer && behind ? `(${out} This is its answer from before the last message.)\n\n${answer}` : answer, answer ? '' : out)
  } catch (error) {
    const said = ctx.partial
    // Whatever it managed to write stays in the transcript, so the session is
    // not blank after a stop and resuming picks up after it.
    if (ctx.partial.trim()) {
      await addMessage(db, owner, subagentId, 'assistant', ctx.partial, { ...answerMeta(ctx, model.id), interrupted: true })
      ctx.partial = ''
    }
    const stopped = error instanceof RunStopped || controller.signal.aborted
    if (stopped) {
      const current = await loadRow(db, owner, subagentId)
      // A stop of a run that had already answered leaves it idle.
      if (current && current.status === 'running') {
        await setActivity(db, owner, subagentId, '')
        await setStatus(db, owner, subagentId, 'stopped', { error: '' })
      }
      return
    }
    // Whoever gave it the task gets an answer that ended at a limit as far as it goes.
    const told = error instanceof AiError ? toldAgent(error, said) : { status: 'error', output: error instanceof Error ? error.message : String(error) }
    if (told.status === 'done') return void (await handOver(db, owner, subagentId, told.output))
    await setActivity(db, owner, subagentId, '')
    await setStatus(db, owner, subagentId, 'error', { error: told.output })
  } finally {
    controllers.delete(subagentId)
    // Nothing can be waiting on a run that is no longer going: a request left
    // open by a stop would otherwise sit in the app as if the helper still
    // wanted an answer.
    await db
      .prepare(`UPDATE subagent_approvals SET decision = 'deny', decided_at = ? WHERE owner_sub = ? AND subagent_id = ? AND decision IS NULL`)
      .bind(now(), owner, subagentId)
      .run()
    const current = await loadRow(db, owner, subagentId)
    // A message may have started the next run by now, with a task of its own.
    if (runTasks.get(subagentId) === task.id) runTasks.delete(subagentId)
    if (current) {
      const failed = current.status === 'error'
      await finishTask(runtime, task.id, {
        status: failed ? 'error' : current.status === 'stopped' ? 'stopped' : 'done',
        output: failed ? current.error : current.result || answer,
      }).catch((error) => console.error('Could not report a finished helper', error))
    } else {
      // Deleted while it worked: whoever deleted it knows.
      await finishTask(runtime, task.id, { status: 'stopped', output: '' }, false).catch((error) => console.error('Could not close a deleted helper', error))
    }
  }
}

function helperTools(ctx: RunContext) {
  // Only the chat presents a plan, so no helper is offered present_plan.
  const active = withoutPlanTool(activeTools(ctx.toolState, ctx.pinned, availableTools(ctx.env), META_TOOLS, ctx.mcp))
  return ctx.row.approvals === 'plan' ? planTools(active, ctx.mcp.readers) : active
}

/** One model round, with its text and the tools it asked for. */
async function collectRound(ctx: RunContext, model: ModelTarget, messages: ChatMessage[]) {
  const tools = helperTools(ctx)
  let text = ''
  const calls: ToolCall[] = []
  let wire: unknown[] | undefined
  let usage: TokenUsage | undefined
  const { signal } = ctx.controller
  let [sent, counted] = [false, false]
  // A stop ends the request, and this goes on until it has said what it used.
  const pieces = complete(ctx.env, { model, messages, tools, signal, session: ctx.row.id, effort: ctx.row.effort || undefined, speed: ctx.speed, onSent: () => void (sent = true), onRefused: () => void (sent = false), inputOf: (name) => inputOf(name, [...availableTools(ctx.env), ...META_TOOLS], ctx.mcp) })
  try {
    for await (const piece of pieces) {
      if (piece.kind === 'text') {
        if (!ctx.partial) await setActivity(ctx.db, ctx.owner, ctx.row.id, 'Writing the answer…')
        text += piece.text
        ctx.partial += piece.text
      } else if (piece.kind === 'tool') calls.push(piece.tool)
      else if (piece.kind === 'wire') wire = piece.content
      else if (piece.kind === 'usage') {
        counted = true
        usage = piece.usage
        await ctx.spent(piece.usage)
      }
      // Its model did not take the level, so the rest of this run does not ask for it again.
      else if (piece.kind === 'notice') {
        if (piece.about === 'level') ctx.row.effort = ''
        await addMessage(ctx.db, ctx.owner, ctx.row.id, 'assistant', '', { note: piece.text })
      }
    }
  } finally {
    if (signal.aborted && sent && !counted) await ctx.spent(null)
  }
  return { text, calls, wire, usage }
}

type ToolContext = {
  db: D1Database
  env: Env
  owner: string
  conversationId: string
  /** The level of the caller: a chat is 0, its subagents are 1. */
  depth: number
  maxDepth: number
  model: ModelId
  effort: string | undefined
  approvals: ApprovalMode
  projectId: string | null
  /** The subagent doing the calling, when one is. */
  parentId?: string
  /** The mode chosen by now, when the caller can tell: it may have changed since the call began. */
  mode?: () => ApprovalMode
  waitUntil: (promise: Promise<unknown>) => void
  /** True once the caller stopped waiting for this call. */
  released?: () => boolean
}

const formatSubagent = (row: Subagent) => {
  const task = row.task.split('\n')[0].slice(0, 160)
  const doing = row.status === 'running' && row.activity ? `, now: ${row.activity}` : ''
  const waiting = row.queued ? `, ${row.queued} message${row.queued === 1 ? '' : 's'} waiting` : ''
  const report = row.result ? `\n  Last answer: ${row.result.replace(/\s+/g, ' ').slice(0, 400)}` : ''
  return `- ${row.title} — ${row.status} (id: ${row.id}, level ${row.depth}${doing}${waiting}, task: ${task})${report}`
}

/**
 * Runs one subagent tool call. Returns null when the name is not one, so the
 * caller can pass it to the desktop and memory tools.
 */
export async function runSubagentTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (!SUBAGENT_TOOLS.has(name)) return null
  const at = now()
  const schedule = (subagentId: string) => scheduleRun(ctx.env, ctx.db, ctx.owner, subagentId, ctx.waitUntil)

  switch (name) {
    case 'spawn_history_researcher': {
      const question = clean(field(input, 'question'), MAX_TASK_CHARS)
      if (!question) return { error: 'Give the researcher a complete question about the chat history.' }
      const offered = await availableModels(ctx.env)
      let cheap: { id: ModelId; cost: number } | null = null
      for (const [candidate, capabilities] of offered ?? []) {
        if (!isModelId(candidate)) continue
        const cost = Number(capabilities.cost?.input ?? 0) + Number(capabilities.cost?.output ?? 0)
        if (!cheap || cost < cheap.cost) cheap = { id: candidate, cost }
      }
      // Without the built-in API's key the cheap models cannot be called.
      const model: ModelId = !ctx.env.OPENAI_API_KEY ? ctx.model : cheap?.id ?? (isModelId('deepseek-v4.1-flash') ? 'deepseek-v4.1-flash' : DEFAULT_MODEL)
      const title = clean(field(input, 'title'), MAX_TITLE_CHARS) || `History research: ${question.slice(0, 56)}`
      const task = [
        `Research the person's chat history for: ${question}`,
        '',
        'Use search_chats several times: start broad, then narrow with exact phrases, conversationId, role or dates when useful. Use read_chat with messageIds or around to read the full text and context of promising hits. Search other chats, not just this one. Do not change any files.',
        'Return a compact report that answers the question, quotes the important exact fragments, and gives [chat:id msg:id] citations for every quote or claim taken from a chat. Note gaps, contradictions or uncertainty instead of filling them in.',
      ].join('\n')
      const started = await runSubagentTool(ctx, 'spawn_subagent', { task, title, model, tools: ['memory'] })
      return started?.output ? { ...started, output: `${started.output}\nIt is a history researcher using ${model}; wait_subagent will return its cited report.` } : started
    }

    case 'spawn_subagent': {
      const task = clean(field(input, 'task'), MAX_TASK_CHARS)
      if (!task) return { error: 'Give the subagent a clear, self-contained task. It cannot ask questions, so include what it needs to know.' }
      const depth = ctx.depth + 1
      if (depth > ctx.maxDepth) {
        return {
          error: `Subagents can nest at most ${ctx.maxDepth} level${ctx.maxDepth === 1 ? '' : 's'} deep (Settings → General → Subagents). Do this work yourself, or raise the limit.`,
        }
      }
      // A chat has a cap on how much work one message can set going. It is a
      // setting, not a guess, so the error tells the agent what to do.
      const full = await atLimit(ctx.db, ctx.owner, ctx.conversationId)
      if (full !== null) {
        return { error: limitError(full, 'Wait for one with wait_subagent, stop one with stop_subagent, or do this part yourself.') }
      }
      const requestedModel = field(input, 'model')
      const wanted = requestedModel ? await resolveModel(ctx.env, ctx.owner, requestedModel) : null
      const gone = wanted ? null : await missingChatgptModel(ctx.env, ctx.owner, requestedModel)
      if (gone) return { error: gone }
      const model = wanted?.id ?? ctx.model
      if (parseClaudeAgentModelId(model)) return { error: CLAUDE_AGENT_ONLY_CHATS }
      const requestedEffort = field(input, 'effort')
      const level = typeof requestedEffort === 'string' ? effortNamed(requestedEffort) : ctx.effort
      const target = wanted ?? (await resolveModel(ctx.env, ctx.owner, model))
      // The caller's own level is left out where the helper's model does not take it.
      const thinking = target ? (await capabilitiesOf(ctx.env, target))?.thinking : undefined
      const effort = isEffortLevel(level) && (!target || takesLevel(thinking, level)) ? level : ''
      // One that was asked for is not dropped in silence.
      if (typeof requestedEffort === 'string' && requestedEffort.trim() && !effort && level !== DEFAULT_EFFORT) {
        const accepted = levelsOf(thinking)
        return { error: `${model} does not accept the ${requestedEffort} thinking effort. ${accepted.length ? `It accepts ${accepted.join(', ')}.` : 'It has none to choose; leave effort out.'}` }
      }
      const title = clean(field(input, 'title'), MAX_TITLE_CHARS) || task.split('\n')[0].slice(0, MAX_TITLE_CHARS)
      const subagentId = id()
      // The helper lists categories in its parent's order and starts with the
      // ones the parent named; from there its state is its own.
      const parent = ctx.parentId
        ? await ctx.db.prepare(`SELECT tool_state FROM subagents WHERE owner_sub = ? AND id = ?`).bind(ctx.owner, ctx.parentId).first<{ tool_state: string }>()
        : await ctx.db
            .prepare(`SELECT tool_state FROM conversations WHERE owner_sub = ? AND id = ?`)
            .bind(ctx.owner, ctx.conversationId)
            .first<{ tool_state: string }>()
      const toolState = subagentToolState(field(input, 'tools'), parseToolState(parent?.tool_state ?? '').order)
      await ctx.db.batch([
        ctx.db
          .prepare(
            `INSERT INTO subagents (id, owner_sub, conversation_id, parent_id, depth, title, task, model, effort, approvals, project_id, status, result, error, tool_state, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT approvals FROM subagents WHERE owner_sub = ? AND id = ?), ?), ?, 'running', '', '', ?, ?, ?)`,
          )
          .bind(subagentId, ctx.owner, ctx.conversationId, ctx.parentId ?? null, depth, title, task, model, effort, ctx.owner, ctx.parentId ?? null, ctx.approvals, ctx.projectId, serializeToolState(toolState), at, at),
        ctx.db
          .prepare(`INSERT INTO subagent_messages (id, owner_sub, subagent_id, role, content, meta, created_at) VALUES (?, ?, ?, 'user', ?, '', ?)`)
          .bind(id(), ctx.owner, subagentId, task, at),
      ])
      // A change of the mode just before the row was there could not reach it.
      for (let given = ctx.approvals; ctx.mode && ctx.mode() !== given; ) {
        given = ctx.mode()
        await ctx.db.prepare(`UPDATE subagents SET approvals = ? WHERE owner_sub = ? AND id = ?`).bind(given, ctx.owner, subagentId).run()
      }
      schedule(subagentId)
      return {
        output: `Started "${title}" (id: ${subagentId}, level ${depth}) on ${model} with ${effort ? effortLabel(effort) : 'default'} thinking and the task: ${task}\nIt is working now. Use list_subagents to see its status, wait_subagent to wait for its report, send_subagent_message to steer or queue more work, and stop_subagent to pause it.`,
      }
    }

    case 'list_subagents': {
      const rows = await listSubagents(ctx.db, ctx.owner, ctx.conversationId)
      if (!rows.length) return { output: 'There are no subagents in this chat yet. Start one with spawn_subagent.' }
      const working = rows.filter((row) => row.status === 'running').length
      return { output: `${rows.length} subagent${rows.length === 1 ? '' : 's'} (${working} working):\n${rows.map(formatSubagent).join('\n')}` }
    }

    case 'send_subagent_message': {
      const subagentId = clean(field(input, 'id'), 200)
      const content = clean(field(input, 'message'), MAX_TASK_CHARS)
      if (!content) return { error: 'Write the message to send.' }
      const row = await ownRow(ctx, subagentId)
      if (!row) return { error: `There is no subagent with id "${subagentId}". Use list_subagents to see the ids.` }
      if (row.status !== 'running') {
        const full = await atLimit(ctx.db, ctx.owner, ctx.conversationId)
        if (full !== null) {
          return { error: limitError(full, 'Stop one with stop_subagent first, or send this message to a running helper with steer.') }
        }
      }
      const mode = field(input, 'mode') === 'steer' ? 'steer' : 'queue'
      const sent = await sendToHelper(ctx, subagentId, content, mode)
      if (sent === 'started') return { output: `Gave "${row.title}" the ${mode === 'steer' ? 'direction' : 'new task'}; it is working now.` }
      return {
        output:
          mode === 'steer'
            ? `Steering "${row.title}" at its next step. Its current step finishes first, then it changes direction.`
            : `Queued for "${row.title}". It takes the message when its current answer finishes.`,
      }
    }

    case 'stop_subagent': {
      const subagentId = clean(field(input, 'id'), 200)
      // No id means every working helper in this chat.
      if (!subagentId) {
        const rows = await ctx.db
          .prepare(`SELECT id, title FROM subagents WHERE owner_sub = ? AND conversation_id = ? AND status = 'running'`)
          .bind(ctx.owner, ctx.conversationId)
          .all<{ id: string; title: string }>()
        const list = rows.results ?? []
        for (const item of list) {
          await stopHelper(ctx, item.id)
        }
        return {
          output: list.length
            ? `Stopped ${list.length} working subagent${list.length === 1 ? '' : 's'}: ${list.map((item) => item.title).join(', ')}. Their sessions are kept.`
            : 'No subagent in this chat is working.',
        }
      }
      const row = await ownRow(ctx, subagentId)
      if (!row) return { error: `There is no subagent with id "${subagentId}".` }
      if (row.status !== 'running') return { output: `"${row.title}" is not working (it is ${row.status}); there is nothing to stop.` }
      await stopHelper(ctx, subagentId)
      return { output: `Stopped "${row.title}". Its transcript is kept; resume_subagent starts it again.` }
    }

    case 'resume_subagent': {
      const subagentId = clean(field(input, 'id'), 200)
      const task = clean(field(input, 'task'), MAX_TASK_CHARS)
      const row = await ownRow(ctx, subagentId)
      if (!row) return { error: `There is no subagent with id "${subagentId}".` }
      if (row.status !== 'running') {
        const full = await atLimit(ctx.db, ctx.owner, ctx.conversationId)
        if (full !== null) {
          return { error: limitError(full, 'Stop one with stop_subagent before resuming this one.') }
        }
      }
      if (row.status === 'running') {
        if (!task) return { output: `"${row.title}" is already working. Use send_subagent_message to steer it.` }
        if ((await sendToHelper(ctx, subagentId, task, 'steer')) === 'sent') return { output: `"${row.title}" is already working; the new task went in as a direction.` }
        return { output: `Resumed "${row.title}" with the new task: ${task}.` }
      }
      if (!task) {
        // What the file told it is no task here, so it needs one from this chat to go on with.
        const importedAt = await importOf(ctx.db, ctx.owner, row)
        const told = importedAt && (await ctx.db.prepare(`SELECT 1 FROM subagent_messages WHERE owner_sub = ? AND subagent_id = ? AND role = 'user' AND created_at >= ? LIMIT 1`).bind(ctx.owner, subagentId, importedAt).first())
        if (importedAt && !told) return { error: `"${row.title}" came with an imported chat, so its old task is only a record. Call resume_subagent again with a task.` }
      }
      // A run needs something to answer. Resuming a finished session without a
      // new task continues its work; a stopped one picks up from its transcript.
      await sendToHelper(ctx, subagentId, task || 'Continue from where you stopped and finish the task.', 'steer')
      return { output: `Resumed "${row.title}"${task ? ` with the new task: ${task}` : ' from where it stopped'}.` }
    }

    case 'delete_subagent': {
      const subagentId = clean(field(input, 'id'), 200)
      const row = await ownRow(ctx, subagentId)
      if (!row) return { error: `There is no subagent with id "${subagentId}".` }
      // Its children are part of it: deleting a helper deletes the helpers it
      // started, and none of their transcripts are left behind.
      const tree = await ctx.db
        .prepare(
          `WITH RECURSIVE descendants(id) AS (
             SELECT id FROM subagents WHERE owner_sub = ? AND id = ?
             UNION ALL
             SELECT child.id FROM subagents child JOIN descendants parent ON child.parent_id = parent.id WHERE child.owner_sub = ?
           )
           SELECT id FROM descendants`,
        )
        .bind(ctx.owner, subagentId, ctx.owner)
        .all<{ id: string }>()
      const ids = (tree.results ?? []).map((item) => item.id)
      for (const item of ids) {
        controllers.get(item)?.abort()
        controllers.delete(item)
      }
      const marks = ids.map(() => '?').join(', ')
      await ctx.db.batch([
        ctx.db.prepare(`DELETE FROM subagent_queue WHERE owner_sub = ? AND subagent_id IN (${marks})`).bind(ctx.owner, ...ids),
        ctx.db.prepare(`DELETE FROM subagent_approvals WHERE owner_sub = ? AND subagent_id IN (${marks})`).bind(ctx.owner, ...ids),
        ctx.db.prepare(`DELETE FROM subagent_messages WHERE owner_sub = ? AND subagent_id IN (${marks})`).bind(ctx.owner, ...ids),
        ctx.db.prepare(`DELETE FROM subagents WHERE owner_sub = ? AND id IN (${marks})`).bind(ctx.owner, ...ids),
      ])
      return {
        output: `Deleted "${row.title}"${ids.length > 1 ? ` and ${ids.length - 1} of its subagent${ids.length === 2 ? '' : 's'}` : ''}, with every transcript, for good.`,
      }
    }

    case 'wait_subagent': {
      const subagentId = clean(field(input, 'id'), 200)
      const requested = Number(field(input, 'timeout_seconds'))
      const timeout = Number.isFinite(requested) ? Math.min(600, Math.max(5, Math.round(requested))) * 1000 : 60_000
      const deadline = Date.now() + timeout
      let row = await ownRow(ctx, subagentId)
      if (!row) return { error: `There is no subagent with id "${subagentId}". Use list_subagents to see the ids.` }
      // Whoever waits gets the result here, so the run's end is not reported
      // to them a second time.
      const task = runTasks.get(subagentId)
      const release = task ? waitFor(task) : () => {}
      try {
        while (row?.status === 'running' && Date.now() < deadline && !ctx.released?.()) {
          await new Promise((resolve) => setTimeout(resolve, CONTROL_POLL))
          row = await ownRow(ctx, subagentId)
        }
      } finally {
        release(row !== null && row.status !== 'running')
      }
      if (!row) return { error: 'That subagent was deleted while waiting for it.' }
      if (row.status === 'running') return { output: `"${row.title}" is still working after ${Math.round(timeout / 1000)} seconds. You will be notified when it finishes, or check again with wait_subagent.` }
      if (row.status === 'error') return { error: `"${row.title}" failed: ${row.error || 'unknown error'}` }
      return { output: `"${row.title}" is ${row.status}.\n\n${row.result || '(It has not reported anything yet.)'}` }
    }
  }
  return null
}
