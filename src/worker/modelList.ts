// The models a person can choose from, wherever they come from, and how the
// lists stay new. The picker, the agent's list_models and the settings all read
// them here.

import { CLAUDE_CLOUD, MODELS, NOT_READY, claudeAgentModelId, isEffortLevel, normalizeProviderId, providerModelId } from '../shared/config'
import type { ChatGptList, ClaudeList, ModelInfo } from '../shared/types'
import { CLOUD_NAME, claudeProblem, claudeStatus, type ClaudeStatus } from './claudeAgent'
import { aiConfigured, askChatgptModels, askModelsAgain, availableModels, builtinTarget, capabilitiesOf, chatgptAtOnce, chatgptTarget, forgetThinking, multiplierAt, ownKind, type Described } from './ai'
import { claudeDetails, claudeModels } from './claudeModels'
import { cloudflareModels, isCloudflare } from './cloudflareAi'
import { now } from './db'
import type { Env } from './env'
import { claudeAgentFast, fastOffer, isPersistent } from './modes'
import { levelsOf, readModelList, type Capabilities, type CatalogEntry } from './modelCatalog'
import { readKey } from './keyStore'
import { OPENCODE_ACCOUNT, connectModels } from './opencodeAccount'

/** Providers with a marketplace list several hundred. */
const MAX_MODELS = 1_000
const NEW_FOR = 14 * 24 * 60 * 60_000
const LIST_AGE = 24 * 60 * 60_000
/** A provider that did not answer is asked again after this. */
const RETRY = 60 * 60_000

/** A clean list of model ids out of what a request or the database holds. */
export function modelIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids = value.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim())
  return [...new Set(ids.filter((entry) => entry && entry.length <= 200))].slice(0, MAX_MODELS)
}

export function storedModels(value: string): string[] {
  try {
    return modelIds(JSON.parse(value || '[]'))
  } catch {
    return []
  }
}

/** A provider's own list, read with its key. For chats only the models that hold a conversation. */
export async function fetchModels(baseUrl: string, apiKey: string, kind: string): Promise<string[]> {
  const response = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
    headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(response.status === 401 ? 'The API key was refused.' : `The API answered HTTP ${response.status}.`)
  const body = (await response.json().catch(() => null)) as { data?: unknown } | unknown[] | null
  // Together answers with the bare list.
  const data = Array.isArray(body) ? body : body?.data
  const ids = modelIds(kind === 'chat' ? [...readModelList({ data }).keys()] : Array.isArray(data) ? data.map((model) => model?.id) : [])
  if (!ids.length) throw new Error(kind === 'chat' ? 'That API listed no chat models.' : 'That API listed no models.')
  return ids.sort((a, b) => a.localeCompare(b))
}

/** What a connection's key gives: the ids of its models and, where the list says it only to the key, what they can do. */
export async function askProvider(provider: string, baseUrl: string, apiKey: string, kind: string): Promise<{ models: string[]; details: string }> {
  // OCR.space has no models to list.
  if (provider === 'ocrspace') return { models: [], details: '' }
  if (isCloudflare(provider)) return { models: modelIds(await cloudflareModels(apiKey, baseUrl)), details: '' }
  if (provider !== 'anthropic') return { models: await fetchModels(baseUrl, apiKey, kind), details: '' }
  const models = await claudeModels(apiKey, baseUrl)
  return { models: modelIds(models.map((model) => model.id)), details: claudeDetails(models) }
}

