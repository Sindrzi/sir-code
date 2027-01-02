// The model API client. The API is OpenAI-compatible (chat completions), so
// this is a thin layer: one request per round, streamed when the model
// supports it, with the API's errors turned into messages the app can show.
// The key is read from env here and nowhere else.
//
// Besides the answer's text, a run can carry the model's reasoning, the tool
// calls it makes, and the tool results it gets back. A `complete()` call is one
// round: the caller runs the tools and asks again with the results.

import {
  DEFAULT_EFFORT,
  NOT_READY,
  OPENCODE_GO_API_URL,
  MODELS,
  SUMMARY_MODEL,
  chatgptModelId,
  effortLabel,
  isEffortLevel,
  isOpenCode,
  normalizeProviderId,
  parseChatgptModelId,
  parseClaudeAgentModelId,
  parseProviderModelId,
  paysFromBalance,
  type EffortLevel,
  type ModelId,
  type ProviderId,
} from '../shared/config'
import type { ChatGptList, ChatGptModel, ToolCall, TokenUsage } from '../shared/types'
import { MODEL_REFUSED, SIGN_IN_ENDED, chatgptBody, chatgptError, chatgptFailure, readChatgptModels, savedChatgptModels, storedChatgptModels } from './chatgpt'
import type { Env } from './env'
import { MESSAGES_HEADERS, messagesBody, readMessages } from './messagesApi'
import { NO_THINKING, RETRY_AFTER, catalogOf, readModelList, takesLevel, type Capabilities, type FastMode, type MultiplierRule, type Price, type Thinking } from './modelCatalog'
import { claudeComplete } from './claude'
import { claudeTarget } from './claudeAgent'
import { claudeCapabilities } from './claudeModels'
import { AiError, DEADLINE, contextFull, cutOff, isTooLong, jsonEvents, notRun, toToolCall, type Signals } from './modelStream'
import { isHeld, takeLock } from './dbLock'
import { KeyStoreError, WAIT_FOR_RENEWAL, readKey, readTokens, renewedTokens, storeRenewed } from './keyStore'
import { accountAccess } from './opencodeAccount'
import { reasonOf, type Asked } from './providerReason'
import { isFastTier, modesOf } from './modes'
import { persistentRound, type Persistent } from './persistent'
import { readResponses, responsesBody } from './responsesApi'
import { scoped } from './scope'
import { applyThinking, endpointOf } from './thinking'
import type { SpeedMeter } from './speed'
import type { ToolDef } from './tools'

export { AiError }

/** A tool call as the API carries it, arguments still unparsed JSON. */
export type ApiToolCall = { id: string; type?: 'function'; function: { name: string; arguments: string } }

/** A piece of a user message: text, or a picture the model can look at. */
export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  /** Pictures are sent as parts; everything else is plain text. */
  content: string | ContentPart[]
  tool_calls?: ApiToolCall[]
  tool_call_id?: string
  /** An answer's blocks exactly as Claude sent them (the piece `wire`), which its next round needs. Only Claude is sent them. */
  wire?: unknown[]
  /** On the result of a tool that failed; for Claude, which wants it said. */
  failed?: true
}

/** One piece of a reply as it is produced. */
export type Piece =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'tool'; tool: ToolCall }
  /** What this round spent, sent once at the end when the API reports it. */
  /** `partial`: the reply ended before its last counts came. `served`: the tier or speed it was served at, as the API calls it. */
  | { kind: 'usage'; usage: TokenUsage; partial?: true; served?: string }
  /** Something the person should know about this reply: a level or Fast that was refused, which the rest of the reply goes without. */
  | { kind: 'notice'; text: string; about: 'level' | 'fast' | 'persistent' }
  /** The blocks of Claude's answer exactly as they came, once at the end of a round. */
  | { kind: 'wire'; content: unknown[] }

export const aiConfigured = (env: Env) => Boolean(env.OPENAI_API_KEY)

/**
 * Where one model call goes: the built-in API, a connection someone added, or
 * the account behind Sign in with ChatGPT. The key is carried here and used
 * only by this module.
 */
export type ModelTarget = {
  /** The id the app and the database know the model by. */
  id: string
  baseUrl: string
  apiKey: string
  /** Where the key is when it is not here; `complete` reads it for each call. */
  keyRef?: string
  /** The provider's own name for the model, without the app's prefix. */
  model: string
  /** What people call it, when the account's own list says. */
  name?: string
  /** 'agent': the person's own Claude Code, which takes whole replies and no single requests (claudeAgent.ts). */
  kind: 'builtin' | 'compatible' | 'chatgpt' | 'anthropic' | 'agent'
  /** What the model can do, when the connection keeps that itself. */
  known?: Capabilities
  /** What the person calls the connection. */
  connection?: string
  /** Whose API it is: it decides what is known about the model and how a level is written. */
  provider?: ProviderId
  /** The connection's owner, needed to rotate ChatGPT tokens. */
  owner?: string
  /** Set when the call is made with the signed-in OpenCode account. */
  account?: string
  /** Sent along with the key, e.g. the account's workspace. */
  extraHeaders?: Record<string, string>
}

/** Whether an address is on the person's own computer or network: a server there may take one request at a time. */
export function onOwnNetwork(url: string): boolean {
  if (!URL.canParse(url)) return false
  const host = new URL(url).hostname.replace(/\.$/, '')
  if (host.startsWith('[')) {
    const address = host.slice(1, -1)
    // An IPv4 address written as IPv6 has its two halves in hex.
    const [, high, low] = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(address) ?? []
    if (high) return privateIPv4([parseInt(high, 16) >> 8, parseInt(high, 16) & 255, parseInt(low, 16) >> 8, parseInt(low, 16) & 255])
    return address === '::1' || address === '::' || /^(?:f[cd]|fe[89ab])[\da-f]{0,2}:/.test(address)
  }
  if (/^\d+(?:\.\d+){3}$/.test(host)) return privateIPv4(host.split('.').map(Number))
  return !host.includes('.') || host === 'host.docker.internal' || /\.(?:local|localhost|lan|home\.arpa|ts\.net)$/.test(host)
}
/** Also 100.64.0.0/10, which Tailscale and providers' routers use. */
const privateIPv4 = ([a, b]: number[]) => a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254)

const apiBase = (env: Env) => (env.OPENAI_BASE_URL || OPENCODE_GO_API_URL).replace(/\/$/, '')

export const builtinTarget = (env: Env, model: string): ModelTarget => ({
  id: model,
  baseUrl: apiBase(env),
  apiKey: env.OPENAI_API_KEY ?? '',
  model,
  kind: 'builtin',
  provider: 'opencode',
})

/**
 * What writes titles: the cheap built-in model, or the chat's own
 * when the built-in API has no key, as after signing in with OpenCode only.
 */
export const upkeepModel = (env: Env, own: ModelTarget): ModelTarget => (env.OPENAI_API_KEY ? builtinTarget(env, SUMMARY_MODEL) : own)

