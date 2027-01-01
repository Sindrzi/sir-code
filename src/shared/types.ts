// Types shared by the Worker (src/worker) and the app (src/app).

import type { AgentMessageMeta } from './agentMessage'
import type { ApprovalMode, ModelMode } from './config'
import type { OwnProposal } from './ownTools'
import type { RuleOffer } from './rules'
import type { SecretRequest } from './secrets'
import type { GoalNoticeMeta } from './goal'
import type { TaskNoticeMeta } from './taskNotice'

export type Role = 'user' | 'assistant'

export type ChatKind = 'chat' | 'code'

export interface Conversation {
  id: string
  title: string
  model: string
  /** Its thinking level; empty is the model's default. An older computer does not say. */
  effort?: string
  /** Fast or persistent, while its model can. An older computer does not say. */
  modelMode?: ModelMode | ''
  /** The most one persistent reply may cost, in dollars; 0 for no limit. */
  costLimit?: number
  createdAt: number
  updatedAt: number
  /** The project this chat belongs to, when it belongs to one. */
  projectId: string | null
  /**
   * The folder this chat works in, or null when it may use the whole computer.
   * A chat in a project without its own folder uses the project's.
   */
  workdir: string | null
  /** Chat has no commands and no folder but its own; without it the chat is for Code. Fixed when the chat starts. */
  kind?: ChatKind
  /** Kept at the top of the sidebar. */
  pinned: boolean
  /** Hidden from the normal list, under Archived. */
  archived?: boolean
  /** A reply is running in this chat, wherever it was started. */
  working?: boolean
  /** That reply is waiting for the person to allow a tool. */
  needsApproval?: boolean
  /** Tokens spent on every reply in this chat, and what they cost. */
  tokens?: number
  cost?: number
  /** Its own mode, for an imported chat: that one starts in Ask, whatever was chosen last. */
  approvals?: ApprovalMode
  /** When it came out of a file. What is older was not written here. */
  importedAt?: number
}

/** A line the chat keeps where a context command was run. */
export interface ConversationMark {
  id: string
  kind: 'compact' | 'cut' | 'clear' | 'undo' | 'import'
  text: string
  createdAt: number
}

/**
 * A piece of work with its own folder and its own instructions, like a
 * repository with an AGENTS.md: chats inside it see those files and those rules.
 */
export interface Project {
  id: string
  name: string
  /** Absolute path to the folder the chat's tools work in. */
  path: string
  /** Directions for the model, given with every reply in this project. */
  instructions: string
  createdAt: number
  updatedAt: number
  /** It never had a secret; absent when that is not known. */
  noSecrets?: true
  /** Its chats that are not archived, however old, and when the newest was last used. Missing from an older computer. */
  chats?: number
  lastChatAt?: number
}

/** A helper a reply started, with its own task and transcript. */
export type SubagentStatus = 'running' | 'idle' | 'stopped' | 'error'

export interface SubagentApproval {
  id: string
  tool: string
  input: unknown
  createdAt: number
  always?: RuleOffer
  /** The names of the secrets the tool would get. */
  secrets?: string[]
  /** For an own tool: the address it would ask, or that it is a program. */
  detail?: string
  /** Why it asks although Auto is on, and where that is changed. */
  auto?: string
}

export interface Subagent {
  id: string
  conversationId: string
  /** The subagent that started this one, or null when the chat did. */
  parentId: string | null
  depth: number
  title: string
  task: string
  status: SubagentStatus
  /** The last answer it gave, which is what the parent reads. */
  result: string
  error: string
  model: string
  /** The reasoning effort it runs with; empty means the model's default. */
  effort: string
  /** What it is doing right now, e.g. "Running read_file…". Empty when idle. */
  activity: string
  /** Messages waiting for it: queued work and directions not yet taken. */
  queued: number
  /** The mode it was started with; its dangerous tools ask when this is 'ask'. */
  approvals: ApprovalMode
  createdAt: number
  updatedAt: number
  /** A tool waiting for the person's yes or no, when there is one. */
  pendingApproval: SubagentApproval | null
}

/** One line of a subagent's transcript. It is read-only in the app. */
export interface SubagentMessage {
  id: string
  role: Role
  content: string
  createdAt: number
  /** A compact record of the tools it used for that answer. */
  tools?: { name: string; status: string; error?: string }[]
  /** True when it was stopped before it finished. */
  interrupted?: boolean
  /** What the app itself has to say about the work; such a row has no text of its own. */
  note?: string
  /** What this answer spent and how fast it was written, with the model that wrote it. */
  usage?: TokenUsage
  speed?: ReplySpeed
  model?: string
  /** Set on rows nobody wrote for it: work that ended, or another agent's message. */
  kind?: Message['kind']
  meta?: Message['meta']
}