function describe(id: string, fallback: string, known: Capabilities | undefined): ModelInfo {
  const thinking = known?.thinking
  const released = known?.released ? Date.parse(known.released) : NaN
  return {
    id,
    name: known?.name ?? fallback,
    description: '',
    available: true,
    images: known?.images ?? true,
    multiplier: known ? multiplierAt(known.multipliers) : 1,
    efforts: levelsOf(thinking),
    ...(thinking?.default ? { defaultEffort: thinking.default } : {}),
    ...(thinking && !thinking.off && thinking.efforts.length ? { alwaysThinks: true } : {}),
    ...(known?.priced && !known.cost.input && !known.cost.output ? { free: true } : {}),
    ...(now() - released < NEW_FOR ? { isNew: true } : {}),
    ...(known?.context ? { context: known.context } : {}),
    ...(known?.priced && (known.cost.input || known.cost.output) ? { price: { input: known.cost.input, output: known.cost.output, ...(known.cost.long ? { dearerAbove: known.cost.long.above } : {}) } } : {}),
    ...(known?.fast ? { fast: fastOffer(known.fast, known.cost) } : {}),
    ...(known?.persistent ? { persistent: true as const } : {}),
  }
}

type Row = { id: string; name: string; models: string; base_url: string; provider: string; account: string; details: string }

/** Every model, and whether the ChatGPT account's own are known: none are made up while they are not. */
export async function listedModels(env: Env, db: D1Database, owner: string, behind: (work: Promise<unknown>) => void): Promise<{ items: ModelInfo[]; chatgpt: ChatGptList; claude: ClaudeList }> {
  // Without a built-in key its catalog is only a list: claiming these models
  // are available sends people into a reply that cannot start.
  const offered = aiConfigured(env) ? await availableModels(env) : null
  const builtin = async (id: string, name: string) => describe(id, name, offered ? await capabilitiesOf(env, builtinTarget(env, id)) : undefined)
  const own = await Promise.all(
    MODELS.filter((model) => !offered || offered.has(model.id)).map(async (model) => ({
      ...(await builtin(model.id, model.name)),
      description: model.description,
      available: Boolean(offered),
    })),
  )
  const others = await Promise.all([...(offered?.keys() ?? [])].filter((id) => !own.some((model) => model.id === id)).map((id) => builtin(id, id)))

  const rows = await db
    .prepare(`SELECT id, name, models, base_url, provider, account, details FROM ai_connections WHERE owner_sub = ? AND kind = 'chat' ORDER BY created_at ASC`)
    .bind(owner)
    .all<Row>()
  type Connected = { id: string; provider: string; description: string; target: Described }
  const connected: Connected[][] = rows.results.map((row) =>
    storedModels(row.models).map((model) => ({
      id: providerModelId(row.id, model),
      provider: row.name,
      description: row.name,
      target: { ...ownKind(row, model), account: row.account, baseUrl: row.base_url.replace(/\/$/, ''), model },
    })),
  )
  const { account, list } = await chatgptAtOnce(env, owner, behind)
  if (account?.models && list === 'read') {
    const description = `ChatGPT${account.email ? ` · ${account.email}` : ''}`
    connected.push(account.models.map((model) => chatgptTarget(model, owner)).map((target) => ({ id: target.id, provider: 'ChatGPT', description, target })))
  }
  const mine = await Promise.all(
    connected.flat().map(async ({ id, provider, description, target }) => {
      const known = await capabilitiesOf(env, target)
      // Its name said nothing, but the catalog knows it makes pictures or sound.
      if (target.kind !== 'chatgpt' && known && 'chat' in known && !(known as CatalogEntry).chat) return []
      const notReady = target.provider && NOT_READY[target.provider]
      return [{ ...describe(id, target.model, known), provider, description, ...(target.kind === 'chatgpt' && isPersistent(target.model) ? { persistentByKey: true as const } : {}), ...(notReady ? { available: false, notReady } : {}) }]
    }),
  )
  // Starting Claude Code to ask it takes seconds, which the other models need not wait for.
  const asking = claudeStatus(env)
  const agent: ClaudeStatus & { slow?: true } = (await Promise.race([asking, new Promise<null>((resolve) => setTimeout(() => resolve(null), 700))])) ?? { enabled: false, slow: true }
  if (agent.slow) behind(asking)
  const problem = claudeProblem(agent)
  const claude = (agent.models ?? []).map(({ id, name, description, efforts, fast: behindName }): ModelInfo => ({
    id: claudeAgentModelId(id), name, description, provider: 'Claude Agent', images: true, multiplier: 1, efforts: efforts.filter(isEffortLevel), available: !problem, ...(problem ? { notReady: problem } : {}),
    ...(behindName ? { fast: fastOffer(claudeAgentFast(behindName)!, { input: 0, cached: 0, output: 0 }) } : {}),
  }))
  // It needs a Claude account; a key of the API has no cloud.
  if (!problem && agent.state === 'ready' && !agent.apiKey) claude.push({ id: claudeAgentModelId(CLAUDE_CLOUD), name: CLOUD_NAME, description: 'Starts a session at Claude, on a GitHub branch. You read its answers there', provider: 'Claude Agent', images: false, multiplier: 1, efforts: [], available: true })
  const items = [...own, ...others, ...mine.flat(), ...claude]
  await addSpeeds(db, owner, items)
  return { items, chatgpt: list, claude: { reading: agent.slow === true, commands: agent.commands ?? [], ...(problem && !agent.slow ? { problem } : {}) } }
}