/** The signed-in ChatGPT account, without its tokens. */
export type ChatGptAccount = {
  email: string
  clientId: string
  scopes: string
  /** Null while its list has not been read. */
  models: ChatGptModel[] | null
  /** When the list was last asked for. */
  modelsAt: number
  expiresAt: number
  keyRef: string
}
type ChatGptRow = { email: string; client_id: string; access_token: string; refresh_token: string; id_token: string; key_ref: string; scopes: string; models: string; expires_at: number; renewing_at: number; updated_at: number; models_at: number }
const chatgptRow = (db: D1Database, owner: string) =>
  db.prepare(`SELECT email, client_id, access_token, refresh_token, id_token, key_ref, scopes, models, expires_at, renewing_at, updated_at, models_at FROM chatgpt_accounts WHERE owner_sub = ?`).bind(owner).first<ChatGptRow>()

export const CHATGPT_BASE = 'https://api.openai.com/v1'
const CHATGPT_TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
/** The signed-in ChatGPT account for this person, or null. */
export async function chatgptAccount(env: Env, owner: string): Promise<ChatGptAccount | null> {
  if (!env.DB) return null
  const row = await chatgptRow(env.DB, owner)
  if (!row?.access_token && !row?.key_ref) return null
  return {
    email: row.email,
    clientId: row.client_id,
    scopes: row.scopes,
    keyRef: row.key_ref,
    models: storedChatgptModels(row.models),
    modelsAt: Number(row.models_at) || 0,
    expiresAt: Number(row.expires_at) || 0,
  }
}

/** Where a model of the account is asked. */
export const chatgptTarget = ({ id, name }: ChatGptModel, owner: string): ModelTarget => ({ id: chatgptModelId(id), baseUrl: CHATGPT_BASE, apiKey: '', model: id, ...(name ? { name } : {}), kind: 'chatgpt', provider: 'openai', owner })

/** The account's access token, or null without a sign-in. Throws when the key manager does not give it out. */
export async function chatgptToken(env: Env, owner: string): Promise<string | null> {
  const row = env.DB ? await chatgptRow(env.DB, owner) : null
  return row ? (await readTokens(env, row)).access || null : null
}

/** True when the account may spend its ChatGPT plan on API requests. */
export const chatgptHasPlanUse = (account: Pick<ChatGptAccount, 'scopes'>) =>
  account.scopes.split(/\s+/).includes('chatgpt.tokens.use.direct')

/** A list that was never read is asked for again, by whoever needs it, after this. */
const UNREAD_AGE = 60_000
type AskedList = { models: ChatGptModel[] | null; changed: boolean; /** Why there is nothing to choose. */ problem?: string }
const asking = scoped(() => new Map<string, Promise<AskedList>>())
const unreadIsDue = (account: ChatGptAccount) => !account.models && chatgptHasPlanUse(account) && account.modelsAt <= Date.now() - UNREAD_AGE

/**
 * Reads and saves the account's list of models; one that cannot be read leaves
 * the saved one as it is. `ifDue`: only when nobody else just did.
 */
export function askChatgptModels(env: Env, owner: string, ifDue = false): Promise<AskedList> {
  const running = asking.get(owner)
  if (running) return running
  const nothing = (problem?: string): AskedList => ({ models: null, changed: false, ...(problem ? { problem } : {}) })
  const work = (async (): Promise<AskedList> => {
    try {
      const db = env.DB!
      if (ifDue && !(await db.prepare(`UPDATE chatgpt_accounts SET models_at = ? WHERE owner_sub = ? AND models_at <= ?`).bind(Date.now(), owner, Date.now() - UNREAD_AGE).run()).meta.changes) return nothing()
      let renewed = false
      for (let attempt = 0; attempt < 3; attempt++) {
        const row = await chatgptRow(db, owner)
        const token = row && (await readTokens(env, row)).access
        if (!token) return nothing(SIGN_IN_ENDED)
        const { status, models, problem } = await fetchChatgptModels(token)
        if (status === 401 && !renewed) {
          renewed = true
          if (await refreshChatgpt(env, owner, token)) continue
        }
        if (!models) return nothing(problem)
        // Another sign-in or a renewed token meanwhile: this may be the list of another account.
        const list = savedChatgptModels(models)
        const { meta } = await db.prepare(`UPDATE chatgpt_accounts SET models = ?, models_at = ? WHERE owner_sub = ? AND updated_at = ?`).bind(list, Date.now(), owner, row.updated_at).run()
        if (!meta.changes) continue
        forgetThinking(CHATGPT_BASE)
        return { models, changed: list !== row.models, ...(problem ? { problem } : {}) }
      }
      return nothing('The ChatGPT sign-in changed meanwhile. Try again.')
    } catch (error) {
      return nothing(error instanceof KeyStoreError ? error.message : 'OpenAI could not be reached.')
    }
  })().finally(() => asking.delete(owner))
  asking.set(owner, work)
  return work
}