export interface SubagentDetail {
  subagent: Subagent
  messages: SubagentMessage[]
  /** The session is longer: these are its newest messages. */
  older?: true
}

/** A small detail the assistant remembers and puts in every system prompt. */
export interface MemoryFact {
  id: string
  topic: string
  value: string
  updatedAt: number
}

/** A note the assistant keeps, one topic each; its text is read only when needed. */
export interface MemoryNote {
  id: string
  title: string
  description: string
  updatedAt: number
}

export interface MemoryNoteFull extends MemoryNote {
  content: string
}

/** Tokens one round (or one whole reply) spent on the model. */
export interface TokenUsage {
  prompt: number
  completion: number
  /** Prompt tokens that came from the API's cache. */
  cached?: number
  /** Prompt tokens written to the API's prompt cache, when it reports them. */
  cacheWrite?: number
  /** Tokens spent thinking, when the API reports them. */
  reasoning?: number
  /** Of one request that asked for Fast: whether it was served so, and is paid so. */
  fast?: boolean
}

/**
 * How fast a reply was written (worker/speed.ts), in tokens per second. Null is
 * what could not be measured. `ms` counts from the start of the reply.
 */
export interface ReplySpeed {
  /** Tokens by the time the model was writing them, over all requests. */
  average: number | null
  /** The fastest and the slowest whole second, by the length of what was written in it. */
  highest: number | null
  lowest: number | null
  /** From the start of the reply to its first piece. */
  firstTokenMs: number | null
  /** From a request to its first piece, on average. */
  firstTokenAverageMs: number | null
  writingMs: number
  /** Waiting for the first piece, over all requests. */
  waitingMs: number
  /** Between requests, for the tools: running them, and the person's answers. */
  toolsMs: number
  totalMs: number
  /** Set when some thinking was counted but not sent, so it had to be left out. */
  estimated: boolean
  /** Those thinking tokens. */
  hidden: number
  /** Set when a request counted more tokens than it sent bytes, and did not say which; it has no speed. */
  overcounted?: true
  requests: number
  /** Of a reply that asked for Fast: how many requests asked, how many were served so, and the dollars that cost more, where they are known. */
  fast?: { asked: number; served: number; extra?: number }
  /** Requests the average is made of. */
  measured: number
  /** Requests whose tokens the API did not say, such as one that was stopped early. Missing when there is none. */
  unreported?: number
  /** Whole seconds of writing, by their middle; `round` is the request. */
  points: { ms: number; rate: number; round: number }[]
  /** The time between two requests, and the tools that ran in it. */
  pauses: { from: number; to: number; tools: string[] }[]
}

/** What a chat has spent so far, for the meter in its header. */
export interface ConversationUsage {
  replies: number
  toolCalls: number
  /** Every token spent, replaced replies included. Zero when none was reported. */
  tokens: number
  /** Dollars at the models' published prices. Zero when no price is known. */
  cost: number
  input: number
  output: number
  cached: number
  cacheWrite: number
  reasoning: number
  /** True when some reported reply ran on a model without a known price. */
  unpriced: boolean
  /** The newest reply, or null when the API reported nothing for it. */
  last: { tokens: number; cost: number } | null
  /** Spent on replies that were regenerated or edited away since. */
  replaced: { tokens: number; cost: number } | null
  /** Spent by subagents, and on titles, summaries and failed replies. Part of the total. */
  helpers?: { runs: number; tokens: number; cost: number } | null
  other?: { tokens: number; cost: number } | null
  /** True when some replies are from before requests were counted one by one: their figures may be too high. */
  uncertain?: boolean
  /** One entry per model, the most used first. */
  models: { model: string; replies: number; tokens: number; cost: number }[]
  /** Estimated size of the conversation the next reply will see, and where it is summarized. */
  context: { used: number; limit: number }
}

