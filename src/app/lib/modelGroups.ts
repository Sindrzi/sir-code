import type { ChatGptList, ClaudeList, ModelInfo } from '../../shared/types'
import { DEFAULT_EFFORT, DEFAULT_MODEL, parseChatgptModelId, parseClaudeAgentModelId } from '../../shared/config'

/** The model a new chat starts with, shared by the composer and the Models page. */
export const MODEL_STORAGE_KEY = 'model'

export type ModelProviderKind = 'builtin' | 'chatgpt' | 'claude' | 'connection'

export type ModelProvider = {
  id: string
  name: string
  description: string
  kind: ModelProviderKind
  models: ModelInfo[]
}

const DEFAULT_NAMES: Record<ModelProviderKind, string> = {
  builtin: 'Built-in',
  chatgpt: 'ChatGPT',
  claude: 'Claude Agent',
  connection: 'Connected API',
}

const DESCRIPTIONS: Record<ModelProviderKind, string> = {
  builtin: 'The API that ships with Sir Code',
  chatgpt: 'Your ChatGPT plan, signed in from this app',
  claude: 'Claude Code on this computer, with your Claude account',
  connection: 'An API you connected',
}

/**
 * A stable provider key for one model. Connected APIs use their connection id,
 * so two connections with the same display name stay separate.
 */
export function providerKindOf(model: ModelInfo): { id: string; kind: ModelProviderKind } {
  if (model.id.startsWith('cg:')) return { id: 'chatgpt', kind: 'chatgpt' }
  if (model.id.startsWith('ca:')) return { id: 'claude', kind: 'claude' }
  if (model.id.startsWith('p:')) {
    const rest = model.id.slice(2)
    const slash = rest.indexOf('/')
    return { id: `p:${slash > 0 ? rest.slice(0, slash) : rest}`, kind: 'connection' }
  }
  return { id: 'builtin', kind: 'builtin' }
}

/** Groups models by the provider that serves them, in catalogue order. */
export function modelProviders(models: ModelInfo[]): ModelProvider[] {
  const groups = new Map<string, ModelProvider>()
  for (const model of models) {
    const { id, kind } = providerKindOf(model)
    let group = groups.get(id)
    if (!group) {
      group = { id, name: DEFAULT_NAMES[kind], description: DESCRIPTIONS[kind], kind, models: [] }
      groups.set(id, group)
    }
    const name = model.provider?.trim()
    if (name) group.name = name
    group.models.push(model)
  }
  return [...groups.values()]
}

/** Why a model cannot be chosen, as a sign and as a sentence. */
export const whyNot = (model: Pick<ModelInfo, 'notReady'>) =>
  model.notReady ? { sign: 'Not ready yet', text: model.notReady } : { sign: 'No API key', text: 'Not available — add an API key in Settings → AI providers.' }

/** A model in a plain list, with the reason when it cannot be chosen there. */
export const listedName = (model: Pick<ModelInfo, 'name' | 'available' | 'notReady'>) => (model.available ? model.name : `${model.name} (${whyNot(model).sign})`)

/** What the person is told about the model that a command of theirs names. */
export function commandModelNote(wanted: string, found: Pick<ModelInfo, 'id' | 'name' | 'available' | 'notReady'> | undefined, current: string): string {
  if (!found) return `Its model, ${wanted}, is not here, so the model stays.`
  if (found.available === false) return `Its model, ${found.name}, cannot be used, so the model stays. ${whyNot(found).text}`
  return found.id === current ? '' : `It chose the model ${found.name}.`
}

export function modelCountLabel(count: number) {
  return `${count} ${count === 1 ? 'model' : 'models'}`
}

const staysChosen = (id: string) => Boolean(parseChatgptModelId(id) ?? parseClaudeAgentModelId(id))
/** What a model without an entry in the list is called. */
export const bareModelName = (id: string) => parseChatgptModelId(id) ?? (parseClaudeAgentModelId(id) ? `Claude Agent (${parseClaudeAgentModelId(id)})` : null)

/**
 * The model a new chat should use: the saved one while the API offers it, else
 * the default, else the first available model. Before the list arrives (empty)
 * nothing changes, so a slow /models never resets the choice. A ChatGPT or Claude
 * Agent model stays chosen when it is gone (see missingModel).
 */