/** The models of the account behind a token, or null and why they could not be read. */
export async function fetchChatgptModels(token: string): Promise<{ status: number; models: ChatGptModel[] | null; problem?: string }> {
  const response = await fetch(`${CHATGPT_BASE}/models`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
  const { status } = response
  if (!response.ok) return { status, models: null, problem: status === 401 || status === 403 ? (await chatgptFailure(response, { key: token })).message : `OpenAI answered HTTP ${status}.` }
  const models = readChatgptModels(await response.json().catch(() => null))
  return { status, models, ...(models?.length ? {} : { problem: models ? 'OpenAI lists no models for this account.' : 'The list OpenAI sent could not be read.' }) }
}

/** The ChatGPT account with its models. One whose list was never read asks for it here, so no new sign-in is needed. */
export async function chatgptWithModels(env: Env, owner: string): Promise<ChatGptAccount | null> {
  const account = await chatgptAccount(env, owner)
  if (!account || account.models || !(asking.has(owner) || unreadIsDue(account))) return account
  await askChatgptModels(env, owner, true)
  return chatgptAccount(env, owner)
}

/** The same for a page, which does not wait for OpenAI: a list that is due is read behind it. */
export async function chatgptAtOnce(env: Env, owner: string, behind: (work: Promise<unknown>) => void): Promise<{ account: ChatGptAccount | null; list: ChatGptList }> {
  const account = await chatgptAccount(env, owner)
  if (!account || !chatgptHasPlanUse(account)) return { account, list: 'off' }
  if (account.models) return { account, list: 'read' }
  if (!asking.has(owner) && unreadIsDue(account)) behind(askChatgptModels(env, owner, true))
  return { account, list: asking.has(owner) ? 'reading' : 'unread' }
}

/**
 * Why a model of the ChatGPT account cannot be used, or null when it can or is
 * no such model. It is said and never swapped for another model, which may be
 * paid for in another way.
 */
export async function missingChatgptModel(env: Env, owner: string, value: unknown): Promise<string | null> {
  const model = parseChatgptModelId(value)
  if (!model) return null
  const account = await chatgptWithModels(env, owner)
  if (!account || !chatgptHasPlanUse(account)) return `${model} needs your ChatGPT account, and you are not signed in to it. Sign in again in Settings → AI providers, or choose another model.`
  if (!account.models) return `${model} cannot be used: the models of your ChatGPT account could not be read. Try again in Settings → AI providers, or choose another model.`
  return account.models.some((entry) => entry.id === model) ? null : `Your ChatGPT account does not have ${model}. Choose another model.`
}

/**
 * Resolves a model id to where the call goes. Built-in ids keep their meaning;
 * `p:<connection>/<model>` and `cg:<model>` reach a connected API and the
 * ChatGPT account. Null when the model does not belong to this person.
 */
export async function resolveModel(env: Env, owner: string, value: unknown): Promise<ModelTarget | null> {
  if (typeof value !== 'string' || !value) return null
  if (isModelId(value)) return builtinTarget(env, value)
  if (parseClaudeAgentModelId(value)) return claudeTarget(env, value)
  const provider = parseProviderModelId(value)
  if (provider) {
    if (!env.DB) return null
    const row = await env.DB.prepare(`SELECT name, base_url, api_key, key_ref, models, kind, account, provider, details FROM ai_connections WHERE owner_sub = ? AND id = ?`)
      .bind(owner, provider.connectionId)
      .first<{ name: string; base_url: string; api_key: string; key_ref: string; models: string; kind: string; account: string; provider: string; details: string }>()
    if (!row || row.kind !== 'chat') return null
    let models: string[] = []
    try {
      const parsed = JSON.parse(row.models || '[]') as unknown
      if (Array.isArray(parsed)) models = parsed.filter((item): item is string => typeof item === 'string')
    } catch {
      /* unreadable metadata is left out */
    }
    if (!models.includes(provider.model)) return null
    return { id: value, baseUrl: row.base_url.replace(/\/$/, ''), apiKey: row.api_key, ...(!row.api_key && row.key_ref ? { keyRef: row.key_ref } : {}), model: provider.model, connection: row.name, ...ownKind(row, provider.model), ...(row.account ? { owner, account: row.account } : {}) }
  }
  const chatgpt = parseChatgptModelId(value)
  if (chatgpt) {
    const account = await chatgptWithModels(env, owner)
    const model = account && chatgptHasPlanUse(account) ? account.models?.find((entry) => entry.id === chatgpt) : undefined
    return model ? chatgptTarget(model, owner) : null
  }
  // Any other model of the built-in API. While its list cannot be read, the API itself says whether there is one.
  const offered = await availableModels(env)
  return (offered ? offered.has(value) : /^[\w.-]+$/.test(value)) ? builtinTarget(env, value) : null
}

/**
 * Rotates the ChatGPT access token with the refresh token, and stores the new
 * pair. `used` is the token that was refused: when another reply has renewed it
 * meanwhile, that one's is the answer, because a refresh token works once.
 * Returns null when the account has to sign in again.
 */
export async function refreshChatgpt(env: Env, owner: string, used: string): Promise<string | null> {
  const db = env.DB
  if (!db) return null
  const deadline = Date.now() + WAIT_FOR_RENEWAL
  for (;;) {
    const row = await chatgptRow(db, owner)
    if (!row) return null
    // Read before the lock, because the system may first ask the person to
    // unlock; the lock is only for a row that is still the same then.
    const tokens = isHeld(row.renewing_at) ? null : await readTokens(env, row, { fresh: true })
    if (tokens?.access && tokens.access !== used) return tokens.access
    if (tokens && !tokens.refresh) return null
    const release = tokens && (await takeLock(db, { table: 'chatgpt_accounts', column: 'renewing_at', owner, seen: row.updated_at }))
    if (!release) {
      if (Date.now() > deadline) throw new KeyStoreError('busy')
      await new Promise((resolve) => setTimeout(resolve, 200))
      continue
    }
    try {
      const response = await fetch(CHATGPT_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokens.refresh,
          client_id: row.client_id,
          resource: 'https://api.openai.com/v1',
        }),
        signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) return null
      const body = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string }
      if (!body.access_token || body.access_token === used) return body.access_token ?? null
      const expiresAt = Date.now() + (Number(body.expires_in) || 3600) * 1000
      const next = await renewedTokens(env, row, { ...tokens, access: body.access_token, refresh: body.refresh_token ?? tokens.refresh })
      await storeRenewed(env, db, owner, row, next, (at) =>
        db
          .prepare(`UPDATE chatgpt_accounts SET access_token = ?, refresh_token = ?, id_token = ?, scopes = ?, expires_at = ?, updated_at = ? WHERE owner_sub = ? AND updated_at = ?`)
          .bind(next.access, next.refresh, next.id, body.scope ?? row.scopes, expiresAt, at, owner, row.updated_at),
      )
    } catch (error) {
      if (error instanceof KeyStoreError) throw error
      return null
    } finally {
      await release()
    }
    // What is saved now is the answer, also when the person signed in anew or out meanwhile.
  }
}

/** A key as a call needs it. What the key manager says becomes the reply's own error. */
async function forCall<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    throw error instanceof KeyStoreError ? new AiError('invalid_key', error.message, 503) : error
  }
}

/** What a connected model can do while nobody says more, for the request checks and the picker. */
export function connectedCapabilities(thinking?: Thinking): Capabilities {
  return { streaming: true, thinking, images: true, tools: true, cost: { input: 0, cached: 0, output: 0 }, context: 0, multipliers: [] }
}

/** OpenCode's lists say everything about a model; the others only name it. */
export const describesItself = (connection: { account?: string; provider?: string }) => Boolean(connection.account) || isOpenCode(connection.provider)

/** How a connection's model is asked, and what the connection itself knows about it. */
export function ownKind(row: { provider: string; details: string }, model: string): Pick<ModelTarget, 'kind' | 'provider' | 'known'> {
  const provider = normalizeProviderId(row.provider)
  return provider === 'anthropic' ? { kind: 'anthropic', provider, known: claudeCapabilities(row.details, model) } : { kind: 'compatible', provider }
}

/** What `capabilitiesOf` needs to know of a target. */
export type Described = Pick<ModelTarget, 'kind' | 'provider' | 'account' | 'baseUrl' | 'model' | 'name' | 'known'>

/** The capabilities of a resolved model: from its provider's list, or from models.dev. */
export async function capabilitiesOf(env: Env, target: Described): Promise<Capabilities | undefined> {
  const listed = await listedCapabilities(env, target)
  const { fast: _, ...rest } = listed ?? ({} as Capabilities)
  const known = listed && { ...rest, ...(await modesOf(env, target, listed)) }
  return known?.thinking?.off && keepsThinking(target) ? { ...known, thinking: { ...known.thinking, off: null } } : known
}

