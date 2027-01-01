// POST /api/chat: one user turn in, one streamed reply out. The reply is a
// server-sent event stream of ChatEvent JSON (shared/types.ts). The browser
// never talks to the model API directly; this route does, with the server key.

import { askAgain, dropDraft, keepDraft, openDraft } from '../replyDrafts'
import { gaveAnswer, keepStoppedReply } from '../replyOutcome'
import { Hono, type Context } from 'hono'
import { streamSSE, type SSEStreamingApi } from 'hono/streaming'

import {
  DAILY_MESSAGE_LIMIT,
  DEFAULT_APPROVALS,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  compactLabel,
  CONTEXT_TRACE_MESSAGES,
  DEFAULT_COMPACT_TOKENS,
  DEFAULT_SUBAGENT_DEPTH,
  DEFAULT_SUBAGENT_LIMIT,
  MAX_MESSAGE_CHARS,
  MAX_SUBAGENT_DEPTH,
  MAX_STORED_HISTORY,
  isSubagentLimit,
  isApprovalMode,
  type ApprovalMode,
  effortNamed,
  isEffortLevel,
  worksAlone,
} from '../../shared/config'
import { isCostLimit, isModelMode, CLAUDE_AGENT_MIX, CLAUDE_AGENT_ONLY_CHATS, CLAUDE_CLOUD, otherKind, THINK_PROMPT, parseClaudeAgentModelId } from '../../shared/config'
import { parseMentions, plainMentions, type Mention } from '../../shared/mentions'
import type { ActivityStep, ApprovalRequest, ChatEvent, InputImage, Message, ReplySpeed, TokenUsage, ToolCall } from '../../shared/types'
import { takesLevel } from '../modelCatalog'
import { AiError, aiConfigured, capabilitiesOf, complete, costOf, missingChatgptModel, multiplierAt, onOwnNetwork, requestCost, resolveModel, upkeepModel, type ChatMessage, type ModelCall, type ModelTarget, type Piece } from '../ai'
import { CLAUDE_GUIDE, askClaudeCloud, chatAsText, claudeAnswers, claudeProblem, claudeStatus, asOwnCall, isHarmless, noteSession, partsOf, runClaude, sessionBefore, toolsForClaude, type GateCall } from '../claudeAgent'
import { envFor, kindOf } from '../chatTools'
import { callService } from '../service'
import { isMcpTool } from '../../shared/mcp'
import { cutAside, endedShort, rejection, toldAgent, unusableCalls } from '../modelStream'
import { MODEL_REFUSED } from '../chatgpt'
import { countReply, id, isClientId, mapConversation, mapMessage, now, repliesToday, saveActivity, saveUsage, scheduledRepliesToday, titleFrom, uncountReply, UNFINISHED_PART, utcDay } from '../db'
import { compactPoint, contextSize, fromMessages, keepRequest, lastRequest, longestSummary, rebuilt, reserveOf, sizeOf, squeezed, withLastWords, worthwhile, writeSummary } from '../compact'
import { hasWork, messageForModel } from '../context'
import { sweepDeleted } from '../conversationOps'
import { messageNeedsApproval, runMessageTool } from '../agentMessages'
import { judgeCall } from '../rules'
import { allowableNotice, noticeFor, notifyPerson, type PersonNotice } from '../notify'
import { personTime, windowClosed, WINDOW_CLOSED, WINDOW_OPEN } from '../personTime'
import { claimSteer, launchChats, personSteered, reportChat, runTaskTool, wakeForLeftovers, type TaskTarget } from '../backgroundTasks'
import { defaultTimeoutMs, readCallOptions, NO_BACKGROUND } from '../callOptions'
import { waitedCall } from '../waitCall'
import { runCall, type CallHost, type OutsideAnswer } from '../callRunner'
import { undoNotes } from '../checkpoints'
import type { AppContext } from '../env'
import { modeSaved, OUTSIDE_IN_AUTO, saveMode, whyInAuto } from '../chatMode'
import { opened, pause, replies, stopAndWait, type ReplyEntry } from '../replyRegistry'
import { isInternal } from '../wake'
import { runHistoryTool } from '../history'
import { seeZone } from '../historyQuery'
import { loadFacts, loadNotes, runMemoryTool } from '../memory'
import { imageParts, toolImageParts } from '../mentions'
import { expandMentions } from '../mentionSources'
import { runChatTool } from '../chats'
import { runChatSearchTool } from '../chatSearch'
import { refusePhoneFolders } from '../phoneFolders'
import { loadProjectMemory, openChatFolders, projectMemoryPrompt } from '../projectMemory'
import { profileForModel } from '../profile'
import { buildChatPrompt, chatPromptLayers, chatSituation, composePrompt, importedPrompt, importedSummary } from '../prompt'
import { loadVoice } from '../voice'
import { isVoiceTurn, voicePrompt, voiceToolState } from '../voicePrompt'
import { splitPrompt, stricterMode } from '../../shared/queuedPrompt'
import { listPromptQueue, pauseQueue, runQueueTool, takeFromQueue } from '../queue'
import { checkReach } from '../chatReach'
import { runSubagentTool } from '../subagents'
import { runUsageTool, toolUsageOf } from '../usage'
import { saveSideUsage, sideMeter } from '../sideUsage'
import { STOPPED } from '../usageInsights'
import { checkScheduleCall, runScheduleTool, timezoneOf } from '../scheduleTools'
import { afterReply, goalActive, goalPrompt, goalStands, goalStarter, goalWorkedOn, isLimit, pauseGoal, pauseGoalsOf, personDone, personSpeaks, personWrote, setGoal } from '../goals'
import { finishRun, SCHEDULED_PROMPT } from '../schedules'
import { goalError } from '../../shared/goal'
import { SCHEDULED_REPLIES } from '../../shared/schedules'
import { nameChat, newNames } from '../title'
import { ALL_TOOLS, runTool, type AllowOutside, type ToolImage, type ToolOutcome } from '../tools'
import { parseToolQuery, toolSearchSemantic } from '../toolSearch'
import { availableTools, notHere } from '../available'
import { catalogPrompt, META_TOOLS, openToolsResult, rankCategories, searchToolsResult } from '../catalogPrompt'
import { activeTools, afterCall, enableTools, inputOf, normalizePinned, noteSkills, openCategories, parseToolState, serializeToolState, toolUsageCounts, type ToolState } from '../toolState'
import { carryOutOwn, forgetAllowed, isOwnMaker, listOwn, loadConnected, proposeOwn, testedCall, UNATTENDED } from '../ownTools'
import { askedSkills, loadSkills, runSkillTool, skillDocs, skillsNote } from '../skills'
import { createSpeedMeter } from '../speed'
import { PLAN_PROMPT, parsePlan, planAllows, planDecisionForModel, planRefusal, planTools, withoutPlanTool } from '../planMode'
import { runPhoneTool, waitingJobs } from '../phoneJobs'
import { PHONE_APPROVED } from './approvals'
import { takePlanDecision } from './plans'
import { answersForModel, parseAnswers, questionRequest } from '../questions'
import { alreadyThere, answerForModel, askSecrets, checkSecrets, planSecrets, secretRequest, USES_SECRETS, type SecretUse } from '../secrets'
import type { Secret } from '../../shared/secrets'
import { scoped } from '../scope'
import { newRun, type Persistent } from '../persistent'
import { endRun, saveRun, takeRun } from '../persistentRuns'
import { parseTodos, todosForModel } from '../todos'

export const chat = new Hono<AppContext>()

/** So long before persistent work runs out of time the person is told. */
const TIME_IS_SHORT = 30 * 60_000

type Input = {
  conversationId?: unknown
  content?: unknown
  /** The app's own id for this message, the same when it is sent again. */
  clientId?: unknown
  /** The queued message to send: its id. Its text is read from the queue. */
  queued?: unknown
  model?: unknown
  regenerate?: unknown
  /** The assistant reply to answer again; defaults to the last one. */
  replyId?: unknown
  /** A user prompt to rewrite and answer again in place. */
  editMessageId?: unknown
  effort?: unknown
  /** Fast or persistent, and the most a persistent reply may cost. Without them the chat's own count. */
  modelMode?: unknown
  costLimit?: unknown
  /** A phone that may not use Auto sends a queued message: it goes in no freer mode than Ask. */
  neverAuto?: unknown
  /** The id the app already lists a new chat under, so the chat is the same one everywhere from the start. */
  draftId?: unknown
  approvals?: unknown
  images?: unknown
  /** The project a new chat should start in. */
  projectId?: unknown
  /** The folder a new chat should work in; null means the whole computer. */
  workdir?: unknown
  /** Chat or Code, for a new chat; Code when it is not said. */
  kind?: unknown
  /** Answered once, then left out of the context on later turns. */
  aside?: unknown
  /** /goal: the message is a condition, and the chat works until it is met (goals.ts). */
  goal?: unknown
  /** Sent from voice mode: the answer is read aloud. */
  voice?: unknown
  /** /think: draft an answer, save and verify it, then reply with the final one. */
  think?: unknown
  /** The browser's local clock, timezone and language, sent with every turn. */
  context?: unknown
  /** A saved row to answer (background work ended, another chat wrote); only the Worker itself may send it. */
  notice?: unknown
  /** Beside `notice`: a Stop after this place in the order means that it starts nothing. */
  since?: unknown
  /** Set by the phone connection; see ReplyEntry. */
  startedBy?: unknown
  /** The scheduled task this reply is a run of; only read from the Worker itself. */
  schedule?: unknown
  /** A scheduled chat started this reply; only read from the Worker itself. */
  scheduled?: unknown
}

/** A picture the app sent along, as a base64 data URL the API can read. */
const isInputImage = (value: unknown): value is InputImage => {
  if (!value || typeof value !== 'object') return false
  const { name, dataUrl } = value as Record<string, unknown>
  return typeof name === 'string' && typeof dataUrl === 'string' && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)
}

/** The pictures saved beside a direction. */
const imagesOf = (saved: string): InputImage[] => {
  try {
    const parsed = JSON.parse(saved) as unknown
    return Array.isArray(parsed) ? parsed.filter(isInputImage) : []
  } catch {
    // The text still steers.
    return []
  }
}

/** What an answer written again takes the place of, once there is something of it. */
type Replacing = {
  questionId: string
  /** The new words of an edited question. */
  content: string | null
  /** The messages after the question, and the lines commands left there. */
  ids: string[]
  marks: string[]
  /** How far the summary reached, and the one that fits what stays, when that is another one. */
  covered: number
  summary: { text: string; upTo: number } | null
}

/**
 * How long a dangerous tool, or the model's questions, wait for the person.
 * A reply goes on with nobody watching, so there is time to come back to it.
 */
const PERSON_TIMEOUT = 30 * 60_000
/** How often a working reply looks whether the window is still there. */
const WINDOW_LOOK = 10_000
/** A scheduled run often starts long before anyone is there. */
const SCHEDULED_TIMEOUT = 12 * 60 * 60_000
/** How long a presented plan may wait. After that it stays in the chat, and the person can still say go. */
const PLAN_TIMEOUT = 60 * 60_000
/** How often the waiting reply checks whether the answer has arrived. */
const APPROVAL_POLL = 400

// A write that does not complete in this long means the reader is gone:
// runtimes do not all report a closed connection, and a blocked write would
// otherwise hold the upstream request (and the credits it spends) open.
const WRITE_TIMEOUT = 10_000
/** How long a stopped reply waits for its request to end and say what it used. */
const LAST_WORDS = 3_000
const DECLINED = 'The user declined this action. Do not retry it unless they ask you to.'
/** Claude's calls that the app answers itself: on a card, or in the list above the composer. */
const ANSWERED_HERE = new Set(['ask_questions', 'present_plan', 'todo_write'])
/** The most of what a helper of Claude did that its card keeps. */
const HELPER_LOG = 8_000
/** Ends that the same request would meet again. */
const SAME_END = [MODEL_REFUSED, 'plan_limit', 'declined', 'cut_off', 'context_full']

/** The chat's place in the registry while its reply is being prepared. */
type Hold = {
  entry: ReplyEntry | null
  streaming: boolean
  arriving: string
  /** The chat whose goal waits for this message. */
  speaks: string
  /** Starts naming the chat; null when that is done or not needed. */
  name: (() => void) | null
}

const badClientId = (value: unknown) => value !== undefined && !isClientId(value)

/** Messages not saved yet: a second copy waits here until it can be recognised. */
const arriving = scoped(() => new Set<string>())

async function arrive(clientId: string): Promise<void> {
  while (arriving.has(clientId)) await pause(20)
  arriving.add(clientId)
}

/** The message a client id belongs to. A new chat's first message has no chat to look in yet. */
const seenMessage = (db: D1Database, owner: string, clientId: string, conversationId: unknown) =>
  db
    .prepare(`SELECT * FROM messages WHERE owner_sub = ? AND client_id = ?${conversationId ? ' AND conversation_id = ?' : ''}`)
    .bind(...[owner, clientId, ...(conversationId ? [conversationId] : [])])
    .first<Record<string, unknown>>()

/** The id the app chose, unless it is not one or a chat has it already. */
const newChatId = async (db: D1Database, wanted: unknown): Promise<string> =>
  isClientId(wanted) && !(await db.prepare(`SELECT 1 FROM conversations WHERE id = ?`).bind(wanted).first()) ? wanted : id()

chat.post('/', async (c) => {
  const hold: Hold = { entry: null, streaming: false, arriving: '', speaks: '', name: null }
  try {
    return await reply(c, hold)
  } finally {
    // Anything that ends the request before the reply runs must free the chat.
    if (hold.entry && !hold.streaming) {
      replies.end(hold.entry.replyId)
      hold.name?.()
    }
    arriving.delete(hold.arriving)
    // Refused, so there is nothing left to wait for.
    if (hold.speaks && !hold.streaming) personDone(hold.speaks)
  }
})

