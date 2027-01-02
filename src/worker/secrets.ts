// The person's keys and passwords, from the Worker's side. The values live in
// the desktop service (electron/secrets.mjs) and pass through here twice: from
// the form to the service, and back when the person looks at one with their
// PIN. Nothing here keeps, logs or shows the model a value.

import { commandProblem, commandsOf } from '../shared/commandList'
import { belowKeys, judgeKeys } from '../shared/keysFolder'
import { inputRecord } from '../shared/plan'
import { cleanHost, headerProblem, nameProblem, SECRET_KINDS, secretAdded, secretDeclined, secretMark, secretVariables, type Secret, type SecretKind, type SecretRequest, type SecretScope } from '../shared/secrets'
import type { ApprovalMode } from '../shared/config'
import { callService, type ServiceEnv } from './service'
import { waitedCall } from './waitCall'

/** The chat a secret is used for; its own secrets come before its project's. */
export type SecretPlace = { chat: string; project: string | null }
/** What goes with a call to the service: whose secrets it sees, which the person said yes to, and whether every use needs that yes. `keys` is a yes to a line that could reach the app's own keys. */
export type SecretUse = { place: SecretPlace; approved: string[]; asks: boolean; keys?: boolean }

export type SecretAnswer<T> = (T & { error?: undefined }) | { error: string; code: string; waitMs?: number }

const OFFLINE = { error: 'Secrets need the Sir Code desktop app. Open it and try again.', code: 'offline' }

/** One request to the service's secrets. */
export async function askSecrets<T>(env: ServiceEnv, action: string, body: object): Promise<SecretAnswer<T>> {
  try {
    const response = await callService(env, `/secrets/${action}`, {
      json: body,
      signal: AbortSignal.timeout(20_000),
    })
    return response.ok ? ((await response.json()) as SecretAnswer<T>) : OFFLINE
  } catch {
    // The error could quote the request, so it goes nowhere.
    return OFFLINE
  }
}

/** Deletes what belonged to a deleted chat or project, or with no id to all chats. An error when they are still there. */
export const dropSecrets = (env: ServiceEnv, scope: 'chat' | 'project', scopeId?: string): Promise<SecretAnswer<{ removed: number }>> =>
  askSecrets<{ removed: number }>(env, 'remove-place', { scope, ...(scopeId ? { scopeId } : {}) })

// --- Using them -----------------------------------------------------------

/** Tools that name the secrets they need. */
const NAMING = new Set(['run_command', 'terminal_start', 'write_env_file'])
/** Tools the service has to know the chat for. */
export const USES_SECRETS = new Set([...NAMING, 'http_request', 'list_secrets', 'terminal_write', 'terminal_read', 'terminal_shell', 'terminal_list', 'terminal_close'])

/** Whether a call names secrets. Plan mode refuses those without looking further. */
export function namesSecrets(name: string, input: unknown): boolean {
  const { secrets } = inputRecord(input) ?? {}
  return NAMING.has(name) && !(secrets === undefined || secrets === null || (Array.isArray(secrets) && !secrets.length))
}

export type SecretCheck = {
  /** Asked also in Auto, and also when a rule allows the command. */
  ask: boolean
  /** What the card shows. */
  names: string[]
  /** What a yes covers. */
  ids: string[]
  /** The command could reach a place where the app keeps its own keys or data. */
  keys?: true
}

/**
 * Whether a call could reach the folder with the app's keys and the sealed
 * secrets, see keysFolder.ts. `folder` is the chat's. What a terminal did
 * before, and where the app keeps its other data, only the desktop service
 * knows, so checkSecrets asks it too.
 */
export function namesKeys(name: string, input: unknown, folder: string | null = null): boolean {
  const record = inputRecord(input) ?? {}
  if (name === 'terminal_write') return typeof record.input === 'string' && judgeKeys(record.input).asks
  if (name !== 'run_command' && name !== 'terminal_start') return false
  const below = belowKeys(folder, record.cwd)
  return below === 0 || (name === 'run_command' && commandsOf(record).some((command) => judgeKeys(command, below).asks))
}