async function listedCapabilities(env: Env, target: Described): Promise<Capabilities | undefined> {
  if (target.known) return target.known
  if (target.kind === 'builtin') return (await availableModels(env))?.get(target.model)
  if (describesItself(target)) {
    const offered = await modelsAt(target.baseUrl)
    return offered?.get(target.model) ?? connectedCapabilities(offered ? NO_THINKING : undefined)
  }
  const known = await catalogOf(env, target.provider ?? 'custom', target.model)
  // The account's list says nothing of a model but its name.
  const named = target.name ? { name: target.name } : {}
  if (!known) return { ...connectedCapabilities(known === null ? NO_THINKING : undefined), ...named }
  // A ChatGPT plan is not paid by the token.
  return target.kind === 'chatgpt' ? { ...known, ...named, cost: { input: 0, cached: 0, output: 0 }, priced: false } : known
}

export const requestHeaders = (target: ModelTarget, session?: string): HeadersInit => {
  if (!target.apiKey && target.kind !== 'compatible') {
    throw new AiError(
      'not_configured',
      'The built-in API has no key. Set OPENAI_API_KEY, or connect a provider under Settings → AI providers.',
      503,
    )
  }
  return {
    authorization: `Bearer ${target.apiKey}`,
    'content-type': 'application/json',
    accept: 'application/json',
    // OpenCode routes and caches by these two: a client of its own, and a
    // stable id per conversation. Without the session id the API refuses the
    // request outright (400 MissingSessionID).
    'user-agent': 'sir-code/1.0',
    ...target.extraHeaders,
    ...(session ? { 'x-opencode-session': session } : {}),
  }
}

export const isModelId = (value: unknown): value is ModelId => MODELS.some((m) => m.id === value)

export type { Capabilities, MultiplierRule, Price }

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const clockMinutes = (value: unknown) => {
  if (typeof value !== 'string' || !/^\d{1,2}:\d{2}$/.test(value)) return null
  const [hours, minutes] = value.split(':').map(Number)
  return hours * 60 + minutes
}

/** Whether a price rule applies at `at`: day names, hours, and all/any groups. */
function whenMatches(when: unknown, at: Date): boolean {
  if (!when || typeof when !== 'object') return true
  const rule = when as Record<string, unknown>
  const days = (rule.utc_days as { in?: unknown } | undefined)?.in
  if (Array.isArray(days) && !days.includes(DAY_NAMES[at.getUTCDay()])) return false
  const hours = rule.utc_hours as { gte?: unknown; lt?: unknown } | undefined
  if (hours) {
    const now = at.getUTCHours() * 60 + at.getUTCMinutes()
    const from = clockMinutes(hours.gte)
    const until = clockMinutes(hours.lt)
    const [early, late] = [from !== null && now < from, until !== null && now >= until]
    // Hours such as 22:00 to 06:00 go past midnight: only what is between the two is left out.
    if (from !== null && until !== null && from > until ? early && late : early || late) return false
  }
  if (Array.isArray(rule.all) && !rule.all.every((part) => whenMatches(part, at))) return false
  if (Array.isArray(rule.any) && !rule.any.some((part) => whenMatches(part, at))) return false
  return true
}

/** The price multiplier in effect at `at`; 1 when no window matches. */
export function multiplierAt(rules: MultiplierRule[], at = new Date()): number {
  let factor = 1
  for (const rule of rules) if (whenMatches(rule.when, at)) factor = Math.max(factor, rule.factor)
  return factor
}

/** Dollars for one request, from the model's published per-million prices. */
export function costOf(price: Price, usage: TokenUsage, factor = 1): number {
  if (price.long && usage.prompt > price.long.above) return costOf(price.long.price, usage, factor)
  const cached = Math.min(Math.max(0, usage.cached ?? 0), usage.prompt)
  const written = price.cacheWrite === undefined ? 0 : Math.min(Math.max(0, usage.cacheWrite ?? 0), usage.prompt - cached)
  const fresh = Math.max(0, usage.prompt - cached - written)
  return ((fresh * price.input + written * (price.cacheWrite ?? 0) + cached * price.cached + usage.completion * price.output) / 1_000_000) * factor
}

/** Dollars for one request, at the speed it was served at. */
export function requestCost({ cost, fast, multipliers }: Pick<Capabilities, 'cost' | 'fast' | 'multipliers'>, usage: TokenUsage): number {
  return costOf((usage.fast && fast?.price) || cost, usage, multiplierAt(multipliers))
}

type ApiUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  // OpenAI-compatible providers put the cache breakdown here; some report the
  // Anthropic names at the top level, so both are read.
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
  completion_tokens_details?: { reasoning_tokens?: number }
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  reasoning_tokens?: number
}

/** What the API spent, or null when it did not say. */
export function toUsage(usage: ApiUsage | undefined): TokenUsage | null {
  if (!usage || typeof usage.prompt_tokens !== 'number') return null
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens
  const cacheWrite = usage.prompt_tokens_details?.cache_write_tokens ?? usage.cache_creation_input_tokens
  const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens
  return {
    prompt: Math.max(0, Math.round(usage.prompt_tokens)),
    completion: Math.max(0, Math.round(usage.completion_tokens ?? 0)),
    ...(typeof cached === 'number' && cached > 0 ? { cached: Math.round(cached) } : {}),
    ...(typeof cacheWrite === 'number' && cacheWrite > 0 ? { cacheWrite: Math.round(cacheWrite) } : {}),
    ...(typeof reasoning === 'number' && reasoning > 0 ? { reasoning: Math.round(reasoning) } : {}),
  }
}

// What an OpenCode endpoint offers, kept for a while. A failed fetch keeps the
// last good list; without one it yields null and the app carries on with the
// models it was made with, assuming none streams, which always works.
const MODELS_TTL = 10 * 60_000
const modelCache = new Map<string, { until: number; models: Map<string, Capabilities> }>()
/** Per account, unlike the finished lists: a request can die with the account's object, and nobody else may wait for it. */
const modelInflight = scoped(() => new Map<string, Promise<Map<string, Capabilities> | null>>())

/** The built-in API's models for conversation. */
export const availableModels = (env: Env) => modelsAt(apiBase(env), env.OPENAI_API_KEY)

/** Makes the next look at the built-in list ask for it again; what is known stays until it answers. */
export function askModelsAgain(env: Env) {
  const known = modelCache.get(apiBase(env))
  if (known) known.until = 0
}

/** What an OpenCode endpoint says about its models. The list itself is public. */
export function modelsAt(base: string, key?: string): Promise<Map<string, Capabilities> | null> {
  const cached = modelCache.get(base)
  if (cached && Date.now() < cached.until) return Promise.resolve(cached.models)
  const running = modelInflight.get(base)
  if (running) return running
  const work = (async () => {
    let models: Map<string, Capabilities> | null = null
    try {
      const response = await fetch(`${base}/models`, {
        headers: key ? { authorization: `Bearer ${key}` } : {},
        signal: AbortSignal.timeout(8_000),
      })
      if (response.ok) models = readModelList(await response.json())
    } catch {
      /* the last good list stays */
    } finally {
      modelInflight.delete(base)
    }
    if (models?.size) {
      modelCache.set(base, { until: Date.now() + MODELS_TTL, models })
      forgetThinking(base)
      return models
    }
    if (cached) modelCache.set(base, { until: Date.now() + RETRY_AFTER, models: cached.models })
    return cached?.models ?? null
  })()
  modelInflight.set(base, work)
  return work
}