/** How fast this person's own replies came from the models that have Fast, without it and with it. */
async function addSpeeds(db: D1Database, owner: string, items: ModelInfo[]): Promise<void> {
  const quick = new Map(items.flatMap((item) => (item.fast ? [[item.id, item.fast] as const] : [])))
  if (!quick.size) return
  // A reply that changed its speed on the way says nothing about either.
  const rows = await db
    .prepare(
      `SELECT model, served > 0 AS fast, AVG(average) AS speed FROM (
         SELECT model, json_extract(speed, '$.average') AS average, COALESCE(json_extract(speed, '$.fast.served'), 0) AS served, json_extract(speed, '$.requests') AS requests
         FROM message_usage WHERE owner_sub = ? AND speed != '' AND model IN (SELECT value FROM json_each(?)))
       WHERE average IS NOT NULL AND (served = 0 OR served = requests) GROUP BY model, served > 0`,
    )
    .bind(owner, JSON.stringify([...quick.keys()]))
    .all<{ model: string; fast: number; speed: number }>()
  for (const { model, fast, speed } of rows.results) {
    const offer = quick.get(model)!
    offer.measured = { ...offer.measured, [fast ? 'fast' : 'usual']: Math.round(speed) }
  }
}

/**
 * Asks the providers for their lists again: those older than a day, or all of
 * them at once. A provider that is away, or answers with nothing, keeps its
 * list; models picked by hand stay as picked. Says whether anything changed, and
 * why the models of the ChatGPT account could not be read.
 */
