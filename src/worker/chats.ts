// Tools for creating and opening separate chats. A created chat is a real row
// in the sidebar; when it has a first task, the chat route sends a `launch`
// event so the app starts that chat's reply immediately, in parallel with this
// one. This is deliberately different from subagents: subagents are helpers
// inside one chat, while these are chats the person can open and continue.

import {
  CLAUDE_AGENT_MIX,
  CLAUDE_AGENT_ONLY_CHATS,
  DEFAULT_EFFORT,
  EFFORT_LEVELS,
  MAX_MESSAGE_CHARS,
  effortLabel,
  effortNamed,
  isEffortLevel,
  otherKind,
  parseClaudeAgentModelId,
  type EffortLevel,
  type ModelId,
  type ApprovalMode,
} from '../shared/config'
import type { ChatKind, ChatLaunch } from '../shared/types'
import { capabilitiesOf, chatgptWithModels, missingChatgptModel, resolveModel } from './ai'
import { deleteConversation, duplicateConversation } from './conversationOps'
import { dailyReplies, id, mapConversation, now, repliesToday, titleFrom } from './db'
import type { Env } from './env'
import { pauseGoal } from './goals'
import { replies } from './replyRegistry'
import { levelsOf, takesLevel } from './modelCatalog'
import { describeModels, listedModels } from './modelList'
import { tellName } from './title'
import type { ToolOutcome } from './tools'

export type ChatToolContext = {
  db: D1Database
  env: Env
  owner: string
  /** The model this chat is using, used as the default for new chats. */
  model: ModelId
  effort?: EffortLevel
  approvals: ApprovalMode
  /** New chats work in the same project (and folder) as this chat. */
  projectId: string | null
  /** The folder set for this chat alone. Without it a chat it makes could reach more than it does. */
  workdir: string | null
  /** Chat or Code; the chats it makes are the same. */
  kind: ChatKind
  /** The chat running this reply; it must never delete itself. */
  conversationId: string
  /** The scheduled task behind this chat, or ''. The chats it makes carry the mark on. */
  scheduleId: string
}

const CHAT_TOOLS = new Set(['create_chats', 'list_chats', 'list_projects', 'list_models', 'open_chat', 'start_chat', 'update_chat', 'duplicate_chat', 'delete_chat'])

type Args = Record<string, unknown>
const args = (input: unknown): Args => (input && typeof input === 'object' && !Array.isArray(input) ? (input as Args) : {})
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

type Draft = {
  id: string
  title: string
  task: string
  model: ModelId
  effort?: EffortLevel
  titled: number
}

type EffortPick = { effort?: EffortLevel } | { error: string }

/** A model only takes its own levels: one that was asked for is refused, the chat's own is dropped. */
async function pickEffort(ctx: ChatToolContext, model: ModelId, requested: unknown, otherwise: unknown = ctx.effort): Promise<EffortPick> {
  const named = typeof requested === 'string' ? effortNamed(requested) : requested
  if (named !== undefined && named !== null && named !== '' && named !== DEFAULT_EFFORT && !isEffortLevel(named)) {
    return { error: `Unknown thinking effort ${String(requested)}. Use ${EFFORT_LEVELS.join(', ')}.` }
  }
  if (named === DEFAULT_EFFORT) return {}
  const effort = isEffortLevel(named) ? named : isEffortLevel(otherwise) ? otherwise : undefined
  if (!effort) return {}
  const target = await resolveModel(ctx.env, ctx.owner, model)
  const thinking = target ? (await capabilitiesOf(ctx.env, target))?.thinking : undefined
  if (takesLevel(thinking, effort)) return { effort }
  if (!isEffortLevel(named)) return {}
  const accepted = levelsOf(thinking)
  return { error: `${model} does not accept the ${effort} thinking effort. ${accepted.length ? `It accepts ${accepted.join(', ')}.` : 'It has none to choose; leave effort out.'}` }
}