/** Models that thought although told not to, by address: their Off does nothing. */
const stillThinking = new Map<string, Set<string>>()
const addressOf = (base: string) => base.replace(/\/$/, '')
const keepsThinking = (target: Pick<ModelTarget, 'baseUrl' | 'model'>) => Boolean(stillThinking.get(addressOf(target.baseUrl))?.has(target.model))
function rememberThinking({ baseUrl, model }: ModelTarget) {
  const base = addressOf(baseUrl)
  stillThinking.set(base, (stillThinking.get(base) ?? new Set()).add(model))
}
/** A list read anew starts over: its models may have been repaired. */
export const forgetThinking = (base: string) => void stillThinking.delete(addressOf(base))

/** Failures worth trying again: the request never started, or the API was briefly out of sorts. */
const RETRYABLE = new Set([429, 500, 502, 503, 504])
const ATTEMPTS = 3
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * `once`: a failure is not tried again. `onSent`: the request is on its way.
 * `onRefused`: that one was turned away or did not arrive, so it costs nothing.
 * `speed`: measures how fast the answer comes. `apart`: asked beside the chat,
 * such as for a name; it has a deadline at every API, and leaves nothing in
 * the cache. `cache`: how much of the request will be read again, when that is
 * not all of it: its fixed start, or nothing. `inputOf`: what a tool takes
 * that is called without being offered.
 */
export type Sending = { once?: boolean; onSent?: () => void; onRefused?: () => void; apart?: boolean; cache?: 'start' | 'none'; inputOf?: (tool: string) => unknown; speed?: Pick<SpeedMeter, 'request' | 'arrived' | 'wrote' | 'done'> }

/**
 * Sends a chat request, retrying the transient failures — a busy model, a 5xx,
 * a dropped connection — with a short backoff. Retrying is only safe before the
 * answer starts streaming, which is exactly where this sits.
 */
export async function send(
  target: ModelTarget,
  url: string,
  body: Record<string, unknown>,
  signals: { signal: AbortSignal; client?: AbortSignal; timeout: AbortSignal; session?: string } & Sending,
  extra?: Record<string, string>,
): Promise<Response | null> {
  const attempts = signals.once ? 1 : ATTEMPTS
  // Outside the tries: a missing key is no connection that failed, and trying again does not help.
  const head = { ...requestHeaders(target, signals.session), ...extra }
  let last: AiError | null = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) await sleep(400 * (attempt - 1) ** 2)
    if (signals.client?.aborted) return null
    let response: Response
    try {
      const answer = fetch(url, {
        method: 'POST',
        headers: head,
        body: JSON.stringify(body),
        signal: signals.signal,
      })
      signals.onSent?.()
      response = await answer
      if (!response.ok) signals.onRefused?.()
    } catch {
      if (signals.client?.aborted) return null
      signals.onRefused?.()
      if (signals.timeout.aborted) throw new AiError('timeout', 'The model took too long to answer.', 504)
      last = new AiError('network', 'Could not reach the model API.', 503)
      continue
    }
    if (!response.ok && RETRYABLE.has(response.status) && attempt < attempts) {
      // Let the failed body go, then wait and try again.
      await response.body?.cancel().catch(() => undefined)
      last = await failure(response, target)
      continue
    }
    return response
  }
  throw last ?? new AiError('network', 'Could not reach the model API.', 503)
}

const signedOut = () => new AiError('invalid_key', 'Your OpenCode sign-in has ended. Sign in again in Settings → AI providers.', 401)

/** A limit that is over by then is one per minute, not that of a plan. */
const SHORT_WAIT = 10 * 60_000
/** How long an API asks to wait, in ms; null when it does not say. */
function waitAsked(headers: Headers, said: string): number | null {
  const ms = Number(headers.get('retry-after-ms') || NaN)
  if (Number.isFinite(ms)) return ms
  const after = headers.get('retry-after')
  if (after) {
    const wait = Number.isFinite(Number(after)) ? Number(after) * 1_000 : Date.parse(after) - Date.now()
    if (Number.isFinite(wait)) return wait
  }
  const delay = said.match(/"retryDelay":"([\d.]+)s"/)?.[1]
  return delay ? Number(delay) * 1_000 : null
}

/** Whether a 429 means that a plan is used up. Some APIs say "quota" for a limit per minute too, so their words count last. */
function isUsedUp(headers: Headers, error: { code?: unknown; type?: unknown; message?: unknown }): boolean {
  const codes = `${error.code ?? ''} ${error.type ?? ''}`
  if (/usage.?limit|insufficient_quota/i.test(codes)) return true
  const said = JSON.stringify(error)
  if (!/usage.?limit|insufficient_quota|exceeded your current quota/i.test(said)) return false
  if (/per.?day/i.test(said)) return true
  const wait = waitAsked(headers, said)
  if (wait !== null) return wait > SHORT_WAIT
  return !/rate.?limit/i.test(codes) && !/per.?minute/i.test(said)
}

/** What an error of the provider may repeat of a request, and what not. */
const askedOf = ({ apiKey, model, baseUrl }: ModelTarget): Asked => ({ key: apiKey, names: [model, ...(URL.canParse(baseUrl) ? [new URL(baseUrl).host] : [])] })

/** Whether a provider says that the key itself is off and nothing more, which would get lost. */
const isKeyOff = (code: string, said: string) =>
  (!said && /^(?:api_?)?key_(?:paused|disabled)$/i.test(code)) || /^(?:(?:this|the|your) )?(?:api )?key (?:••• )?(?:is|was|has been) (?:paused|disabled)[.!]?$/i.test(said)
/** Whether a refusal is about the app that asks. One without a reason may be. */
const isAboutApp = (said: string) => !said || /\b(?:clients?|apps?)\b|\b(?:only|within|inside|use|through)\b.*\bopencode\b/i.test(said)