export async function refreshModels(env: Env, db: D1Database, owner: string, force: boolean): Promise<{ changed: boolean; problem?: string }> {
  const at = now()
  const due = force ? at + 1 : at - LIST_AGE
  const later = at - LIST_AGE + RETRY
  const rows = await db
    .prepare(`SELECT id, models, base_url, api_key, key_ref, account, provider, details FROM ai_connections WHERE owner_sub = ? AND kind = 'chat' AND picked = 0 AND models_at < ?`)
    .bind(owner, due)
    .all<{ id: string; models: string; base_url: string; api_key: string; key_ref: string; account: string; provider: string; details: string }>()
  const chatgpt = await db.prepare(`SELECT 1 FROM chatgpt_accounts WHERE owner_sub = ? AND models_at < ?`).bind(owner, due).first()
  // Marked before asking, so two open windows ask once and a failure waits its hour. A ChatGPT list
  // that was never read has a shorter wait of its own, counted from now.
  await db.batch([
    db.prepare(`UPDATE ai_connections SET models_at = ? WHERE owner_sub = ? AND kind = 'chat' AND picked = 0 AND models_at < ?`).bind(later, owner, due),
    db.prepare(`UPDATE chatgpt_accounts SET models_at = CASE models WHEN '[]' THEN ? ELSE ? END WHERE owner_sub = ? AND models_at < ?`).bind(at, later, owner, due),
  ])

  const byKey = rows.results
    .filter((row) => !row.account)
    .map(async (row) => {
      const asked = await askProvider(normalizeProviderId(row.provider), row.base_url, await readKey(env, row.api_key, row.key_ref), 'chat')
      const models = JSON.stringify(asked.models)
      forgetThinking(row.base_url)
      await db.prepare(`UPDATE ai_connections SET models = ?, details = ?, models_at = ? WHERE owner_sub = ? AND id = ?`).bind(models, asked.details, at, owner, row.id).run()
      return models !== row.models || asked.details !== row.details
    })
  const signedIn = rows.results.filter((row) => row.account)
  const account = async () => {
    const lists = () => db.prepare(`SELECT id, models FROM ai_connections WHERE owner_sub = ? AND account = ? ORDER BY id`).bind(owner, OPENCODE_ACCOUNT).all()
    const before = JSON.stringify((await lists()).results)
    await connectModels(env, db, owner)
    return JSON.stringify((await lists()).results) !== before
  }
  let problem: string | undefined
  const plan = async () => {
    const asked = await askChatgptModels(env, owner)
    problem = asked.problem
    return asked.changed
  }
  const builtin = async () => {
    if (!force || !aiConfigured(env)) return false
    const ids = async () => [...((await availableModels(env)) ?? new Map()).keys()].join('\n')
    const before = await ids()
    askModelsAgain(env)
    return (await ids()) !== before
  }
  const done = await Promise.allSettled([...byKey, ...(signedIn.length ? [account()] : []), ...(chatgpt ? [plan()] : []), builtin()])
  return { changed: done.some((result) => result.status === 'fulfilled' && result.value), ...(problem ? { problem } : {}) }
}

/** The same facts for an agent, a line each. With many models it names how many and asks for a word. */
export function describeModels(models: ModelInfo[], query: string): string {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = models.filter((model) => {
    const text = `${model.id} ${model.name} ${model.provider ?? 'built in'}${model.free ? ' free' : ''}${model.isNew ? ' new' : ''}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
  if (!found.length) return `No model matches “${query}”. The app has ${models.length}; try a shorter word, such as a maker's name.`
  const shown = found.slice(0, SHOWN)
  const lines = shown.map((model) => {
    const facts = [
      model.name,
      model.provider ?? 'built in',
      ...(model.available ? [] : [model.notReady ?? 'unavailable right now']),
      `efforts: ${model.efforts.length ? model.efforts.join(', ') : 'none to choose'}${model.defaultEffort ? ` (default ${model.defaultEffort})` : ''}${model.alwaysThinks ? ', always thinks' : ''}`,
      `images: ${model.images ? 'yes' : 'no'}`,
      ...(model.context ? [`context ${Math.round(model.context / 1000)}k`] : []),
      ...(model.price ? [`$${model.price.input}/$${model.price.output} per M${model.price.dearerAbove ? `, more for prompts above ${Math.round(model.price.dearerAbove / 1000)}k` : ''}`] : []),
      ...(model.free ? ['free'] : []),
      ...(model.isNew ? ['new'] : []),
      ...(model.fast ? ['has Fast, which only the person turns on'] : []),
      ...(model.multiplier !== 1 ? [`price ×${model.multiplier}`] : []),
    ]
    return `- ${model.id} — ${facts.join(' · ')}`
  })
  return [
    query ? `${found.length} of ${models.length} models match “${query}”:` : `Models this app may use (${models.length}):`,
    ...lines,
    ...(found.length > shown.length ? [`${found.length - shown.length} more are not shown. Give a query, such as a name or a provider, to find them.`] : []),
    'Use these exact ids. The effort none is Off: it answers without thinking first.',
  ].join('\n')
}
const SHOWN = 60
