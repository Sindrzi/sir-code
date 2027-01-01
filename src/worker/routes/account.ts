import { Hono } from 'hono'

import {
  CLAUDE_AGENT_ONLY_CHATS,
  DAILY_MESSAGE_LIMIT,
  DEFAULT_COMPACT_TOKENS,
  DEFAULT_SUBAGENT_DEPTH,
  DEFAULT_SUBAGENT_LIMIT,
  MAX_COMPACT_TOKENS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_SUBAGENT_DEPTH,
  MIN_COMPACT_TOKENS,
  MIN_SUBAGENT_DEPTH,
  NOT_READY,
  isSubagentLimit,
  normalizeProviderId,
  parseClaudeAgentModelId,
} from '../../shared/config'
import { callName, readProfileChanges, shortName } from '../../shared/profile'
import type { Me } from '../../shared/types'
import { claudeStatus } from '../claudeAgent'
import { aiConfigured, chatgptAccount, chatgptHasPlanUse, resolveModel } from '../ai'
import { privateJson } from '../auth'
import { listedModels, refreshModels } from '../modelList'
import { CATEGORIES, toolsIn } from '../toolCatalog'
import { normalizePinned } from '../toolState'
import { now, repliesToday, utcDay } from '../db'
import { forgetChatFiles } from '../chatFolders'
import { dropTasks } from '../backgroundTasks'
import type { AppContext } from '../env'
import { dropGoals } from '../goals'
import { loadProfile, saveProfile } from '../profile'
import { replies, stopAndWait } from '../replyRegistry'
import { dropSecrets } from '../secrets'
import { seedStatements } from '../seed'
import { abortAllSubagents } from '../subagents'

export const account = new Hono<AppContext>()

account.get('/me', async (c) => {
  const user = c.get('user')
  const db = c.get('db')
  const known = await db.prepare(`SELECT 1 FROM users WHERE owner_sub = ?`).bind(user.sub).first()
  if (!known) {
    const statements = [
      // Two windows opened at once both get here, so nothing may be written twice.
      db.prepare(`INSERT OR IGNORE INTO users (owner_sub, created_at) VALUES (?, ?)`).bind(user.sub, now()),
      // The local single-user profile starts with a sample conversation; an account only with its own.
      ...(c.env.CLOUD ? [] : seedStatements(db, user.sub)),
    ]
    await db.batch(statements)
  }
  const connections = await db.prepare(`SELECT DISTINCT provider FROM ai_connections WHERE owner_sub = ?`).bind(user.sub).all<{ provider: string }>()
  const chatgpt = await chatgptAccount(c.env, user.sub)
  const { page: profile, asked } = await loadProfile(db, user.sub)
  const body: Me = {
    user: { sub: user.sub, name: callName(profile) || user.name, shortName: shortName(profile.fullName), email: user.email, picture: profile.picture || user.picture },
    welcome: !asked,
    capabilities: {
      ai: aiConfigured(c.env) || connections.results.some(({ provider }) => !NOT_READY[normalizeProviderId(provider)]) || Boolean(chatgpt && chatgptHasPlanUse(chatgpt)) || (await claudeStatus(c.env)).state === 'ready',
      database: true,
    },
    usage: { used: await repliesToday(db, user.sub), limit: DAILY_MESSAGE_LIMIT, resetsAt: utcDay().end },
  }
  return privateJson(c, body)
})

account.get('/models', async (c) => privateJson(c, await listedModels(c.env, c.get('db'), c.get('user').sub, (work) => c.executionCtx.waitUntil(work))))

/** Asks the providers for their lists again: old ones when the picker opens, all of them on Refresh. */
account.post('/models/refresh', async (c) => {
  const { force } = await c.req.json<{ force?: unknown }>().catch(() => ({}) as { force?: unknown })
  return privateJson(c, await refreshModels(c.env, c.get('db'), c.get('user').sub, force === true))
})

account.get('/profile', async (c) => privateJson(c, (await loadProfile(c.get('db'), c.get('user').sub)).page))

/** Saves what is given and leaves the rest. */
account.put('/profile', async (c) => {
  const read = readProfileChanges(await c.req.json<unknown>().catch(() => null))
  if ('error' in read) return c.json({ error: read.error }, 400)
  return privateJson(c, await saveProfile(c.get('db'), c.get('user').sub, read.changes))
})