/** Turns an API failure into something safe to show. Never includes the key. */
export async function failure(response: Response, target: ModelTarget, capabilities?: Capabilities): Promise<AiError> {
  let code = ''
  let detail = ''
  let usedUp = false
  try {
    const body = (await response.json()) as { error?: { code?: unknown; type?: unknown; message?: unknown } }
    detail = reasonOf(body, askedOf(target))
    usedUp = isUsedUp(response.headers, body.error ?? {})
    code = String(body.error?.code ?? body.error?.type ?? '')
  } catch {
    /* not JSON */
  }
  const status = response.status
  const own = target.kind === 'compatible'
  const name = target.connection || 'this API'
  if (status === 401 && target.account) return signedOut()
  if (status === 401 && own) return new AiError('invalid_key', 'This API refused its key. Connect it again in Settings → AI providers.', 503)
  if (status === 401) return new AiError('invalid_key', 'The API key is not valid. Update OPENAI_API_KEY and try again.', 503)
  if (status === 402 && own) return new AiError('no_credits', `Your balance at ${name} is empty or too low. Add credit there, or choose another model.`, 503)
  if (status === 402) return new AiError('no_credits', 'This app is out of API credits.', 503)
  if (status === 403 && code === 'model_not_allowed') return new AiError('model_not_allowed', 'The API key cannot use this model.', 503)
  if (status === 403 && isKeyOff(code, detail)) return new AiError('key_disabled', 'The API key is paused or disabled.', 503)
  // OpenCode gives the free models of its balance to its own apps only; those of Go are for every app.
  if (status === 403 && capabilities?.priced && !capabilities.cost.input && !capabilities.cost.output && paysFromBalance(target.provider, target.baseUrl) && isAboutApp(detail))
    return new AiError('model_not_allowed', `${capabilities.name ?? target.model} works only in OpenCode's own apps. Choose another model.${detail ? ` OpenCode said: ${detail}` : ''}`, 503)
  if (status === 403) {
    const who = own ? name[0].toUpperCase() + name.slice(1) : 'The built-in API'
    return new AiError('forbidden', detail ? `${who} refused this request: ${detail}` : `${who} refused this request and gave no reason. Try another model, or check the key at the provider.`, 503)
  }
  if (status === 404) return new AiError('model_unavailable', 'This model is not available right now. Try another.', 503)
  // Waiting a moment does not help here, unlike with too many requests at once.
  if (status === 429 && usedUp) return new AiError('plan_limit', 'The usage limit of this model’s plan is reached.', 429)
  if (status === 429) return new AiError('busy', 'The model is busy. Try again in a moment.', 429)
  if (status === 413 || ((status === 400 || status === 422) && isTooLong(code, detail))) return contextFull(capabilities?.name ?? target.name ?? target.model, detail)
  if (status === 400 || status === 422) return new AiError('refused', detail ? `The request was refused: ${detail}` : 'The request was refused.', 400)
  return new AiError('unavailable', 'The model is unavailable right now. Try again shortly.', 503)
}

/** One round with the ChatGPT account, whose token may have to be renewed on the way. */
async function* chatgptComplete(
  env: Env,
  target: ModelTarget,
  input: { messages: ChatMessage[]; tools?: ToolDef[]; signal?: AbortSignal } & Sending,
  level: EffortLevel | undefined,
  thinking: Thinking | undefined,
  fast: FastMode | undefined,
): AsyncGenerator<Piece, ToolCall[]> {
  const { owner } = target
  const body = chatgptBody(target.model, input.messages, input.tools)
  applyThinking(body, target, thinking, level, 'responses')
  Object.assign(body, fast?.body)
  try {
    const response = await sendChatgpt(env, target, body, input)
    // A long thought has no deadline: OpenAI ends what takes too long.
    return response ? yield* readResponses(response, { client: input.signal, timeout: new AbortController().signal, name: target.name ?? target.model, wrote: input.speed?.wrote, arrived: input.speed?.arrived }, (error) => chatgptError(0, error, askedOf(target))) : []
  } catch (error) {
    // The naming of a chat goes along with its reply, which asks for the list.
    if (!(error instanceof AiError) || error.code !== MODEL_REFUSED || !owner || input.once) throw error
    const { models, problem } = await askChatgptModels(env, owner)
    const others = (models ?? []).filter((model) => model.id !== target.model).map((model) => model.name ?? model.id)
    const choice = others.length ? `Choose another model. Your account has ${others.slice(0, 10).join(', ')}${others.length > 10 ? ` and ${others.length - 10} more` : ''}.` : `Choose another model.${problem ? ` The models of your account could not be read: ${problem}` : ''}`
    throw new AiError(MODEL_REFUSED, `OpenAI does not offer ${target.name ?? target.model} to your ChatGPT account. ${choice}`, 400)
  }
}

