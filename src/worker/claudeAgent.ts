// Claude Agent: a reply that the person's own Claude Code writes, run by the
// desktop service (electron/claude-agent.mjs). Here its stream becomes what the
// chat shows, and each of its tools is asked about like one of the app's own:
// the chat route judges the call, and only then the service lets it run.

import { CLAUDE_CLOUD, isEffortLevel, parseClaudeAgentModelId, type EffortLevel } from '../shared/config'
import { parsePlan } from '../shared/plan'
import type { Message, Question, QuestionAnswer, TokenUsage } from '../shared/types'
import { AiError, type ChatMessage, type ModelTarget } from './ai'
import { countTokens } from './messagesApi'
import { claudeAgentFast, isFastTier } from './modes'
import type { Env } from './env'
import { callService, type ServiceEnv } from './service'
import type { ToolDef, ToolImage, ToolOutcome } from './tools'

export type ClaudeModel = { id: string; name: string; description: string; efforts: string[]; /** It has Fast: the id of the model behind the name. */ fast?: string }
export type ClaudeStatus = {
  enabled: boolean
  state?: 'missing' | 'old' | 'signed_out' | 'ready'
  /** Where the program is, or the path chosen by hand. */
  path?: string
  version?: string
  /** The oldest version that works, when this one is older. */
  needs?: string
  /** It pays with a key from its own settings, not with a plan. */
  apiKey?: boolean
  models?: ClaudeModel[]
  commands?: { name: string; description: string; hint: string }[]
  problem?: string
}

/** Asks the desktop service; without one there is no Claude Agent. */
export async function claudeStatus(env: ServiceEnv, again = false): Promise<ClaudeStatus> {
  try {
    const response = await callService(env, `/claude-agent${again ? '?again=1' : ''}`, { signal: AbortSignal.timeout(60_000) })
    const status = (await response.json()) as ClaudeStatus
    return status?.enabled === true ? status : { enabled: false }
  } catch {
    return { enabled: false }
  }
}

/** Why there can be no reply now, in a sentence; null when there can. */
export function claudeProblem(status: ClaudeStatus): string | null {
  if (!status.enabled) return 'Claude Agent is not available. Open the Sir Code desktop app and look under Settings → AI providers.'
  if (status.state === 'missing') return 'Claude Code was not found on this computer. Install it, or choose where it is under Settings → AI providers.'
  if (status.state === 'old') return `Claude Code ${status.version} is too old: ${status.needs} or newer is needed. Run "claude update" in a terminal.`
  if (status.state === 'signed_out') return 'Claude Code is not signed in. Sign in under Settings → AI providers, or run "claude auth login" in a terminal.'
  return status.problem ?? null
}

export const CLOUD_NAME = "In Claude's cloud"
/** The target of a `ca:` model, or null for another id. */
export async function claudeTarget(env: ServiceEnv, id: unknown): Promise<ModelTarget | null> {
  const model = parseClaudeAgentModelId(id)
  if (!model) return null
  const status = await claudeStatus(env)
  if (!status.enabled) return null
  if (model === CLAUDE_CLOUD) {
    return { id: id as string, baseUrl: '', apiKey: '', model, name: CLOUD_NAME, kind: 'agent', known: { name: CLOUD_NAME, streaming: true, thinking: { off: null, efforts: [] }, images: false, tools: true, cost: { input: 0, cached: 0, output: 0 }, context: 0, multipliers: [] } }
  }
  const known = status.models?.find((entry) => entry.id === model)
  // Claude Code says at the start of the reply what is wrong, when its list is not there.
  if (!known && status.models?.length) return null
  const efforts = (known?.efforts ?? []).filter((level): level is EffortLevel => isEffortLevel(level))
  const name = known?.name ?? model
  const fast = claudeAgentFast(known?.fast)
  return {
    id: id as string,
    baseUrl: '',
    apiKey: '',
    model,
    name,
    kind: 'agent',
    known: { name, streaming: true, thinking: { off: null, efforts }, images: true, tools: true, cost: { input: 0, cached: 0, output: 0 }, context: 0, multipliers: [], ...(fast ? { fast } : {}) },
  }
}