/** Validates and prepares every chat before any row is written. */
async function planChats(ctx: ChatToolContext, input: unknown): Promise<Draft[] | string> {
  const value = args(input)
  if (!Array.isArray(value.chats) || value.chats.length === 0) return 'Give at least one chat to create.'
  const drafts: Draft[] = []
  for (const entry of value.chats) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'Every chat needs an object with its task.'
    const chat = entry as Args
    const task = text(chat.task, MAX_MESSAGE_CHARS)
    const requestedTitle = text(chat.title, 80)
    const requestedModel = chat.model
    const resolved = requestedModel !== undefined && requestedModel !== null ? await resolveModel(ctx.env, ctx.owner, requestedModel) : null
    if (requestedModel !== undefined && requestedModel !== null && !resolved) {
      return `Unknown model ${String(requestedModel)}. Use an id from list_models.`
    }
    const model: ModelId = resolved ? resolved.id : ctx.model
    if (parseClaudeAgentModelId(model)) return `${CLAUDE_AGENT_ONLY_CHATS} Give each chat a model from list_models.`
    const picked = await pickEffort(ctx, model, chat.effort)
    if ('error' in picked) return picked.error
    const { effort } = picked
    const title = requestedTitle || titleFrom(task || 'New chat')
    drafts.push({
      id: id(),
      title,
      task,
      model,
      ...(effort ? { effort } : {}),
      // A title given here is final; the beginning of the task stays only until
      // the naming model has read it.
      titled: requestedTitle ? 1 : 0,
    })
  }
  return drafts
}