export interface Message {
  id: string
  conversationId: string
  role: Role
  content: string
  model: string | null
  /** True when generation stopped before the model finished. */
  interrupted: boolean
  /** The part of a reply that was on screen when a direction changed its course: the reply goes on after the direction. */
  unfinished?: true
  /** The name the app gave it, see clientIds.ts. */
  clientId?: string
  /** An aside (/btw): shown in the chat but never sent with later replies. */
  aside?: boolean
  /**
   * A row the person did not write: a notice that background work ended, a
   * message from another chat or helper, or the state of the goal. It is drawn as a card and cannot be
   * edited or removed.
   */
  kind?: 'task' | 'message' | 'goal'
  /** TaskNoticeMeta when kind is 'task', AgentMessageMeta when it is 'message', GoalNoticeMeta when it is 'goal'. */
  meta?: TaskNoticeMeta | AgentMessageMeta | GoalNoticeMeta
  createdAt: number
  /**
   * The model's own reasoning, one entry per stretch of thinking. A reply that
   * calls tools thinks again after each result, and those are separate thoughts
   * rather than one long one.
   */
  reasoning?: string[]
  /** Tools the model called while working out its answer. */
  tools?: ToolCall[]
  /** Everything the model did, in the order it did it. */
  activity?: ActivityStep[]
  /** How long the work before the answer took. */
  durationMs?: number
  /** What the reply cost in tokens, as the API reported it. */
  usage?: TokenUsage
  /** What those tokens cost, from the model's published prices. */
  cost?: number
  /** How fast it was written; older replies were not measured. */
  speed?: ReplySpeed
  /** Files an imported reply changed where it was written; they are not here. */
  filesChanged?: number
}

/**
 * One entry of the reply's working timeline: a stretch of thinking or a tool
 * call, with when it began and how long it took.
 */
export type ActivityStep =
  | { kind: 'thought'; text: string; startedAt: number; ms: number }
  /**
   * A short line the model wrote on its way to a tool call. It is commentary on
   * the work, not the answer, so it belongs to the timeline. A notice is the
   * app's own word to the person instead, such as a refused thinking level, and
   * stands above the answer.
   */
  | { kind: 'note'; text: string; startedAt: number; ms: number; notice?: true }
  | { kind: 'tool'; tool: ToolCall; startedAt: number; ms: number }

/**
 * A workspace file the agent attached to its reply, with links the chat can
 * show and download. The URLs are tokenised loopback addresses from the
 * desktop service. In an imported chat the address is `kept:<id>` for a picture
 * that came along (chat_pictures) and `missing:<n>` for a file that did not.
 */
export interface MessageAttachment {
  name: string
  /** Path relative to the workspace, for the model and the tool card. */
  path: string
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'file'
  bytes: number
  mediaType: string
  url: string
  downloadUrl: string
  caption?: string
}

/** One tool call the model made, as its runtime reported it. */
export interface ToolCall {
  id: string
  name: string
  /** pending, running, completed, error or declined (the user said no). */
  status: string
  /** What the tool was asked to do. */
  input?: unknown
  /** What it returned, once it has. */
  output?: string
  error?: string
  /** A short human title for the call, when the runtime supplies one. */
  title?: string
  /** Files this call attached to the reply, shown in the chat. */
  attachments?: MessageAttachment[]
  /** Set on calls the model made together: which group, and how many it holds. */
  batch?: string
  batchSize?: number
}

/** A tool the model wants to run, held until the person decides. */
export interface ApprovalRequest {
  id: string
  tool: string
  /** As it came. A field of an own tool that is called like an option of the app has an @ before it. */
  input?: unknown
  /**
   * Why the reply stopped: a tool that changes the computer ('tool', the
   * default), or a path outside the chat's folder ('outside').
   */
  kind?: 'tool' | 'outside'
  /** The path the tool needs, for an 'outside' approval; what a schedule or an own tool does. */
  detail?: string
  /** The tool of their own the agent wants to make, change or delete. */
  own?: OwnProposal
  /** The lasting rules this could become; absent when it is asked every time. */
  always?: RuleOffer
  /** The names of the secrets the tool would get. */
  secrets?: string[]
  /** The app's own keys could be reached: by the command, or in the folder of the path outside. */
  keys?: true
  /** Why it asks although Auto is on, and where that is changed. */
  auto?: string
}

/** One step of the plan the assistant keeps while it works. */
export interface TodoItem {
  text: string
  status: 'pending' | 'in_progress' | 'done'
}

/** One choice in a question the assistant asks the person. */
export interface QuestionOption {
  id: string
  /** The choice itself, a few words. */
  label: string
  /** What choosing it means, in one line. */
  description?: string
}

/** One question in the popup: a title, why it is asked, and its choices. */
export interface Question {
  id: string
  title: string
  description?: string
  /** True when more than one option may be chosen. */
  multiple: boolean
  options: QuestionOption[]
}

