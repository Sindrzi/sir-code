// A whole chat as one file, to keep or to open in another Sir Code. A file is
// content by others: every field is taken by its name and checked, whatever is
// not listed here is dropped, and nothing in it decides a right.

import { isEffortLevel } from './config'
import type { ConversationMark, MessageAttachment, Role, SubagentMessage, SubagentStatus } from './types'
import type { AgentMessageMeta } from './agentMessage'
import type { GoalNoticeMeta } from './goal'
import type { TaskNoticeMeta } from './taskNotice'

export const CHAT_FILE_FORMAT = 'sir-code-chat'
export const CHAT_FILE_VERSION = 1
export const CHAT_FILE_ENDING = '.sircode-chat.json'
/** How the text of a chat file begins, whatever the file is called. */
export const STARTS_AS_CHAT = /^\uFEFF?\s*\{\s*"format"\s*:\s*"sir-code-chat"/
/** The most a file can be, in bytes, on the way out as on the way in. On a computer the app's server may use the memory this takes. */
export const MAX_CHAT_FILE = 200 * 1024 * 1024
/** The same in the cloud, where a Worker is ended at 128 MB of memory and a file takes several times its size. */
export const MAX_CLOUD_CHAT_FILE = 25 * 1024 * 1024
/** Messages, marks and the messages of helpers together. */
export const MAX_CHAT_ROWS = 100_000
export const MAX_HELPERS = 1_000
/** What a tool was given is kept to this depth; real calls stay far above it. */
const MAX_DEPTH = 64

/** Why a file cannot be used, as a sentence for the person. */
export class ChatFileError extends Error {}

export type ChatFilePicture = {
  /** The mention in the text that shows it, as `attachment:<ref>`; '' when it stands beside the text. */
  ref: string
  name: string
  dataUrl: string
}

/** A file a tool attached. Only a picture comes along itself. */
export type ChatFileAttachment = Pick<MessageAttachment, 'name' | 'kind' | 'bytes' | 'mediaType' | 'caption'> & { dataUrl?: string }

export type ChatFileTool = {
  name: string
  status: 'completed' | 'error' | 'declined'
  input?: unknown
  output?: string
  error?: string
  title?: string
  attachments?: ChatFileAttachment[]
}

export type ChatFileStep =
  | { kind: 'thought'; text: string; startedAt: number; ms: number }
  | { kind: 'note'; text: string; startedAt: number; ms: number; notice?: true }
  | { kind: 'tool'; tool: ChatFileTool; startedAt: number; ms: number }

export type ChatFileUsage = {
  model: string
  prompt: number
  completion: number
  cached: number
  cacheWrite: number
  reasoning: number
  toolCalls: number
  toolTokens: number
  cost: number
  requests: number
  firstPrompt: number
  firstCached: number
  peakPrompt: number
  effort: string
  source: string
}

/** How fast a reply was written; every number may be missing, or null when it could not be measured. */
export type ChatFileSpeed = { [key in (typeof SPEED_NUMBERS)[number]]?: number | null } & {
  estimated?: boolean
  overcounted?: true
  points?: { ms: number; rate: number; round: number }[]
  pauses?: { from: number; to: number; tools: string[] }[]
}

export type ChatFileMessage = {
  id: string
  role: Role
  content: string
  model: string | null
  createdAt: number
  interrupted?: true
  /** An aside (/btw). */
  aside?: true
  kind?: 'task' | 'message' | 'goal'
  meta?: TaskNoticeMeta | AgentMessageMeta | GoalNoticeMeta
  activity?: ChatFileStep[]
  durationMs?: number
  /** For replies from before the timeline, which have no `activity`. */
  reasoning?: string[]
  tools?: ChatFileTool[]
  usage?: ChatFileUsage
  speed?: ChatFileSpeed
  /** The reply that was running when the person sent this direction. */
  joined?: string
  pictures?: ChatFilePicture[]
  /** How many files the reply changed. The files themselves are not here. */
  filesChanged?: number
}

export type ChatFileHelper = {
  id: string
  parentId: string | null
  title: string
  task: string
  model: string
  effort: string
  status: Exclude<SubagentStatus, 'running'>
  result: string
  error: string
  createdAt: number
  updatedAt: number
  messages: Omit<SubagentMessage, 'id'>[]
}

/** Tokens spent beside the replies: by helpers, on titles, on summaries. */
export type ChatFileSpent = Omit<ChatFileUsage, 'toolCalls' | 'toolTokens' | 'firstPrompt' | 'firstCached' | 'peakPrompt' | 'source'> & {
  kind: (typeof SPENT_KINDS)[number]
  title: string
  helper: string
  createdAt: number
}

export type ChatFile = {
  format: typeof CHAT_FILE_FORMAT
  version: typeof CHAT_FILE_VERSION
  exportedAt: number
  chat: {
    id: string
    title: string
    model: string
    effort: string
    /** Only for a chat in Chat mode. A file can narrow a chat by this, never widen it. */
    kind?: 'chat'
    createdAt: number
    updatedAt: number
    summary: string
    /** The summary covers the messages up to this time. */
    summaryUpTo: number
    tokens: number
    cost: number
    spent: ChatFileSpent[]
  }
  messages: ChatFileMessage[]
  marks: Omit<ConversationMark, 'id'>[]
  helpers: ChatFileHelper[]
}

const SPENT_KINDS = ['helper', 'title', 'summary', 'discarded', 'decision', 'goal'] as const
const SPEED_NUMBERS = ['average', 'highest', 'lowest', 'firstTokenMs', 'firstTokenAverageMs', 'writingMs', 'waitingMs', 'toolsMs', 'totalMs', 'hidden', 'requests', 'measured'] as const
const MARKS = ['compact', 'cut', 'clear', 'undo', 'import'] as const
const SOURCES = ['task', 'message', 'goal', 'launch', 'schedule']
const ATTACHMENTS = ['image', 'video', 'audio', 'pdf', 'file'] as const

/** The key in the address of the desktop service's files, also where the address is escaped. It opens them without another, so no file may have it. */
const FILE_KEY = /((?:\/|%2f)preview(?:\\{0,8}\/|%2f))[a-f0-9]{16,}/gi
export const withoutFileKey = (text: string) => text.replace(FILE_KEY, '$1…')

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const text = (value: unknown, max = Infinity): string => (typeof value !== 'string' ? '' : value.length > max ? value.slice(0, max) : value)
const line = (value: unknown, max: number): string =>
  text(value, max * 4)
    // Control characters, and the ones that turn the direction of a text around.
    .replace(/[\s\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .trim()
    .slice(0, max)
    .trim()
const amount = (value: unknown): number => (typeof value === 'number' && value > 0 ? Math.min(value, Number.MAX_SAFE_INTEGER) : 0)
const count = (value: unknown): number => Math.round(amount(value))
/** More than a reply, and than a chat, can spend. The sum of all a file can hold stays a number that is exact. */
const MOST_TOKENS = 1_000_000_000
const MOST_COST = 1_000_000
const tokens = (value: unknown): number => Math.min(count(value), MOST_TOKENS)
const cost = (value: unknown): number => Math.min(amount(value), MOST_COST)
/** No time of a file is in the future: what is written next has to come after it. Messages also stay apart (strictTimes). */
const time = (value: unknown): number => Math.min(count(value), Date.now())

/**
 * The times of messages, which come in order, as times that each lie after the
 * one before and before now. Equal ones, and those of a clock that was ahead,
 * move back as little as that takes: "everything after this message" has to
 * mean the same messages here as there. `place` moves another time of the chat
 * along, so that it stays between the same two messages.
 */
export function strictTimes(raw: number[], now = Date.now()): { times: number[]; place: (time: number) => number } {
  const times = Array<number>(raw.length)
  let next = now
  for (let at = raw.length - 1; at >= 0; at--) next = times[at] = Math.min(Math.max(raw[at]!, at + 1), next - 1)
  const place = (time: number) => {
    if (!time) return 0
    let [before, end] = [0, raw.length]
    while (before < end) {
      const middle = (before + end) >> 1
      if (raw[middle]! <= time) before = middle + 1
      else end = middle
    }
    return Math.max(times[before - 1] ?? 0, Math.min(time, (times[before] ?? now) - 1))
  }
  return { times, place }
}

const oneOf = <T extends string>(all: readonly T[], value: unknown): T | undefined => all.find((entry) => entry === value)

/** Any JSON, without what an object must not be given and without endless depth. */
function data(value: unknown, depth = 0): unknown {
  if (typeof value !== 'object' || value === null) return value
  if (depth >= MAX_DEPTH) return '…'
  if (Array.isArray(value)) return value.map((entry) => data(entry, depth + 1))
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => (key === '__proto__' ? [] : [[key, data(entry, depth + 1)]])))
}

/** The type and the bytes of a picture every browser draws and that cannot hold a script; null for anything else. */
export function pictureData(value: unknown): { mediaType: string; base64: string } | null {
  if (typeof value !== 'string') return null
  const [head, mediaType] = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(value.slice(0, 40)) ?? []
  if (!head || !mediaType) return null
  const base64 = value.slice(head.length)
  const body = base64.replace(/={1,2}$/, '')
  return body && base64.length % 4 === 0 && !/[^A-Za-z0-9+/]/.test(body) ? { mediaType, base64 } : null
}

const usageOf = (value: unknown): ChatFileUsage | undefined => {
  if (!isFields(value)) return undefined
  const usage: ChatFileUsage = {
    model: line(value.model, 200),
    prompt: tokens(value.prompt),
    completion: tokens(value.completion),
    cached: tokens(value.cached),
    cacheWrite: tokens(value.cacheWrite),
    reasoning: tokens(value.reasoning),
    toolCalls: tokens(value.toolCalls),
    toolTokens: tokens(value.toolTokens),
    cost: cost(value.cost),
    requests: tokens(value.requests),
    firstPrompt: tokens(value.firstPrompt),
    firstCached: tokens(value.firstCached),
    peakPrompt: tokens(value.peakPrompt),
    effort: isEffortLevel(value.effort) ? value.effort : '',
    source: oneOf(SOURCES, value.source) ?? '',
  }
  return usage.prompt + usage.completion > 0 && Number.isFinite(value.prompt ?? 0) ? usage : undefined
}

/** The speed of a reply, or nothing when a part of it is not what it should be. */
export function speedOf(value: unknown): ChatFileSpeed | undefined {
  if (!isFields(value)) return undefined
  const isNumber = (entry: unknown): entry is number => typeof entry === 'number' && Number.isFinite(entry) && entry >= 0
  const speed: ChatFileSpeed = {}
  for (const key of SPEED_NUMBERS) {
    const found = value[key]
    if (found === undefined) continue
    if (found !== null && !isNumber(found)) return undefined
    speed[key] = found
  }
  if (typeof value.estimated === 'boolean') speed.estimated = value.estimated
  if (value.overcounted === true) speed.overcounted = true
  if (value.points !== undefined) {
    const points = list(value.points).map((point) => (isFields(point) ? { ms: point.ms, rate: point.rate, round: point.round } : null))
    if (points.length > 5_000 || !points.every((point): point is { ms: number; rate: number; round: number } => point !== null && Object.values(point).every(isNumber))) return undefined
    speed.points = points
  }
  if (value.pauses !== undefined) {
    const pauses = list(value.pauses).map((pause) => (isFields(pause) ? { from: pause.from, to: pause.to, tools: list(pause.tools).map((tool) => line(tool, 200)) } : null))
    if (pauses.length > 5_000 || !pauses.every((pause): pause is { from: number; to: number; tools: string[] } => pause !== null && isNumber(pause.from) && isNumber(pause.to))) return undefined
    speed.pauses = pauses
  }
  return Object.keys(speed).length ? speed : undefined
}

const attachmentOf = (value: unknown): ChatFileAttachment[] => {
  if (!isFields(value)) return []
  const caption = text(value.caption, 2_000)
  const picture = pictureData(value.dataUrl)
  return [
    {
      name: line(value.name, 200) || 'file',
      kind: oneOf(ATTACHMENTS, value.kind) ?? 'file',
      bytes: count(value.bytes),
      mediaType: picture?.mediaType ?? line(value.mediaType, 100),
      ...(caption ? { caption } : {}),
      ...(picture ? { dataUrl: value.dataUrl as string } : {}),
    },
  ]
}

/** A tool call as a record. One that was not over when it was saved will never be. */
const toolOf = (value: unknown): ChatFileTool[] => {
  if (!isFields(value) || typeof value.name !== 'string') return []
  const status = oneOf(['completed', 'error', 'declined'] as const, value.status)
  const error = text(value.error) || (status ? '' : 'It had not finished.')
  const attachments = list(value.attachments).flatMap(attachmentOf)
  return [
    {
      name: line(value.name, 200) || 'tool',
      status: status ?? 'error',
      ...(value.input === undefined ? {} : { input: data(value.input) }),
      ...(typeof value.output === 'string' ? { output: value.output } : {}),
      ...(error ? { error } : {}),
      ...(typeof value.title === 'string' ? { title: text(value.title, 1_000) } : {}),
      ...(attachments.length ? { attachments } : {}),
    },
  ]
}

const stepOf = (value: unknown): ChatFileStep[] => {
  if (!isFields(value)) return []
  const when = { startedAt: time(value.startedAt), ms: count(value.ms) }
  if (value.kind === 'tool') return toolOf(value.tool).map((tool) => ({ kind: 'tool', tool, ...when }))
  if (typeof value.text !== 'string') return []
  if (value.kind === 'thought') return [{ kind: 'thought', text: value.text, ...when }]
  return value.kind === 'note' ? [{ kind: 'note', text: value.text, ...when, ...(value.notice === true ? { notice: true as const } : {}) }] : []
}

/** What makes a row a notice; nothing when it does not say what one has to say. */
function noticeOf(kind: unknown, meta: unknown): Pick<ChatFileMessage, 'kind' | 'meta'> {
  if (kind !== 'task' && kind !== 'message' && kind !== 'goal') return {}
  if (!isFields(meta) || !Object.keys(meta).length) return { kind }
  const undelivered = oneOf(['limit', 'error'] as const, meta.undelivered)
  const late = undelivered ? { undelivered } : {}
  if (kind === 'message') {
    if (!isFields(meta.from)) return { kind }
    return { kind, meta: { from: { kind: meta.from.kind === 'subagent' ? 'subagent' : 'chat', id: line(meta.from.id, 100), title: line(meta.from.title, 200) }, ...late } }
  }
  if (kind === 'goal') {
    // Without the goal it belonged to: a card in a file starts nothing.
    const goal = oneOf(['set', 'not_yet', 'met', 'impossible', 'check_in', 'resumed'] as const, meta.goal)
    return goal ? { kind, meta: { goal, reason: text(meta.reason, 4_000), ...late } } : { kind }
  }
  return {
    kind,
    meta: {
      taskId: line(meta.taskId, 100),
      kind: oneOf(['tool', 'command', 'subagent', 'chat'] as const, meta.kind) ?? 'tool',
      title: text(meta.title, 2_000),
      status: oneOf(['completed', 'failed', 'stopped'] as const, meta.status) ?? 'stopped',
      summary: text(meta.summary),
      ...(typeof meta.exitCode === 'number' && Number.isInteger(meta.exitCode) ? { exitCode: meta.exitCode } : {}),
      ...late,
    },
  }
}

const damaged = (what: string) => new ChatFileError(`This chat file is damaged: ${what}. Export the chat again.`)

/** A message of a file. The app writes one through this too, so that a file says the same after an import. */
export function messageOf(value: unknown, at = 0): ChatFileMessage {
  if (!isFields(value) || (value.role !== 'user' && value.role !== 'assistant') || typeof value.content !== 'string') throw damaged(`message ${at + 1} cannot be read`)
  const activity = list(value.activity).flatMap(stepOf)
  const reasoning = activity.length ? [] : list(value.reasoning).filter((part): part is string => typeof part === 'string' && part !== '')
  const tools = activity.length ? [] : list(value.tools).flatMap(toolOf)
  const notice = value.role === 'user' ? noticeOf(value.kind, value.meta) : {}
  // Only the words of the person show pictures.
  const typed = value.role === 'user' && !notice.kind
  const pictures = list(typed ? value.pictures : null).flatMap((picture) =>
    isFields(picture) && pictureData(picture.dataUrl) ? [{ ref: line(picture.ref, 100), name: line(picture.name, 200) || 'picture', dataUrl: picture.dataUrl as string }] : [],
  )
  const usage = usageOf(value.usage)
  const speed = speedOf(value.speed)
  const durationMs = count(value.durationMs)
  const filesChanged = count(value.filesChanged)
  const joined = typed ? line(value.joined, 100) : ''
  return {
    id: line(value.id, 100),
    role: value.role,
    content: value.content,
    model: line(value.model, 200) || null,
    createdAt: count(value.createdAt),
    ...(value.interrupted === true ? { interrupted: true } : {}),
    ...(value.aside === true ? { aside: true } : {}),
    ...notice,
    ...(activity.length ? { activity } : {}),
    ...(activity.length && durationMs ? { durationMs } : {}),
    ...(reasoning.length ? { reasoning } : {}),
    ...(tools.length ? { tools } : {}),
    ...(usage ? { usage } : {}),
    ...(speed ? { speed } : {}),
    ...(joined ? { joined } : {}),
    ...(pictures.length ? { pictures } : {}),
    ...(filesChanged ? { filesChanged } : {}),
  }
}

export function helperOf(value: unknown, at = 0): ChatFileHelper {
  if (!isFields(value) || !Array.isArray(value.messages)) throw damaged(`helper ${at + 1} cannot be read`)
  return {
    id: line(value.id, 100),
    parentId: line(value.parentId, 100) || null,
    title: line(value.title, 200) || 'Helper',
    task: text(value.task),
    model: line(value.model, 200),
    effort: isEffortLevel(value.effort) ? value.effort : '',
    status: oneOf(['idle', 'stopped', 'error'] as const, value.status) ?? 'stopped',
    result: text(value.result),
    error: text(value.error),
    createdAt: time(value.createdAt),
    updatedAt: time(value.updatedAt),
    messages: value.messages.map((message: unknown, n) => {
      if (!isFields(message) || (message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') throw damaged(`message ${n + 1} of helper ${at + 1} cannot be read`)
      const tools = list(message.tools).flatMap((tool) =>
        isFields(tool) ? [{ name: line(tool.name, 200) || 'tool', status: line(tool.status, 40) || 'completed', ...(typeof tool.error === 'string' && tool.error ? { error: tool.error } : {}) }] : [],
      )
      return {
        role: message.role,
        content: message.content,
        createdAt: time(message.createdAt),
        ...(tools.length ? { tools } : {}),
        ...(message.interrupted === true ? { interrupted: true } : {}),
        ...(typeof message.note === 'string' && message.note ? { note: message.note } : {}),
        ...noticeOf(message.kind, message.meta),
      }
    }),
  }
}

/** The chat itself. `place` is that of the times of its messages. */
export const chatOf = (chat: Record<string, unknown>, place: (time: number) => number): ChatFile['chat'] => ({
  id: line(chat.id, 100),
  title: line(chat.title, 80) || 'Imported chat',
  model: line(chat.model, 200),
  effort: isEffortLevel(chat.effort) ? chat.effort : '',
  ...(chat.kind === 'chat' ? { kind: chat.kind } : {}),
  createdAt: time(chat.createdAt),
  updatedAt: time(chat.updatedAt),
  summary: text(chat.summary),
  // Also without a summary: what was cleared or cut stays out of the prompt.
  summaryUpTo: place(count(chat.summaryUpTo)),
  tokens: Math.min(count(chat.tokens), MOST_TOKENS * 1_000),
  cost: cost(chat.cost),
  spent: list(chat.spent).flatMap((entry) => {
    const kind = isFields(entry) ? oneOf(SPENT_KINDS, entry.kind) : undefined
    const usage = usageOf(entry)
    if (!isFields(entry) || !kind || !usage) return []
    const { model, prompt, completion, cached, cacheWrite, reasoning, cost, requests, effort } = usage
    return [{ kind, title: line(entry.title, 120), helper: line(entry.helper, 100), createdAt: time(entry.createdAt), model, prompt, completion, cached, cacheWrite, reasoning, cost, requests, effort }]
  }),
})

export const markOf = (mark: unknown, place: (time: number) => number): ChatFile['marks'] => {
  const kind = isFields(mark) ? oneOf(MARKS, mark.kind) : undefined
  return isFields(mark) && kind && typeof mark.text === 'string' ? [{ kind, text: text(mark.text, 4_000), createdAt: place(count(mark.createdAt)) }] : []
}

const NOT_ONE = `This is not a Sir Code chat. Choose a file that ends in ${CHAT_FILE_ENDING}.`

const megabytes = (size: number) => `${size / 1024 / 1024} MB`
export const tooLargeFile = (most = MAX_CHAT_FILE) => `This file is over ${megabytes(most)}, the most a chat file can be.`
export const tooLargeChat = (most = MAX_CHAT_FILE) => `This chat is over ${megabytes(most)}, too large for a file. Export it as Markdown instead.`
const TOO_MANY = `more than ${MAX_CHAT_ROWS.toLocaleString('en-US')} messages or ${MAX_HELPERS.toLocaleString('en-US')} helpers`
export const TOO_MANY_IN_CHAT = `This chat has ${TOO_MANY}, too many for a file. Export it as Markdown instead.`

/** Reads a file into the parts of a chat, or throws a ChatFileError that says what is wrong with it. */
export function readChatFile(source: string): ChatFile {
  const start = source.slice(0, 2_000).replace(/^\uFEFF/, '').trimStart()
  if (!start) throw new ChatFileError(source.trim() ? NOT_ONE : 'This file is empty.')
  if (/^# .*\r?\n\r?\n_Model: .* · exported /.test(start)) {
    throw new ChatFileError('This chat was exported as Markdown, which is only for reading. Export it again and choose “Whole chat”.')
  }
  let file: unknown
  try {
    file = JSON.parse(source.replace(/^\uFEFF/, ''))
  } catch {
    throw STARTS_AS_CHAT.test(start) ? damaged('a part of it is missing or was changed') : new ChatFileError(NOT_ONE)
  }
  if (!isFields(file) || file.format !== CHAT_FILE_FORMAT) throw new ChatFileError(NOT_ONE)
  const { version, chat, messages } = file
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw damaged('its version is missing')
  if (version > CHAT_FILE_VERSION) throw new ChatFileError('This chat was exported by a newer version of Sir Code. Update the app here, then import it again.')
  if (!isFields(chat)) throw damaged('the chat itself is missing')
  if (!Array.isArray(messages)) throw damaged('its messages are missing')
  const marks = list(file.marks)
  const helpers = list(file.helpers)
  const spent = list(chat.spent)
  const rows = helpers.reduce((total: number, helper) => total + (isFields(helper) ? list(helper.messages).length : 0), messages.length + marks.length + spent.length)
  if (rows > MAX_CHAT_ROWS || helpers.length > MAX_HELPERS) {
    throw new ChatFileError(`This chat has ${TOO_MANY}, too many for the app.`)
  }
  const read = messages.map((message, at) => messageOf(message, at)).sort((a, b) => a.createdAt - b.createdAt)
  const { times, place } = strictTimes(read.map((message) => message.createdAt))
  return {
    format: CHAT_FILE_FORMAT,
    version: CHAT_FILE_VERSION,
    exportedAt: time(file.exportedAt),
    chat: chatOf(chat, place),
    messages: read.map((message, at) => ({ ...message, createdAt: times[at]! })),
    marks: marks.flatMap((mark) => markOf(mark, place)),
    helpers: helpers.map((helper, at) => helperOf(helper, at)),
  }
}

type Many<T> = Iterable<T> | AsyncIterable<T>

/**
 * The text of the file, in pieces, so that it is never in memory twice.
 * `format` stands first, so a file that was cut off is still known for what it
 * is. Every text of it passes through here, and loses the key of this computer.
 */
export async function* writeChatFile({ exportedAt, chat, ...lists }: { exportedAt: number; chat: ChatFile['chat']; messages: Many<ChatFileMessage>; marks: Many<ChatFile['marks'][number]>; helpers: Many<ChatFileHelper> }): AsyncGenerator<string> {
  const written = (value: unknown) => withoutFileKey(JSON.stringify(value))
  yield written({ format: CHAT_FILE_FORMAT, version: CHAT_FILE_VERSION, exportedAt, chat }).slice(0, -1)
  for (const name of ['messages', 'marks', 'helpers'] as const) {
    yield `,"${name}":[`
    let comma = ''
    for await (const entry of lists[name]) {
      yield comma + written(entry)
      comma = ','
    }
    yield ']'
  }
  yield '}'
}