async function createChats(ctx: ChatToolContext, input: unknown): Promise<ToolOutcome> {
  const drafts = await planChats(ctx, input)
  if (typeof drafts === 'string') return { error: drafts }
  const launches = drafts.filter((chat) => chat.task)
  // The reply being written now is counted from its start, so repliesToday
  // includes it. Refuse the whole batch rather than starting some chats and
  // failing the rest.
  const used = await repliesToday(ctx.db, ctx.owner)
  const remaining = Math.max(0, (dailyReplies(ctx.env) ?? Infinity) - used)
  if (launches.length > remaining) {
    return {
      error: `Only ${remaining} more ${remaining === 1 ? 'reply is' : 'replies are'} available today after this one, so no chats were started. Ask again when the limit resets.`,
    }
  }
  const t = now()
  await ctx.db.batch(
    drafts.map((chat) =>
      ctx.db
        .prepare(
          `INSERT INTO conversations (id, owner_sub, title, model, project_id, created_at, updated_at, titled, workdir, approvals, schedule_id, effort, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(chat.id, ctx.owner, chat.title, chat.model, ctx.projectId, t, t, chat.titled, ctx.workdir, ctx.approvals, ctx.scheduleId, chat.effort ?? '', ctx.kind === 'chat' || ctx.env.CLOUD ? 'chat' : ''),
    ),
  )
  const started: ChatLaunch[] = launches.map((chat) => ({
    conversationId: chat.id,
    content: chat.task,
    model: chat.model,
    ...(chat.effort ? { effort: chat.effort } : {}),
    approvals: ctx.approvals,
  }))
  const lines = drafts.map((chat, at) => {
    const effort = chat.effort ? `${effortLabel(chat.effort)} thinking` : 'default thinking'
    const state = chat.task ? 'started' : 'empty, no first message'
    return `${at + 1}. “${chat.title}” — ${chat.model}, ${effort} — id ${chat.id} (${state})`
  })
  return {
    output: [
      `Created ${drafts.length} ${drafts.length === 1 ? 'chat' : 'chats'} in ${ctx.workdir ? 'this chat’s folder' : ctx.projectId ? 'this project' : 'the workspace'}.${started.length ? ` ${started.length} ${started.length === 1 ? 'reply is' : 'replies are'} starting now in the background.` : ''}`,
      ...lines,
      'Use list_chats to see them again or open_chat to bring one to the screen.',
    ].join('\n'),
    ...(started.length ? { launches: started } : {}),
    chatsChanged: {},
  }
}

async function listChats(ctx: ChatToolContext, input: unknown): Promise<ToolOutcome> {
  const value = args(input)
  const asked = Number(value.limit)
  const limit = Number.isFinite(asked) ? Math.min(50, Math.max(1, Math.trunc(asked))) : 20
  const query = text(value.query, 100)
  const filter = query ? 'AND (instr(lower(title), lower(?)) > 0 OR instr(id, ?) > 0)' : ''
  const statement = ctx.db
    .prepare(
      `SELECT id, title, model, effort, project_id, pinned, archived, updated_at FROM conversations WHERE owner_sub = ? ${filter} ORDER BY pinned DESC, updated_at DESC LIMIT ?`,
    )
    .bind(...(query ? [ctx.owner, query, query, limit] : [ctx.owner, limit]))
  const rows = await statement.all<{ id: string; title: string; model: string; effort: string; project_id: string | null; pinned: number; archived: number; updated_at: number }>()
  if (!rows.results.length) return { output: query ? `No chats match “${query}”.` : 'There are no chats yet.' }
  const lines = rows.results.map((row) => {
    const when = new Date(row.updated_at).toISOString().slice(0, 16).replace('T', ' ')
    return `- ${row.id} — “${row.title}”${row.pinned ? ' · pinned' : ''}${row.archived ? ' · archived' : ''} · ${row.model}${row.effort ? ` (${effortLabel(row.effort)} thinking)` : ''} · ${row.project_id ? 'project' : 'no project'} · updated ${when} UTC`
  })
  return { output: [`${query ? `Chats matching “${query}”` : 'This account\'s recent chats'} (${rows.results.length}):`, ...lines].join('\n') }
}

const listModels = async (ctx: ChatToolContext, input: unknown): Promise<ToolOutcome> => {
  // An agent asks once, so it waits for a list that is still to be read.
  await chatgptWithModels(ctx.env, ctx.owner)
  const { items, chatgpt } = await listedModels(ctx.env, ctx.db, ctx.owner, () => {})
  // Claude Agent is for the person's own messages, not for work that an agent hands on.
  const list = describeModels(items.filter((model) => !parseClaudeAgentModelId(model.id)), text(args(input).query, 100))
  return { output: chatgpt === 'unread' || chatgpt === 'reading' ? `${list}\nThe models of the ChatGPT account could not be read, so none of them is listed.` : list }
}

async function listProjects(ctx: ChatToolContext): Promise<ToolOutcome> {
  const rows = await ctx.db
    .prepare(
      `SELECT p.id, p.name, p.path, p.instructions,
              (SELECT COUNT(*) FROM conversations c WHERE c.owner_sub = p.owner_sub AND c.project_id = p.id) AS chats
       FROM projects p WHERE p.owner_sub = ? ORDER BY p.updated_at DESC LIMIT 50`,
    )
    .bind(ctx.owner)
    .all<{ id: string; name: string; path: string; instructions: string; chats: number }>()
  if (!rows.results.length) return { output: 'There are no projects yet. Create one in Settings → General → Projects.' }
  const lines = rows.results.map((row) => {
    const instructions = row.instructions.trim().replace(/\s+/g, ' ')
    return `- ${row.id} — “${row.name}” · ${row.path || 'no folder'} · ${row.chats} chat${row.chats === 1 ? '' : 's'}${instructions ? ` · instructions: ${instructions.slice(0, 160)}${instructions.length > 160 ? '…' : ''}` : ''}`
  })
  return { output: [`This account's projects (${rows.results.length}):`, ...lines].join('\n') }
}

async function openChat(ctx: ChatToolContext, input: unknown): Promise<ToolOutcome> {
  const value = args(input)
  const conversationId = text(value.id, 100)
  if (!conversationId) return { error: 'Give the id of the chat to open, from list_chats.' }
  const row = await ctx.db
    .prepare(`SELECT id, title FROM conversations WHERE owner_sub = ? AND id = ?`)
    .bind(ctx.owner, conversationId)
    .first<{ id: string; title: string }>()
  if (!row) return { error: 'That chat does not exist in this account.' }
  return { output: `Opened “${row.title}” (${row.id}).`, open: row.id }
}

async function startChat(ctx: ChatToolContext, input: unknown): Promise<ToolOutcome> {
  const value = args(input)
  const conversationId = text(value.id, 100)
  if (!conversationId) return { error: 'Give the id of the chat to start, from list_chats.' }
  if (conversationId === ctx.conversationId) {
    return { error: 'This chat is already running this reply. Send the task normally or add it to the prompt queue; start_chat is for another chat.' }
  }
  const content = text(value.content, MAX_MESSAGE_CHARS)
  if (!content) return { error: 'Give the chat a message to work on.' }
  const row = await ctx.db
    .prepare(`SELECT id, title, model, effort FROM conversations WHERE owner_sub = ? AND id = ?`)
    .bind(ctx.owner, conversationId)
    .first<{ id: string; title: string; model: string; effort: string }>()
  if (!row) return { error: 'That chat does not exist in this account.' }
  const wanted = value.model !== undefined && value.model !== null ? await resolveModel(ctx.env, ctx.owner, value.model) : null
  if (value.model !== undefined && value.model !== null && !wanted) {
    return { error: `Unknown model ${String(value.model)}. Use an id from list_models.` }
  }
  const gone = wanted ? null : await missingChatgptModel(ctx.env, ctx.owner, row.model)
  if (gone) return { error: `${gone} Give start_chat one from list_models if the person agrees.` }
  const model: ModelId = wanted?.id ?? ((await resolveModel(ctx.env, ctx.owner, row.model)) ? row.model : ctx.model)
  if (parseClaudeAgentModelId(model) || parseClaudeAgentModelId(row.model)) return { error: CLAUDE_AGENT_ONLY_CHATS }
  // Without one asked for, that chat goes on with its own level, not with this chat's.
  const picked = await pickEffort(ctx, model, value.effort, row.effort)
  if ('error' in picked) return { error: picked.error }
  const limit = dailyReplies(ctx.env)
  if (limit !== null && (await repliesToday(ctx.db, ctx.owner)) >= limit) {
    return { error: `Today's limit of ${limit} replies is reached. Try again when it resets.` }
  }
  await ctx.db
    .prepare(`UPDATE conversations SET model = ?, effort = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`)
    .bind(model, picked.effort ?? '', now(), ctx.owner, conversationId)
    .run()
  const updated = await ctx.db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(ctx.owner, conversationId).first<Record<string, unknown>>()
  const launch: ChatLaunch = {
    conversationId,
    content,
    model,
    ...(picked.effort ? { effort: picked.effort } : {}),
    approvals: ctx.approvals,
  }
  const effort = picked.effort ? `${effortLabel(picked.effort)} thinking` : 'default thinking'
  return {
    output: `Started “${row.title}” now with ${model} and ${effort}. This reply will run in that chat; if it was already replying, the work joins that reply.`,
    launches: [launch],
    ...(updated ? { chatsChanged: { updated: mapConversation(updated) } } : {}),
  }
}

async function updateChat(ctx: ChatToolContext, input: unknown): Promise<ToolOutcome> {
  const value = args(input)
  const conversationId = text(value.id, 100)
  if (!conversationId) return { error: 'Give the id of the chat to update, from list_chats.' }
  const row = await ctx.db
          .prepare(`SELECT id, title, model, effort, pinned, project_id, archived FROM conversations WHERE owner_sub = ? AND id = ?`)
    .bind(ctx.owner, conversationId)
    .first<{ id: string; title: string; model: string; effort: string; pinned: number; project_id: string | null; archived: number }>()
  if (!row) return { error: 'That chat does not exist in this account.' }
  let title = row.title
  if (value.title !== undefined) {
    if (typeof value.title !== 'string') return { error: 'The chat title must be text.' }
    title = value.title.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!title) return { error: 'Give the chat a non-empty title.' }
  }
  const newModel = value.model !== undefined && value.model !== null
  const newEffort = value.effort !== undefined && value.effort !== null
  let model = row.model
  if (newModel) {
    const known = await resolveModel(ctx.env, ctx.owner, value.model)
    if (!known) return { error: `Unknown model ${String(value.model)}.` }
    if (otherKind(known.id, row.model)) return { error: CLAUDE_AGENT_MIX }
    model = known.id
  }
  let effort = row.effort
  if (newModel || newEffort) {
    const picked = await pickEffort(ctx, model, value.effort, row.effort)
    if ('error' in picked) return { error: picked.error }
    effort = picked.effort ?? ''
  }
  let pinned = Boolean(row.pinned)
  if (value.pinned !== undefined) {
    if (typeof value.pinned !== 'boolean') return { error: 'Pinned must be true or false.' }
    pinned = value.pinned
  }
  let archived = Boolean(row.archived)
  if (value.archived !== undefined) {
    if (typeof value.archived !== 'boolean') return { error: 'Archived must be true or false.' }
    archived = value.archived
  }
  let projectId = row.project_id
  if (value.projectId !== undefined) {
    if (value.projectId === null || value.projectId === '' || value.projectId === 'none') projectId = null
    else if (typeof value.projectId === 'string') {
      const known = await ctx.db.prepare(`SELECT 1 FROM projects WHERE owner_sub = ? AND id = ?`).bind(ctx.owner, value.projectId).first()
      if (!known) return { error: 'That project does not exist in this account. Use list_projects to see the ids.' }
      projectId = value.projectId
    } else return { error: 'The project id must be text, or null to remove the chat from its project.' }
  }
  if (value.title === undefined && value.model === undefined && value.effort === undefined && value.pinned === undefined && value.projectId === undefined && value.archived === undefined) {
    return { error: 'Give at least one change: title, model, effort, pinned, projectId or archived.' }
  }
  // What is not given stays as it is in the database by now: the chat may be getting its name, or the person may be changing it.
  await ctx.db
    .prepare(`UPDATE conversations SET title = COALESCE(?, title), model = COALESCE(?, model), effort = COALESCE(?, effort), pinned = COALESCE(?, pinned), titled = MAX(titled, ?), project_id = CASE WHEN ? THEN ? ELSE project_id END, archived = COALESCE(?, archived) WHERE owner_sub = ? AND id = ?`)
    .bind(value.title === undefined ? null : title, newModel ? model : null, newModel || newEffort ? effort : null, value.pinned === undefined ? null : Number(pinned), value.title === undefined ? 0 : 1, value.projectId === undefined ? 0 : 1, projectId, value.archived === undefined ? null : Number(archived), ctx.owner, conversationId)
    .run()
  if (archived && !row.archived && (await pauseGoal(ctx.db, ctx.owner, conversationId, 'archived')) && conversationId !== ctx.conversationId) replies.stop(conversationId)
  if (value.title !== undefined) tellName(conversationId, title)
  const updated = await ctx.db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(ctx.owner, conversationId).first<Record<string, unknown>>()
  return {
    output: `Updated “${title}” (${conversationId}): model ${model}, ${effort ? effortLabel(effort) : 'default'} thinking, ${pinned ? 'pinned' : 'not pinned'}, ${archived ? 'archived' : 'active'}, ${projectId ? `project ${projectId}` : 'no project'}.`,
    ...(updated ? { chatsChanged: { updated: mapConversation(updated) } } : {}),
  }
}

async function duplicateChat(ctx: ChatToolContext, input: unknown): Promise<ToolOutcome> {
  const value = args(input)
  const conversationId = text(value.id, 100)
  if (!conversationId) return { error: 'Give the id of the chat to duplicate, from list_chats.' }
  const copy = await duplicateConversation(ctx.env, ctx.db, ctx.owner, conversationId)
  if (copy && ctx.scheduleId) await ctx.db.prepare(`UPDATE conversations SET schedule_id = ? WHERE owner_sub = ? AND id = ?`).bind(ctx.scheduleId, ctx.owner, copy.id).run()
  if (!copy) return { error: 'That chat does not exist in this account.' }
  return {
    output: `Duplicated the chat as “${copy.title}” (${copy.id}). It has the same messages and context marks, but no prompt queue or subagents.`,
    chatsChanged: { created: copy },
  }
}

async function deleteChat(ctx: ChatToolContext, input: unknown): Promise<ToolOutcome> {
  const value = args(input)
  const conversationId = text(value.id, 100)
  if (!conversationId) return { error: 'Give the id of the chat to delete, from list_chats.' }
  if (conversationId === ctx.conversationId) {
    return { error: 'This is the chat running this reply, so it cannot delete itself. Ask the person to delete it from the sidebar.' }
  }
  const row = await ctx.db
    .prepare(`SELECT title FROM conversations WHERE owner_sub = ? AND id = ?`)
    .bind(ctx.owner, conversationId)
    .first<{ title: string }>()
  if (!row) return { error: 'That chat does not exist in this account.' }
  await deleteConversation(ctx.env, ctx.db, ctx.owner, conversationId)
  return {
    output: `Deleted “${row.title}” (${conversationId}) and its messages, prompt queue and helpers.`,
    chatsChanged: { deletedId: conversationId },
  }
}

/**
 * Runs one of the agent's chat tools. Returns null for any other name so the
 * chat route can fall through to the prompt queue, history or desktop tools.
 */
export async function runChatTool(ctx: ChatToolContext, name: string, input: unknown): Promise<ToolOutcome | null> {
  if (!CHAT_TOOLS.has(name)) return null
  try {
    if (name === 'create_chats') return await createChats(ctx, input)
    if (name === 'list_chats') return await listChats(ctx, input)
    if (name === 'list_projects') return await listProjects(ctx)
    if (name === 'list_models') return await listModels(ctx, input)
    if (name === 'start_chat') return await startChat(ctx, input)
    if (name === 'update_chat') return await updateChat(ctx, input)
    if (name === 'duplicate_chat') return await duplicateChat(ctx, input)
    if (name === 'delete_chat') return await deleteChat(ctx, input)
    return await openChat(ctx, input)
  } catch (error) {
    return { error: error instanceof Error ? `Could not manage chats: ${error.message}` : 'Could not manage chats.' }
  }
}

