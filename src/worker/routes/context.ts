// GET /api/conversations/:id/context: what the chat's next request is made of.
// `new` stands for a chat that has not been created yet.

import { Hono } from 'hono'

import { DEFAULT_COMPACT_TOKENS, DEFAULT_MODEL, DEFAULT_SUBAGENT_DEPTH, DEFAULT_SUBAGENT_LIMIT, MAX_STORED_HISTORY, MAX_SUBAGENT_DEPTH, isSubagentLimit } from '../../shared/config'
import { capabilitiesOf, resolveModel } from '../ai'
import { privateJson } from '../auth'
import { availableTools } from '../available'
import { catalogPrompt, META_TOOLS, rankCategories } from '../catalogPrompt'
import { contextBreakdown, measuredPrompt } from '../contextBreakdown'
import { mapMessage } from '../db'
import type { AppContext } from '../env'
import { loadFacts, loadNotes } from '../memory'
import { fileParts, loadProjectMemory, openChatFolders, projectMemoryPrompt } from '../projectMemory'
import { chatPromptLayers } from '../prompt'
import { loadConnected } from '../ownTools'
import { loadSkills } from '../skills'
import { envFor, kindOf } from '../chatTools'
import { folderParam } from './projectMemory'
import { activeTools, normalizePinned, parseToolState, toolUsageCounts } from '../toolState'
import { profileForModel } from '../profile'

export const context = new Hono<AppContext>()

context.get('/:id/context', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const conversationId = c.req.param('id')
  const fresh = conversationId === 'new'
  const row = fresh
    ? {}
    : await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<Record<string, unknown>>()
  if (!row) return c.json({ error: 'Not found.' }, 404)

  const projectId = fresh ? (c.req.query('project') ?? null) : ((row.project_id as string | null | undefined) ?? null)
  const [project, settings, facts, notes, profile, messageRows, steering] = await Promise.all([
    projectId
      ? db
          .prepare(`SELECT name, path, instructions FROM projects WHERE owner_sub = ? AND id = ?`)
          .bind(owner, projectId)
          .first<{ name: string; path: string; instructions: string }>()
      : null,
    db
      .prepare(`SELECT instructions, compact_at, subagent_depth, subagent_limit, pinned_tools, share_location FROM user_settings WHERE owner_sub = ?`)
      .bind(owner)
      .first<{ instructions: string; compact_at: number; subagent_depth: number; subagent_limit: number; pinned_tools: string; share_location: number }>(),
    loadFacts(db, owner),
    loadNotes(db, owner),
    profileForModel(db, owner),
    db
      .prepare(
        `SELECT msg.*, meta.reasoning AS reasoning, meta.tools AS tools,
                act.steps AS activity_steps, act.duration_ms AS activity_duration,
                usage.prompt_tokens AS usage_prompt, usage.completion_tokens AS usage_completion
         FROM messages msg
         LEFT JOIN message_meta meta ON meta.message_id = msg.id AND meta.owner_sub = msg.owner_sub
         LEFT JOIN message_activity act ON act.message_id = msg.id AND act.owner_sub = msg.owner_sub
         LEFT JOIN message_usage usage ON usage.message_id = msg.id AND usage.owner_sub = msg.owner_sub
         WHERE msg.owner_sub = ? AND msg.conversation_id = ?
         ORDER BY msg.created_at DESC, msg.rowid DESC LIMIT ?`,
      )
      .bind(owner, conversationId, MAX_STORED_HISTORY)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT 1 FROM turn_steering WHERE owner_sub = ? AND taken = 1 AND reply_id =
           (SELECT id FROM messages WHERE owner_sub = ? AND conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1) LIMIT 1`,
      )
      .bind(owner, owner, conversationId)
      .first(),
  ])

  // The composer may already show another model than the row has.
  const asked = c.req.query('model')
  const target =
    (asked ? await resolveModel(c.env, owner, asked) : null) ??
    (await resolveModel(c.env, owner, typeof row.model === 'string' ? row.model : DEFAULT_MODEL)) ??
    (await resolveModel(c.env, owner, DEFAULT_MODEL))
  const capabilities = target ? await capabilitiesOf(c.env, target).catch(() => undefined) : undefined

  const kind = kindOf(fresh ? c.req.query('kind') : row.kind)
  const env = envFor(c.env, kind, conversationId)
  const saved = kind === 'code' && typeof row.workdir === 'string' ? row.workdir.trim() : ''
  const projectFolder = (kind === 'code' && project?.path?.trim()) || null
  // A chat that is not saved yet names its folder; it is read only when it is open already.
  const draft = fresh && kind === 'code' ? folderParam(c.req.query('folder')) : ''
  const own = saved || draft
  const folder = own || projectFolder || ''
  const toolState = parseToolState(row.tool_state)
  const order = toolState.order.length ? toolState.order : rankCategories(await toolUsageCounts(db, owner))
  const messages = messageRows.results.map(mapMessage).reverse()
  const lastReply = messages.findLast((message) => message.role === 'assistant')?.id
  const open = await openChatFolders(env, { project: projectFolder, own: saved || null, draft: draft || null })
  const [memory, { skills }, mcp] = await Promise.all([
    loadProjectMemory(env, open.root, { ...open, lastReply }),
    loadSkills(env, db, owner, folder || null),
    loadConnected(env, folder || null),
  ])
  const files = fileParts({ ...memory, root: folder || null, project: projectFolder, draft: draft || null })
  // They may be there now and still have been missed: the last reply waited for them in vain.
  if (!files.problems.length && row.without_files && row.without_files === lastReply) {
    files.problems.push('The last reply went out without all of these files, because they could not be read. The next message reads them again.')
  }
  return privateJson(
    c,
    contextBreakdown({
      layers: chatPromptLayers({
        context: undefined,
        network: (c.req.raw as Request & { cf?: unknown }).cf,
        acceptLanguage: c.req.header('accept-language') ?? '',
        shareLocation: Number(settings?.share_location ?? 1) !== 0,
        instructions: (settings?.instructions ?? '').trim(),
        profile,
        project: project ?? null,
        projectMemory: projectMemoryPrompt(memory),
        facts,
        notes,
        maxSubagentDepth: Math.max(0, Math.min(MAX_SUBAGENT_DEPTH, Number(settings?.subagent_depth ?? DEFAULT_SUBAGENT_DEPTH) || 0)),
        maxActiveSubagents: isSubagentLimit(settings?.subagent_limit) ? settings.subagent_limit : DEFAULT_SUBAGENT_LIMIT,
        chat: conversationId,
        workdir: folder ? { path: folder, source: own ? 'chat' : 'project' } : null,
        catalog: catalogPrompt(order, { mcp: mcp.categories, env: env }),
        env: env,
        skills,
      }),
      files,
      // A model that cannot call tools is not sent any.
      tools: capabilities?.tools === false ? [] : activeTools(toolState, normalizePinned(settings?.pinned_tools ?? '[]'), availableTools(env), META_TOOLS, mcp),
      summary: typeof row.summary === 'string' ? row.summary : '',
      summaryUpTo: Number(row.summary_up_to ?? 0),
      messages,
      window: capabilities?.context ?? 0,
      compactTokens: Number(settings?.compact_at) || DEFAULT_COMPACT_TOKENS,
      measured: measuredPrompt(messages, Boolean(steering)),
    }),
  )
})