/** Null when the person stopped. */
async function sendChatgpt(env: Env, target: ModelTarget, body: Record<string, unknown>, input: { signal?: AbortSignal } & Sending): Promise<Response | null> {
  let token = target.apiKey
  let renewed = false
  for (let attempt = 1; ; attempt++) {
    let failed: AiError
    let again = true
    try {
      const answer = fetch(`${target.baseUrl}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream', 'user-agent': 'sir-code/1.0' },
        body: JSON.stringify(body),
        signal: input.signal,
      })
      input.onSent?.()
      const response = await answer
      if (response.ok) return response
      input.onRefused?.()
      failed = await chatgptFailure(response, { ...askedOf(target), key: token })
      again = RETRYABLE.has(response.status) && failed.code !== 'plan_limit'
      if (response.status === 401 && target.owner && !renewed) {
        const { owner } = target
        const next = await forCall(() => refreshChatgpt(env, owner, token))
        if (next) {
          token = next
          renewed = true
          attempt--
          continue
        }
      }
    } catch (error) {
      if (input.signal?.aborted) return null
      if (error instanceof AiError) throw error
      input.onRefused?.()
      failed = new AiError('network', 'Could not reach the model API.', 503)
    }
    if (!again || input.once || attempt >= ATTEMPTS) throw failed
    await sleep(400 * attempt ** 2)
    if (input.signal?.aborted) return null
  }
}

/**
 * One round of the model's work, as pieces. Streams as the model produces it
 * when it supports streaming, otherwise yields the whole reply once. `signal`
 * aborts the upstream request; what it had used by then, as far as the API said,
 * still comes. There is a deadline of 240 seconds, but none for a reply by
 * Claude or a ChatGPT account: hard work may take long.
 *
 * Returns the tool calls the round ended with; each also arrived as a piece, so
 * a streaming client can show it. The caller runs them and asks again.
 */
export async function* complete(env: Env, input: ModelCall): AsyncGenerator<Piece, ToolCall[]> {
  const { speed } = input
  if (!speed) return yield* answer(env, input)
  // One request for the person, however many tries it takes.
  speed.request()
  const work = answer(env, input)
  let counts: Extract<Piece, { kind: 'usage' }> | null = null
  let calls: ToolCall[] = []
  try {
    let step = await work.next()
    while (!step.done) {
      if (step.value.kind === 'usage') counts = step.value
      yield step.value
      step = await work.next()
    }
    return (calls = step.value)
  } finally {
    speed.done(counts?.usage ?? null, calls.map((call) => call.name), counts?.partial)
    await work.return([])
  }
}

export type ModelCall = { model: ModelId | ModelTarget; messages: ChatMessage[]; tools?: ToolDef[]; signal?: AbortSignal; session?: string; effort?: string; /** Asks for Fast, where the model has it. */ fast?: boolean; /** The run this is a step of. */ persistent?: Persistent } & Sending

/** What an API said about a request it refused, to stand in a sentence. */
const reasonIn = ({ message }: AiError) => {
  const said = /^The request was refused: (.+?)\.?$/s.exec(message)?.[1]
  return said ? ` (${said})` : ''
}

async function* answer(env: Env, input: ModelCall): AsyncGenerator<Piece, ToolCall[]> {
  let target = typeof input.model === 'string' ? builtinTarget(env, input.model) : input.model
  const notReady = target.provider && NOT_READY[target.provider]
  if (notReady) throw new AiError('not_ready', notReady, 503)
  // A long reply can outlive the token it started with, so every call asks.
  if (target.account && target.owner) {
    const { owner } = target
    const access = await forCall(() => accountAccess(env, owner))
    if (!access) throw signedOut()
    target = { ...target, apiKey: access.token, extraHeaders: access.headers }
  } else if (target.kind === 'chatgpt' && target.owner && !target.apiKey) {
    const { owner } = target
    target = { ...target, apiKey: (await forCall(() => chatgptToken(env, owner))) ?? '' }
  } else if (target.keyRef) {
    const { keyRef } = target
    target = { ...target, apiKey: await forCall(() => readKey(env, '', keyRef)) }
  }
  const capabilities = await capabilitiesOf(env, target)
  // The default stop sends nothing and leaves the choice to the model.
  const wanted = input.effort && input.effort !== DEFAULT_EFFORT && isEffortLevel(input.effort) ? input.effort : undefined
  const level = wanted && takesLevel(capabilities?.thinking, wanted) && !(wanted === 'none' && keepsThinking(target)) ? wanted : undefined
  const { persistent } = input
  if (persistent && capabilities?.persistent) {
    try {
      return yield* persistentRound(target, { ...input, tools: capabilities.tools === false ? undefined : input.tools }, capabilities, persistent)
    } catch (error) {
      // Nothing was begun: this key may not have it, which should not keep the person from an answer.
      if (!(error instanceof AiError) || error.code !== 'refused' || persistent.run.responses.length) throw error
      yield { kind: 'notice', about: 'persistent', text: `Persistent mode was refused${reasonIn(error)}, so this is an ordinary reply.` }
    }
  }
  const fast = input.fast ? capabilities?.fast : undefined
  const name = capabilities?.name ?? target.model
  /** How else to ask when it is turned away: at the usual speed, then without the level. */
  const others = [...(fast ? [{ level, fast: undefined }] : []), ...(level ? [{ level: undefined, fast: undefined }] : [])]
  let asked: { level: EffortLevel | undefined; fast: FastMode | undefined } = { level, fast }
  let round = request(env, target, input, capabilities, level, fast)
  let step: IteratorResult<Piece, ToolCall[]>
  let noFast = ''
  for (;;) {
    try {
      step = await round.next()
      break
    } catch (error) {
      const next = others.shift()
      // Perhaps it is the level or the speed it does not want; an error without them says what is wrong.
      // Fast has a limit of its own, so the usual speed may be free when it is not.
      if (!next || !(error instanceof AiError) || !(error.code === 'refused' || (asked.fast && error.code === 'busy'))) throw error
      if (asked.fast) noFast = error.code === 'busy' ? 'Fast is at its limit right now' : `Fast was refused${reasonIn(error)}`
      asked = next
      round = request(env, target, input, capabilities, next.level, next.fast)
    }
  }
  const refused = Boolean(level && !asked.level)
  try {
    if (noFast) yield { kind: 'notice', about: 'fast', text: `${noFast}, so the rest of this reply is written at the usual speed and price.` }
    if (refused) yield { kind: 'notice', about: 'level', text: `${name} refused the thinking level ${effortLabel(level!)}, so this reply uses its default.` }
    // Real words or counted tokens only: some servers send an empty thought.
    let thought = false
    while (!step.done) {
      const piece = step.value
      thought ||= piece.kind === 'reasoning' ? Boolean(piece.text.trim()) : piece.kind === 'usage' && Boolean(piece.usage.reasoning)
      // An API that does not say took what it was asked for, and its price.
      yield piece.kind === 'usage' && asked.fast ? { ...piece, usage: { ...piece.usage, fast: piece.served === undefined || isFastTier(piece.served) } } : piece
      step = await round.next()
    }
    // What Claude writes between two tools comes as a thought, and is none.
    if (level === 'none' && !refused && thought && !keepsThinking(target) && capabilities?.thinking?.off !== 'between_tools') {
      rememberThinking(target)
      yield { kind: 'notice', about: 'level', text: `${name} kept thinking although Off was chosen. For replies without thinking, choose another model.` }
    }
    return step.value
  } finally {
    // The caller may stop early, and the request has to end with it.
    await round.return([])
  }
}

/** One request, to the endpoint that takes it. */
async function* request(
  env: Env,
  target: ModelTarget,
  input: { messages: ChatMessage[]; tools?: ToolDef[]; signal?: AbortSignal; session?: string } & Sending,
  capabilities: Capabilities | undefined,
  level: EffortLevel | undefined,
  fast: FastMode | undefined,
  endpoint = endpointOf(target, capabilities, level),
): AsyncGenerator<Piece, ToolCall[]> {
  // A model that cannot call tools still answers; sending them would refuse
  // the whole request.
  const tools = input.tools?.length && capabilities?.tools !== false ? input.tools : undefined
  // The ChatGPT account has tokens to rotate and errors of its own.
  if (target.kind === 'chatgpt') return yield* chatgptComplete(env, target, { ...input, tools }, level, capabilities?.thinking, fast)
  // Claude Code takes whole replies only (claudeAgent.ts).
  if (target.kind === 'agent') throw new AiError('refused', 'Claude Agent only writes replies in its own chats. Choose another model for this.', 400)
  if (target.kind === 'anthropic') return yield* claudeComplete(env, target, { ...input, tools, level, fast })
  const timeout = AbortSignal.timeout(DEADLINE)
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
  const signals = { signal, client: input.signal, timeout, asked: askedOf(target), session: input.session, once: input.once, onSent: input.onSent, onRefused: input.onRefused, name: capabilities?.name ?? target.name ?? target.model, wrote: input.speed?.wrote, arrived: input.speed?.arrived }
  const base = target.baseUrl.replace(/\/$/, '')

  if (endpoint !== 'chat') {
    const messages = endpoint === 'messages'
    const body = messages ? messagesBody(target.model, input.messages, tools, capabilities?.output) : { ...responsesBody(target.model, input.messages, tools, true), store: false }
    applyThinking(body, target, capabilities?.thinking, level, endpoint)
    if (!messages) Object.assign(body, fast?.body)
    const ask = () => send(target, messages ? `${capabilities!.messagesUrl}/messages` : `${base}/responses`, body, signals, messages ? MESSAGES_HEADERS : undefined)
    let response = await ask()
    // OpenAI shows its thinking to verified organizations only. The level is not what it refuses then.
    const { summary, ...reasoning } = (body.reasoning ?? {}) as { summary?: string }
    if (response?.status === 400 && summary && /summar/i.test(await response.clone().text())) {
      body.reasoning = reasoning
      response = await ask()
    }
    if (!response) return []
    // The usual endpoint may still serve the model when this one is not there.
    if (response.status === 404 && !level) return yield* request(env, target, input, capabilities, undefined, fast, 'chat')
    if (response.status === 404) throw new AiError('refused', 'This model is not available right now. Try another.', 503)
    if (!response.ok) throw await failure(response, target, capabilities)
    return yield* messages ? readMessages(response, { ...signals, longest: Number(body.max_tokens) }) : readResponses(response, signals)
  }

  const stream = capabilities ? capabilities.streaming : target.kind !== 'builtin'
  // No max_tokens: the reply is as long as the answer needs to be.
  const body: Record<string, unknown> = {
    model: target.model,
    messages: input.messages.map(({ wire: _, failed: __, ...message }) => message),
    stream,
  }
  if (tools) {
    body.tools = tools
    body.tool_choice = 'auto'
  }
  // Ask for the token counts in the last chunk of the stream.
  if (stream) body.stream_options = { include_usage: true }
  applyThinking(body, target, capabilities?.thinking, level)
  Object.assign(body, fast?.body)

  const response = await send(target, `${base}/chat/completions`, body, signals)
  if (!response) return []
  if (!response.ok) throw await failure(response, target, capabilities)

  if (!stream) {
    const payload = (await response.json()) as {
      choices?: {
        finish_reason?: string | null
        message?: {
          content?: Content
          reasoning?: string
          reasoning_content?: string
          tool_calls?: ApiToolCall[]
          tools?: ToolCall[]
        }
      }[]
      usage?: ApiUsage
      service_tier?: string | null
    }
    const message = payload.choices?.[0]?.message
    const said = readContent(message?.content)
    const text = said.text
    const reasoning = message?.reasoning || message?.reasoning_content || said.reasoning
    const whole: ToolCall[] = Array.isArray(message?.tools) ? [...message.tools] : []
    if (Array.isArray(message?.tool_calls)) whole.push(...message.tool_calls.map((call, index) => toToolCall(call, index)))
    const cut = payload.choices?.[0]?.finish_reason === 'length'
    const calls = cut ? notRun(whole) : whole
    if (!text && !reasoning && !calls.length && !cut) throw new AiError('malformed', 'The model returned an empty reply.', 502)
    if (reasoning) yield { kind: 'reasoning', text: reasoning }
    for (const tool of calls) yield { kind: 'tool', tool }
    if (text) yield { kind: 'text', text }
    const usage = toUsage(payload.usage)
    if (usage) yield { kind: 'usage', usage, ...(payload.service_tier ? { served: payload.service_tier } : {}) }
    if (cut && !calls.length) throw cutOff(signals.name, Boolean(text.trim()))
    return calls
  }

  const pending = new Map<number, { id?: string; name?: string; args: string }>()
  const end = yield* readSse(response, signals, pending)
  const whole = [...pending.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, call], index) => toToolCall({ id: call.id, function: { name: call.name, arguments: call.args } }, index))
  const calls = end.cut ? notRun(whole) : whole
  for (const tool of calls) yield { kind: 'tool', tool }
  if (end.cut && !calls.length) throw cutOff(signals.name, end.said)
  return calls
}

/** Mistral sends its thinking as parts of the content; everyone else sends text. */
type Content = string | null | { type?: string; text?: string; thinking?: { text?: string }[] }[]

function readContent(content: Content | undefined): { text: string; reasoning: string } {
  if (!Array.isArray(content)) return { text: typeof content === 'string' ? content : '', reasoning: '' }
  const said = { text: '', reasoning: '' }
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') said.text += part.text
    if (part?.type === 'thinking' && Array.isArray(part.thinking)) said.reasoning += part.thinking.map((unit) => (typeof unit?.text === 'string' ? unit.text : '')).join('')
  }
  return said
}

type ToolDelta = { index?: number; id?: string; function?: { name?: string; arguments?: string } }

const textOf = ({ function: call }: ToolDelta) => (call?.name ?? '') + (call?.arguments ?? '')

type Chunk = {
  choices?: {
    finish_reason?: string | null
    delta?: {
      content?: Content
      reasoning_content?: string
      /** OpenRouter's name for the same. */
      reasoning?: string
      /** Newer OpenAI-style shape: several calls, fragmented across chunks. */
      tool_calls?: ToolDelta[]
      /** Older single-call shape, sent as a snapshot. */
      tool_call?: ToolDelta
    }
  }[]
  usage?: ApiUsage
  /** What the request was served at. */
  service_tier?: string | null
  error?: { message?: string }
}

/** Reads an OpenAI-style SSE body, yielding each piece of the reply. Returns whether it was cut at its longest length, and whether it has text. */
async function* readSse(response: Response, signals: Signals, pending: Map<number, { id?: string; name?: string; args: string }>): AsyncGenerator<Piece, { cut: boolean; said: boolean }> {
  // Some servers repeat a running count in every chunk; the last one is the total.
  let usage: TokenUsage | null = null
  let partial = false
  let served: string | undefined
  const end = { cut: false, said: false }
  for await (const chunk of jsonEvents<Chunk>(response, signals)) {
    if (isTooLong(undefined, chunk.error?.message)) throw contextFull()
    if (chunk.error) throw new AiError('unavailable', 'The model stopped unexpectedly.', 502)
    const counted = toUsage(chunk.usage)
    served = chunk.service_tier ?? served
    usage = counted ?? usage
    if (counted) partial = false
    end.cut ||= chunk.choices?.[0]?.finish_reason === 'length'
    const delta = chunk.choices?.[0]?.delta
    if (!delta) continue
    const said = readContent(delta.content)
    const reasoning = delta.reasoning_content || delta.reasoning || said.reasoning
    if (!counted && (said.text || reasoning || delta.tool_calls?.length || delta.tool_call)) partial = true
    if (typeof reasoning === 'string' && reasoning) {
      signals.wrote?.(reasoning, true)
      yield { kind: 'reasoning', text: reasoning }
    }
    if (delta.tool_calls) {
      for (const call of delta.tool_calls) {
        signals.wrote?.(textOf(call))
        const index = call.index ?? 0
        const entry = pending.get(index) ?? { args: '' }
        if (call.id) entry.id = call.id
        if (call.function?.name) entry.name = (entry.name ?? '') + call.function.name
        if (call.function?.arguments) entry.args += call.function.arguments
        pending.set(index, entry)
      }
    } else if (delta.tool_call) {
      const previous = pending.get(0)
      signals.wrote?.(textOf(delta.tool_call).slice(previous ? textOf({ function: { name: previous.name, arguments: previous.args } }).length : 0))
      pending.set(0, {
        id: delta.tool_call.id ?? previous?.id,
        name: delta.tool_call.function?.name ?? previous?.name,
        args: delta.tool_call.function?.arguments ?? previous?.args ?? '',
      })
    }
    if (said.text) {
      end.said ||= Boolean(said.text.trim())
      signals.wrote?.(said.text)
      yield { kind: 'text', text: said.text }
    }
  }
  if (usage) yield { kind: 'usage', usage, ...(partial ? { partial } : {}), ...(served ? { served } : {}) }
  return end
}