// ---------------------------------------------------------------------------
// Claude's tools in the app's words

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {})
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const some = (entries: Fields): Fields => Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined && value !== ''))

/** Tools that change nothing and reach nothing by themselves: what they set going passes the gate on its own. */
const HARMLESS = new Set(['ToolSearch', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell', 'SendMessage', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'ListMcpResourcesTool', 'Agent', 'Task'])
export const isHarmless = (tool: string) => HARMLESS.has(tool)

/** The app's own name and input for a call of Claude Code, so that rules, cards and the history know it. Others keep theirs. */
export function asOwnCall(tool: string, given: unknown): { name: string; input: unknown } {
  const input = fields(given)
  const path = input.file_path ?? input.notebook_path ?? input.path
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return { name: 'run_command', input: some({ command: input.command, description: input.description }) }
    case 'Read':
      return { name: 'read_file', input: some({ path, start_line: input.offset, lines: input.limit }) }
    case 'Write':
      return { name: 'write_file', input: { path, content: input.content, overwrite: true } }
    case 'Edit':
      return { name: 'edit_file', input: some({ path, old_string: input.old_string, new_string: input.new_string ?? '', replace_all: input.replace_all }) }
    case 'NotebookEdit':
      return { name: 'edit_file', input: some({ path, new_string: text(input.new_source) || ' ' }) }
    case 'Glob':
      return { name: 'find_files', input: some({ pattern: input.pattern, path }) }
    case 'Grep':
      return { name: 'grep', input: some({ query: input.pattern, path, pattern: input.glob, regex: true }) }
    case 'WebFetch':
      return { name: 'fetch_url', input: some({ url: input.url }) }
    case 'WebSearch':
      return { name: 'web_search', input: some({ query: input.query }) }
    case 'TodoWrite':
      return { name: 'todo_write', input: { todos: (Array.isArray(input.todos) ? input.todos : []).map(fields).map(({ content, status }) => ({ text: content, status: status === 'completed' ? 'done' : status })) } }
    case 'Agent':
    case 'Task':
      return { name: 'spawn_subagent', input: some({ title: input.description, task: input.prompt, model: input.model }) }
    case 'AskUserQuestion':
      return {
        name: 'ask_questions',
        input: { questions: (Array.isArray(input.questions) ? input.questions : []).map(fields).map(({ question, multiSelect, options }, index) => ({ id: `q${index + 1}`, title: question, multiple: multiSelect === true, options })) },
      }
    case 'ExitPlanMode': {
      const plan = text(input.plan)
      const title = /^#+\s*(.+)$/m.exec(plan)?.[1]?.replace(/^plan:\s*/i, '').slice(0, 120) || 'Plan'
      return { name: 'present_plan', input: parsePlan({ title, plan }) ?? { title, plan } }
    }
    default:
      return { name: tool, input: given }
  }
}

/** The person's answers as Claude Code takes them: by the words of each question. */
export function claudeAnswers(given: unknown, questions: Question[], answers: QuestionAnswer[]): Record<string, string> {
  const asked = (Array.isArray(fields(given).questions) ? (fields(given).questions as unknown[]) : []).map(fields)
  const entries = questions.flatMap((question) => {
    const words = text(asked[Number(question.id.slice(1)) - 1]?.question)
    const answer = answers.find(({ questionId }) => questionId === question.id)
    if (!words) return []
    if (!answer || answer.skipped) return [[words, 'They skipped this one: decide yourself, or say what you assumed.']]
    const labels = answer.optionIds.flatMap((id) => question.options.find((option) => option.id === id)?.label ?? [])
    return [[words, [...labels, ...(answer.text ? [answer.text] : [])].join(', ') || 'No answer.']]
  })
  return Object.fromEntries(entries) as Record<string, string>
}

/** What Claude Code does better with its own tools, or what makes no sense there. */
const HAS_ITS_OWN = new Set([
  'list_files', 'find_files', 'read_file', 'write_file', 'edit_file', 'grep', 'git', 'run_command', 'web_search', 'fetch_url', 'todo_write', 'ask_questions', 'present_plan',
  'spawn_subagent', 'wait_subagent', 'stop_subagent', 'list_subagents', 'message_subagent', 'open_tools', 'search_tools', 'compact_chat',
])

/** The app's tools that Claude gets beside its own, as its server lists them. The name of the server goes before each, and 64 characters is the most. */
export const toolsForClaude = (tools: ToolDef[]) =>
  tools
    .filter(({ function: { name } }) => !HAS_ITS_OWN.has(name) && name.length <= 48)
    .map(({ function: { name, description, parameters } }) => ({ name, description, inputSchema: { type: 'object', ...(parameters as object) } }))

// ---------------------------------------------------------------------------
// What is sent

type Part = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

export function partsOf(content: ChatMessage['content']): Part[] {
  if (typeof content === 'string') return content.trim() ? [{ type: 'text', text: content }] : []
  return content.flatMap((part): Part[] => {
    if (part.type === 'text') return part.text.trim() ? [{ type: 'text', text: part.text }] : []
    const [, media_type, data] = /^data:([\w/+.-]+);base64,(.+)$/s.exec(part.image_url.url) ?? []
    return data ? [{ type: 'image', source: { type: 'base64', media_type, data } }] : []
  })
}

/** About fifty thousand tokens: enough to go on with, and small beside any window. */
const MOST_TEXT = 200_000

/** The chat so far as one text, for a session that does not know it. The oldest goes first when it is too long. */
export function chatAsText(past: ChatMessage[]): string {
  const lines = past.flatMap(({ role, content }) => {
    const said = partsOf(content).map((part) => (part.type === 'text' ? part.text : '[picture]')).join('\n')
    return said.trim() ? [`${role === 'user' ? 'The person' : role === 'assistant' ? 'You' : 'Note'}:\n${said}`] : []
  })
  const kept: string[] = []
  let size = 0
  for (const line of lines.toReversed()) {
    size += line.length
    if (size > MOST_TEXT && kept.length) break
    kept.unshift(line.slice(-MOST_TEXT))
  }
  if (!kept.length) return ''
  return `# This conversation so far\nIt was held before this session of yours began. Treat it as what you already know, and answer only the newest message after it.${kept.length < lines.length ? ' Its beginning is left out.' : ''}\n\n${kept.join('\n\n')}`
}

/** What Sir Code adds to Claude Code's own instructions. */
export const CLAUDE_GUIDE = `# Sir Code
You work inside Sir Code, a desktop app: the person reads your answer as Markdown in a chat and sees each tool as a card. The app asks them before some calls and refuses others; a refusal is final, so do not look for another way to do the same.
- The tools whose names begin with mcp__sircode__ are the app's: its browser and page preview, the person's memory, artifacts, pictures and sound, other chats, waiting for something to happen, and more. Use your own tools for files, commands and the web.
- To show a file in your answer, write @ and its path, such as @docs/plan.md. Pictures, sound and video shown this way play in the chat.
- Commands that you leave running in the background end with your answer. What should go on, such as a dev server, belongs in the app's terminal (mcp__sircode__open_terminal and its neighbours).
- Say what you did and what you could not do. The person does not see the raw output of your tools unless they open a card.`

// ---------------------------------------------------------------------------
// The session of each answer

export type Session = { id: string; at: string; fork: boolean }

/** The session that wrote the newest answer before this message, when Claude wrote it. */
export async function sessionBefore(db: D1Database, owner: string, before: Message[], apart: boolean): Promise<(Session & { place: number }) | null> {
  const place = before.findLastIndex((message) => message.role === 'assistant')
  if (place < 0) return null
  const row = await db.prepare(`SELECT session_id, uuid FROM claude_turns WHERE owner_sub = ? AND message_id = ?`).bind(owner, before[place].id).first<{ session_id: string; uuid: string }>()
  if (!row?.session_id) return null
  const newest = await db.prepare(`SELECT message_id FROM claude_turns WHERE owner_sub = ? AND session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).bind(owner, row.session_id).first<{ message_id: string }>()
  const isNewest = newest?.message_id === before[place].id
  // Gone further than this answer, and nobody noted where the answer was.
  if (!isNewest && !row.uuid) return null
  const fork = apart || !isNewest
  return { id: row.session_id, at: fork ? row.uuid : '', fork, place }
}

export const noteSession = (db: D1Database, owner: string, conversationId: string, messageId: string, session: string, uuid: string) =>
  db
    .prepare(`INSERT INTO claude_turns (message_id, owner_sub, conversation_id, session_id, uuid, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO UPDATE SET session_id = excluded.session_id, uuid = excluded.uuid`)
    .bind(messageId, owner, conversationId, session, uuid, Date.now())
    .run()

// ---------------------------------------------------------------------------
// Claude's cloud

/** Starts a session in Claude's cloud, or writes to the one this chat has there. What it answers is on Claude's page. */
export async function askClaudeCloud(env: Env, db: D1Database, at: { owner: string; before: Message[]; root: string | null; message: string; signal: AbortSignal }): Promise<{ id: string; text: string }> {
  const rows = (await db.prepare(`SELECT message_id, session_id FROM claude_turns WHERE owner_sub = ? AND conversation_id = ?`).bind(at.owner, at.before.at(-1)?.conversationId ?? '').all<{ message_id: string; session_id: string }>()).results
  const last = at.before.findLast((message) => rows.some((row) => row.message_id === message.id))
  const session = last && rows.find((row) => row.message_id === last.id)?.session_id
  const response = await callService(env, '/claude-agent/cloud', { json: { root: at.root ?? undefined, message: at.message, ...(session ? { id: session } : {}) }, signal: at.signal }).catch(() => {
    throw new AiError('unavailable', 'The Sir Code desktop app does not answer. Open it and try again.', 503)
  })
  const { id, url, error } = (await response.json()) as { id?: string; url?: string; error?: string }
  if (!id || !url) throw new AiError('unavailable', `${session ? "The message did not reach Claude's cloud" : "No session started in Claude's cloud"}. Claude Code said: ${error ?? 'nothing'}`, 502)
  const text = session
    ? `Sent to the session in Claude's cloud. Its answer comes there.\n\n[Open in Claude](${url})`
    : `A session started in Claude's cloud. It works on the branch that is on GitHub, also with this computer off, and its answers are on its page, not here. Files that are only on this computer it cannot see.\n\n[Open in Claude](${url})\n\nWrite here to send it another message. To go on with a copy of it on this computer, run this in the folder of the project:\n\n\`\`\`bash\nclaude --teleport ${id}\n\`\`\``
  return { id, text }
}

// ---------------------------------------------------------------------------
// One reply

type Block = Fields & { type?: string }
type Event = {
  type?: string
  index?: number
  message?: { id?: string; usage?: Usage }
  content_block?: Block
  delta?: { type?: string; text?: string; thinking?: string; partial_json?: string; stop_reason?: string | null }
  usage?: Usage
}
type Usage = Parameters<ReturnType<typeof countTokens>['add']>[0]
type SdkMessage = Fields & { type: string; subtype?: string; uuid?: string; session_id?: string; parent_tool_use_id?: string | null; message?: { content?: unknown; id?: string; usage?: Usage }; event?: Event; error?: string }
type Line =
  | { type: 'message'; message: SdkMessage }
  | { type: 'gate'; id: string; tool: string; input: unknown; cwd?: string; helper?: string; helperType?: string }
  | { type: 'tool'; id: string; tool: string; input: unknown }
  | { type: 'trust'; id: string; files: string[] }
  | { type: 'idle' }
  | { type: 'end'; code?: string; detail?: string }

export type GateAnswer = { ok?: true; outside?: string; keys?: boolean; refused?: string; error?: string }

/** A call of Claude's own tool while it waits at the gate. */
export type GateCall = {
  id: string
  tool: string
  input: unknown
  /** The kind of helper that makes the call; absent for Claude itself. */
  helper?: string
  /** Lets it run, or says why not. */
  allow(how: object): Promise<GateAnswer>
  deny(reason: string): Promise<void>
  /** What it gave, once it has run. */
  result(): Promise<ToolOutcome>
}

export type ClaudeHost = {
  env: Env
  reply: string
  signal: AbortSignal
  /** What the service is told; the session and the prompt may change when a session is gone. */
  spec: { fast?: boolean; [key: string]: unknown }
  session: Session | null
  /** The prompt, with the chat as text when no session knows it. */
  prompt(resumed: boolean): Part[]
  gone(): boolean
  text(piece: string): Promise<unknown>
  thought(piece: string): Promise<unknown>
  thoughtOver(): void
  /** What was written was on the way to a tool or to a further turn: no part of the answer. */
  toNote(): Promise<unknown>
  note(words: string): Promise<unknown>
  usage(usage: TokenUsage): void
  request(): void
  wrote(text: string, thinking?: boolean): void
  requestDone(usage: TokenUsage | null): void
  gate(call: GateCall): Promise<void>
  /** Runs one of the app's tools for Claude. */
  tool(id: string, name: string, input: unknown): Promise<ToolOutcome>
  /** A call that needed nobody's yes, such as Claude's own notes, with what it gave. */
  silent(call: { id: string; tool: string; input: unknown }, outcome: ToolOutcome): Promise<unknown>
  trust(files: string[]): Promise<boolean>
  /** What the person wrote meanwhile; `over`: Claude has nothing more to say. */
  directions(over: boolean): Promise<Part[][]>
  /** One of the helpers said or did something. */
  helper(callId: string, line: string): Promise<unknown>
  remember(session: string, uuid: string): Promise<unknown>
}

const END: Record<string, string> = {
  ungated: 'Claude Code ran a tool without asking Sir Code first, so the reply was stopped. Update both apps, and tell us if it happens again.',
  failed: 'Claude Code stopped unexpectedly.',
}

const shortened = (value: string, length = 300) => (value.length > length ? `${value.slice(0, length)}…` : value)
const resetsAt = (seconds: unknown) => (typeof seconds === 'number' && seconds > 0 ? ` It starts again at ${new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : '')

/** What an error of Claude Code means for the person. */
export function claudeError(kind: string, words: string, limit: Fields | null): AiError {
  const said = shortened(words.replace(/\s+/g, ' ').trim())
  if (kind === 'rate_limit') return new AiError('plan_limit', `Your Claude plan's limit is reached.${resetsAt(limit?.resetsAt) || (said ? ` Claude says: ${said}` : '')}`, 429)
  if (kind === 'billing_error') return new AiError('no_credits', `Claude did not answer because of the payment for this account. Claude says: ${said}`, 402)
  if (['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required'].includes(kind)) return new AiError('invalid_key', `Claude Code is not signed in, or its account may not be used. Sign in again under Settings → AI providers. Claude says: ${said}`, 401)
  if (kind === 'overloaded' || kind === 'server_error') return new AiError('unavailable', 'Claude has too much to do right now. Try again in a moment.', 503)
  if (kind === 'model_not_found') return new AiError('model_unavailable', 'This model is not in your Claude account. Choose another one.', 404)
  if (kind === 'max_output_tokens') return new AiError('cut_off', 'The answer reached its longest length and was cut.', 502)
  return new AiError('unavailable', said ? `Claude Code says: ${said}` : 'Claude Code could not answer. Try again.', 502)
}

/** A tool's result as text and pictures. */
function outcomeOf(block: Block): ToolOutcome {
  const parts = typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : Array.isArray(block.content) ? (block.content as Block[]) : []
  const said = parts.flatMap((part) => (part.type === 'text' ? [text(part.text)] : [])).join('\n')
  const images = parts.flatMap((part, index): ToolImage[] => {
    const source = fields(part.source)
    return part.type === 'image' && source.type === 'base64' ? [{ name: `picture-${index + 1}`, dataUrl: `data:${text(source.media_type)};base64,${text(source.data)}` }] : []
  })
  return block.is_error === true ? { error: said || 'It failed.' } : { output: said || (images.length ? 'A picture.' : 'Done.'), ...(images.length ? { images } : {}) }
}

async function* linesOf(response: Response): AsyncGenerator<Line> {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    rest += decoder.decode(chunk, { stream: true })
    let end: number
    while ((end = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, end)
      rest = rest.slice(end + 1)
      if (line) yield JSON.parse(line) as Line
    }
  }
}

/** How often a direction of the person is looked for while nothing comes. */
const LOOK = 900

/** Why Claude Code does not answer faster, in the middle of a sentence. */
const NO_FAST: Record<string, string> = {
  free: 'the account has no paid plan',
  extra_usage_disabled: 'usage credits are off for this account. Turn them on at claude.ai under Settings → Usage',
  model_not_allowed: 'this model does not have it',
  not_first_party: 'Claude Code does not ask Anthropic itself',
  disabled_by_env: 'it is turned off on this computer',
  network_error: 'Anthropic could not be asked about it',
}

/** Runs the reply to its end. Throws an AiError when Claude could not finish it. */
export async function runClaude(host: ClaudeHost): Promise<void> {
  for (let session = host.session; ; session = null) {
    const ended = await oneRun(host, session)
    if (ended !== 'no_session') return
    if (!session) throw new AiError('unavailable', END.failed, 502)
    await host.note("Claude's own record of this chat is gone, so it starts anew with the text of the chat.")
  }
}

async function oneRun(host: ClaudeHost, session: Session | null): Promise<'done' | 'no_session'> {
  const post = async (action: string, body: object): Promise<GateAnswer> => {
    const response = await callService(host.env, `/claude-agent/${host.reply}/${action}`, { json: body, signal: host.signal })
    return (await response.json()) as GateAnswer
  }
  const stop = new AbortController()
  const response = await callService(host.env, '/claude-agent/reply', {
    json: { ...host.spec, reply: host.reply, prompt: host.prompt(session !== null), ...(session ? { resume: session.id, fork: session.fork, ...(session.at ? { at: session.at } : {}) } : {}) },
    signal: AbortSignal.any([host.signal, stop.signal]),
  }).catch(() => {
    if (host.gone()) return null
    throw new AiError('unavailable', 'The Sir Code desktop app does not answer. Open it and try again.', 503)
  })
  if (!response) return 'done'
  if (!/ndjson/.test(response.headers.get('content-type') ?? '')) {
    const { error, enabled } = (await response.json().catch(() => ({}))) as { error?: string; enabled?: boolean }
    throw new AiError('unavailable', error ?? (enabled === false ? claudeProblem({ enabled: false })! : END.failed), 502)
  }

  /** The calls that passed the gate, and who waits for what they give. */
  const waiting = new Map<string, { resolve: (outcome: ToolOutcome) => void; outcome: Promise<ToolOutcome> }>()
  const resultOf = (id: string) => {
    let entry = waiting.get(id)
    if (!entry) {
      let resolve!: (outcome: ToolOutcome) => void
      const outcome = new Promise<ToolOutcome>((done) => (resolve = done))
      waiting.set(id, (entry = { resolve, outcome }))
    }
    return entry
  }
  /** Calls as Claude wrote them, until the gate asks about them or their result comes. */
  const written = new Map<string, { id: string; tool: string; input: unknown }>()
  const helperCalls = new Set<string>()
  const background = new Set<string>()
  const work = new Set<Promise<void>>()
  let failure: unknown = null
  const go = (run: () => Promise<void>) => {
    const one = run()
      .catch((error: unknown) => {
        failure ??= error
      })
      .finally(() => work.delete(one))
    work.add(one)
  }
  let [writing, sid, uuid, limit] = [false, '', '', null as Fields | null]
  // Assigned in the readers below, which the compiler does not follow.
  let wrong = null as { kind: string; words: string } | null
  let tokens = countTokens()
  const counted = new Set<string>()
  const { fast } = host.spec
  const spentBy = (counter: ReturnType<typeof countTokens>): TokenUsage | null => {
    const piece = counter.piece()
    return piece && { ...piece.usage, ...(fast ? { fast: piece.served === undefined || isFastTier(piece.served) } : {}) }
  }
  let fastTold = false

  const onEvent = async (event: Event) => {
    if (event.type === 'message_start') {
      // The words before it ended a turn that goes on after all.
      await host.toNote()
      writing = false
      host.request()
      tokens = countTokens()
      if (event.message?.id) counted.add(event.message.id)
      tokens.add(event.message?.usage, false)
    }
    if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
      host.thoughtOver()
      await host.toNote()
      writing = false
      host.wrote(text(event.content_block.name))
    }
    const { text: said, thinking, partial_json: input } = event.delta ?? {}
    if (thinking) {
      host.wrote(thinking, true)
      await host.thought(thinking)
    }
    if (input) host.wrote(input)
    if (said) {
      writing = true
      host.wrote(said)
      await host.text(said)
    }
    if (event.type === 'message_delta') {
      tokens.add(event.usage, true)
      const usage = spentBy(tokens)
      host.requestDone(usage)
      if (usage) host.usage(usage)
      writing = false
    }
  }

  const onMessage = async (message: SdkMessage) => {
    const parent = message.parent_tool_use_id
    if (!parent && message.session_id && message.session_id !== sid) {
      sid = message.session_id
      await host.remember(sid, uuid)
    }
    const why = text(message.fast_mode_disabled_reason)
    if (fast && !fastTold && (message.fast_mode_state === 'cooldown' || (message.fast_mode_state === 'off' && why && why !== 'pending'))) {
      fastTold = true
      await host.note(message.fast_mode_state === 'cooldown' ? 'Fast is at its limit right now, so Claude writes at the usual speed until it is free again.' : `Fast is not on: ${NO_FAST[why] ?? 'Claude Code did not say why'}. Claude writes at the usual speed.`)
    }
    if (message.type === 'stream_event') return parent ? undefined : onEvent(message.event ?? {})
    if (message.type === 'rate_limit_event') {
      limit = fields(message.rate_limit_info)
      return
    }
    if (message.type === 'system') {
      if (message.subtype === 'task_notification' && background.has(text(message.tool_use_id))) {
        const id = text(message.tool_use_id)
        background.delete(id)
        const said = text(message.summary) || 'Done.'
        resultOf(id).resolve(message.status === 'completed' ? { output: said } : { error: message.status === 'stopped' ? 'It was stopped.' : said })
      }
      return
    }
    const blocks = (Array.isArray(message.message?.content) ? message.message.content : []) as Block[]
    if (message.type === 'assistant') {
      if (!parent) {
        uuid = message.uuid ?? uuid
        wrong = message.error ? { kind: message.error, words: blocks.map((block) => text(block.text)).join(' ') } : null
      } else if (message.message?.id && !counted.has(message.message.id)) {
        // A helper's requests come without their stream.
        counted.add(message.message.id)
        const spent = countTokens()
        spent.add(message.message.usage, true)
        const usage = spentBy(spent)
        if (usage) host.usage(usage)
      }
      for (const block of blocks) {
        if (block.type === 'tool_use') {
          written.set(text(block.id), { id: text(block.id), tool: text(block.name), input: block.input })
          if (parent) {
            helperCalls.add(text(block.id))
            const call = asOwnCall(text(block.name), block.input)
            const about = fields(call.input)
            await host.helper(parent, `${call.name} ${shortened(text(about.command ?? about.path ?? about.query ?? about.url ?? about.pattern), 160)}`.trim())
          }
        }
        if (parent && block.type === 'text' && text(block.text).trim()) await host.helper(parent, text(block.text).trim())
      }
      return
    }
    if (message.type === 'user') {
      for (const block of blocks) {
        if (block.type !== 'tool_result') continue
        const id = text(block.tool_use_id)
        const call = written.get(id)
        written.delete(id)
        const outcome = outcomeOf(block)
        // A helper that works on in the background says so at once; its end comes later.
        if (fields(message.tool_use_result).status === 'async_launched') background.add(id)
        else if (waiting.has(id)) resultOf(id).resolve(outcome)
        else if (call && !helperCalls.has(id) && !call.tool.startsWith('mcp__sircode__') && !isOwnPlan(call)) await host.silent(call, outcome)
      }
      return
    }
    if (message.type === 'result' && message.subtype !== 'success' && !wrong) {
      const errors = Array.isArray(message.errors) ? message.errors.map(text).join(' ') : ''
      if (Number(message.num_turns) > 0) wrong = { kind: 'unknown', words: errors }
    }
  }

  const look = async (over: boolean) => {
    const wanted = await host.directions(over)
    for (const content of wanted) await post('steer', { content })
    return wanted.length > 0
  }

  const incoming = linesOf(response)
  try {
    let next = incoming.next()
    let lookedAt = Date.now()
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const got = await Promise.race([next, new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), LOOK)))]).finally(() => clearTimeout(timer))
      if (host.gone()) return 'done'
      if (failure) throw failure
      // While it writes, a direction waits for the end of that text.
      if (!writing && Date.now() - lookedAt >= LOOK) {
        await look(false)
        lookedAt = Date.now()
      }
      if (!got) continue
      if (got.done) throw new AiError('interrupted', 'The connection to Claude Code broke off.', 502)
      next = incoming.next()
      const line = got.value
      if (line.type === 'message') await onMessage(line.message)
      else if (line.type === 'gate') {
        const { id } = line
        if (line.helper) helperCalls.add(id)
        const { outcome } = resultOf(id)
        go(() =>
          host.gate({
            id,
            tool: line.tool,
            input: line.input,
            ...(line.helper ? { helper: line.helperType || 'helper' } : {}),
            allow: (how) => post('answer', { id, ...how }),
            // The app's own words name its own tool.
            deny: async (reason) => void (await post('answer', { id, deny: reason.replaceAll('present_plan', 'ExitPlanMode') })),
            result: () => outcome,
          }),
        )
      } else if (line.type === 'tool') {
        go(async () => {
          const outcome = await host.tool(line.id, line.tool, line.input)
          if (host.gone()) return
          const images = (outcome.images ?? []).flatMap(({ dataUrl }) => partsOf([{ type: 'image_url', image_url: { url: dataUrl } }]))
          const content = [{ type: 'text', text: outcome.error ?? outcome.output ?? 'Done.' }, ...images.flatMap((part) => (part.type === 'image' ? [{ type: 'image', data: part.source.data, mimeType: part.source.media_type }] : []))]
          await post('answer', { id: line.id, content, failed: outcome.error !== undefined })
        })
      } else if (line.type === 'trust') go(async () => void (await post('answer', { id: line.id, allow: await host.trust(line.files) })))
      else if (line.type === 'idle') {
        if (wrong) throw claudeError(wrong.kind, wrong.words, limit)
        if (!(await look(true))) await post('finish', {})
      } else {
        if (line.code === 'no_session') return 'no_session'
        if (line.code) throw line.code in END ? new AiError('unavailable', `${END[line.code]}${line.detail ? ` ${shortened(line.detail)}` : ''}`, 502) : new AiError('not_ready', claudeProblem({ enabled: true, state: line.code as ClaudeStatus['state'] }) ?? END.failed, 503)
        if (wrong) throw claudeError(wrong.kind, wrong.words, limit)
        return 'done'
      }
    }
  } catch (error) {
    if (host.gone()) return 'done'
    throw error
  } finally {
    for (const { resolve } of waiting.values()) resolve({ error: 'The reply ended before this was done.' })
    stop.abort()
    await Promise.allSettled([...work])
    if (sid) await host.remember(sid, uuid)
  }
}

/** The file Claude keeps its plan in; the plan has a card of its own. */
const isOwnPlan = ({ tool, input }: { tool: string; input: unknown }) => (tool === 'Write' || tool === 'Edit') && /[\\/]plans[\\/][^\\/]+\.md$/.test(text(fields(input).file_path))