// The person's own instructions for the assistant: read and edited in
// Settings, and added to the system prompt of every reply.
type SettingsRow = {
  instructions: string
  compact_at: number
  subagent_depth: number
  subagent_limit: number
  pinned_tools: string
  smart_tool_search: number
  goal_model: string
  share_location: number
}
const SETTINGS_COLUMNS = 'instructions, compact_at, subagent_depth, subagent_limit, pinned_tools, smart_tool_search, goal_model, share_location'

const settingsOf = (row: Partial<SettingsRow> | null) => ({
  instructions: row?.instructions ?? '',
  limit: MAX_INSTRUCTIONS_CHARS,
  compactTokens: Number(row?.compact_at) || DEFAULT_COMPACT_TOKENS,
  subagentDepth: Math.min(
    MAX_SUBAGENT_DEPTH,
    Math.max(MIN_SUBAGENT_DEPTH, Number(row?.subagent_depth ?? DEFAULT_SUBAGENT_DEPTH) || 0),
  ),
  subagentLimit: isSubagentLimit(Number(row?.subagent_limit)) ? Number(row?.subagent_limit) : DEFAULT_SUBAGENT_LIMIT,
  pinnedTools: normalizePinned(row?.pinned_tools ?? '[]'),
  smartToolSearch: Number(row?.smart_tool_search ?? 1) !== 0,
  goalModel: row?.goal_model ?? '',
  shareLocation: Number(row?.share_location ?? 1) !== 0,
})

account.get('/settings', async (c) => {
  const row = await c
    .get('db')
    .prepare(`SELECT ${SETTINGS_COLUMNS} FROM user_settings WHERE owner_sub = ?`)
    .bind(c.get('user').sub)
    .first<SettingsRow>()
  return privateJson(c, settingsOf(row))
})

account.put('/settings', async (c) => {
  type Input = { instructions?: unknown; compactTokens?: unknown; subagentDepth?: unknown; subagentLimit?: unknown; pinnedTools?: unknown; smartToolSearch?: unknown; goalModel?: unknown; shareLocation?: unknown }
  const input = await c.req.json<Input>().catch(() => ({}) as Input)
  if (
    input.instructions === undefined &&
    input.compactTokens === undefined &&
    input.subagentDepth === undefined &&
    input.subagentLimit === undefined &&
    input.pinnedTools === undefined &&
    input.smartToolSearch === undefined &&
    input.goalModel === undefined &&
    input.shareLocation === undefined
  ) {
    return c.json({ error: 'Nothing to update.' }, 400)
  }
  let instructions: string | undefined
  if (input.instructions !== undefined) {
    if (typeof input.instructions !== 'string') return c.json({ error: 'instructions must be text.' }, 400)
    instructions = input.instructions.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim()
    if (instructions.length > MAX_INSTRUCTIONS_CHARS) {
      return c.json({ error: `Instructions can be up to ${MAX_INSTRUCTIONS_CHARS} characters.` }, 400)
    }
  }
  let compactTokens: number | undefined
  if (input.compactTokens !== undefined) {
    if (typeof input.compactTokens !== 'number' || !Number.isFinite(input.compactTokens) || input.compactTokens < MIN_COMPACT_TOKENS || input.compactTokens > MAX_COMPACT_TOKENS) {
      return c.json({ error: `Compact after a number of tokens between ${MIN_COMPACT_TOKENS} and ${MAX_COMPACT_TOKENS}.` }, 400)
    }
    compactTokens = Math.round(input.compactTokens)
  }
  let subagentDepth: number | undefined
  if (input.subagentDepth !== undefined) {
    if (
      typeof input.subagentDepth !== 'number' ||
      !Number.isInteger(input.subagentDepth) ||
      input.subagentDepth < MIN_SUBAGENT_DEPTH ||
      input.subagentDepth > MAX_SUBAGENT_DEPTH
    ) {
      return c.json({ error: `Subagent nesting must be a whole number from ${MIN_SUBAGENT_DEPTH} to ${MAX_SUBAGENT_DEPTH}.` }, 400)
    }
    subagentDepth = input.subagentDepth
  }
  let subagentLimit: number | undefined
  if (input.subagentLimit !== undefined) {
    if (!isSubagentLimit(input.subagentLimit)) {
      return c.json({ error: 'The subagent limit must be one of 0, 1, 2, 4, 8, 16 or -1 for unlimited.' }, 400)
    }
    subagentLimit = input.subagentLimit
  }
  let pinnedTools: string[] | undefined
  if (input.pinnedTools !== undefined) {
    const known = new Set(CATEGORIES.filter((category) => !category.parent).map((category) => category.id))
    if (!Array.isArray(input.pinnedTools) || !input.pinnedTools.every((id) => typeof id === 'string' && known.has(id))) {
      return c.json({ error: `Pinned tools must be a list of categories: ${[...known].join(', ')}.` }, 400)
    }
    pinnedTools = normalizePinned(input.pinnedTools)
  }
  if (input.smartToolSearch !== undefined && typeof input.smartToolSearch !== 'boolean') {
    return c.json({ error: 'smartToolSearch must be true or false.' }, 400)
  }
  if (input.shareLocation !== undefined && typeof input.shareLocation !== 'boolean') {
    return c.json({ error: 'shareLocation must be true or false.' }, 400)
  }
  // '' is the model of the chat.
  if (input.goalModel !== undefined && input.goalModel !== '' && !(await resolveModel(c.env, c.get('user').sub, input.goalModel))) return c.json({ error: 'Unknown model.' }, 400)
  if (parseClaudeAgentModelId(input.goalModel)) return c.json({ error: CLAUDE_AGENT_ONLY_CHATS }, 400)
  // Only what was sent is written over, so two saves at once keep both.
  const changes = Object.entries({
    instructions,
    compact_at: compactTokens,
    subagent_depth: subagentDepth,
    subagent_limit: subagentLimit,
    pinned_tools: pinnedTools && JSON.stringify(pinnedTools),
    smart_tool_search: input.smartToolSearch === undefined ? undefined : Number(input.smartToolSearch),
    goal_model: typeof input.goalModel === 'string' ? input.goalModel : undefined,
    share_location: input.shareLocation === undefined ? undefined : Number(input.shareLocation),
  }).filter((entry): entry is [string, string | number] => entry[1] !== undefined)
  const first = settingsOf(null)
  const row: Record<string, string | number> = {
    instructions: first.instructions,
    compact_at: 0,
    subagent_depth: first.subagentDepth,
    subagent_limit: first.subagentLimit,
    pinned_tools: JSON.stringify(first.pinnedTools),
    smart_tool_search: Number(first.smartToolSearch),
    goal_model: first.goalModel,
    share_location: Number(first.shareLocation),
    ...Object.fromEntries(changes),
    updated_at: now(),
  }
  const db = c.get('db')
  const owner = c.get('user').sub
  await db
    .prepare(
      `INSERT INTO user_settings (owner_sub, ${Object.keys(row).join(', ')}) VALUES (?${', ?'.repeat(Object.keys(row).length)})
       ON CONFLICT(owner_sub) DO UPDATE SET ${[...changes.map(([column]) => column), 'updated_at'].map((column) => `${column} = excluded.${column}`).join(', ')}`,
    )
    .bind(owner, ...Object.values(row))
    .run()
  const saved = await db.prepare(`SELECT ${SETTINGS_COLUMNS} FROM user_settings WHERE owner_sub = ?`).bind(owner).first<SettingsRow>()
  return privateJson(c, settingsOf(saved))
})