/** The address as the service reads it, when a key could go there. */
function secureAddress(raw: unknown): string | null {
  try {
    const url = new URL(String(raw))
    return url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

/**
 * Which secrets a call would use, or null for none. A name that is not there
 * is refused before the person is asked. Only Auto uses one without a question,
 * where the person allowed that. `own` are those an own tool names; `folder` is
 * the chat's.
 */
export async function checkSecrets(env: ServiceEnv, name: string, input: unknown, place: SecretPlace, mode: ApprovalMode, own?: string[], folder: string | null = null): Promise<SecretCheck | { refusal: string } | null> {
  const waited = waitedCall(name, input)
  if (waited) return checkSecrets(env, waited.name, waited.input, place, mode, own, folder)
  const problem = name === 'run_command' ? commandProblem(inputRecord(input)) : null
  if (problem) return { refusal: problem }
  const keys: SecretCheck = { ask: true, names: [], ids: [], keys: true }
  let none = namesKeys(name, input, folder) ? keys : null
  const named = own ? own.length > 0 : namesSecrets(name, input)
  const record = inputRecord(input) ?? {}
  const url = name === 'http_request' ? secureAddress(record.url) : null
  // Where the app keeps its data only the service knows.
  const lines = name === 'run_command' ? { commands: commandsOf(record), folder, cwd: record.cwd } : null
  const what = named || lines ? { ...(named ? { names: own ?? record.secrets } : {}), ...lines } : url ? { url } : name === 'terminal_write' ? { session: String(record.session ?? ''), input: record.input } : null
  if (!what) return none
  const answer = await askSecrets<{ items: { id: string; name: string; withoutAsking: boolean }[]; keys?: boolean }>(env, 'wanted', { place, ...what })
  if (answer.error !== undefined) {
    // Without the service the request does not run either, and it says why itself.
    return !named && answer.code === 'offline' ? none : { refusal: answer.error }
  }
  const { items } = answer
  if (answer.keys) none = keys
  if (!items.length) return none
  return { ...none, ask: Boolean(none) || mode !== 'auto' || name === 'write_env_file' || items.some((item) => !item.withoutAsking), names: items.map((item) => item.name), ids: items.map((item) => item.id) }
}

export const planSecrets = ({ names }: SecretCheck) => (names.length ? PLAN_SECRETS : "Plan mode is on, and this command could reach the folder with Sir Code's own keys. Leave that folder out.")
export const PLAN_SECRETS = 'Plan mode is on, so no secret is used. Put in the plan which secret each step needs, and use it once the plan is approved.'

// --- Asking for one -------------------------------------------------------

const line = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trim() : '')

/** Turns a request_secret call into what the form shows, or says what is wrong with it. */
export function secretRequest(input: unknown, id: string, place: SecretPlace): SecretRequest | { error: string } {
  const record = inputRecord(input) ?? {}
  if ('value' in record) return { error: 'request_secret takes no value. The person types it into the form, and you never see it.' }
  const kind: SecretKind = SECRET_KINDS.some((entry) => entry.id === record.kind) ? (record.kind as SecretKind) : 'bearer'
  const name = line(record.name, 80)
  const wrong = nameProblem(name, kind)
  if (wrong) return { error: `The name does not work: ${wrong} For example OPENAI_API_KEY.` }
  const host = kind === 'value' ? { host: '' } : cleanHost(typeof record.host === 'string' ? record.host : '')
  if ('problem' in host) return { error: `The host does not work: ${host.problem}` }
  const { place: suggested } = record
  if (suggested !== undefined && suggested !== 'all' && suggested !== 'project' && suggested !== 'chat') return { error: 'place is "all", "project" or "chat".' }
  const header = kind === 'bearer' ? line(record.header, 64) || 'Authorization' : ''
  const wrongHeader = header && headerProblem(header)
  if (wrongHeader) return { error: wrongHeader }
  return {
    id,
    conversationId: place.chat,
    projectId: place.project,
    // A chat without a project has only itself to offer.
    scope: suggested === 'all' || suggested === 'chat' ? suggested : place.project ? 'project' : 'chat',
    name,
    label: line(record.label, 80),
    kind,
    host: host.host,
    header,
    prefix: kind !== 'bearer' ? '' : typeof record.prefix === 'string' ? line(record.prefix, 40) : header.toLowerCase() === 'authorization' ? 'Bearer' : '',
    username: kind === 'basic' ? line(record.username, 200) : '',
    note: line(record.note, 300),
  }
}

const WIDER: SecretScope[] = ['chat', 'project', 'all']
const WHERE = { chat: 'this chat', project: 'this project', all: 'every project' }

/** How the model can use a secret. */
function usage(secret: Pick<Secret, 'name' | 'kind' | 'host' | 'env'>): string {
  const variables = secretVariables(secret).join(' and ')
  return [
    secret.env && `Programs get it as ${variables} when you pass secrets: ["${secret.name}"] to run_command or terminal_start.`,
    secret.host && `http_request adds it by itself to https://${secret.host}.`,
  ].filter(Boolean).join(' ')
}

/** The name is taken already, so no form opens. */
export const alreadyThere = (secret: Secret, wanted: SecretScope = secret.scope): string =>
  secret.locked
    ? `${secret.name} is saved for ${WHERE[secret.scope]}, but it cannot be used on this computer: ${secret.locked} No form was opened. Tell the person that; secrets are under Settings, Secrets.`
    : `${secret.name} is saved already for ${WHERE[secret.scope]}. ${usage(secret)}${WIDER.indexOf(wanted) > WIDER.indexOf(secret.scope) ? ` It is not there outside ${WHERE[secret.scope]}; the person can change that with "Belongs to" under Settings, Secrets.` : ''} If it does not work, ask the person to replace its value there.`

/** The row POST /api/secrets leaves for the waiting reply. It holds no value. */
export const savedAnswer = ({ name, kind, host, scope, env }: Secret): string => JSON.stringify({ saved: { name, kind, host, scope, env } })
export const DECLINED = JSON.stringify({ declined: true })

/** What the model reads after the form closed. */
export function answerForModel(row: string, asked: string): string {
  let saved: Pick<Secret, 'name' | 'kind' | 'host' | 'scope' | 'env'> | undefined
  try {
    saved = (JSON.parse(row) as { saved?: typeof saved }).saved
  } catch {
    /* the same as a no */
  }
  if (!saved || typeof saved.name !== 'string' || !(saved.scope in WHERE)) {
    return `${secretDeclined(asked)} The person said no. Do not ask for this secret again in this reply. Go on without it where you can, and say what is left until they add it.`
  }
  return [
    `${secretAdded(saved.name)} The person saved it (${saved.kind}) for ${WHERE[saved.scope]}.`,
    saved.name !== asked && `They changed the name from ${asked}: use ${saved.name} from now on.`,
    usage(saved),
    `You never see the value. Where a tool would show it, it says ${secretMark(saved.name)}.`,
  ].filter(Boolean).join(' ')
}