/** The questions the model asked in one ask_questions call. */
export interface QuestionRequest {
  /** The tool call's id; the answer is written under it. */
  id: string
  questions: Question[]
}

/** The person's answer to one question: options, their own words, or a skip. */
export interface QuestionAnswer {
  questionId: string
  optionIds: string[]
  /** Their own answer, typed instead of an option or beside several. */
  text?: string
  /** They do not want to answer, or do not know. */
  skipped?: boolean
}

/** The plan a present_plan call shows, waiting for the person's decision. */
export interface PlanRequest {
  /** The tool call's id; the decision is written under it. */
  id: string
  title: string
  /** Markdown. */
  plan: string
}

/** Carry the plan out in Auto mode (`all`), in Guarded mode (`auto`), asking before changes, or stay in plan mode. */
export type PlanDecision = 'all' | 'auto' | 'ask' | 'keep'

/** An image travelling with a message, encoded so the API can read it. */
export interface InputImage {
  name: string
  /** A `data:image/…;base64,…` URL. */
  dataUrl: string
}

export interface ModelInfo {
  id: string
  name: string
  description: string
  /** Whether the API offers this model right now. */
  available: boolean
  /** Why a connected model cannot be chosen yet. */
  notReady?: string
  /** The connection this model belongs to: the built-in API, or a person's own. */
  provider?: string
  /** Whether the model can look at images (`modalities.input`). */
  images: boolean
  /** The price multiplier in effect right now (1 when there is none). */
  multiplier: number
  /**
   * The thinking levels this model accepts, weakest first, with `none` for Off
   * where it can answer without thinking. From the provider's list or
   * models.dev. Empty when there is nothing to choose or nobody could say; the
   * slider is then hidden.
   */
  efforts: string[]
  /** The level its provider uses when none is sent, when it says so. */
  defaultEffort?: string
  /** It has levels but no Off. */
  alwaysThinks?: boolean
  /** It costs nothing. */
  free?: boolean
  /** It came out in the last two weeks. */
  isNew?: boolean
  /** The context window, in tokens. */
  context?: number
  /** Dollars per million tokens. */
  price?: { input: number; output: number; /** With a longer prompt a request costs more. */ dearerAbove?: number }
  /** It can answer faster for more. */
  fast?: FastOffer
  /** It can work on one task for up to a day. */
  persistent?: true
  /** It can, but only with a key of the maker's API. */
  persistentByKey?: true
}

export type PersistentState = { since: number; deadline: number; tokens: number; cost: number; costLimit?: number; lost?: true }

/** What Fast costs and brings, as far as somebody says. */
export interface FastOffer {
  /** How many times as much as usual: in dollars, or of a plan's allowance. */
  times?: number
  /** Dollars per million tokens. */
  price?: { input: number; output: number }
  /** What pays for it, where that is not a key's balance. */
  from?: 'plan' | 'credits'
  /** Up to how many times as many tokens a second, where the maker says. */
  upTo?: number
  /** Tokens a second in this person's own replies, without Fast and with it. */
  measured?: { usual?: number; fast?: number }
}

export interface Me {
  /** `shortName` is "Jan K"; `name` what the person is called. */
  user: { sub: string; name?: string; shortName?: string; email?: string; picture?: string }
  /** The first-start questions were not answered or skipped yet. */
  welcome?: boolean
  capabilities: {
    /** An API key is configured on the server. Never the key itself. */
    ai: boolean
    database: boolean
  }
  /** Without a limit, `limit` is null. */
  usage: { used: number; limit: number | null; resetsAt: number }
}

/** An AI API a person connected: Claude, or chat, images or sound through an OpenAI-compatible endpoint. */
export interface ProviderConnection {
  id: string
  name: string
  /** What the connection is used for: replies, pictures, or sound. */
  kind: 'chat' | 'image' | 'audio' | 'ocr'
  /** The preset it was created from, e.g. openai or custom. */
  provider: string
  baseUrl: string
  models: string[]
  /** The last four characters of the key, never the key. */
  keyHint: string
  createdAt: number
  /** The key manager had no such key when it was last asked. */
  keyGone?: boolean
}

/** Whether this account signed in with OpenCode. */
export interface OpenCodeStatus {
  connected: boolean
  email: string
  organization: string
  /** Its tokens are gone from the key manager. */
  keyGone?: boolean
}

/** A model of a ChatGPT account, with the name OpenAI gives it. */
export type ChatGptModel = { id: string; name?: string }