export function pickModel(saved: string | null, models: Pick<ModelInfo, 'id' | 'available'>[]): string {
  const fallback = saved && saved.trim() ? saved : DEFAULT_MODEL
  if (!models.length) return fallback
  const ready = (id: string) => models.some((m) => m.id === id && m.available)
  if (saved && (ready(saved) || staysChosen(saved))) return saved
  if (ready(DEFAULT_MODEL)) return DEFAULT_MODEL
  return models.find((m) => m.available)?.id ?? fallback
}

/**
 * The model to use for a new chat, and whether to save it over the person's
 * choice. A model the API no longer lists is replaced for good; one that is
 * listed but unavailable right now (an outage, a missing key) is worked around
 * without forgetting it.
 */
export function resolveSavedModel(saved: string | null, models: Pick<ModelInfo, 'id' | 'available'>[]): { use: string; persist: boolean } {
  const use = pickModel(saved, models)
  const listed = Boolean(saved) && models.some((m) => m.id === saved)
  return { use, persist: use !== saved && models.length > 0 && !listed }
}

/** The model an existing chat runs on: its own while the API still lists it, else the composer's. A ChatGPT or Claude Agent model stays, see missingModel. */
export function chatModel(conversationModel: string | null | undefined, fallback: string, models: Pick<ModelInfo, 'id'>[]): string {
  if (!conversationModel) return fallback
  if (!models.length || models.some((m) => m.id === conversationModel) || staysChosen(conversationModel)) return conversationModel
  return fallback
}

/** What GET /models answers. */
export type ModelsPage = { items: ModelInfo[]; chatgpt?: ChatGptList; claude?: ClaudeList }

/**
 * What to say when a chosen model of a signed-in account is not there, or null. It is never
 * swapped by itself: another model may be paid for in another way.
 */
export function missingModel(id: string, page: ModelsPage | undefined): string | null {
  if (parseClaudeAgentModelId(id) && page && !page.claude?.reading) {
    const entry = page.items.find((model) => model.id === id)
    if (entry?.available) return null
    return page.claude?.problem ?? 'Claude Agent does not offer this model now. Look under Settings → AI providers, or choose another model.'
  }
  const model = parseChatgptModelId(id)
  if (!model || !page || page.items.some((entry) => entry.id === id)) return null
  if (page.chatgpt === 'off') return `${model} needs your ChatGPT account, and you are not signed in to it.`
  if (page.chatgpt === 'reading') return null
  if (page.chatgpt === 'unread') return `The models of your ChatGPT account could not be read, so ${model} cannot be used now.`
  return `Your ChatGPT account does not have ${model}.`
}

const RECENT_SHOWN = 4
/** The last models chosen, newest first. */
export const remembered = (recent: string[], id: string): string[] => [id, ...recent.filter((entry) => entry !== id)].slice(0, RECENT_SHOWN)

export type PickerSection = Pick<ModelProvider, 'id' | 'name' | 'models'> & { kind?: ModelProviderKind }

/** What the picker lists: favourites and last used, then every provider; with a search only what matches, once. */
export function pickerSections(models: ModelInfo[], { query, favourites, recent }: { query: string; favourites: string[]; recent: string[] }): PickerSection[] {
  const groups = modelProviders(models)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length) {
    return groups
      .map((group) => ({
        ...group,
        models: group.models.filter((model) => {
          const text = `${model.name} ${model.id} ${group.name}${model.free ? ' free' : ''}${model.isNew ? ' new' : ''}`.toLowerCase()
          return words.every((word) => text.includes(word))
        }),
      }))
      .filter((group) => group.models.length)
  }
  const listed = (ids: string[]) => ids.flatMap((id) => models.find((model) => model.id === id) ?? [])
  return [
    { id: 'favourites', name: 'Favourites', models: listed(favourites) },
    { id: 'recent', name: 'Last used', models: listed(recent.filter((id) => !favourites.includes(id))) },
    ...groups,
  ].filter((section) => section.models.length)
}

/** The slider's stops: Off where there is one, the levels, and Default at the end. None without anything to choose. */
export const effortStops = (model: Pick<ModelInfo, 'efforts'> | undefined): string[] => (model?.efforts.length ? [...model.efforts, DEFAULT_EFFORT] : [])

/** The level that goes along to a model: the same when it takes it, else Default. */
export const carryEffort = (effort: string, model: Pick<ModelInfo, 'efforts'> | undefined): string => (!model || model.efforts.includes(effort) ? effort : DEFAULT_EFFORT)