async function reply(c: Context<AppContext>, hold: Hold): Promise<Response> {
  const db = c.get('db')
  const owner = c.get('user').sub
  if (!aiConfigured(c.env) && !(await c.get('db').prepare(`SELECT 1 FROM ai_connections WHERE owner_sub = ? LIMIT 1`).bind(owner).first()) && !(await c.get('db').prepare(`SELECT 1 FROM chatgpt_accounts WHERE owner_sub = ? LIMIT 1`).bind(owner).first()) && !(await claudeStatus(c.env)).enabled) {
    return c.json({ error: 'not_configured', message: 'No AI API is connected yet. Add one in Settings → AI providers.' }, 503)
  }

  // A mode chosen from here on is newer than the one this message names.
  const choicesBefore = replies.choices()
  const input = await c.req.json<Input>().catch(() => ({}) as Input)
  if (badClientId(input.clientId) || badClientId(input.queued)) return c.json({ error: 'client_id', message: 'Invalid message id.' }, 400)
  // A message from the queue goes as it stands there now, under its own id.
  const queuedId = input.queued as string | undefined
  /** When the model and effort of this message were chosen. A later choice of the person's stays with the chat. */
  let chosenAt = now()
  /** The chat's own mode, when the queued message goes in a freer one: the chat has it back after this reply. */
  let modeAfter: ApprovalMode | null = null
  /** A queued message that an agent wrote: not the person's own words. */
  let agentQueued = false
  if (queuedId) {
    const row = (await listPromptQueue(db, owner, String(input.conversationId))).find((item) => item.id === queuedId)
    input.clientId = queuedId
    if (row) {
      const own = splitPrompt(row.content)
      const chatMode = isApprovalMode(input.approvals) ? input.approvals : DEFAULT_APPROVALS
      let mode: ApprovalMode = own.mode ?? (row.approvals ? 'ask' : chatMode)
      if (row.approvals || input.neverAuto === true) mode = stricterMode(mode, 'ask')
      if (row.byAgent) mode = stricterMode(mode, chatMode)
      agentQueued = Boolean(row.byAgent)
      if (stricterMode(mode, chatMode) !== mode) modeAfter = chatMode
      Object.assign(input, { content: own.text, images: row.images, approvals: mode })
      if (own.model !== undefined) Object.assign(input, { model: own.model, effort: own.effort ?? DEFAULT_EFFORT })
      else if (own.effort !== undefined) input.effort = own.effort
      if (own.model !== undefined || own.effort !== undefined) chosenAt = row.setAt
    }
  }
  const startedBy = typeof input.startedBy === 'string' ? input.startedBy.slice(0, 200) : ''
  if (startedBy && replies.isBarred(startedBy)) return c.json({ error: 'removed', message: 'This phone was removed.' }, 403)
  const editMessageId = typeof input.editMessageId === 'string' ? input.editMessageId : ''
  const replyId = typeof input.replyId === 'string' ? input.replyId : ''
  const regenerate = input.regenerate === true || Boolean(replyId) || Boolean(editMessageId)
  const rewrite = regenerate || Boolean(editMessageId)
  const internal = isInternal(c.req.raw.headers)
  // A goal does not start a reply while this message is on its way.
  if (!internal && typeof input.conversationId === 'string') personSpeaks((hold.speaks = input.conversationId))
  if (input.notice !== undefined && !internal) return c.json({ error: 'notice', message: 'Not allowed.' }, 403)
  const scheduleId = internal && typeof input.schedule === 'string' ? input.schedule : ''
  const noticeRow =
    typeof input.notice === 'string' && typeof input.conversationId === 'string'
      ? await db.prepare(`SELECT * FROM messages WHERE owner_sub = ? AND conversation_id = ? AND id = ?`).bind(owner, input.conversationId, input.notice).first<Record<string, unknown>>()
      : null
  if (input.notice !== undefined && !noticeRow) return c.json({ error: 'not_found', message: 'That notice is gone.' }, 404)
  const content = noticeRow ? String(noticeRow.content) : typeof input.content === 'string' ? input.content.replace(/\r\n?/g, '\n').trim() : ''
  if (!rewrite && !content) return c.json({ error: 'empty', message: 'Write a message first.' }, 400)
  if (editMessageId && !content) return c.json({ error: 'empty', message: 'The edited message cannot be empty.' }, 400)
  if (!noticeRow && content.length > MAX_MESSAGE_CHARS) return c.json({ error: 'too_long', message: `Messages can be up to ${MAX_MESSAGE_CHARS.toLocaleString()} characters.` }, 400)
  // An unknown model is refused, unless it is just the chat's own stored model
  // from an older release: that one falls back below, like a missing model.
  const unknownModel = input.model !== undefined && input.model !== null && !(await resolveModel(c.env, owner, input.model))
  if (typeof input.effort === 'string') input.effort = effortNamed(input.effort)
  if (input.effort !== undefined && input.effort !== DEFAULT_EFFORT && !isEffortLevel(input.effort)) {
    return c.json({ error: 'effort', message: 'Unknown thinking effort.' }, 400)
  }
  let effort = isEffortLevel(input.effort) ? input.effort : undefined
  // The permission mode chosen in the composer. Unknown values fall back to
  // asking, because that is the safe side to be wrong on.
  let approvals = isApprovalMode(input.approvals) ? input.approvals : DEFAULT_APPROVALS
  // Pictures ride with the message as data URLs.
  if (input.images !== undefined && !Array.isArray(input.images)) return c.json({ error: 'images', message: 'Invalid images.' }, 400)
  let aside = input.aside === true
  const newGoal = input.goal === true && !internal && !rewrite && !aside
  const wrongGoal = newGoal && goalError(content)
  if (wrongGoal) return c.json({ error: 'goal', message: wrongGoal }, 400)
  const think = input.think === true
  const images = (Array.isArray(input.images) ? input.images : []).filter(isInputImage)
  if (images.length !== (Array.isArray(input.images) ? input.images.length : 0)) {
    return c.json({ error: 'images', message: 'Only PNG, JPEG, GIF and WebP images can be sent.' }, 400)
  }
  if (input.conversationId !== undefined && typeof input.conversationId !== 'string') return c.json({ error: 'conversation', message: 'Invalid conversation.' }, 400)

  // The answer to this message was lost on its way: follow the reply it
  // started, or say that it is over.
  const clientId = rewrite || noticeRow ? undefined : (input.clientId as string | undefined)
  if (clientId) {
    await arrive(clientId)
    hold.arriving = clientId
    const seen = await seenMessage(db, owner, clientId, input.conversationId)
    if (seen) {
      const conversationId = String(seen.conversation_id)
      const running = replies.current(conversationId)
      if (running?.clientId === clientId) return follow(c, running)
      return c.json({ error: 'sent', message: 'This message was already sent.', conversationId }, 409)
    }
    if (queuedId && !(await listPromptQueue(db, owner, String(input.conversationId))).some((item) => item.id === queuedId)) {
      return c.json({ error: 'taken', message: 'This message is no longer in the queue.' }, 409)
    }
  }

  const used = await repliesToday(db, owner)
  if (used >= DAILY_MESSAGE_LIMIT) {
    return c.json({ error: 'limit', message: `You have reached today's limit of ${DAILY_MESSAGE_LIMIT} replies.`, resetsAt: utcDay().end }, 429)
  }

  // The conversation: existing, or created from this first message.
  const t = now()
  if (input.conversationId) await modeSaved(input.conversationId)
  let conversationRow = input.conversationId
    ? await db.prepare(`SELECT * FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, input.conversationId).first<Record<string, unknown>>()
    : null
  if (input.conversationId && !conversationRow) return c.json({ error: 'not_found', message: 'This chat no longer exists.' }, 404)
  if (queuedId && conversationRow?.queue_paused) return c.json({ error: 'paused', message: 'The queue is paused.' }, 409)
  if (!internal && input.context) seeZone(timezoneOf(input.context))
  // Everything a task sets off, also wake-ups and chats it made, shares one part of the day.
  const scheduledReply = internal && Boolean(scheduleId || input.scheduled || conversationRow?.schedule_id)
  const personTimeout = scheduledReply ? SCHEDULED_TIMEOUT : PERSON_TIMEOUT
  if (scheduledReply && (await scheduledRepliesToday(db, owner)) >= SCHEDULED_REPLIES) {
    return c.json({ error: 'limit', message: `Scheduled tasks have used their share of today's replies, ${SCHEDULED_REPLIES}.`, resetsAt: utcDay().end }, 429)
  }
  if (rewrite && !conversationRow) return c.json({ error: 'conversation', message: 'Nothing to regenerate.' }, 400)
  if (noticeRow && conversationRow) {
    // Nobody chose anything for this reply: it goes on as the last one did.
    if (isEffortLevel(conversationRow.effort)) effort = conversationRow.effort
    if (isApprovalMode(conversationRow.approvals)) approvals = conversationRow.approvals
  }
  const existingModel = typeof conversationRow?.model === 'string' ? (conversationRow.model as string) : undefined
  const wantedModel = typeof input.model === 'string' ? input.model : existingModel
  const agent = parseClaudeAgentModelId(wantedModel) !== null
  // A chat begun in the cloud stays without commands when it comes to a computer.
  const kind = conversationRow ? kindOf(conversationRow.kind) : c.env.CLOUD ? 'chat' : kindOf(input.kind)
  if (agent && kind === 'chat') return c.json({ error: 'model', message: 'Claude Agent works with commands and a folder. Start a new chat in Code mode for it, or choose another model.' }, 400)
  // Another program keeps its own record of such a chat, so the two kinds do not take turns in one.
  if (conversationRow && existingModel && otherKind(wantedModel, existingModel) && (await db.prepare(`SELECT 1 FROM messages WHERE owner_sub = ? AND conversation_id = ? AND role = 'assistant' LIMIT 1`).bind(owner, conversationRow.id).first())) {
    return c.json({ error: 'model', message: CLAUDE_AGENT_MIX }, 400)
  }
  if (agent) {
    // It runs under the person's own account, so only they set it to work.
    if (internal) return c.json({ error: 'model', message: CLAUDE_AGENT_ONLY_CHATS }, 400)
    if (newGoal) return c.json({ error: 'goal', message: CLAUDE_AGENT_ONLY_CHATS }, 400)
    const problem = claudeProblem(await claudeStatus(c.env))
    if (problem) return c.json({ error: 'model', message: problem }, 400)
  }
  const gone = await missingChatgptModel(c.env, owner, input.model ?? existingModel)
  if (gone) return c.json({ error: 'model', message: gone }, 400)
  if (unknownModel && input.model !== existingModel) return c.json({ error: 'model', message: 'Unknown model.' }, 400)
  const requestedTarget = typeof input.model === 'string' && !unknownModel ? await resolveModel(c.env, owner, input.model) : null
  const model: string =
    requestedTarget?.id ??
    (existingModel && (await resolveModel(c.env, owner, existingModel)) ? existingModel : DEFAULT_MODEL)
  const resolved = requestedTarget ?? (await resolveModel(c.env, owner, model))
  if (!resolved) return c.json({ error: 'not_configured', message: 'No AI API is connected yet. Add one in Settings → AI providers.' }, 503)
  const target: ModelTarget = resolved
  // Titles.
  const upkeep = upkeepModel(c.env, target)
  if (target.kind === 'builtin' && !target.apiKey) {
    return c.json(
      {
        error: 'not_configured',
        message:
          'The built-in API has no key. Set OPENAI_API_KEY, or connect a provider under Settings → AI providers.',
      },
      503,
    )
  }
  // A level only counts if this model really takes it; otherwise it is the
  // model's own, as after changing the model of a chat.
  const modelInfo = await capabilitiesOf(c.env, target)
  if (effort && !takesLevel(modelInfo?.thinking, effort)) effort = undefined
  // Only the person turns these on, for a chat: nothing that sends by itself can name one, and a queued message goes as its chat is set then.
  const named = !internal && !queuedId && input.modelMode !== undefined
  if (named && input.modelMode !== '' && !isModelMode(input.modelMode)) return c.json({ error: 'mode', message: 'Unknown way to work.' }, 400)
  if (named && input.costLimit !== undefined && input.costLimit !== 0 && !isCostLimit(input.costLimit)) return c.json({ error: 'limit', message: 'Give the limit in dollars, above 0.' }, 400)
  const wantedMode = named ? input.modelMode : conversationRow?.model_mode
  const modelMode = wantedMode === 'fast' && modelInfo?.fast ? 'fast' : wantedMode === 'persistent' && modelInfo?.persistent ? 'persistent' : ''
  const wantedLimit = named ? input.costLimit : conversationRow?.cost_limit
  const costLimit = modelMode === 'persistent' && isCostLimit(wantedLimit) ? wantedLimit : 0
  let fast = modelMode === 'fast'
  // Sending a picture to a model that only reads text would cost a request and
  // fail; say so here with the model's own name instead.
  if (images.length && modelInfo && !modelInfo.images) {
    const name = modelInfo.name ?? target.model
    return c.json({ error: 'images', message: target.model === CLAUDE_CLOUD && agent ? "Claude's cloud sees only what is in the repository on GitHub. Put the picture there, or send the message without it." : `${name} cannot see images. Choose a model that can.` }, 400)
  }
  // A new chat can start inside a project; the project must be the owner's.
  let startProject: string | null = null
  let startProjectPath: string | null = null
  if (!conversationRow && input.projectId !== undefined && input.projectId !== null) {
    if (typeof input.projectId !== 'string') return c.json({ error: 'project', message: 'Invalid project.' }, 400)
    const known = await db.prepare(`SELECT id, path FROM projects WHERE owner_sub = ? AND id = ?`).bind(owner, input.projectId).first<{ id: string; path: string }>()
    if (!known) return c.json({ error: 'project', message: 'This project no longer exists.' }, 404)
    startProject = known.id
    startProjectPath = known.path
  }
  // The folder a new chat works in. Set when the chat is created; later changes
  // go through PATCH /conversations/:id.
  let startWorkdir: string | null = null
  if (kind === 'code' && input.workdir !== undefined && input.workdir !== null) {
    if (typeof input.workdir !== 'string') return c.json({ error: 'workdir', message: 'Invalid folder.' }, 400)
    const folder = input.workdir.trim()
    if (!folder || folder.length > 500 || folder.includes('\0')) return c.json({ error: 'workdir', message: 'That folder path is not valid.' }, 400)
    startWorkdir = folder
  }
  if (startedBy && !conversationRow) {
    const refused = await refusePhoneFolders(c.env, db, owner, kind === 'chat' ? [] : [startWorkdir, startProjectPath])
    if (refused) return c.json(refused.body, refused.status)
  }
  const statements: D1PreparedStatement[] = []
  if (!conversationRow) {
    // `titled = 0`: this chat shows the beginning of the message until it has
    // its name.
    conversationRow = {
      id: await newChatId(db, input.draftId),
      owner_sub: owner,
      title: titleFrom(content),
      model,
      created_at: t,
      updated_at: t,
      project_id: startProject,
      titled: 0,
      workdir: startWorkdir,
      effort: effort ?? '',
      model_mode: modelMode,
      cost_limit: costLimit,
      kind: kind === 'chat' ? 'chat' : '',
    }
    statements.push(
      db
        .prepare(`INSERT INTO conversations (id, owner_sub, title, model, project_id, created_at, updated_at, titled, workdir, approvals, effort, model_mode, cost_limit, kind) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`)
        .bind(conversationRow.id, owner, conversationRow.title, model, startProject, t, t, startWorkdir, approvals, effort ?? '', modelMode, costLimit, conversationRow.kind),
    )
  } else {
    conversationRow.model = model
    conversationRow.effort = effort ?? ''
    conversationRow.updated_at = t
    statements.push(
      db
        .prepare(`UPDATE conversations SET model = CASE WHEN model_at > ? THEN model ELSE ? END, effort = CASE WHEN model_at > ? THEN effort ELSE ? END, updated_at = ? WHERE owner_sub = ? AND id = ?`)
        .bind(chosenAt, model, chosenAt, effort ?? '', t, owner, conversationRow.id),
    )
    if (named) {
      Object.assign(conversationRow, { model_mode: modelMode, cost_limit: costLimit })
      statements.push(db.prepare(`UPDATE conversations SET model_mode = ?, cost_limit = ? WHERE owner_sub = ? AND id = ? AND model_at <= ?`).bind(modelMode, costLimit, owner, conversationRow.id, chosenAt))
    }
    // A person's message carries its mode as a choice, below; a notice has none of its own.
    if (internal && !noticeRow) statements.push(db.prepare(`UPDATE conversations SET approvals = ? WHERE owner_sub = ? AND id = ?`).bind(approvals, owner, conversationRow.id))
  }
  const conversation = mapConversation(conversationRow)
  c.env = envFor(c.env, kind, conversation.id)
  const chosenLater = Number(conversationRow.model_at ?? 0) > chosenAt
  // What the end of a task sets going in a goal belongs to it, like the goal's own replies.
  const forGoal = noticeRow?.kind === 'goal' || (noticeRow?.kind === 'task' && (await goalActive(db, owner, conversation.id)))
  // A direction that wakes the chat is still the phone's that sent it.
  const starter = forGoal ? await goalStarter(db, owner, conversation.id) : noticeRow ? replies.directorOf(String(noticeRow.id)) : startedBy
  // One reply per chat. Answering an old message again replaces the reply that
  // is running; anything else has to join it (POST /steer).
  // A goal's reply that has not begun gives way to a person's message.
  for (let running = replies.current(conversation.id); running; running = replies.current(conversation.id)) {
    if (!internal) replies.overtake(conversation.id)
    // Told "busy" now, the app would find no reply that takes the message.
    if (!internal && running.opening) await opened(running)
    else if (!rewrite || internal || !(await stopAndWait(conversation.id))) return c.json({ error: 'busy', message: 'This chat is already replying.' }, 409)
  }
  const assistantMessageId = id()
  // Reserved with nothing awaited since the check, so two requests cannot
  // both start.
  const entry = replies.begin(conversation.id, assistantMessageId, starter, clientId)
  hold.entry = entry
  entry.opening = true
  entry.yields = noticeRow?.kind === 'goal'
  // The same for what a reply left over: a Stop since then, or the removal of its phone, holds.
  if (internal && typeof input.since === 'number' && (entry.stopRequested || replies.stoppedSince(conversation.id, input.since))) return c.json({ error: 'stopped', message: 'The person stopped it.' }, 410)
  // Asked now that a Stop finds this reply: one that came before has paused the goal.
  if (noticeRow?.kind === 'goal' && !(await goalStands(db, owner, conversation.id, String(noticeRow.meta)))) return c.json({ error: 'goal', message: 'The goal does not go on.' }, 410)
  const chosenMode = replies.modeOf(conversation.id)
  // Chosen while this request was being prepared: it counts, like a change during the reply.
  if (chosenMode.work && chosenMode.work.n > choicesBefore) entry.mode = chosenMode.work
  if (!internal && input.conversationId && chosenMode.n <= choicesBefore) replies.choose(conversation.id, approvals)
  else modeAfter = null
  const modeChoice = chosenMode.n

  // The question to answer again, wherever it stands in the chat. Rows of one
  // time stand in the order they were written, here as in every other list.
  let again: (Record<string, unknown> & { place: number }) | null = null
  if (rewrite) {
    const find = (where: string, ...values: unknown[]) =>
      db
        .prepare(`SELECT *, rowid AS place FROM messages WHERE owner_sub = ? AND conversation_id = ? AND ${where} ORDER BY created_at DESC, rowid DESC LIMIT 1`)
        .bind(owner, conversation.id, ...values)
        .first<Record<string, unknown> & { place: number }>()
    const reply = replyId && !editMessageId ? await find(`id = ? AND role = 'assistant'`, replyId) : null
    if (replyId && !editMessageId && !reply) return c.json({ error: 'not_found', message: 'That reply is no longer here.' }, 404)
    if (reply) {
      // A question that still waits for its answer would go with what is replaced.
      const last = await find(`((role = 'user' AND kind = '') OR (role = 'assistant' AND NOT (content = '' AND interrupted = 0)))`)
      if (last?.role === 'user') return c.json({ error: 'unanswered', message: 'There is a newer question without an answer. Get an answer to that one first.' }, 409)
    }
    again = editMessageId
      ? await find(`id = ? AND role = 'user' AND kind = ''`, editMessageId)
      : reply
        ? await find(`role = 'user' AND (created_at < ? OR (created_at = ? AND rowid < ?))`, reply.created_at, reply.created_at, reply.place)
        : await find(`role = 'user'`)
    if (editMessageId && !again) return c.json({ error: 'not_found', message: 'That message is not here any more.' }, 404)
    if (!again) return c.json({ error: 'conversation', message: 'Nothing to regenerate.' }, 400)
    aside = Number(again.aside) === 1 || Number(reply?.aside ?? 0) === 1
  }

  // The messages this reply can build on, oldest first. A generous window: the
  // context sent to the model is bounded below, by summarising what does not fit.
  const historyRows = (
    await db
      .prepare(
        `SELECT msg.*, meta.reasoning AS reasoning, meta.tools AS tools,
                act.steps AS activity_steps, act.duration_ms AS activity_duration
         FROM messages msg
         LEFT JOIN message_meta meta ON meta.message_id = msg.id AND meta.owner_sub = msg.owner_sub
         LEFT JOIN message_activity act ON act.message_id = msg.id AND act.owner_sub = msg.owner_sub
         WHERE msg.owner_sub = ? AND msg.conversation_id = ?${again ? ' AND (msg.created_at < ? OR (msg.created_at = ? AND msg.rowid < ?))' : ''}
         ORDER BY msg.created_at DESC, msg.rowid DESC LIMIT ?`,
      )
      .bind(owner, conversation.id, ...(again ? [again.created_at, again.created_at, again.place] : []), MAX_STORED_HISTORY)
      .all()
  ).results as Record<string, unknown>[]
  // A reply row is empty while it streams; an orphan can linger after a lost
  // connection, and there is nothing in it to send. A stopped reply with no
  // text still has its work, and that stays.
  const all = historyRows
    .map((row) => mapMessage(row))
    .reverse()
    .filter((message) => message.content.trim().length > 0 || hasWork(message))
  // Asides were answered once and are deliberately not part of the context.
  const asides = new Set(historyRows.filter((row) => Number(row.aside ?? 0) === 1).map((row) => String(row.id)))
  const history = all.filter((message) => !asides.has(message.id))

  // What the conversation has already decided, kept in the row: the running
  // summary of its oldest messages and the last message it covers.
  const summary = {
    text: typeof conversationRow.summary === 'string' ? conversationRow.summary : '',
    upTo: Number(conversationRow.summary_up_to ?? 0),
  }

  /** When this chat came out of a file. What is older was not written here (chatFiles.ts). */
  const importedAt = Number(conversationRow.imported_at ?? 0)
  // Only the person's own words open files: not a notice, which may quote anyone, and not what stood in the file.
  let opening = ''
  let userMessage: Message
  // What the new answer takes the place of. All of it stays in the database as
  // it is, the words of an edited question and the summary too, and changes in
  // one step with the new reply being saved. A try that comes to nothing changes
  // nothing. What is written during this run is not among it, and is kept.
  let replacing: Replacing | null = null
  /** The question with its new words, or as asked further up: it is repeated above a reply that broke off and stands last. */
  let askedAgain = ''
  let mayStandLast = true
  /** Pictures that came with earlier directions of the reply that is answered again. */
  const shownBefore = new Map<string, InputImage[]>()
  /** After everything in the chat, also when its times come from a clock that is ahead. */
  let lastAt = 0
  if (again) {
    const target = mapMessage(again)
    userMessage = editMessageId ? { ...target, content } : target
    if (target.createdAt >= importedAt) opening = userMessage.content
    else {
      const before = new Set(parseMentions(target.content).map((mention) => `${mention.kind}:${mention.ref}`))
      // What the import itself keeps, or names as gone, is in this chat only.
      const opens = (mention: Mention) => mention.ref.startsWith('local-') || !before.has(`${mention.kind}:${mention.ref}`)
      opening = parseMentions(userMessage.content).filter(opens).map((mention) => userMessage.content.slice(mention.start, mention.end)).join(' ')
    }
    const later = (
      await db
        .prepare(`SELECT id, role, created_at FROM messages WHERE owner_sub = ? AND conversation_id = ? AND (created_at > ? OR (created_at = ? AND rowid > ?)) ORDER BY created_at ASC, rowid ASC`)
        .bind(owner, conversation.id, target.createdAt, target.createdAt, again.place)
        .all<{ id: string; role: string; created_at: number }>()
    ).results
    // An undo changed files, and they stay as they are.
    const marks = (
      await db
        .prepare(`SELECT id FROM conversation_marks WHERE owner_sub = ? AND conversation_id = ? AND kind <> 'undo' AND created_at >= ?`)
        .bind(owner, conversation.id, target.createdAt)
        .all<{ id: string }>()
    ).results
    replacing = { questionId: target.id, content: editMessageId ? content : null, ids: later.map((row) => row.id), marks: marks.map((row) => row.id), covered: summary.upTo, summary: null }
    lastAt = Number(later.at(-1)?.created_at ?? target.createdAt)
    if (editMessageId || later.some((row) => row.role === 'user')) {
      // A copy of an imported question would count as written here, and open the files it names.
      if (target.createdAt >= importedAt) askedAgain = userMessage.content
      else mayStandLast = false
    }
    history.push(userMessage)
    // If the summary already swallowed the prompt being answered again, its
    // coverage no longer matches the remaining messages: build it afresh. What
    // was cleared before the prompt stays out.
    if (summary.upTo >= target.createdAt) {
      const cleared = await db
        .prepare(`SELECT MAX(created_at) AS at FROM conversation_marks WHERE owner_sub = ? AND conversation_id = ? AND kind = 'clear' AND created_at < ?`)
        .bind(owner, conversation.id, target.createdAt)
        .first<{ at: number | null }>()
      summary.text = ''
      summary.upTo = Number(cleared?.at ?? 0)
      replacing.summary = summary
    }
    // The pictures that came with a direction are kept beside it. The model
    // sees again those of the reply that is answered anew.
    if (modelInfo?.images !== false) {
      const directions = await db
        .prepare(`SELECT message_id, images FROM turn_steering WHERE owner_sub = ? AND conversation_id = ? AND images <> '[]' AND (message_id = ? OR reply_id IN (SELECT value FROM json_each(?)))`)
        .bind(owner, conversation.id, target.id, JSON.stringify(replacing.ids))
        .all<{ message_id: string; images: string }>()
      for (const row of directions.results) {
        const sent = imagesOf(row.images)
        if (row.message_id === target.id) images.push(...sent)
        else shownBefore.set(row.message_id, sent)
      }
    }
  } else if (noticeRow) {
    // The row is saved already, and the history above ends with it.
    userMessage = mapMessage(noticeRow)
    if (!history.some((message) => message.id === userMessage.id)) history.push(userMessage)
  } else {
    userMessage = { id: id(), conversationId: conversation.id, role: 'user', content, model: null, interrupted: false, ...(aside ? { aside: true } : {}), createdAt: t }
    statements.push(
      db
        .prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at, aside, client_id) VALUES (?, ?, ?, 'user', ?, NULL, ?, ?, ?)`)
        .bind(userMessage.id, owner, conversation.id, content, t, aside ? 1 : 0, clientId ?? null),
    )
    if (clientId) statements.push(takeFromQueue(db, owner, conversation.id, clientId))
    history.push(userMessage)
    opening = content
  }
  // The reply's row exists from the start (empty), so the app knows its id
  // before the first token. It counts toward today's limit while streaming.
  const replyAt = Math.max(t, userMessage.createdAt, lastAt) + 1
  statements.push(
    db
      .prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at, aside, scheduled) VALUES (?, ?, ?, 'assistant', '', ?, ?, ?, ?)`)
      .bind(assistantMessageId, owner, conversation.id, model, replyAt, aside ? 1 : 0, scheduledReply ? 1 : 0),
    countReply(db, owner, assistantMessageId, t, scheduledReply),
    openDraft(db, owner, { id: assistantMessageId, conversationId: conversation.id, replaces: rewrite, asked: askedAgain }),
  )
  await db.batch(statements)
  if (entry.overtaken) {
    await db.batch([db.prepare(`DELETE FROM messages WHERE owner_sub = ? AND id = ?`).bind(owner, assistantMessageId), uncountReply(db, owner, assistantMessageId), dropDraft(db, owner, assistantMessageId)])
    return c.json({ error: 'goal', message: 'The person came first.' }, 410)
  }
  // From here on it is the reply of this chat, and what comes now joins it.
  entry.opening = false
  if (!aside) await goalWorkedOn(db, owner, conversation.id).run()
  if (!internal) personDone(conversation.id)
  if (newGoal) await setGoal(db, owner, conversation.id, plainMentions(content), startedBy)
  else if (!internal && !aside) await personWrote(db, owner, conversation.id, startedBy)
  const goalNote = aside ? '' : await goalPrompt(db, owner, conversation.id)
  // A launch wrote its own mode just now, perhaps on top of a newer choice.
  if (internal && !noticeRow && chosenMode.n > choicesBefore && !chosenMode.unsaved) chosenMode.unsaved = { chat: chosenMode.chat ?? 'not-auto' }
  // The chat is named beside the reply, which does not take the name along when
  // it ends. A server of the person's own may take one request at a time, and
  // the name would hold the reply back: there it is made once the reply is over.
  const nameAfter = onOwnNetwork(target.baseUrl) && onOwnNetwork(upkeep.baseUrl)
  const giveName = (message: Message, pictures: InputImage[]) => {
    const first = history.find((entry) => entry.role === 'user' && !entry.kind) ?? message
    const spent = sideMeter(c.env, db, owner, { conversationId: conversation.id, kind: 'title', model: upkeep.id })
    c.executionCtx.waitUntil(
      nameChat(c.env, db, owner, { conversationId: conversation.id, model: upkeep, messages: [first.content, message.content], images: pictures, afterReply: nameAfter, spent }).then((title) => {
        // Also for a window that joins the reply later: it reads the first event again.
        if (title) conversation.title = title
      }),
    )
  }
  const unnamed = !conversationRow.titled
  // Once the request for the reply is on its way, or when there will be none.
  if (unnamed) {
    hold.name = () => {
      hold.name = null
      giveName(userMessage, images)
    }
  }
  await saveMode(c.env, db, owner, conversation.id)
  arriving.delete(hold.arriving)
  hold.arriving = ''

  // The person's own instructions, when they wrote some in Settings.
  // A chat inside a project works in that folder and follows its rules, like a
  // repository's AGENTS.md.
  const projectId: string | null = (conversationRow.project_id as string | null | undefined) ?? null
  const project = projectId
    ? await db
        .prepare(`SELECT name, path, instructions FROM projects WHERE owner_sub = ? AND id = ?`)
        .bind(owner, projectId)
        .first<{ name: string; path: string; instructions: string }>()
    : null
  // Where this chat's file tools work: its own folder, else its project's, else
  // the whole computer. In Chat mode there is only the folder of the chat itself.
  const ownFolder = kind === 'code' && typeof conversationRow.workdir === 'string' && conversationRow.workdir.trim() ? conversationRow.workdir.trim() : ''
  const projectFolder = (kind === 'code' && project?.path?.trim()) || null
  const chatFolder = ownFolder || projectFolder
  const folderSource: 'chat' | 'project' = ownFolder ? 'chat' : 'project'
  const settings = await db
    .prepare(`SELECT instructions, compact_at, subagent_depth, subagent_limit, pinned_tools, smart_tool_search, share_location FROM user_settings WHERE owner_sub = ?`)
    .bind(owner)
    .first<{ instructions: string; compact_at: number; subagent_depth: number; subagent_limit: number; pinned_tools: string; smart_tool_search: number; share_location: number }>()
  const instructions = (settings?.instructions ?? '').trim()
  // The tool catalog: the chat starts with the core plus pinned categories and
  // whatever it opened before. The category list's order is frozen on the
  // chat's first reply, so the prompt prefix stays the same for its cache.
  const pinnedTools = normalizePinned(settings?.pinned_tools ?? '[]')
  const smartToolSearch = Number(settings?.smart_tool_search ?? 1) !== 0
  let toolState: ToolState = parseToolState(conversationRow.tool_state)
  const saveToolState = (next: ToolState) => {
    if (next === toolState) return Promise.resolve()
    toolState = next
    return db
      .prepare(`UPDATE conversations SET tool_state = ? WHERE owner_sub = ? AND id = ?`)
      .bind(serializeToolState(next), owner, conversation.id)
      .run()
      .then(() => undefined)
  }
  if (!toolState.order.length) await saveToolState({ ...toolState, order: rankCategories(await toolUsageCounts(db, owner)) })
  const voice = isVoiceTurn(conversation.id, input.voice, internal)
  if (voice) await saveToolState(voiceToolState(toolState))
  // The chat is level 0; its subagents may nest up to this depth. The active
  // count is per chat: parallel chats each have their own allowance and never
  // share or consume this one.
  const maxSubagentDepth = Math.max(0, Math.min(MAX_SUBAGENT_DEPTH, Number(settings?.subagent_depth ?? DEFAULT_SUBAGENT_DEPTH) || 0))
  const maxActiveSubagents = isSubagentLimit(settings?.subagent_limit) ? settings.subagent_limit : DEFAULT_SUBAGENT_LIMIT
  // Cloudflare adds IP-based city/region/country to the request when deployed;
  // locally it is absent and the browser's clock and locale still apply.
  const cf = (c.req.raw as Request & { cf?: unknown }).cf
  // The system message is assembled from named layers (worker/prompt.ts): the
  // built-in behavior prompt, the clock and place, the person's own settings,
  // the project's rules, remembered facts and notes, tool guidance, and the
  // memory check. Tool descriptions travel with the tools themselves
  // (tools.ts), not in this text.
  const open = await openChatFolders(c.env, { project: projectFolder, own: ownFolder || null })
  const [facts, notes, profile, projectMemory, skills, mcp] = await Promise.all([loadFacts(db, owner), loadNotes(db, owner), profileForModel(db, owner), loadProjectMemory(c.env, open.root, { ...open, reply: assistantMessageId }), loadSkills(c.env, db, owner, chatFolder), loadConnected(c.env, chatFolder)])
  const modelName = modelInfo?.name ?? target.name ?? target.model
  const where = {
    context: input.context,
    network: cf,
    acceptLanguage: c.req.header('accept-language') ?? '',
    shareLocation: Number(settings?.share_location ?? 1) !== 0,
    model: modelName === target.model ? modelName : `${modelName} (${target.model})`,
  }
  const situation = chatSituation(where)
  const baseSystem = buildChatPrompt({
    ...where,
    instructions,
    profile,
    project: project ?? null,
    projectMemory: projectMemoryPrompt(projectMemory),
    facts,
    notes,
    maxSubagentDepth,
    maxActiveSubagents,
    chat: conversation.id,
    workdir: chatFolder ? { path: chatFolder, source: folderSource } : null,
    think,
    catalog: catalogPrompt(toolState.order, { mcp: mcp.categories, env: c.env }),
    env: c.env,
    skills: skills.skills,
  })
  // For the context window: the files are listed there, but this reply had to go without.
  if (projectMemory.offline || projectMemory.notOpen || projectMemory.missing) {
    await db.prepare(`UPDATE conversations SET without_files = ? WHERE owner_sub = ? AND id = ?`).bind(assistantMessageId, owner, conversation.id).run()
  }
  const system = voice ? `${baseSystem}\n\n${voicePrompt((await loadVoice(db, owner)).settings)}` : baseSystem
  // How large a request may grow before the conversation is compacted. The size
  // is chosen in Settings; a model with a smaller window lowers it further,
  // leaving room for the summary and the answer.
  const contextWindow = modelInfo?.context ?? 0
  const budget = compactPoint(Number(settings?.compact_at) || DEFAULT_COMPACT_TOKENS, contextWindow)
  const noteOf = (text: string) =>
    !text ? '' : importedAt ? importedSummary(text) : `# Earlier in this conversation\nA summary of what was said before the messages below. Treat it as context you already know.\n\n${text}`
  // What the message mentions with @: a note for the model, and the pictures
  // that did not come with the message. The saved message stays as written.
  const mentioned = await expandMentions(c.env, db, owner, {
    text: userMessage.kind ? '' : opening,
    conversationId: conversation.id,
    folder: chatFolder,
    images,
    seesImages: modelInfo?.images === true,
    maxChars: Math.min(150_000, Math.floor(budget * 1.6)),
  })
  const recent = history.filter((message) => message.createdAt > summary.upTo)
  const summaryNote = noteOf(summary.text)
  // "Continue" after a stop: tell the model what it already did, because the
  // partial reply itself may be empty when the stop came during a tool.
  let resumeNote = ''
  if (!regenerate && conversationRow && /^(continue|kontynuuj|resume|go on|keep going|dalej)\b/i.test(content.trim())) {
    const lastReply = await db
      .prepare(
        `SELECT id, content, interrupted, created_at FROM messages
         WHERE owner_sub = ? AND conversation_id = ? AND role = 'assistant' AND id <> ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .bind(owner, conversation.id, assistantMessageId)
      .first<{ id: string; content: string; interrupted: number; created_at: number }>()
    // An imported one is in the messages below, and does not get the weight of a system message.
    // One that was cleared from the context stays out of it.
    if (lastReply && Number(lastReply.interrupted) === 1 && Number(lastReply.created_at) > summary.upTo && Number(lastReply.created_at) >= importedAt) {
      const activity = await db
        .prepare(`SELECT steps FROM message_activity WHERE owner_sub = ? AND message_id = ?`)
        .bind(owner, lastReply.id)
        .first<{ steps: string }>()
      let done: ActivityStep[] = []
      try {
        const parsed = JSON.parse(activity?.steps ?? '[]') as unknown
        if (Array.isArray(parsed)) done = parsed as ActivityStep[]
      } catch {
        /* the note still carries the partial answer */
      }
      const work: string[] = []
      for (const step of done.slice(-20)) {
        if (step.kind === 'tool') {
          const call = step.tool
          const input = call.input === undefined ? '' : ` ${JSON.stringify(call.input).slice(0, 400)}`
          const result = call.error
            ? ` -> error: ${String(call.error).slice(0, 1_200)}`
            : call.output
              ? ` -> ${String(call.output).slice(0, 1_200)}`
              : ''
          work.push(`- ${call.name} (${call.status})${input}${result}`)
        } else if (step.kind === 'note' && !step.notice) {
          work.push(`- You wrote: ${String(step.text).slice(0, 400)}`)
        }
      }
      resumeNote = [
        '# Continuing your interrupted reply',
        'The person stopped your previous reply and asked you to continue. Resume from exactly where it stopped: do not restart the task, do not repeat text or tool calls you already completed, and do not ask what to do next. Use the work already done below.',
        '',
        `The partial answer so far:\n${lastReply.content.trim() ? lastReply.content.trim().slice(0, 6_000) : '(no answer text yet; the work below is what happened before the stop)'}`,
        '',
        work.length ? `Work already done:\n${work.join('\n')}` : 'No tool calls had finished before the stop.',
        '',
        'Continue the answer from there. If a tool was cut off, check its result before repeating it.',
      ].join('\n')
    }
  }
  // The newest messages travel with their thinking and tool calls, so the model
  // can resume work instead of guessing what it already did. Older messages
  // stay as plain text; the summary covers the rest.
  const traceStart = Math.max(0, recent.length - CONTEXT_TRACE_MESSAGES)
  const undone = await undoNotes(db, owner, conversation.id, recent)
  const recentMessages: ChatMessage[] = recent
    .map((message, index) => ({ message, content: [undone.get(message.id), messageForModel(message, index >= traceStart)].filter(Boolean).join('\n\n') }))
    .filter(({ message, content }) => content.trim().length > 0 || message.role === 'user')
    .map(({ message, content }) => {
      const before = shownBefore.get(message.id)
      return { role: message.role, content: before?.length ? [{ type: 'text' as const, text: content }, ...imageParts(before)] : content }
    })
  const pictures = [...images, ...mentioned.images]
  if (pictures.length || mentioned.note) {
    // The pictures and the note belong to the question just asked, which is the
    // newest user message in the window. Older turns keep only their text.
    for (let at = recentMessages.length - 1; at >= 0; at--) {
      const message = recentMessages[at]
      if (message.role !== 'user') continue
      const text = [typeof message.content === 'string' ? message.content : '', mentioned.note].filter(Boolean).join('\n\n')
      recentMessages[at] = { role: 'user', content: pictures.length ? [{ type: 'text', text }, ...imageParts(pictures)] : text }
      break
    }
  }
  // Opened skills and a /skill the message starts with: after the messages, so the cached prefix stays.
  // A skill kept for the person is opened only for their own message or a scheduled one, not for what an agent wrote.
  const own = !userMessage.kind && !agentQueued && (!internal || Boolean(scheduleId))
  skills.asked = askedSkills(skills.skills, own ? userMessage.content : '', toolState.read)
  const skillNote = skillsNote(toolState, skills.skills, recent.findLast((message) => message.role === 'user')?.content ?? '', skills.asked)
  // The clock goes right before the newest question: everything above it stays
  // the same from one message to the next, and is read from the cache.
  const newest = recentMessages.findLastIndex((message) => message.role === 'user')
  const noteMessage = (text: string): ChatMessage => ({ role: importedAt ? 'user' : 'system', content: noteOf(text) })
  /** What stands before the conversation. */
  const lead: ChatMessage[] = [{ role: 'system', content: system }, ...(importedAt ? [{ role: 'system' as const, content: importedPrompt(importedAt) }] : [])]
  /** What was said before the newest question: this is what a summary takes the place of. */
  const past: ChatMessage[] = [...(summaryNote ? [noteMessage(summary.text)] : []), ...recentMessages.slice(0, Math.max(0, newest))]
  const before = recent.slice(0, Math.max(0, recent.findLastIndex((message) => message.role === 'user')))
  /** The question with what belongs to it, which stays word for word while this reply runs. */
  const turn: ChatMessage[] = [
    { role: 'system', content: situation },
    ...recentMessages.slice(Math.max(0, newest)),
    ...(skillNote ? [{ role: 'system' as const, content: skillNote }] : []),
    ...(scheduleId ? [{ role: 'system' as const, content: SCHEDULED_PROMPT }] : []),
    ...(goalNote ? [{ role: 'system' as const, content: goalNote }] : []),
    ...(resumeNote ? [{ role: 'system' as const, content: resumeNote }] : []),
  ]

  // Claude keeps its own record of the chat, and goes on from there unless the chat was cut or cleared since.
  const session = agent ? await sessionBefore(db, owner, before, aside) : null
  const cutSince = session && (await db.prepare(`SELECT 1 FROM conversation_marks WHERE owner_sub = ? AND conversation_id = ? AND kind <> 'undo' AND created_at > ?${again ? ' AND created_at < ?' : ''} LIMIT 1`).bind(owner, conversation.id, before[session.place].createdAt, ...(again ? [again.created_at] : [])).first())
  /** What Claude Code is told beside its own instructions: the person, the project and the folder, not how this app's own agent works. */
  const claudeSystem = () =>
    composePrompt([
      { id: 'app', source: 'built-in', content: CLAUDE_GUIDE },
      ...chatPromptLayers({ ...where, instructions, profile, project: project ?? null, projectMemory: projectMemoryPrompt(projectMemory), facts, notes, maxSubagentDepth, maxActiveSubagents, chat: conversation.id, workdir: chatFolder ? { path: chatFolder, source: folderSource } : null, env: c.env, skills: skills.skills }).filter(({ id }) => ['profile', 'settings', 'project', 'projectMemory', 'workdir', 'facts', 'notes'].includes(id)),
    ]) + (voice ? `\n\n${system.slice(baseSystem.length).trim()}` : '')

  const startedAt = Date.now()

  c.header('Cache-Control', 'private, no-store')
  hold.streaming = true
  return streamSSE(c, async (stream) => {
    // The whole reply runs under waitUntil: a closed window or another chat
    // does not end it. Only POST /chat/stop does. It is registered before the
    // first byte is sent.
    const work = generate(stream)
    c.executionCtx.waitUntil(work)
    await work
  })

  async function generate(stream: SSEStreamingApi) {
    const controller = new AbortController()
    const onSent = () => void (nameAfter || hold.name?.())
    let text = ''
    // The text of the round in progress. It streams as it arrives, but a round
    // that ends by calling tools was only a comment on the work: it moves out
    // of the answer and into the timeline.
    let roundText = ''
    let roundTextAt = 0
    // Claude's own blocks of the last round, which go back to it with the results.
    let roundWire: unknown[] | undefined
    let noteAt = 0
    // What the model did on the way to the answer, in the order it did it: each
    // stretch of thinking and each tool call, with how long it took. The
    // reply's working timeline is built from this; the answer stays apart.
    const steps: ActivityStep[] = []
    let openThought: Extract<ActivityStep, { kind: 'thought' }> | null = null
    let thoughtCount = 0
    const beginThought = () => {
      if (!openThought) {
        openThought = { kind: 'thought', text: '', startedAt: Date.now(), ms: 0 }
        steps.push(openThought)
        thoughtCount++
      }
      return openThought
    }
    const endThought = () => {
      if (!openThought) return
      openThought.ms = Date.now() - openThought.startedAt
      openThought = null
    }
    const tools = new Map<string, ToolCall>()
    // What every round of this reply has spent so far, as the API reported it.
    const totalUsage: TokenUsage = { prompt: 0, completion: 0 }
    const requests: TokenUsage[] = []
    // Requests that were cut short before the API had said what they used.
    let unknown = 0
    const count = (usage: TokenUsage) => {
      requests.push(usage)
      totalUsage.prompt += usage.prompt
      totalUsage.completion += usage.completion
      for (const kind of ['cached', 'cacheWrite', 'reasoning'] as const) if (usage[kind]) totalUsage[kind] = (totalUsage[kind] ?? 0) + usage[kind]
    }
    // Settles once the request that is open now has ended and is counted.
    let asking: Promise<void> = Promise.resolve()
    const speed = createSpeedMeter()
    let measured: ReplySpeed | undefined
    /** The persistent run this reply is a part of. */
    let chain = null as Persistent | null
    let toldTime = false
    // The dollars those tokens cost, at the model's prices and today's window: by request, as a long one may cost more.
    const costNow = () => (modelInfo ? requests.reduce((sum, usage) => sum + requestCost(modelInfo, usage), 0) : 0)
    /** What Fast cost more than the usual speed would have. */
    const fastExtra = () => {
      const price = modelInfo?.fast?.price
      return price && requests.reduce((sum, usage) => sum + (usage.fast ? requestCost(modelInfo, usage) - (modelInfo.cost.output ? costOf(modelInfo.cost, usage, multiplierAt(modelInfo.multipliers)) : 0) : 0), 0)
    }
    // Set when the person stops the reply.
    let gone = false
    let reading = true
    // Every event is kept for readers that join later (GET /chat/live). The
    // request's own reader may leave at any time: the runtime cancels the
    // stream, or a write sits unanswered for WRITE_TIMEOUT, and the reply just
    // goes on without it. Resolves false once the reply was stopped.
    const send = async (event: ChatEvent): Promise<boolean> => {
      if (gone) return false
      replies.push(assistantMessageId, event)
      if (reading) {
        let timer: ReturnType<typeof setTimeout> | undefined
        reading = await Promise.race([
          stream.writeSSE({ data: JSON.stringify(event) }).then(
            () => !stream.aborted,
            () => false,
          ),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), WRITE_TIMEOUT)
          }),
        ]).finally(() => clearTimeout(timer))
      }
      return !gone
    }
    // A tool the model decided on is work even if the stop arrived before its
    // timeline step was pushed: keep one entry per call, newest state wins.
    const activityNow = (): ActivityStep[] => {
      const activity: ActivityStep[] = steps.map((step) => (step === openThought ? { ...step, ms: Date.now() - step.startedAt } : step))
      const seen = new Set(activity.filter((step) => step.kind === 'tool').map((step) => (step.kind === 'tool' ? step.tool.id : '')))
      for (const [toolId, tool] of tools) {
        if (!seen.has(toolId)) activity.push({ kind: 'tool', tool, startedAt, ms: 0 })
      }
      return activity
    }
    const withExtra = (result: ReplySpeed): ReplySpeed => {
      const extra = result.fast && modelInfo?.cost.output ? fastExtra() : undefined
      return extra ? { ...result, fast: { ...result.fast!, extra } } : result
    }
    const workOf = (activity: ActivityStep[]) => ({
      ...toolUsageOf(activity),
      requests,
      unknown,
      effort,
      speed: (measured = withExtra(speed.result())),
      source: noticeRow ? String(noticeRow.kind || 'task') : scheduleId ? 'schedule' : internal ? 'launch' : '',
    })
    // The app can be closed at any moment, and then nothing below runs.
    const draft = keepDraft(db, owner, assistantMessageId, () => {
      const activity = activityNow()
      return { text, steps: activity, durationMs: Date.now() - startedAt, model, usage: totalUsage, cost: costNow(), work: workOf(activity) }
    }, c.env.CLOUD?.draftEvery)
    /** When the newest direction it took was sent: the reply stands after it. */
    let directedAt = 0
    /** Whether text it wrote stands in the chat already, before a direction. */
    let partSaved = false
    /** Puts the new answer in the place of the old branch. Goes in one batch with the row of the reply. */
    const replacement = (): D1PreparedStatement[] => {
      if (!replacing) return []
      const { questionId, content, summary, covered } = replacing
      // One value for all: D1 takes at most 100 of them.
      const [ids, marks] = [JSON.stringify(replacing.ids), JSON.stringify(replacing.marks)]
      const those = `IN (SELECT value FROM json_each(?))`
      return [
        ...(content === null ? [] : [db.prepare(`UPDATE messages SET content = ? WHERE owner_sub = ? AND id = ?`).bind(content, owner, questionId)]),
        // Unless the person cleared or compacted the chat meanwhile.
        ...(summary ? [db.prepare(`UPDATE conversations SET summary = ?, summary_up_to = ? WHERE owner_sub = ? AND id = ? AND summary_up_to = ?`).bind(summary.text, summary.upTo, owner, conversation.id, covered)] : []),
        // What they spent stays spent, dated by the rows that go now.
        db
          .prepare(
            `UPDATE message_usage SET conversation_id = ?, spent_at = COALESCE((SELECT m.created_at FROM messages m WHERE m.id = message_usage.message_id), 0)
             WHERE owner_sub = ? AND message_id ${those}`,
          )
          .bind(conversation.id, owner, ids),
        // The directions that stay belong to the new answer.
        db.prepare(`DELETE FROM turn_steering WHERE owner_sub = ? AND message_id ${those}`).bind(owner, ids),
        db.prepare(`UPDATE turn_steering SET reply_id = ? WHERE owner_sub = ? AND (message_id = ? OR reply_id ${those})`).bind(assistantMessageId, owner, questionId, ids),
        db.prepare(`DELETE FROM conversation_marks WHERE owner_sub = ? AND id ${those}`).bind(owner, marks),
        db.prepare(`DELETE FROM message_meta WHERE owner_sub = ? AND message_id ${those}`).bind(owner, ids),
        db.prepare(`DELETE FROM message_activity WHERE owner_sub = ? AND message_id ${those}`).bind(owner, ids),
        db.prepare(`DELETE FROM messages WHERE owner_sub = ? AND id ${those}`).bind(owner, ids),
      ]
    }
    /** `along`: what else changes in the moment the reply is there. */
    const save = async (interrupted: boolean, along = replacement()) => {
      endThought()
      const activity = activityNow()
      // The reply is placed where it finished, so directions sent while it ran
      // stay before it when the conversation is read back.
      const at = Math.max(Date.now(), replyAt, directedAt + 1)
      const ms = Date.now() - startedAt
      await db.batch([...along, db.prepare(`UPDATE messages SET content = ?, interrupted = ?, created_at = ? WHERE owner_sub = ? AND id = ?`).bind(text, interrupted ? 1 : 0, at, owner, assistantMessageId)])
      replacing = null
      await saveActivity(db, owner, assistantMessageId, activity, ms)
      await saveUsage(db, owner, assistantMessageId, model, totalUsage, costNow(), workOf(activity))
      return at
    }
    const discard = async (along: D1PreparedStatement[] = []) => {
      // Refused, or stopped before anything was asked. Text that stands in the chat was generated.
      const nothing = !totalUsage.prompt && !totalUsage.completion && !unknown && !partSaved
      await db.batch([...along, db.prepare(`DELETE FROM messages WHERE owner_sub = ? AND id = ?`).bind(owner, assistantMessageId), ...(nothing ? [uncountReply(db, owner, assistantMessageId)] : [])])
      await saveSideUsage(db, owner, { id: assistantMessageId, conversationId: conversation.id, kind: 'discarded', ...(gone ? { title: STOPPED } : {}), model, effort }, totalUsage, costNow(), requests.length + unknown, unknown)
    }
    /** Whether what there is of the reply is worth keeping. In the place of an older answer it has to be more than thoughts. */
    const worthKeeping = () => (replacing?.ids.length ? gaveAnswer(text, tools.size) : keepStoppedReply(text, steps, tools.size))
    /** Tells the person on their desktop, when they are not looking at this chat. */
    const announce = (kind: PersonNotice['kind'], detail: string, card?: ApprovalRequest) =>
      c.executionCtx.waitUntil(notifyPerson(c.env, { kind, conversationId: conversation.id, ...noticeFor(kind, conversation.title, detail), ...(card && allowableNotice(card)) }))
    /**
     * Waits for the person to allow or deny one tool. The app writes the answer
     * to the database, which is where both sides can see it. Stopping or
     * running out of time counts as a no. 'mode' when the person changed the
     * mode this was asked in; an answer they gave before that comes first.
     */
    const waitForApproval = async (approvalId: string, atComputer: boolean, asked: ApprovalMode): Promise<'approve' | 'deny' | 'mode'> => {
      entry.waiting = true
      try {
        return await approvalAnswer(approvalId, atComputer, asked)
      } finally {
        entry.waiting = false
      }
    }
    /** The answer to a card that is there by now, if any. */
    const answered = async (approvalId: string, atComputer: boolean): Promise<'approve' | 'deny' | null> => {
      const row = await db
        .prepare(`SELECT decision FROM tool_approvals WHERE owner_sub = ? AND id = ?`)
        .bind(owner, approvalId)
        .first<{ decision: string }>()
      if (!row) return null
      await db.prepare(`DELETE FROM tool_approvals WHERE owner_sub = ? AND id = ?`).bind(owner, approvalId).run()
      if (row.decision === 'approve') return 'approve'
      if (row.decision !== PHONE_APPROVED) return 'deny'
      // What will run on this computer from now on is looked at there.
      return atComputer ? null : 'approve'
    }
    const approvalAnswer = async (approvalId: string, atComputer: boolean, asked: ApprovalMode): Promise<'approve' | 'deny' | 'mode'> => {
      const over = personTime(c.env, personTimeout)
      while (!(await over())) {
        if (gone || controller.signal.aborted) return 'deny'
        const answer = await answered(approvalId, atComputer)
        if (answer) return answer
        takeMode()
        if (approvals !== asked) return 'mode'
        await new Promise((resolve) => setTimeout(resolve, APPROVAL_POLL))
      }
      return 'deny'
    }
    /**
     * Waits for the person's decision on a presented plan; null when none came,
     * 'wrote' when they sent or said something instead.
     */
    const waitForPlan = async (requestId: string) => {
      const over = personTime(c.env, Math.max(PLAN_TIMEOUT, personTimeout))
      while (!(await over())) {
        if (gone || controller.signal.aborted) return null
        const decision = await takePlanDecision(db, owner, requestId)
        if (decision) return decision
        if (await personSteered(db, owner, assistantMessageId)) return 'wrote' as const
        await new Promise((resolve) => setTimeout(resolve, APPROVAL_POLL))
      }
      return null
    }
    /**
     * Waits for the person to answer the questions the model asked, or to fill
     * in the form for a secret. The app shows them in a popup and writes the answer to the same database; a
     * reply that is stopped counts as no answer. 'wrote' when they sent or said
     * something instead, which the reply reads next.
     */
    const waitForRow = async (requestId: string, timeoutMs: number): Promise<{ answers: string } | 'wrote' | null> => {
      const over = personTime(c.env, timeoutMs)
      while (!(await over())) {
        if (gone || controller.signal.aborted) return null
        const row = await db
          .prepare(`SELECT answers FROM question_answers WHERE owner_sub = ? AND id = ?`)
          .bind(owner, requestId)
          .first<{ answers: string }>()
        if (row) {
          await db.prepare(`DELETE FROM question_answers WHERE owner_sub = ? AND id = ?`).bind(owner, requestId).run()
          return row
        }
        if (await personSteered(db, owner, assistantMessageId)) return 'wrote'
        await new Promise((resolve) => setTimeout(resolve, APPROVAL_POLL))
      }
      return null
    }
    const waitForAnswers = async (requestId: string, timeoutMs: number): Promise<ReturnType<typeof parseAnswers> | 'wrote'> => {
      const row = await waitForRow(requestId, timeoutMs)
      if (!row || row === 'wrote') return row
      try {
        return parseAnswers(JSON.parse(row.answers) as unknown)
      } catch {
        return null
      }
    }
    /**
     * Asks the person about a path outside the chat's folder. Auto asks only
     * where the app's own keys could be (`keys`), so a change to Auto answers
     * the card for any other path.
     */
    const askOutside = (name: string, input: unknown, path: string, keys: boolean): Promise<OutsideAnswer> => inTurn(() => outsideAnswer(name, input, path, keys))
    const outsideAnswer = async (name: string, input: unknown, path: string, keys: boolean): Promise<OutsideAnswer> => {
      const approvalId = id()
      let shown = false
      for (;;) {
        takeMode()
        await tellMode()
        const asked = approvals
        if (asked === 'all' || (asked === 'auto' && !keys)) {
          // A no that came just before the change is still a no.
          const late = shown ? await answered(approvalId, false) : null
          takeMode()
          if (late === 'deny') break
          if (late === 'approve') return { allow: true }
          if (approvals === asked) return { allow: asked === 'all' ? true : 'auto' }
          continue
        }
        const card: ApprovalRequest = { id: approvalId, tool: name, input, kind: 'outside', detail: path, ...(keys ? { keys: true as const } : {}), ...(asked === 'auto' ? { auto: OUTSIDE_IN_AUTO } : {}) }
        if (!(await send({ type: 'approval', approval: card }))) {
          return { refusal: 'The reply stopped before the person answered.' }
        }
        if (!shown) announce('approval', name, card)
        shown = true
        const answer = await waitForApproval(approvalId, false, asked)
        if (answer === 'approve') return { allow: true }
        if (answer === 'deny') break
      }
      return { refusal: `The person did not allow access to ${path}, which is outside this chat's folder. Do not try that path again: work inside the folder, or ask them where the files should go.` }
    }
    /**
     * Runs a file tool inside the chat's folder. A tool that wants a path
     * outside it stops before touching anything, the person is asked, and an
     * allowed call runs again. In Auto it only stops where the app's own keys
     * could be, as in a chat with no folder, which has the whole computer.
     */
    const runFileTool = async (name: string, input: unknown, timeoutMs: number, released: () => boolean, full: boolean | undefined, saving: boolean | undefined, secretUse: SecretUse, asIs: unknown, allowed: { outside?: AllowOutside } = {}): Promise<ToolOutcome> => {
      let allowOutside: AllowOutside = allowed.outside || approvals === 'all' || (!secretUse.asks && 'auto')
      for (;;) {
        const outcome = await runTool(c.env, name, input, chatFolder ?? undefined, owner, { chat: conversation.id, fullAccess: !chatFolder, allowOutside, auto: !secretUse.asks, full, timeoutMs, memoryKey: assistantMessageId, checkpoint: { chat: conversation.id, message: assistantMessageId }, saving, ...(USES_SECRETS.has(name) ? { secretUse } : {}) })
        if (!outcome.outside) return outcome
        if (allowOutside === true) return { error: `That path is still outside this chat's folder: ${outcome.outside}.` }
        // In the background there is no reply to hold for an answer.
        if (released()) return { error: `${outcome.outside} is outside this chat's folder, which needs the person's permission. Run it again without run_in_background so they can be asked.` }
        const answer = await askOutside(name, asIs, outcome.outside, outcome.outsideKeys === true)
        if ('refusal' in answer) return { error: answer.refusal }
        allowOutside = allowed.outside = answer.allow
      }
    }
    // The person stopped the reply: stop upstream, but keep the work. A reply with
    // no answer text yet still has a timeline of tools, and that is what a
    // later "continue" picks up from.
    const abandon = async () => {
      if (gone) return
      gone = true
      controller.abort()
      // It says as it ends what it has used, which takes a moment at most.
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([asking, new Promise((resolve) => (timer = setTimeout(resolve, LAST_WORDS)))])
      clearTimeout(timer)
      // A stopped retry keeps its partial answer in place of the old one;
      // an empty one leaves the old answer untouched.
      if (worthKeeping()) await save(true)
      else await discard(partSaved ? replacement() : [])
    }
    // A stop comes from another request, which may only leave a flag: the
    // runtime does not let it touch this one's work.
    let stopping: Promise<void> | null = null
    const watch = setInterval(() => {
      if (entry.stopRequested) stopping ??= abandon()
      const left = chain?.run.deadline ? chain.run.deadline - Date.now() : Infinity
      if (!toldTime && left > 0 && left < TIME_IS_SHORT) {
        toldTime = true
        announce('time', `${Math.max(1, Math.round(left / 60_000))} minutes for the persistent work, then it stops and keeps what it did.`)
      }
    }, 200)
    let failed: string | null = null
    let limited = false
    // How the reply ended for the goal: cut at its length it is judged like any other, and with calls that nothing can use it is not tried again.
    let [short, unusableEnd] = [false, false]
    // What an agent that gave this chat the work gets when the reply ended in an error.
    let told: ReturnType<typeof toldAgent> | null = null

    // The conversation as the model sees it, growing with each tool round.
    const messages: ChatMessage[] = [...lead, ...past, ...turn]
    // Its own system message, right after the first, so approving the plan can
    // take it out again.
    const planNote: ChatMessage = { role: 'system', content: PLAN_PROMPT }
    if (approvals === 'plan') messages.splice(1, 0, planNote)
    // The chat's own level is 0. Its subagents get a working context too, and
    // a place to schedule their background runs on this request's lifetime.
    const subagentContext = {
      db,
      env: c.env,
      owner,
      conversationId: conversation.id,
      depth: 0,
      maxDepth: maxSubagentDepth,
      model,
      effort,
      approvals,
      mode: () => (approvals !== 'plan' && entry.mode ? entry.mode.mode : approvals),
      projectId,
      waitUntil: (promise: Promise<unknown>) => c.executionCtx.waitUntil(promise),
    }
    const tasks: TaskTarget = {
      env: c.env,
      db,
      owner,
      conversationId: conversation.id,
      subagentId: null,
      replyId: assistantMessageId,
      waitUntil: (promise) => c.executionCtx.waitUntil(promise),
    }
    const messagesSent = { sent: 0 }
    const secretPlace = { chat: conversation.id, project: projectId }
    /** Every tool that is not part of the reply itself, in the order they are looked up. */
    const execTool = async (secretUse: SecretUse, name: string, input: unknown, { timeoutMs, released, full, saving, callId, asIs, allowed }: Parameters<CallHost['exec']>[2]): Promise<ToolOutcome> => {
      const outcome =
        (await mcp.run(name, input, { timeoutMs, full, plan: approvals === 'plan', released, signal: controller.signal, secretUse, startedBy: starter, callId })) ??
        (await runSkillTool(skills, name, input)) ??
        (await runMemoryTool(db, owner, name, input)) ??
        (await runTaskTool(tasks, name, input)) ??
        (await runMessageTool(tasks, { kind: 'chat', id: conversation.id, conversationId: conversation.id, approvals }, messagesSent, name, input)) ??
        (await runSubagentTool({ ...subagentContext, released }, name, input)) ??
        (await runChatTool(chatToolContext, name, input)) ??
        (await runScheduleTool(scheduleContext(), name, input)) ??
        (await runQueueTool(db, owner, conversation.id, name, input, { env: c.env, mode: approvals })) ??
        (await runChatSearchTool(db, owner, conversation.id, name, input)) ??
        (await runHistoryTool(db, owner, conversation.id, name, input)) ??
        (await runUsageTool(db, owner, name, input, { env: c.env, conversationId: conversation.id })) ??
        (await runPhoneTool(c.env, name, input, { chat: conversation.id, timeoutMs: timeoutMs ?? defaultTimeoutMs(name), signal: controller.signal })) ??
        (await runFileTool(name, input, timeoutMs, released, full, saving, secretUse, asIs ?? input, allowed))
      if (!outcome.launches?.length) return outcome
      const lines = await launchChats(tasks, outcome.launches.map((launch) => (conversationRow?.schedule_id ? { ...launch, scheduled: true } : launch)))
      return { ...outcome, output: [outcome.output ?? '', ...lines].join('\n') }
    }
    const hostFor = (callId: string, secretUse: SecretUse, batch?: string): CallHost => ({
      secretUse,
      checkpoint: { chat: conversation.id, message: assistantMessageId },
      target: tasks,
      folder: chatFolder,
      stopped: () => gone,
      paused: () => entry.waiting,
      detached: () => entry.detached.has(callId) || Boolean(batch && entry.detachedBatches.has(batch)),
      setDetachable: (value) => void (value ? entry.detachable.add(callId) : entry.detachable.delete(callId)),
      exec: (...call) => execTool(secretUse, ...call),
      auto: !secretUse.asks,
      askOutside: (path, input, keys) => askOutside('run_command', input, path, keys),
    })
    const chatToolContext = { db, env: c.env, owner, model, effort, approvals, projectId, workdir: ownFolder || null, kind, conversationId: conversation.id, scheduleId: String(conversationRow?.schedule_id ?? '') }
    const scheduleContext = () => ({
      env: c.env,
      db,
      owner,
      approvals,
      projectId,
      workdir: ownFolder || null,
      folder: chatFolder,
      timezone: timezoneOf(input.context),
      scheduled: Boolean(conversationRow?.schedule_id),
      unattended: internal,
    })
    const setMode = (mode: 'ask' | 'auto' | 'all') => {
      approvals = mode
      subagentContext.approvals = mode
      chatToolContext.approvals = mode
    }
    /**
     * Takes the mode the person chose since the last look. Nothing is awaited
     * here, so a call can be checked against it and started in one step. A
     * reply that plans leaves Plan only by the person's decision on the plan.
     */
    const takeMode = () => {
      if (approvals === 'plan' || !entry.mode) return
      setMode(entry.mode.mode)
      entry.mode = null
    }
    let toldMode = approvals
    /** Tells the app which mode the reply works in. */
    const tellMode = async () => {
      if (toldMode === approvals) return
      toldMode = approvals
      await send({ type: 'mode', mode: approvals })
    }
    /** Carries a plan out in the mode decided on its card, unless the person chose another one after that. */
    const leavePlan = async (mode: 'ask' | 'auto' | 'all', decidedAt: number) => {
      const later = entry.mode && (entry.mode.at > decidedAt || (entry.mode.at === decidedAt && entry.mode.mode === 'ask')) ? entry.mode.mode : null
      entry.mode = null
      setMode(later ?? mode)
      // A newer choice, Plan for the next message too, is saved already.
      if (chosenMode.at < decidedAt || (chosenMode.at === decidedAt && !later)) {
        replies.choose(conversation.id, mode)
        entry.mode = null
      } else if (!later) chosenMode.unsaved = { chat: chosenMode.unsaved?.chat ?? chosenMode.chat ?? 'not-auto', helpers: mode }
      const at = messages.indexOf(planNote)
      if (at >= 0) messages.splice(at, 1)
      await saveMode(c.env, db, owner, conversation.id)
      await tellMode()
    }
    /** The tools of one round: plan mode offers only what it allows. */
    const roundTools = () => {
      const active = activeTools(toolState, pinnedTools, availableTools(c.env), META_TOOLS, mcp)
      return approvals === 'plan' ? planTools(active, mcp.readers) : withoutPlanTool(active)
    }
    /**
     * Takes the directions the person sent into this reply while it runs. The
     * message rows already exist; here they join the model's conversation and
     * the app is told the model has seen them. `first` runs before the first of them joins.
     */
    const pendingSteering = async (first?: (direction: Message) => Promise<boolean>): Promise<{ added: boolean; gone: boolean }> => {
      const rows = (
        await db
          .prepare(
            `SELECT s.id AS steering_id, s.images, m.id AS message_id, m.content, m.kind, m.meta, m.created_at
             FROM turn_steering s
             JOIN messages m ON m.id = s.message_id AND m.owner_sub = s.owner_sub
             WHERE s.owner_sub = ? AND s.reply_id = ? AND s.taken = 0
             ORDER BY s.created_at ASC, s.rowid ASC`,
          )
          .bind(owner, assistantMessageId)
          .all()
      ).results as { steering_id: string; images: string; message_id: string; content: string; kind: string; meta: string; created_at: number }[]
      // Set before the rows it belongs to were saved.
      takeMode()
      let added = false
      for (const row of rows) {
        if (!(await claimSteer(db, owner, row.steering_id))) continue
        // Saved before this reply read the chat, so the model already has it.
        if (history.some((message) => message.id === row.message_id)) continue
        const images = imagesOf(row.images)
        const message = mapMessage({ ...row, id: row.message_id, conversation_id: conversation.id, role: 'user', model: null, interrupted: 0 })
        directedAt = Math.max(directedAt, message.createdAt)
        if (first && !added && !(await first(message))) return { added, gone: true }
        // "/name" sent into a running reply starts that skill as well.
        if (!message.kind) skills.asked?.push(...askedSkills(skills.skills, row.content))
        const steered = await expandMentions(c.env, db, owner, {
          text: message.kind ? '' : row.content,
          conversationId: conversation.id,
          folder: chatFolder,
          images,
          seesImages: modelInfo?.images === true,
          maxChars: 60_000,
        })
        const pictures = [...images, ...steered.images]
        // A notice says itself what it is and who it is from.
        const instruction = message.kind
          ? row.content
          : [
              '# Direction change from the person',
              'While you were working, the person sent this instruction. Apply it to the rest of this task from now on. Do not restart work that is already finished, do not repeat tool calls whose results still apply, and do not mention this note.',
              '',
              row.content,
              ...(steered.note ? ['', steered.note] : []),
            ].join('\n')
        const said: ChatMessage = { role: 'user', content: pictures.length ? [{ type: 'text', text: instruction }, ...imageParts(pictures)] : instruction }
        messages.push(said)
        directions.add(said)
        texts.set(message.id, message)
        added = true
        // The first try may have failed long before this reply ends.
        if (unnamed && !nameAfter && !message.kind) giveName(message, images)
        if (!(await send({ type: 'steer', message }))) return { added, gone: true }
      }
      return { added, gone: false }
    }
    /** What this chat says so far, to know later whether the last request still fits it. */
    const texts = new Map<string, Pick<Message, 'content' | 'createdAt'>>(recent.map((message) => [message.id, message]))
    const directions = new Set<ChatMessage>()
    const size = contextSize(roundTools)
    /** Not worth another try before the request is this large. */
    let compactAgainAt = 0
    /**
     * Has the model sum up the conversation and goes on from there. False when
     * nothing got shorter. `full`: the model has refused the request as too long.
     */
    const compactNow = async (full = false): Promise<boolean> => {
      const now = size.now(messages)
      const front = messages.slice(0, messages.indexOf(past[0] ?? turn[0]))
      const working = messages.indexOf(turn.at(-1)!) < messages.length - 1
      const foldable = sizeOf(messages) - sizeOf(front) - sizeOf(turn)
      if (foldable < worthwhile(budget) && !full) return false
      if (foldable < 200) return false
      const room = contextWindow ? contextWindow - Math.min(20_000, Math.round(reserveOf(contextWindow) * 0.6)) : 0
      let written = ''
      try {
        steps.push({ kind: 'note', text: `Compacting the conversation: it has reached ${compactLabel(now)} tokens.`, startedAt: Date.now(), ms: 0, notice: true })
        const note = steps.at(-1) as Extract<ActivityStep, { kind: 'note' }>
        if (!(await send({ type: 'note', text: note.text, at: steps.length - 1, notice: true }))) return false
        // While it works, the request it has just had is nearly all in the cache.
        // Before it starts, that is the last request of the reply before.
        const last = working ? null : lastRequest(conversation.id, target.id, summary.upTo, before)
        const source = working ? { messages, tools: roundTools(), effort } : (last ?? { messages: fromMessages(before, summary.text), tools: undefined, effort })
        const work = writeSummary(c.env, {
          model: target, messages: source.messages, tools: source.tools, effort: source.effort, session: conversation.id, signal: controller.signal,
          room: full && room ? Math.round(room * 0.8) : room, longest: longestSummary(budget),
          inputOf: (name) => inputOf(name, [...availableTools(c.env), ...META_TOOLS], mcp),
          spent: sideMeter(c.env, db, owner, { conversationId: conversation.id, kind: 'summary', model: target.id }),
        })
        asking = work.then(() => {}, () => {})
        written = await work
        note.ms = Date.now() - note.startedAt
      } catch (error) {
        if (gone) return false
        if (!(error instanceof AiError)) console.error('Could not compact a chat', error)
        // Whatever is wrong, the next request says it, unless there is still room for one.
        const over = full || (contextWindow > 0 && now > contextWindow - 2_000)
        compactAgainAt = now + worthwhile(budget)
        if (!over) return false
        const work = messages.slice(messages.indexOf(turn.at(-1)!) + 1)
        const left = Math.max(1_000, Math.round(Math.min(now, contextWindow || now) * 0.6) - sizeOf(front) - sizeOf(turn))
        const older = squeezed(past, Math.max(left - sizeOf(work), Math.round(left / 4)), 0)
        const less = [...front, ...older, ...turn, ...squeezed(work, Math.max(500, left - sizeOf(older)))]
        if (sizeOf(less) >= sizeOf(messages)) return false
        past.splice(0, Infinity, ...older)
        messages.splice(0, Infinity, ...less)
        size.reset()
        return true
      }
      if (gone) return false
      const text = withLastWords(written, before)
      const next = rebuilt({ messages, lead: front, summary: noteMessage(text), turn, said: directions, room: Math.round(budget / 4) })
      past.splice(0, Infinity, next[front.length])
      messages.splice(0, Infinity, ...next)
      size.reset()
      compactAgainAt = size.now(messages) + worthwhile(budget)
      // For the next reply. A side question is not part of the chat, and an
      // answer that is written again waits for that answer.
      if (!aside) {
        const upTo = working ? userMessage.createdAt : (before.at(-1)?.createdAt ?? summary.upTo)
        const kept = working ? withLastWords(text, [userMessage]) : text
        // Not over a /clear or /cut made meanwhile: that holds for the next reply.
        if (!replacing) await db.prepare(`UPDATE conversations SET summary = ?, summary_up_to = ? WHERE owner_sub = ? AND id = ? AND summary_up_to = ?`).bind(kept, upTo, owner, conversation.id, summary.upTo).run()
        summary.text = kept
        summary.upTo = upTo
        if (replacing) replacing.summary = summary
      }
      return true
    }
    /** Makes room before a request that would come too near to the end of the window. */
    const makeRoom = async () => {
      const now = size.now(messages)
      if (now > budget && now >= compactAgainAt) await compactNow()
    }
    /** Tells the model when the window was closed or opened while it works. */
    let [toldClosed, lookedAt] = [false, Number.NEGATIVE_INFINITY]
    const tellWindow = async () => {
      if (scheduledReply || Date.now() - lookedAt < WINDOW_LOOK) return
      lookedAt = Date.now()
      const closed = await windowClosed(c.env)
      if (closed === toldClosed) return
      toldClosed = closed
      messages.push({ role: 'user', content: `# Note from the app, not from the person\n${closed ? WINDOW_CLOSED : WINDOW_OPEN} Do not mention this note.` })
    }
    /**
     * A direction came while text was being written. The person has read that
     * text, so it stays as a part of its own, before the direction, and the
     * model has it in front of it too.
     */
    const keepPart = async (direction: Message): Promise<boolean> => {
      if (!roundText) return true
      const part: Message | null = roundText.trim()
        ? { id: id(), conversationId: conversation.id, role: 'assistant', content: roundText, model, interrupted: true, unfinished: true, ...(aside ? { aside: true } : {}), createdAt: direction.createdAt - 1 }
        : null
      if (part) {
        await db
          .prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, interrupted, created_at, aside, meta) VALUES (?, ?, ?, 'assistant', ?, ?, 1, ?, ?, ?)`)
          .bind(part.id, owner, conversation.id, part.content, model, part.createdAt, aside ? 1 : 0, UNFINISHED_PART)
          .run()
        partSaved = true
        texts.set(part.id, part)
        messages.push({ role: 'assistant', content: messageForModel(part) })
      }
      text = text.slice(0, text.length - roundText.length)
      const withdrawn = roundText
      roundText = ''
      return send({ type: 'withdraw', text: withdrawn, ...(part ? { kept: part, before: direction.id } : {}) })
    }
    /** The text of this round led to a tool call, so it is commentary: out of the answer and into the timeline, before the tools. */
    const moveToNote = async (): Promise<boolean> => {
      if (!roundText) return true
      const moved = roundText
      text = text.slice(0, text.length - moved.length)
      roundText = ''
      if (moved.trim()) steps.splice(noteAt, 0, { kind: 'note', text: moved.trim(), startedAt: roundTextAt, ms: Date.now() - roundTextAt })
      return send({ type: 'note', text: moved, at: noteAt })
    }
    /** Whether the person sent a direction this reply has not taken yet. */
    const steeringWaiting = () =>
      db
        .prepare(`SELECT 1 FROM turn_steering WHERE owner_sub = ? AND reply_id = ? AND taken = 0 LIMIT 1`)
        .bind(owner, assistantMessageId)
        .first()
    /** Says once in the chat what the model was asked for and did not take; the rest of the reply goes without. */
    const refusedPart = ({ text, about }: Extract<Piece, { kind: 'notice' }>) => {
      if (about === 'level') effort = undefined
      if (about === 'fast') fast = false
      if (about === 'persistent') chain = null
      steps.push({ kind: 'note', text, startedAt: Date.now(), ms: 0, notice: true })
      return send({ type: 'note', text, at: steps.length - 1, notice: true })
    }

    /**
     * Sends one request and gives its pieces to `take`, until that returns false.
     * The request then ends at once, as it does when the person stops the reply,
     * but it is read to its end all the same: what it has used counts.
     */
    const ask = (call: Pick<ModelCall, 'tools' | 'session' | 'cache'>, take: (piece: Piece) => Promise<boolean>, once = false): Promise<ToolCall[]> => {
      const read = async () => {
        // Its own controller ends this one call; the turn's controller is only
        // for the person stopping the whole reply.
        const cut = new AbortController()
        const signal = AbortSignal.any([controller.signal, cut.signal])
        let [sent, counted] = [false, false]
        const goesOut = () => {
          sent = true
          onSent()
        }
        try {
          const pieces = complete(c.env, { ...call, model: target, messages, signal, effort, fast, ...(chain && !once ? { persistent: chain } : {}), onSent: goesOut, speed, onRefused: () => void (sent = false), inputOf: (name) => inputOf(name, [...availableTools(c.env), ...META_TOOLS], mcp) })
          let step = await pieces.next()
          for (; !step.done; step = await pieces.next()) {
            if (step.value.kind === 'usage') {
              count(step.value.usage)
              counted = true
            } else if (!signal.aborted && !(await take(step.value))) cut.abort()
          }
          return signal.aborted ? [] : step.value
        } catch (error) {
          // Cutting this call is not a failed reply. A real upstream failure still propagates.
          if (signal.aborted) return []
          throw error
        } finally {
          if (signal.aborted && sent && !counted) unknown++
        }
      }
      const work = read()
      asking = work.then(
        () => {},
        () => {},
      )
      return work
    }

    const addThought = (said: string) => {
      beginThought().text += said
      return send({ type: 'reasoning', text: said, part: thoughtCount - 1 })
    }
    const addText = (said: string) => {
      // Text begins: the thinking before it is done. Whether this is the
      // answer or a comment on the way to a tool call shows at round's end.
      endThought()
      if (!roundText) {
        roundTextAt = Date.now()
        noteAt = steps.length
      }
      roundText += said
      text += said
      return send({ type: 'delta', text: said })
    }

    /**
     * One model call, its pieces streamed as they arrive. Returns the tools it
     * asked for. A direction from the person cuts the call short, so steering
     * changes a long answer while it is being written instead of after it finishes.
     */
    const round = (): Promise<ToolCall[]> => {
      roundWire = undefined
      let checkedAt = Date.now()
      const take = async (piece: Piece): Promise<boolean> => {
        if (piece.kind === 'reasoning') return addThought(piece.text)
        if (piece.kind === 'notice') return refusedPart(piece)
        if (piece.kind === 'tool') {
          // Deciding to call a tool ends that stretch of thinking.
          endThought()
          tools.set(piece.tool.id, piece.tool)
          return send({ type: 'tool', tool: piece.tool })
        }
        if (piece.kind === 'wire') roundWire = piece.content
        if (piece.kind !== 'text') return true
        return addText(piece.text)
      }
      // The conversation id is the session the API caches and routes by. A side
      // question is in no later request, but its own rounds after a tool.
      return ask({ tools: roundTools(), session: conversation.id, ...(aside && !tools.size ? { cache: 'start' } : {}) }, async (piece) => {
        if (!(await take(piece))) return false
        // Checking once a second keeps the read cheap while still making a
        // direction land promptly in a long stream.
        // Cut short, a persistent step would lose what it thought of; it takes the direction when it is over.
        if (chain || Date.now() - checkedAt <= 700) return true
        checkedAt = Date.now()
        return !(await steeringWaiting())
      })
    }

    /** One card, question or plan at a time: Claude's calls may come side by side. */
    let turnTaken: Promise<void> = Promise.resolve()
    const takeTurn = async (): Promise<() => void> => {
      const before = turnTaken
      let release!: () => void
      turnTaken = new Promise((resolve) => (release = resolve))
      await before
      return release
    }
    const inTurn = async <T>(run: () => Promise<T>): Promise<T> => {
      const release = await takeTurn()
      try {
        return await run()
      } finally {
        release()
      }
    }
    const whileWaiting = async <T>(answer: Promise<T>): Promise<T> => {
      entry.waiting = true
      try {
        return await answer
      } finally {
        entry.waiting = false
      }
    }
    /** What Claude's helpers did so far, by the call that started each. */
    const helperLog = new Map<string, string>()
    /** What the person wrote beside their yes to Claude's plan. */
    const addedToPlan: string[] = []

    /** Lets a tool of Claude's own run, asking about a path outside the folder first, and gives what came of it. */
    const runAtClaude = async (native: GateCall, call: ToolCall, secretUse: SecretUse): Promise<ToolOutcome> => {
      let allowOutside: AllowOutside = approvals === 'all' || ((!chatFolder || !secretUse.asks) && 'auto')
      for (;;) {
        const said = await native.allow({ allowOutside, secretUse, chat: conversation.id, checkpoint: { chat: conversation.id, message: assistantMessageId } })
        if (said.ok) return native.result()
        let refusal = said.refused ?? 'The call is no longer open.'
        if (said.outside) {
          const answer = allowOutside === true ? { refusal: `That path is still outside this chat's folder: ${said.outside}.` } : await askOutside(call.name, call.input, said.outside, said.keys === true)
          if ('allow' in answer) {
            allowOutside = answer.allow
            continue
          }
          refusal = answer.refusal
        }
        await native.deny(refusal)
        return { error: refusal }
      }
    }

    /**
     * Judges one call, asks the person where that is needed, runs it and shows
     * it. `native`: a tool of Claude's own, which runs there once it may. Null
     * when the reply was stopped meanwhile.
     */
    const runOne = async (asked: ToolCall, batch?: string, native?: GateCall): Promise<{ name: string; content: string; failed?: true; images?: ToolImage[]; outcome?: ToolOutcome } | null> => {
      const testing = asked.name === 'test_own_tool'
      if (testing) await mcp.prepare()
      const tested = testing ? testedCall(mcp, asked.input) : null
      const call: ToolCall = tested && 'name' in tested ? { ...asked, ...tested } : { ...asked, input: mcp.callInput(asked.name, asked.input) }
      /** A tool of Claude's that changes nothing by itself, and one the app knows nothing of, which is asked about. */
      const free = native !== undefined && isHarmless(native.tool)
      const unknownTool = native !== undefined && !free && native.tool === call.name && !isMcpTool(call.name)
      const waited = waitedCall(call.name, call.input)
      const own = mcp.ownAction(waited?.name ?? call.name, waited?.input ?? call.input)
      const me = { kind: 'chat' as const, id: conversation.id, conversationId: conversation.id }
      // A tool of the person's own to make, change or delete: worked out once, so what runs is what the question showed.
      let wish = null as Awaited<ReturnType<typeof proposeOwn>> | { refusal: string } | null
      /** What the mode, the rules and the secrets say about this call, in the mode that is on now. */
      const judge = async () => {
        takeMode()
        const mode = approvals
        const missing = notHere(c.env, call.name)
        if (missing) return { mode, refusal: missing }
        const checked =
          (await checkScheduleCall(scheduleContext(), call.name, call.input)) ??
          (await checkReach(db, owner, { conversationId: conversation.id, folder: chatFolder, approvals: mode, chatOnly: kind === 'chat', unattended: scheduledReply }, call.name, call.input))
        const inPlan = mode === 'plan' && !free && !planAllows(call.name, call.input, mcp.readers)
        const wanted = inPlan || (checked && 'refusal' in checked) ? null : await checkSecrets(c.env, call.name, call.input, secretPlace, mode, own?.secrets, chatFolder)
        const secretRefusal = wanted && ('refusal' in wanted ? wanted.refusal : mode === 'plan' ? planSecrets(wanted) : null)
        if (!inPlan && isOwnMaker(call.name)) wish ??= scheduledReply && mode !== 'all' ? { refusal: UNATTENDED } : await proposeOwn(c.env, chatFolder, call.name, call.input)
        const refusal = inPlan
          ? planRefusal(call.name, call.input, mcp.readers)
          : secretRefusal || (checked && 'refusal' in checked && checked.refusal) || (wish && 'refusal' in wish && wish.refusal) || (tested && 'refusal' in tested && tested.refusal)
        if (refusal) return { mode, refusal }
        const verdict = await judgeCall({
          env: c.env, db, owner, conversationId: conversation.id, folder: chatFolder, projectId, mode, name: call.name, input: call.input,
          toAgent: mode === 'ask' && (unknownTool || (await messageNeedsApproval(db, owner, me, call.name, call.input))),
          ...(own ? { version: own.version } : {}),
        })
        if (verdict.answer === 'block') return { mode, refusal: verdict.reason }
        // What runs later without the person, or reaches further than this chat, is theirs to allow, also in Auto.
        // So is a use of their secrets, whatever rule covers the command.
        const using = wanted && 'ids' in wanted ? wanted : null
        const reaching = checked !== null && 'detail' in checked && (!('ask' in checked) || checked.ask === true)
        const trying = testing && own !== null && !own.reads
        const alwaysAsks = reaching || Boolean(using?.ask) || wish !== null || trying
        if (!alwaysAsks && verdict.answer !== 'ask') return { mode, ids: [], card: null }
        const card: ApprovalRequest = {
          id: call.id,
          tool: call.name,
          input: call.input,
          ...(checked && 'detail' in checked ? { detail: checked.detail } : own ? { detail: own.detail } : native?.helper ? { detail: `Asked for by a helper of Claude (${native.helper}).` } : {}),
          ...(wish && 'proposal' in wish ? { own: wish.proposal } : {}),
          ...(using?.names.length ? { secrets: using.names } : {}),
          ...(using?.keys ? { keys: true as const } : {}),
          ...(!alwaysAsks && verdict.answer === 'ask' && verdict.always ? { always: verdict.always } : {}),
          ...(mode === 'auto' ? { auto: whyInAuto({ name: waited?.name ?? call.name, secrets: using, making: wish !== null, testing: trying, scheduling: reaching && checked !== null && 'ask' in checked, reaching }) } : {}),
        }
        return { mode, ids: using?.ids ?? [], card }
      }
      // A mode chosen while the call is looked at, or while its card is
      // open, makes it be looked at again. Between the last look at the
      // mode and the start of the call nothing is awaited.
      const release = await takeTurn()
      let judged: Awaited<ReturnType<typeof judge>>
      let answer: 'approve' | 'deny' | null = null
      let carded = false
      try {
        judged = await judge()
        let shown = false
        while (!answer) {
          await tellMode()
          takeMode()
          if (approvals !== judged.mode) {
            judged = await judge()
            continue
          }
          if (judged.refusal !== undefined) break
          // Auto mode is a yes to everything that would be asked.
          if (judged.mode === 'all') {
            answer = 'approve'
            break
          }
          if (!judged.card) {
            // A no that came just before the change is still a no.
            if (!shown) break
            shown = false
            answer = await answered(call.id, false)
            continue
          }
          if (!(await send({ type: 'approval', approval: judged.card }))) return null
          if (!shown) announce('approval', call.name, judged.card)
          shown = carded = true
          const given = await waitForApproval(call.id, wish !== null, judged.mode)
          if (gone) return null
          if (given !== 'mode') answer = given
        }
      } finally {
        release()
      }
      // What a helper of Claude does is a line in the helper's card, unless the person was asked about it.
      const quiet = Boolean(native?.helper) && !carded
      if (judged.refusal !== undefined) {
        const error = judged.refusal
        const refused: ToolCall = { ...call, status: 'error', error }
        if (!quiet) {
          tools.set(call.id, refused)
          steps.push({ kind: 'tool', tool: refused, startedAt: Date.now(), ms: 0 })
          if (!(await send({ type: 'tool', tool: refused }))) return null
        }
        await native?.deny(error)
        return { name: call.name, content: `Error: ${error}`, failed: true }
      }
      if (answer === 'deny') {
        const declined: ToolCall = { ...call, status: 'declined' }
        tools.set(call.id, declined)
        steps.push({ kind: 'tool', tool: declined, startedAt: Date.now(), ms: 0 })
        if (!(await send({ type: 'tool', tool: declined }))) return null
        await native?.deny(DECLINED)
        return { name: call.name, content: DECLINED }
      }
      // Only the person's yes allows a secret that is asked about.
      const approved = answer === 'approve' ? judged.ids : []
      const running: ToolCall = { ...call, status: 'running' }
      if (!quiet) tools.set(call.id, running)
      const step: ActivityStep = { kind: 'tool', tool: running, startedAt: Date.now(), ms: 0 }
      if (!quiet) {
        steps.push(step)
        if (!(await send({ type: 'tool', tool: running }))) return null
      }
      const secretUse: SecretUse = { place: secretPlace, approved, asks: !worksAlone(judged.mode), keys: judged.mode === 'all' || (answer === 'approve' && judged.card?.keys === true) }
      /** What goes back to Claude with its own question or plan; without it the call is answered with the outcome's words. */
      let fill: { input: object; leavePlan?: true } | null = null
      // Memory and the chat's own history live in D1 here; everything else
      // goes to the desktop service.
      let outcome: ToolOutcome & { backgrounded?: boolean }
      if (call.name === 'todo_write') {
        // The plan is shown in the app and kept by the person reading it;
        // nothing on disk changes.
        const todos = parseTodos(call.input)
        if (!todos) outcome = { error: 'todo_write needs a todos array with at least one step that has text.' }
        else {
          if (!(await send({ type: 'todos', todos }))) return null
          outcome = { output: todosForModel(todos) }
        }
      } else if (call.name === 'ask_questions') {
        // The questions are a popup on the person's screen, so the tool is
        // answered here rather than by the desktop service. The call's id
        // is the key both sides use for the answer.
        const request = questionRequest(call.input, call.id)
        if (!request) {
          outcome = { error: 'ask_questions needs at least one question, each with a title and at least two options.' }
        } else {
          const { timeout_seconds } = (call.input ?? {}) as { timeout_seconds?: unknown }
          const answers = await inTurn(async () => {
            if (!(await send({ type: 'questions', request }))) return null
            announce('question', request.questions[0]?.title ?? '')
            return whileWaiting(waitForAnswers(call.id, timeout_seconds ? readCallOptions(call.name, call.input).timeoutMs : personTimeout))
          })
          if (gone) return null
          if (native && Array.isArray(answers)) fill = { input: { answers: claudeAnswers(native.input, request.questions, answers) } }
          outcome = answers === 'wrote'
            ? { output: 'The person closed the questions by writing to you instead. Their message follows: take it as the answer, and ask again only for what it leaves open.' }
            : answers
            ? { output: answersForModel(request, answers) }
            : { error: 'The person did not answer in time. Continue with what you know, or say what you still need.' }
        }
      } else if (call.name === 'request_secret') {
        // A form on the person's screen, like the questions. Its value goes
        // from the app to the desktop service, never through this reply.
        const request = secretRequest(call.input, call.id, secretPlace)
        const known = 'error' in request || scheduledReply ? null : await askSecrets<{ items: Secret[] }>(c.env, 'visible', { place: secretPlace })
        const there = known && known.error === undefined ? known.items.find((item) => !('error' in request) && item.name === request.name) : undefined
        if (scheduledReply) outcome = { error: 'Nobody is there to fill in a form in a scheduled run. Say in your answer which secret is missing: its name, what it is for, and that it can be added under Settings, Secrets.' }
        else if ('error' in request) outcome = { error: request.error }
        else if (known?.error !== undefined) outcome = { error: known.error }
        else if (there) outcome = { output: alreadyThere(there, request.scope) }
        else {
          const row = await inTurn(async () => {
            if (!(await send({ type: 'secret', request }))) return null
            announce('question', `Needs ${request.label || request.name}`)
            return whileWaiting(waitForRow(call.id, personTimeout))
          })
          if (gone) return null
          outcome = row === 'wrote'
            ? { output: 'The person closed the form by writing to you instead. Their message follows. If it holds a key, do not use or repeat it: ask them to put a new one into the form.' }
            : row
            ? { output: answerForModel(row.answers, request.name) }
            : { error: 'The person did not fill in the form in time. Go on without this secret where you can, and say what is left until they add it.' }
        }
      } else if (call.name === 'present_plan') {
        const plan = parsePlan(call.input)
        if (approvals !== 'plan') {
          outcome = { error: 'Plan mode is off, so there is nothing to approve. Carry on with the task.' }
        } else if (!plan) {
          outcome = { error: 'present_plan needs the whole plan as Markdown in plan, and a short title.' }
        } else {
          const answer = await inTurn(async () => {
            if (!(await send({ type: 'plan', request: { id: call.id, ...plan } }))) return null
            announce('question', `Plan ready: ${plan.title}`)
            return whileWaiting(waitForPlan(call.id))
          })
          if (gone) return null
          if (answer && answer !== 'wrote' && answer.decision !== 'keep') {
            await leavePlan(answer.decision, answer.at)
            fill = { input: {}, leavePlan: true }
            if (native && answer.feedback?.trim()) addedToPlan.push(answer.feedback.trim())
          }
          outcome = {
            output: answer === 'wrote'
              ? 'The person wrote to you instead of deciding on the card. Their message follows. Plan mode stays on. If they want changes, revise the plan and present it again. If they agree, present the same plan again and say in one line that the work starts when they approve it on the card.'
              : answer
              ? planDecisionForModel(answer.decision, answer.feedback)
              : 'The person has not decided yet. Plan mode stays on: change nothing, and end your reply with one short line saying the plan is ready for them.',
          }
        }
      } else if (native) {
        outcome = await runAtClaude(native, call, secretUse)
      } else if (call.name === 'open_tools') {
        const requested = (call.input as { categories?: unknown } | null)?.categories
        // The person's Chrome only works through the extension: look first,
        // so the model gets the reason instead of tools that all fail.
        let chromeWhy: string | null = null
        if (Array.isArray(requested) && requested.some((id) => typeof id === 'string' && id.trim().toLowerCase() === 'chrome')) {
          const status = await runTool(c.env, 'browser_status', {}, chatFolder ?? undefined, owner).catch((error: unknown) => ({ error: String(error) }) as ToolOutcome)
          if (status.error) chromeWhy = status.error
          else if (/not connected/i.test(status.output ?? '')) chromeWhy = status.output ?? 'The browser extension is not connected.'
        }
        await mcp.prepare(requested)
        const opened = openToolsResult(requested, { unavailable: (id) => (id === 'chrome' ? chromeWhy : mcp.unavailable(id)), skills: skills.skills, mcp, env: c.env })
        await saveToolState(noteSkills(openCategories(toolState, opened.open, mcp.categories), { open: opened.skills }))
        outcome = opened.error ? { error: opened.error } : { output: opened.output }
      } else if (call.name === 'search_tools') {
        const parsed = parseToolQuery(call.input)
        await mcp.prepare()
        const semantic = 'error' in parsed ? null : await toolSearchSemantic(c.env, parsed, smartToolSearch, [...skillDocs(skills.skills), ...mcp.docs])
        const found = searchToolsResult(call.input, toolState.order, { semantic, skills: skills.skills, mcp, env: c.env })
        await saveToolState(enableTools(toolState, found.tools, mcp.categories))
        outcome = found.error ? { error: found.error } : { output: found.output }
      } else if (wish && 'proposal' in wish) {
        const done = await carryOutOwn(c.env, chatFolder, wish, secretPlace)
        if (!done.error) await forgetAllowed(db, owner, wish.proposal.name)
        await mcp.prepare()
        if (done.made) await saveToolState(openCategories(toolState, [done.made], mcp.categories))
        outcome = done
      } else if (call.name === 'list_own_tools') {
        outcome = await listOwn(c.env, chatFolder, secretPlace, call.input)
      } else {
        outcome = await runCall(hostFor(call.id, secretUse, call.name === 'wait_subagent' || !NO_BACKGROUND.has(call.name) ? batch : undefined), call.name, call.input)
        // The model may want to look at or stop what now runs on its own.
        if (outcome.backgrounded) await saveToolState(openCategories(toolState, ['tasks']))
        if (outcome.skillRead) await saveToolState(noteSkills(toolState, { read: [outcome.skillRead] }))
      }
      if (native && ANSWERED_HERE.has(call.name)) {
        if (fill || call.name === 'todo_write') {
          await native.allow(fill ? { fill } : { chat: conversation.id })
          const given = await native.result()
          if (given.error !== undefined) outcome = given
        } else await native.deny(outcome.error ?? outcome.output ?? '')
      }
      // What its helper did on the way stands above what it came back with.
      const said = helperLog.get(call.id)
      if (said && outcome.output) outcome = { ...outcome, output: `${said}\n\n${outcome.output}` }
      const finished: ToolCall = {
        ...running,
        status: outcome.error ? 'error' : 'completed',
        ...(outcome.output ? { output: outcome.output } : {}),
        ...(outcome.error ? { error: outcome.error } : {}),
        ...(outcome.attachments?.length ? { attachments: outcome.attachments } : {}),
      }
      if (!quiet) tools.set(call.id, finished)
      if (step.kind === 'tool') {
        step.tool = finished
        step.ms = Date.now() - step.startedAt
      }
      // Stopped while this tool was running: record its result now, so the
      // saved timeline is not left saying "running" forever.
      if (gone) {
        await stopping
        await save(true)
        return null
      }
      if (!quiet && !(await send({ type: 'tool', tool: finished }))) return null
      if (outcome.open && !(await send({ type: 'open_chat', conversationId: outcome.open }))) return null
      if (outcome.chatsChanged && !(await send({ type: 'chats_changed', changed: outcome.chatsChanged }))) return null
      // A catalog tool the model called before opening it: its category is
      // open from now on, so the next step has its neighbours too.
      await saveToolState(afterCall(toolState, asked.name, mcp.categories))
      if (call.name !== asked.name) await saveToolState(afterCall(toolState, call.name, mcp.categories))
      return { name: call.name, content: outcome.error ? `Error: ${outcome.error}` : (outcome.output ?? 'Done.'), ...(outcome.error ? { failed: true as const } : {}), images: outcome.images, outcome }
    }

    /** The whole reply by the person's own Claude Code (claudeAgent.ts). */
    const claudeReply = async () => {
      if (target.model === CLAUDE_CLOUD) {
        onSent()
        const { id: cloudSession, text } = await askClaudeCloud(c.env, db, { owner, before, root: chatFolder, message: content, signal: controller.signal })
        await noteSession(db, owner, conversation.id, assistantMessageId, cloudSession, '')
        return addText(text)
      }
      let asked = false
      let open = false
      const reply = crypto.randomUUID()
      const resumed = session && !cutSince ? session : null
      await runClaude({
        env: c.env,
        reply,
        signal: controller.signal,
        gone: () => gone,
        session: resumed,
        spec: { root: chatFolder ?? undefined, model: target.model, effort, fast, plan: approvals === 'plan', append: claudeSystem(), tools: toolsForClaude([...ALL_TOOLS, ...mcp.tools]) },
        prompt: (goesOn) => {
          // Written since the session's last answer: by another chat, or a question that never got one.
          const since = goesOn && resumed ? past.slice(past.length - (before.length - resumed.place - 1)) : past
          const earlier = chatAsText(since)
          const shown = turn.filter(({ content }) => content !== resumeNote || !goesOn)
          return partsOf([
            ...(earlier ? [{ type: 'text' as const, text: goesOn ? earlier.replace(/^.*\n.*\n/, '# Written in this chat since your last answer\n') : earlier }] : []),
            ...(think ? [{ type: 'text' as const, text: THINK_PROMPT }] : []),
            ...shown.flatMap(({ content }) => (typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content)),
          ])
        },
        text: addText,
        thought: addThought,
        thoughtOver: endThought,
        toNote: moveToNote,
        note: (words) => {
          steps.push({ kind: 'note', text: words, startedAt: Date.now(), ms: 0, notice: true })
          return send({ type: 'note', text: words, at: steps.length - 1, notice: true })
        },
        request: () => {
          if (!asked) onSent()
          asked = open = true
          speed.request()
        },
        wrote: (words, thinking) => {
          speed.arrived(Date.now(), false)
          speed.wrote(words, thinking)
        },
        requestDone: (usage) => {
          open = false
          speed.done(usage)
        },
        usage: count,
        gate: async (native) => {
          const { name, input } = asOwnCall(native.tool, native.input)
          await runOne({ id: native.id, name, input, status: 'pending' }, undefined, native)
        },
        tool: async (callId, name, input) => {
          const done = await runOne({ id: callId, name, input, status: 'pending' })
          if (!done) return { error: 'The reply was stopped.' }
          return done.failed ? { error: done.content } : { output: done.content, images: done.images }
        },
        silent: async (call, outcome) => {
          const tool: ToolCall = { ...asOwnCall(call.tool, call.input), id: call.id, status: outcome.error ? 'error' : 'completed', ...(outcome.error ? { error: outcome.error } : { output: outcome.output }) }
          tools.set(tool.id, tool)
          steps.push({ kind: 'tool', tool, startedAt: Date.now(), ms: 0 })
          await send({ type: 'tool', tool })
        },
        trust: (files) =>
          inTurn(async () => {
            const approvalId = id()
            for (let shown = false; ; shown = true) {
              takeMode()
              await tellMode()
              const mode = approvals
              if (mode !== 'all') {
                const card: ApprovalRequest = { id: approvalId, tool: 'claude_settings', detail: files.join('\n') }
                if (!(await send({ type: 'approval', approval: card }))) return false
                if (!shown) announce('approval', 'claude_settings', card)
                const answer = await waitForApproval(approvalId, true, mode)
                if (answer === 'deny') return false
                if (answer === 'mode') continue
              }
              if (chatFolder) await callService(c.env, '/claude-agent/settings', { json: { trust: chatFolder } }).catch(() => {})
              return true
            }
          }),
        directions: async () => {
          const from = messages.length
          const taken = await pendingSteering(keepPart)
          if (taken.gone) return []
          const added = addedToPlan.splice(0).map((words) => partsOf(`The person added this to their yes to the plan, and it wins over the plan:\n\n${words}`))
          return [...added, ...messages.slice(from).filter((message) => directions.has(message)).map(({ content }) => partsOf(content))]
        },
        helper: async (callId, line) => {
          const log = `${helperLog.get(callId) ?? ''}${line}\n`.slice(-HELPER_LOG)
          helperLog.set(callId, log)
          const tool = tools.get(callId)
          if (tool?.status === 'running') await send({ type: 'tool', tool: { ...tool, output: log } })
        },
        remember: (claudeSession, uuid) => noteSession(db, owner, conversation.id, assistantMessageId, claudeSession, uuid),
      }).finally(() => {
        // Cut short before it said what it used.
        if (open) unknown++
      })
      endThought()
    }

    /** Shows the person where the persistent work stands. */
    let lostConnection = false
    const showPersistent = async () => {
      if (!chain) return true
      const { since, deadline, spent, used } = chain.run
      return send({ type: 'persistent', since, deadline, tokens: used + totalUsage.prompt + totalUsage.completion, cost: spent + costNow(), ...(costLimit ? { costLimit } : {}), ...(lostConnection ? { lost: true as const } : {}) })
    }
    const startPersistent = async () => {
      const meta = userMessage.kind === 'task' && userMessage.meta && 'taskId' in userMessage.meta ? userMessage.meta : null
      const left = meta?.kind === 'persistent' ? await takeRun(db, owner, meta.taskId, target.id) : null
      if (!modelInfo?.persistent || (!left && (modelMode !== 'persistent' || internal || agentQueued || aside))) return
      const run = left ?? newRun()
      const own: Persistent = {
        run,
        known: null,
        heard: Date.now(),
        save: () => saveRun(db, owner, { reply: assistantMessageId, chat: conversation.id, model: target.id }, { ...run, spent: run.spent + costNow(), used: run.used + totalUsage.prompt + totalUsage.completion }).run(),
        changed: (lost) => {
          if (lost === lostConnection && shownDeadline === run.deadline) return
          lostConnection = lost
          shownDeadline = run.deadline
          void showPersistent()
        },
      }
      let shownDeadline = 0
      if (left) {
        // The server knows everything up to here but what the tools gave that ran when the app ended.
        own.known = messages.at(-1) ?? null
        if (!run.open) {
          const row = await db.prepare(`SELECT steps FROM message_activity WHERE owner_sub = ? AND message_id = ?`).bind(owner, meta!.taskId).first<{ steps: string }>()
          const done = new Map((JSON.parse(row?.steps ?? '[]') as ActivityStep[]).flatMap((step) => (step.kind === 'tool' ? [[step.tool.id, step.tool] as const] : [])))
          if (run.calls.length) messages.push({ role: 'assistant', content: '', tool_calls: run.calls.map((call) => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {}) } })) })
          for (const { id: callId } of run.calls) {
            const tool = done.get(callId)
            messages.push({ role: 'tool', tool_call_id: callId, content: tool ? (tool.error ? `Error: ${tool.error}` : (tool.output ?? 'Done.')) : 'Error: Not run: Sir Code was closed before its turn came.' })
          }
          messages.push({ role: 'user', content: userMessage.content })
        }
        await own.save()
      }
      chain = own
    }

    try {
      if (!(await send({ type: 'start', conversation, userMessage, assistantMessageId, startedAt, approvals, ...(chosenLater ? { chosenLater } : {}), ...(replacing?.ids.length ? { replacedIds: replacing.ids } : {}), ...(editMessageId ? { edited: true as const } : {}) }))) return await abandon()
      // /think: the first pass is a draft the person never sees. It is saved,
      // then the reply is written again with the draft in front of the model so
      // it can check, correct and only then answer.
      if (agent) await claudeReply()
      else if (think) {
        await makeRoom()
        if (gone) return
        let draft = ''
        let cut = false
        try {
          await ask({ session: `${conversation.id}-think`, cache: 'none' }, async (piece) => {
            if (piece.kind === 'text') draft += piece.text
            return piece.kind !== 'notice' || refusedPart(piece)
          }, true)
        } catch (error) {
          const code = error instanceof AiError ? error.code : ''
          // A draft that was cut at its length is good as far as it goes.
          cut = code === 'cut_off' && Boolean(draft.trim())
          // The reply would end in the same way, and be paid for again.
          if (!cut && SAME_END.includes(code)) throw error
          // No draft is not fatal: the reply below is written from scratch.
          if (!cut) draft = ''
        }
        if (gone) return
        if (draft.trim()) {
          const path = `.sircode/think/${conversation.id}-${Date.now()}.md`
          const file = { path, content: `# Draft for: ${userMessage.content.slice(0, 300)}\n\n${draft}` }
          // Plan mode writes nothing, not even the draft, and neither does a chat whose rules forbid it.
          if (approvals !== 'plan') try {
            const verdict = await judgeCall({ env: c.env, db, owner, conversationId: conversation.id, folder: chatFolder, projectId, mode: approvals, name: 'write_file', input: file, toAgent: false })
            if (verdict.answer !== 'block') await runTool(c.env, 'write_file', file, chatFolder ?? undefined, owner)
          } catch {
            // The draft still guides the reply when it cannot be saved.
          }
          const note: Extract<ActivityStep, { kind: 'note' }> = {
            kind: 'note',
            text: 'Drafted an answer and is checking it before replying.',
            startedAt: Date.now(),
            ms: 0,
          }
          steps.push(note)
          if (!(await send({ type: 'note', text: note.text, at: steps.length - 1 }))) return await abandon()
          messages.push({
            role: 'system',
            content: `# Your draft answer (saved to ${path})\nThis is your first, unverified attempt. Check it point by point with the tools, correct what is wrong or missing, then reply with the corrected answer only. Do not mention this draft, the file or the checking.${cut ? ' It reached its longest length before it was finished, so what is missing at its end is still to be written.' : ''}\n\n${draft.slice(0, 20_000)}`,
          })
        }
      }
      await startPersistent()
      await showPersistent()
      const unusable = unusableCalls(modelInfo?.name ?? target.name ?? target.model)
      /** The last request was refused as too long. */
      let refusedFull = false
      // Rounds continue until the model answers without asking for another
      // tool; how much work a reply needs is the model's call, not a cap here.
      while (!agent) {
        const before = await pendingSteering()
        if (before.gone) return await abandon()
        if (chain && costLimit && chain.run.spent + costNow() >= costLimit) throw new AiError('cost_limit', `This reply reached the highest cost you set for it, $${costLimit}: it has cost about $${(chain.run.spent + costNow()).toFixed(2)}. What it did is kept. Write "continue" to go on, or set another limit first.`, 402)
        await tellWindow()
        await makeRoom()
        if (gone) return
        const counted = requests.length
        let calls: ToolCall[]
        try {
          calls = await round()
        } catch (error) {
          // Longer than the app thought, or than the model's list says.
          if (!(error instanceof AiError && error.code === 'context_full') || roundText || refusedFull || gone) throw error
          refusedFull = true
          endThought()
          if (!(await compactNow(true))) {
            if (gone) return
            throw error
          }
          continue
        }
        refusedFull = false
        if (gone) return
        await showPersistent()
        if (requests.length > counted) size.counted(requests.at(-1)!, messages)
        if (!calls.length) {
          // A direction that arrived while the model was answering: the model
          // answers again with it in front of it.
          unusable([])
          const late = await pendingSteering(keepPart)
          if (late.gone) return await abandon()
          if (!late.added) break
          continue
        }
        if (!(await moveToNote())) return await abandon()
        // The model's side of the exchange: the calls it made, then the results.
        messages.push({
          role: 'assistant',
          content: '',
          ...(roundWire ? { wire: roundWire } : {}),
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.name, arguments: typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {}) },
          })),
        })
        const roundImages: ToolImage[] = []
        // Calls made together are shown, and can be moved to the background, together.
        const batch = calls.length > 1 ? { batch: crypto.randomUUID(), batchSize: calls.length } : null
        // The app saw each call as it was written, on its own: now it learns they belong together.
        if (batch) for (const made of calls) if (!(await send({ type: 'tool', tool: { ...made, ...batch } }))) return await abandon()
        for (const made of calls) {
          if (gone) return
          const asked = batch ? { ...made, ...batch } : made
          // Its input cannot be used, so there is nothing to ask the person and nothing to run.
          if (asked.status === 'error') {
            steps.push({ kind: 'tool', tool: asked, startedAt: Date.now(), ms: 0 })
            messages.push({ role: 'tool', tool_call_id: asked.id, content: rejection(asked), failed: true })
            continue
          }
          const done = await runOne(asked, batch?.batch)
          if (!done) return
          messages.push({ role: 'tool', tool_call_id: asked.id, content: done.content, ...(done.failed ? { failed: true as const } : {}) })
          // Pictures made by a tool cannot ride in a tool message, so they are
          // added once after every tool result in this round has been recorded.
          if (done.images?.length && modelInfo?.images !== false) roundImages.push(...done.images.map((image) => ({ ...image, from: done.name })))
        }
        const ended = unusable(calls)
        if (ended) throw ended
        if (roundImages.length) {
          messages.push({
            role: 'user',
            content: toolImageParts(roundImages),
          })
        }
      }
      if (gone) return
      // Woken by a notice, the agent may have nothing to say; a person who
      // asked must not be left with no answer and no reason.
      if (!internal && !worthKeeping()) throw new AiError('unavailable', 'The model sent an empty answer. Try again.', 502)
      // One that ended without a word is marked like a stopped one: an empty row
      // without the mark is a reply that never came, and is not shown. Of one
      // that a notice woke for nothing there is nothing to show.
      const wordless = !text.trim() && !(noticeRow && !tools.size)
      const finishedAt = await save(wordless)
      // It may have been named, or renamed by the person, while the reply was written.
      const named = await db.prepare(`SELECT title FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversation.id).first<{ title: string }>()
      if (named) conversation.title = named.title
      const cost = costNow()
      const message: Message = {
        id: assistantMessageId,
        conversationId: conversation.id,
        role: 'assistant',
        content: text,
        model,
        interrupted: wordless,
        ...(aside ? { aside: true } : {}),
        createdAt: finishedAt,
        ...(steps.length ? { activity: steps, durationMs: Date.now() - startedAt } : {}),
        ...(totalUsage.prompt || totalUsage.completion ? { usage: totalUsage, ...(cost > 0 ? { cost } : {}) } : {}),
        ...(measured?.requests ? { speed: measured } : {}),
      }
      // Most of the next request, and of a /compact, is in the provider's cache by now.
      if (!agent && !aside && text.trim()) {
        texts.set(message.id, message)
        const said = [...texts].filter(([, { createdAt }]) => createdAt > summary.upTo)
        keepRequest(conversation.id, { model: target.id, messages: [...messages, { role: 'assistant', content: text }], tools: roundTools(), effort, upTo: summary.upTo, texts: new Map(said.map(([key, { content }]) => [key, content])) })
      }
      await send({ type: 'done', message, conversation, usage: { used: used + 1, limit: DAILY_MESSAGE_LIMIT, resetsAt: utcDay().end } })
    } catch (error) {
      if (gone) return
      let failure = error instanceof AiError ? error : new AiError('unavailable', 'Something went wrong. Try again.', 502)
      // What a model had begun to say before it declined is no answer.
      if (failure.code === 'declined' && roundText) {
        text = text.slice(0, text.length - roundText.length)
        await send({ type: 'withdraw', text: roundText })
      }
      if (!(error instanceof AiError)) console.error(error)
      // A failed retry must not take the previous answer with it: the old branch
      // stays exactly as it was. One that ended at a limit is work that was paid
      // for, and takes its place. One that broke off after the person saw some
      // of it stands after the old branch, below its question.
      const [replaces, older] = [replacing !== null, (replacing?.ids.length ?? 0) > 0]
      const kept = older ? endedShort(failure, text) || failure.code === 'unusable_calls' : worthKeeping() || (replaces && partSaved)
      const below = older && !kept && mayStandLast && (gaveAnswer(text, tools.size) || partSaved)
      let question: Message | null = null
      if (below) {
        if (askedAgain) question = { id: id(), conversationId: conversation.id, role: 'user', content: askedAgain, model: null, interrupted: false, ...(aside ? { aside: true } : {}), createdAt: replyAt - 1 }
        const along = question ? [askAgain(db, owner, assistantMessageId, question.id, askedAgain)] : []
        if (gaveAnswer(text, tools.size)) await save(true, along)
        else await discard(along)
      } else if (kept && worthKeeping()) await save(true)
      else await discard(kept ? replacement() : [])
      told = toldAgent(failure, text)
      if (aside) failure = cutAside(failure)
      failed = failure.message
      short = failure.code === 'cut_off' && Boolean(text.trim())
      unusableEnd = failure.code === 'unusable_calls'
      limited = isLimit(failure.code)
      await send({ type: 'error', code: failure.code, message: failure.message, ...(kept && replaces ? { kept: true as const } : {}), ...(below ? { below: true as const } : {}), ...(question ? { question } : {}) })
    } finally {
      clearInterval(watch)
      try {
        await stopping
      } finally {
        await draft.close().catch((error) => console.error('Could not clear a finished draft', error))
        if (chain) c.executionCtx.waitUntil(endRun(db, owner, assistantMessageId, target, chain.run).catch((error) => console.error('Could not clear persistent work', error)))
        // Before anything can wake the chat in the mode that was only this message's.
        if (modeAfter && chosenMode.n === modeChoice) {
          replies.choose(conversation.id, modeAfter)
          await saveMode(c.env, db, owner, conversation.id).catch((error) => console.error('Could not save the mode of a chat', error))
        }
        // From here on a notice wakes the chat instead of joining this reply;
        // one that came too late to be read does so now.
        replies.end(assistantMessageId)
      }
      const ended = gone ? 'stopped' : failed ? 'error' : 'done'
      // A task tells about its own failures, so that the same one is not told at every run.
      const recorded = scheduleId
        ? await finishRun(c.env, db, owner, scheduleId, conversation.id, ended, failed ?? '').catch((error) => {
            console.error('Could not record a scheduled run', error)
            return false
          })
        : false
      // With a goal the work goes on; its end is told instead.
      const good = ended === 'done' || (ended === 'error' && short)
      const goesOn = good && (await goalActive(db, owner, conversation.id).catch(() => false))
      if (ended !== 'stopped' && !goesOn && !(recorded && ended === 'error')) announce(ended, failed ?? text)
      await reportChat(tasks, conversation.id, ended === 'error' && told ? told : { status: ended, output: text }).catch((error) => console.error('Could not report a finished chat', error))
      // A stopped or failing chat is not set to work again on its own; what
      // came late stays in it for the next reply.
      await wakeForLeftovers(tasks, conversation.id, assistantMessageId, ended === 'done', entry.nth).catch((error) => console.error('Could not wake a chat', error))
      // The window's connection does not wait for the judge.
      c.executionCtx.waitUntil(afterReply(tasks, conversation.id, { how: limited ? 'limit' : good ? 'done' : unusableEnd ? 'unusable' : ended, why: failed ?? '', usedTools: tools.size > 0, aside, removed: replies.isBarred(starter) ? starter : '' }).catch((error) => console.error('Could not go on with a goal', error)))
      await sweepDeleted(c.env, db, owner, conversation.id).catch((error) => console.error('Could not clear a deleted chat', error))
      hold.name?.()
    }
  }
}

// POST /api/chat/stop: ends the reply running in a chat, wherever it was
// started from. Answers once what it had is saved.
chat.post('/stop', async (c) => {
  const nth = replies.arrive()
  const input = await c.req.json<{ conversationId?: unknown; startedBy?: unknown; replaced?: unknown }>().catch(() => ({}) as { conversationId?: unknown; startedBy?: unknown; replaced?: unknown })
  // Before the reply ends, or an open window sends the next message first.
  // Whatever goes wrong with it, the reply still has to stop.
  const holdQueue = (conversationId: string) => pauseQueue(c.get('db'), c.get('user').sub, conversationId).catch(() => {})
  if (typeof input.startedBy === 'string' && input.startedBy) {
    const theirs = replies.bar(input.startedBy)
    await pauseGoalsOf(c.get('db'), c.get('user').sub, input.startedBy).catch(() => {})
    // A goal of the computer goes on without them.
    await Promise.all(theirs.map((entry) => holdQueue(entry.conversationId).then(() => stopAndWait(entry.conversationId))))
    return c.json({ ok: theirs.every((entry) => entry.ended), running: theirs.length > 0 })
  }
  const conversationId = typeof input.conversationId === 'string' ? input.conversationId : ''
  if (input.replaced !== true) {
    replies.noteStop(conversationId, nth)
    await Promise.all([holdQueue(conversationId), pauseGoal(c.get('db'), c.get('user').sub, conversationId, 'stopped').catch(() => {})])
  }
  const running = Boolean(replies.current(conversationId))
  return c.json({ ok: await stopAndWait(conversationId), running })
})

// GET /api/chat/running: the replies going on right now, for the chat list and
// for pages that did not start them, and the chats that just got their names.
chat.get('/running', (c) => {
  c.header('Cache-Control', 'private, no-store')
  return c.json({ ...(c.env.CLOUD ? { jobs: waitingJobs() } : {}), named: newNames(), items: replies.running().map(({ conversationId, replyId, waiting }) => ({ conversationId, replyId, waiting })) })
})

// GET /api/chat/live/:id: a running reply from its beginning, then as it grows.
// 204 when none is running.
chat.get('/live/:conversationId', (c) => {
  const entry = replies.current(c.req.param('conversationId'))
  return entry ? follow(c, entry) : c.body(null, 204)
})

function follow(c: Context<AppContext>, entry: ReplyEntry): Response {
  c.header('Cache-Control', 'private, no-store')
  return streamSSE(c, async (stream) => {
    let at = 0
    while (!stream.aborted) {
      // Read before the events: the last ones are pushed before it is set.
      const ended = entry.ended
      if (at < entry.events.length) {
        const events = entry.events.slice(at)
        at += events.length
        await stream.write(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))
      } else if (ended) return
      else await pause(100)
    }
  })
}

// POST /api/chat/steer: a direction into a reply that is still running. The
// reply takes it between model rounds, so the work changes course instead of
// being cut off and started again. The message row is visible in the chat and
// stays part of the context for later turns.
chat.post('/steer', async (c) => {
  const nth = replies.arrive()
  const db = c.get('db')
  const owner = c.get('user').sub
  type SteerInput = { conversationId?: unknown; replyId?: unknown; clientId?: unknown; content?: unknown; images?: unknown; approvals?: unknown; startedBy?: unknown }
  const input = await c.req.json<SteerInput>().catch(() => ({}) as SteerInput)
  const conversationId = typeof input.conversationId === 'string' ? input.conversationId : ''
  const replyId = typeof input.replyId === 'string' ? input.replyId : ''
  const content = typeof input.content === 'string' ? input.content.replace(/\r\n?/g, '\n').trim() : ''
  if (!conversationId || !replyId) return c.json({ error: 'conversation', message: 'Invalid conversation.' }, 400)
  if (!content) return c.json({ error: 'empty', message: 'Write a direction first.' }, 400)
  if (content.length > MAX_MESSAGE_CHARS) return c.json({ error: 'too_long', message: `Messages can be up to ${MAX_MESSAGE_CHARS.toLocaleString()} characters.` }, 400)
  if (input.images !== undefined && !Array.isArray(input.images)) return c.json({ error: 'images', message: 'Invalid images.' }, 400)
  const images = (Array.isArray(input.images) ? input.images : []).filter(isInputImage)
  if (images.length !== (Array.isArray(input.images) ? input.images.length : 0)) {
    return c.json({ error: 'images', message: 'Only PNG, JPEG, GIF and WebP images can be sent.' }, 400)
  }
  if (badClientId(input.clientId)) return c.json({ error: 'client_id', message: 'Invalid message id.' }, 400)
  const clientId = input.clientId as string | undefined
  const startedBy = typeof input.startedBy === 'string' ? input.startedBy.slice(0, 200) : ''
  const isRemoved = () => startedBy !== '' && replies.isBarred(startedBy)
  const removed = () => c.json({ error: 'removed', message: 'This phone was removed.' }, 403)
  if (isRemoved()) return removed()
  // By a Stop that came after this was sent. One that came before makes this a new message.
  const isStopped = () => replies.stoppedSince(conversationId, nth)
  const seen = clientId ? await seenMessage(db, owner, clientId, conversationId) : null
  if (seen) return c.json({ ok: true, message: mapMessage(seen) })
  // A goal's reply that has not begun gives way; the app then sends this as a message.
  const taking = replies.current(conversationId)
  if (taking?.replyId === replyId) {
    replies.overtake(conversationId)
    await opened(taking)
  }
  const reply = await db
    .prepare(`SELECT id, role, content, interrupted FROM messages WHERE owner_sub = ? AND conversation_id = ? AND id = ?`)
    .bind(owner, conversationId, replyId)
    .first<{ id: string; role: string; content: string; interrupted: number }>()
  // The app would send it as a message: the words go back to the person instead.
  const stopped = () => c.json({ error: 'stopped', message: 'You stopped the reply, so this was not sent.' }, 409)
  if (isStopped()) return stopped()
  if (!reply || reply.role !== 'assistant') return c.json({ error: 'not_found', message: 'That reply is no longer running.' }, 404)
  const running = replies.current(conversationId)
  const isStopping = running?.replyId === replyId && replies.isStopping(running)
  for (let waited = 0; isStopping && waited < 15_000 && !running.ended; waited += 20) await pause(20)
  if (isStopped()) return stopped()
  if (running?.replyId !== replyId || isStopping) {
    return c.json({ error: 'finished', message: 'The reply has already finished.' }, 409)
  }
  // Whoever sends "ask" gets it from here on, also when the direction comes too
  // late for this reply and wakes the chat again.
  const asks = input.approvals === 'ask'
  if (asks) {
    replies.noAuto(conversationId)
    await saveMode(c.env, db, owner, conversationId)
  }
  if (isRemoved()) return removed()
  const at = now()
  const message: Message = { id: id(), conversationId, role: 'user', content, model: null, interrupted: false, createdAt: at }
  replies.directs(message.id, startedBy)
  await db.batch([
    db
      .prepare(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at, aside, client_id) VALUES (?, ?, ?, 'user', ?, NULL, ?, 0, ?)`)
      .bind(message.id, owner, conversationId, content, at, clientId ?? null),
    db
      .prepare(`INSERT INTO turn_steering (id, owner_sub, conversation_id, reply_id, message_id, images, created_at, taken) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`)
      .bind(id(), owner, conversationId, reply.id, message.id, JSON.stringify(images), at),
    ...(clientId ? [takeFromQueue(db, owner, conversationId, clientId)] : []),
  ])
  personDone(conversationId)
  // Stop, or the removal of a phone, came while this was written: it sets nothing going.
  const isOver = () => isStopped() || isRemoved() || running.stopRequested
  if (!isOver()) {
    const version = await personWrote(db, owner, conversationId, startedBy)
    // Or just now, when the goal was paused before this made it active again.
    // A reply the person has started since keeps it active.
    const current = replies.current(conversationId)
    if (version && isStopped() && (!current || replies.isStopping(current))) await pauseGoal(db, owner, conversationId, 'stopped', version)
    if (isRemoved()) await pauseGoalsOf(db, owner, startedBy)
  }
  // It ended while this was written. Whoever claims the row first answers it.
  if (running.ended) {
    const tasks = { env: c.env, db, owner, waitUntil: (promise: Promise<unknown>) => c.executionCtx.waitUntil(promise) }
    // After a Stop it only joins what the person has started since.
    const wakes = !isRemoved() && (!isOver() || replies.current(conversationId) !== null)
    c.executionCtx.waitUntil(wakeForLeftovers(tasks, conversationId, reply.id, wakes, nth).catch((error) => console.error('Could not wake a chat', error)))
  }
  return c.json({ ok: true, message })
})