/** What is known of the models of the ChatGPT account: there is none, they are being read, they could not be, or they are listed. */
/** What the model list says of Claude Agent besides its models: the commands that Claude Code has. */
export type ClaudeList = { reading: boolean; /** Why it cannot answer now. */ problem?: string; commands: { name: string; description: string; hint: string }[] }

export type ChatGptList = 'off' | 'reading' | 'unread' | 'read'

/** Whether this account signed in with ChatGPT, and which models it may use. None while its list could not be read. */
export interface ChatGptStatus {
  connected: boolean
  email?: string
  models: ChatGptModel[]
  list: ChatGptList
  expiresAt?: number
  /** Its tokens are gone from the key manager. */
  keyGone?: boolean
}

/** One message found by the app's history search. */
export interface SearchHit {
  conversationId: string
  title: string
  messageId: string
  role: Role
  snippet: string
  createdAt: number
  score: number
  archived?: boolean
}

/** A chat change the agent made, so the app can update its cache. */
export type ChatsChanged = {
  created?: Conversation
  updated?: Conversation
  deletedId?: string
}

/** A chat the agent asked the app to start after creating it. */
export type ChatLaunch = {
  conversationId: string
  content: string
  model: string
  effort?: string
  approvals: ApprovalMode
  /** The scheduled task this is a run of. */
  schedule?: string
  /** A scheduled chat started it, so it counts toward the tasks' share of the day. */
  scheduled?: boolean
  /** What the browser would send along: here only the time zone. */
  context?: { timezone: string }
}

/** A chat that got a name. From the model it has `was`, and a window that shows another title keeps it: the person gave it. Without `was` the person gave this one. */
export type NewName = { conversationId: string; was?: string; title: string }

/** Server-sent events on POST /api/chat. */
export type ChatEvent =
  /** `replacedIds` are the saved rows this answer takes the place of. */
  | { type: 'start'; conversation: Conversation; userMessage: Message; assistantMessageId: string; startedAt?: number; replacedIds?: string[]; /** `userMessage` is a saved question with new words, which are saved with the answer. */ edited?: true; approvals?: ApprovalMode; /** The person chose another model or effort since: the chat keeps that, not this reply's. */ chosenLater?: boolean }
  | { type: 'delta'; text: string }
  /** The model's reasoning, as it thinks. `part` says which thought it belongs to. */
  | { type: 'reasoning'; text: string; part?: number }
  /** Text that turned out to be commentary, not the answer: `at` is where it
   *  belongs in the timeline. */
  | { type: 'note'; text: string; at?: number; notice?: true }
  /** Text already streamed is taken out of the answer: the model declined after it, or a
   *  direction came. Then it stays in the chat as `kept`, before the message `before`. */
  | { type: 'withdraw'; text: string; kept?: Message; before?: string }
  /** A dangerous tool is waiting for the person's OK before it runs. */
  | { type: 'approval'; approval: ApprovalRequest }
  /** The reply works in another mode from here on. */
  | { type: 'mode'; mode: ApprovalMode }
  /** Where a persistent reply stands: since when it works, until when (0 before the API said), and what it used. `lost`: no connection right now; the work goes on without it. */
  | ({ type: 'persistent' } & PersistentState)
  /** The model asked the person something; the popup shows these questions. */
  | { type: 'questions'; request: QuestionRequest }
  /** The model needs a key or a password; the form shows this. Its value never comes back here. */
  | { type: 'secret'; request: SecretRequest }
  /** Plan mode: the model presented a plan and waits for the decision. */
  | { type: 'plan'; request: PlanRequest }
  /** The plan the model keeps, updated as the work moves. */
  | { type: 'todos'; todos: TodoItem[] }
  /** A tool call, with its state each time it changes. */
  | { type: 'tool'; tool: ToolCall }
  /** A direction sent into the running reply, already taken in by the model. */
  | { type: 'steer'; message: Message }
  /** The agent asked the app to show an existing chat. */
  | { type: 'open_chat'; conversationId: string }
  /** The agent renamed, pinned, started or deleted a chat. */
  | { type: 'chats_changed'; changed: ChatsChanged }
  /** `conversation` has the chat's name as it is now; the rest of it is as it was before the reply. */
  | { type: 'done'; message: Message; usage: Me['usage']; conversation?: Conversation }
  /** `kept`: what there is of the reply took the place of the one it was to replace. `below`: it
   *  stands at the end of the chat instead, after `question` when that is repeated there. */
  | { type: 'error'; code: string; message: string; kept?: true; below?: true; question?: Message }