// The tool categories, for the pinning list in Settings.
account.get('/tool-catalog', (c) =>
  c.json({
    items: CATEGORIES.map((category) => ({
      id: category.id,
      name: category.name,
      description: category.description,
      count: toolsIn(category.id).filter((tool) => !c.env.TOOLS || c.env.TOOLS.has(tool)).length,
      parent: category.parent ?? null,
    })).filter((category) => category.count > 0),
  }),
)

account.delete('/account/conversations', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  await dropGoals(db, owner, null)
  abortAllSubagents()
  await Promise.all(replies.running().map((reply) => stopAndWait(reply.conversationId)))
  await dropTasks(c.env, db, owner, null)
  const chats = await db.prepare(`SELECT id FROM conversations WHERE owner_sub = ?`).bind(owner).all<{ id: string }>()
  await db.batch([
    db.prepare(`DELETE FROM subagent_queue WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM subagent_approvals WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM subagent_messages WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM subagents WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM message_activity WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM message_meta WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM message_usage WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM side_usage WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM messages WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM reply_drafts WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM claude_turns WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM conversation_marks WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM chat_pictures WHERE owner_sub = ?`).bind(owner),
    // An import that is being written sees that its row is gone, and stops.
    db.prepare(`DELETE FROM chat_imports WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM prompt_queue WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM question_answers WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM permission_rules WHERE owner_sub = ? AND scope = 'chat'`).bind(owner),
    db.prepare(`DELETE FROM conversations WHERE owner_sub = ?`).bind(owner),
  ])
  await dropSecrets(c.env, 'chat')
  await forgetChatFiles(c.env, chats.results.map((chat) => chat.id))
  return privateJson(c, { ok: true })
})
