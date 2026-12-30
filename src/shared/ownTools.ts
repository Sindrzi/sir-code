// The person's own tools: what one may look like. The form, the agent's tools
// and the desktop service (electron/ownTools.mjs) check the same rules, so a
// tool.json means the same wherever it is read. It names secrets, never a value.

import { nameProblem } from './secrets.ts'

export type OwnType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
/** Where a parameter goes in an API request. */
export type OwnPlace = 'path' | 'query' | 'header' | 'body'
export type OwnParameter = { name: string; type: OwnType; description: string; required: boolean; in?: OwnPlace }
export type OwnMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type OwnAction = { name: string; description: string; method: OwnMethod; path: string; reads: boolean; parameters: OwnParameter[] }
export type ApiTool = { kind: 'api'; description: string; address: string; secret: string; actions: OwnAction[] }
export type OwnLanguage = 'javascript' | 'python'
export type ProgramTool = { kind: 'program'; description: string; language: OwnLanguage; secrets: string[]; timeout: number; parameters: OwnParameter[] }
export type OwnTool = ApiTool | ProgramTool

/** `ask`: this exact version was not allowed yet. `broken`: its files cannot be used. */
export type OwnToolState = 'on' | 'off' | 'ask' | 'broken'

/** A tool as the app shows it. */
export type OwnToolInfo = {
  id: string
  name: string
  source: 'user' | 'project'
  state: OwnToolState
  /** Why it is broken. */
  error?: string
  /** Names these exact files, for allowing or replacing them. */
  digest?: string
  /** An earlier version was allowed. */
  changed?: boolean
  trusted: boolean
  tool?: OwnTool
  script?: string
  /** Secrets it names that are not saved where it runs. */
  missing: string[]
  /** A project's tool of the same name is used in its place. */
  hidden?: boolean
}

export type OwnToolList = {
  folders: { user: string; project?: string }
  problems: string[]
  tools: OwnToolInfo[]
  /** The project's folder has not been opened in the desktop app. */
  notOpen?: boolean
}

/** One line of a script's change. */
export type OwnDiffLine = { type: 'eq' | 'add' | 'del'; line: string }

/** What the agent wants to make, change or delete, as the person decides on it. */
export type OwnProposal = {
  what: 'create' | 'update' | 'delete'
  name: string
  source: 'user' | 'project'
  /** Where it will be kept. */
  folder: string
  /** Null for a broken one that is deleted. */
  tool: OwnTool | null
  script: string
  /** The version it replaces, and whether the person had allowed that one. */
  before?: { tool: OwnTool; script: string; allowed: boolean }
  /** The definition and the script against the version before; missing when they were not compared. */
  diff?: { definition: OwnDiffLine[]; script: OwnDiffLine[] }
  /** Too much changed to compare, so the whole new version has to be read. */
  uncompared?: true
  /** A project's tool that will be used in place of the person's own of that name. */
  covers?: true
}

export const OWN_TYPES: OwnType[] = ['string', 'number', 'integer', 'boolean', 'array', 'object']
export const OWN_PLACES: OwnPlace[] = ['path', 'query', 'header', 'body']
export const OWN_METHODS: OwnMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
export const SCRIPT_FILES: Record<OwnLanguage, string> = { javascript: 'main.mjs', python: 'main.py' }
/** The one action of a program. */
export const RUN = 'run'

export const MAX_TOOL_NAME = 24
export const MAX_ACTION_NAME = 32
export const MAX_ACTIONS = 40
export const MAX_PARAMETERS = 30
export const MAX_SCRIPT = 100_000
export const MAX_DEFINITION = 200_000
export const DEFAULT_TIMEOUT = 60
export const MAX_TIMEOUT = 600

// --- Names ------------------------------------------------------------------

const PREFIX = 'own__'
export const isOwnTool = (name: string) => name.startsWith(PREFIX)
export const ownName = (tool: string, action: string) => `${PREFIX}${tool}__${action}`

/** The tool and action in a name like own__weather__get_forecast. */
export function ownNames(name: string): { tool: string; action: string } | null {
  if (!isOwnTool(name)) return null
  const [tool, ...action] = name.slice(PREFIX.length).split('__')
  return { tool, action: action.join('__') }
}

/** Why a tool cannot have this name, or null. It is also the name of its folder. */
export function toolNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !name) return 'Give it a name.'
  if (name.length > MAX_TOOL_NAME || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) return `A name has small letters, digits and single dashes, up to ${MAX_TOOL_NAME} characters.`
  return /^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(name) ? 'Windows keeps that name for itself. Choose another.' : null
}

// --- Text -------------------------------------------------------------------

/** Characters nobody sees, or that reorder what stands beside them. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu
/** Spells those out; line ends and tabs stay. */
export const visibleText = (text: string): string =>
  text.replace(/\r\n/g, '\n').replace(UNSEEN, (char) => (char === '\n' || char === '\t' ? char : `\\u{${char.codePointAt(0)!.toString(16)}}`))

const line = (value: unknown) => (typeof value === 'string' ? value.replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim() : '')

// --- Addresses --------------------------------------------------------------

export const isLocalHost = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]'

/** Whether a piece of a path would lead out of it, however often it is encoded. */
export function leavesPath(piece: string): boolean {
  let text = piece
  for (let round = 0; ; round++) {
    if (text.split(/[\\/]/).some((part) => /^\.{1,2}$/.test(part.trim()))) return true
    // Dots, slashes and "%" are plain letters, so a broken escape elsewhere hides nothing.
    const next = text.replace(/%([0-7][0-9a-f])/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    if (next === text) return false
    // Nobody encodes a value this many times by accident.
    if (round >= 5) return true
    text = next
  }
}

/** The base address without a slash at its end, or why it cannot be one. */
export function cleanAddress(raw: unknown, secret = ''): { address: string } | { problem: string } {
  const typed = typeof raw === 'string' ? raw.trim() : ''
  if (!typed) return { problem: 'Give the address, for example https://api.example.com/v1.' }
  if (typed.length > 500 || /[\s\\?#\p{Cc}\p{Cf}]/u.test(typed)) return { problem: 'The address has no spaces, no "?" and no "#". Put a query into the action.' }
  let url: URL
  try {
    url = new URL(typed)
  } catch {
    return { problem: 'Give the whole address, for example https://api.example.com/v1.' }
  }
  if (url.username || url.password) return { problem: 'Leave user names and passwords out of the address. Use a secret.' }
  const local = isLocalHost(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return { problem: 'The address starts with https://. Only this computer (localhost) may use http://.' }
  if (url.protocol === 'http:' && secret) return { problem: 'A secret is only sent over https://.' }
  const path = url.pathname.replace(/\/+$/, '')
  if (path.includes('//') || leavesPath(path)) return { problem: 'The path of the address has an empty part or dots.' }
  return { address: url.origin + path }
}

const PLACEHOLDER = /\{([^{}]*)\}/g
export const placeholders = (path: string): string[] => [...path.split('?')[0].matchAll(PLACEHOLDER)].map(([, name]) => name)

function pathProblem(path: string): string | null {
  if (path.length > 1_000 || !path.startsWith('/')) return 'The path starts with "/".'
  if (/[\s\\#\p{Cc}\p{Cf}]/u.test(path)) return 'The path has no spaces, "\\" or "#".'
  const [route, ...query] = path.split('?')
  if (query.length > 1 || /[{}]/.test(query.join(''))) return 'After "?" only fixed text can stand. Make the rest query parameters.'
  if (/[{}]/.test(route.replace(PLACEHOLDER, ''))) return 'A "{" in the path has no "}".'
  if (route !== '/' && route.replace(/\/$/, '').slice(1).split('/').some((part) => !part)) return 'The path has an empty part ("//").'
  return leavesPath(route.replace(PLACEHOLDER, 'x')) ? 'The path has a part made of dots.' : null
}

/** Headers a tool's parameter may not set: they steer the connection or carry who is asking. */
const FIXED_HEADERS = /^(?:host|authorization|cookie2?|set-cookie|connection|keep-alive|te|trailer|transfer-encoding|upgrade|expect|via|content-length|content-encoding|forwarded|origin|referer|date|dnt|x-forwarded-.*|x-real-ip|x-original-.*|x-rewrite-.*|x-sircode-.*|.*method.*|proxy-.*|sec-.*|access-control-.*)$/i

// --- Definitions --------------------------------------------------------------

/** What is wrong, and with which part: "actions.0.path", for the form. */
export class OwnToolError extends Error {
  field: string
  constructor(field: string, message: string) {
    super(message)
    this.field = field
  }
}
const refuse = (field: string, message: string): never => {
  throw new OwnToolError(field, message)
}

type Raw = Record<string, unknown>
const isRecord = (value: unknown): value is Raw => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
/** Texts of problems name the place and the field we know, never what a stranger's file says. */
const known = (raw: Raw, names: string[], field: string, where: string) => {
  if (Object.keys(raw).some((key) => !names.includes(key))) refuse(field, `${where} has a field that is not known. It may have: ${names.join(', ')}.`)
}
const flag = (value: unknown, field: string, where: string, usual = false) => (value === undefined ? usual : typeof value === 'boolean' ? value : refuse(field, `${where} must be true or false.`))
const about = (value: unknown, field: string, where: string, max: number, needed = true) => {
  if (value !== undefined && typeof value !== 'string') refuse(field, `${where} needs a description as text.`)
  const text = line(value)
  if (needed && !text) refuse(field, `${where} needs a description: it is how it is found and understood.`)
  return text.length > max ? refuse(field, `${where} has a description that is too long (${max} characters at most).`) : text
}

function readParameters(raw: unknown, field: string, where: string, api: { method: OwnMethod; path: string } | null): OwnParameter[] {
  const list = raw === undefined ? [] : Array.isArray(raw) ? raw : refuse(field, `${where}: parameters is a list.`)
  if (list.length > MAX_PARAMETERS) refuse(field, `${where} has too many parameters (${MAX_PARAMETERS} at most).`)
  const inPath = api ? placeholders(api.path) : []
  const seen = new Set<string>()
  const parameters = list.map((item: unknown, at): OwnParameter => {
    const here = `${field}.${at}`
    const which = `${where}, parameter ${at + 1}`
    if (!isRecord(item)) return refuse(here, `${which} is not an object.`)
    known(item, ['name', 'type', 'description', 'required', ...(api ? ['in'] : [])], here, which)
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name) || name === '__proto__') refuse(`${here}.name`, `${which}: a name has letters, digits, "_", "." and "-".`)
    if (seen.has(name.toLowerCase())) refuse(`${here}.name`, `${where} has two parameters called ${name}.`)
    seen.add(name.toLowerCase())
    const type = (item.type === undefined ? 'string' : item.type) as OwnType
    if (!OWN_TYPES.includes(type)) refuse(`${here}.type`, `${which}: the type is one of ${OWN_TYPES.join(', ')}.`)
    const description = about(item.description, `${here}.description`, which, 1_000, false)
    const required = flag(item.required, `${here}.required`, `${which}: required`)
    if (!api) return { name, type, description, required }
    const place = (item.in ?? (inPath.includes(name) ? 'path' : api.method === 'GET' || api.method === 'DELETE' ? 'query' : 'body')) as OwnPlace
    if (!OWN_PLACES.includes(place)) refuse(`${here}.in`, `${which}: it goes in one of ${OWN_PLACES.join(', ')}.`)
    if (place === 'path' && !inPath.includes(name)) refuse(`${here}.in`, `${which}: write {${name}} into the path.`)
    if (place !== 'path' && inPath.includes(name)) refuse(`${here}.in`, `${which}: {${name}} is in the path, so it goes there.`)
    if (place === 'body' && api.method === 'GET') refuse(`${here}.in`, `${which}: GET sends no body.`)
    if (place !== 'body' && (type === 'object' || (type === 'array' && place !== 'query'))) refuse(`${here}.type`, `${which}: ${type === 'object' ? 'an object' : 'a list'} only fits in the body${type === 'array' ? ' or the query' : ''}.`)
    if (place === 'query' && new URLSearchParams(api.path.split('?')[1] ?? '').has(name)) refuse(`${here}.name`, `${which}: the path sets ${name} already.`)
    if (place === 'header' && (FIXED_HEADERS.test(name) || !/^[A-Za-z0-9-]+$/.test(name))) refuse(`${here}.name`, `${which}: a tool cannot set this header.`)
    return { name, type, description, required: required || place === 'path', in: place }
  })
  for (const name of inPath) if (!parameters.some((entry) => entry.name === name)) refuse(field, `${where}: every {name} in the path needs a parameter of that name.`)
  return parameters
}

function readAction(raw: unknown, at: number): OwnAction {
  const field = `actions.${at}`
  const where = `Action ${at + 1}`
  if (!isRecord(raw)) return refuse(field, `${where} is not an object.`)
  known(raw, ['name', 'description', 'method', 'path', 'reads', 'parameters'], field, where)
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name.length > MAX_ACTION_NAME || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(name) || name.includes('__') || name.endsWith('_')) refuse(`${field}.name`, `${where}: a name has letters, digits, "-" and single "_", starts with a letter and has up to ${MAX_ACTION_NAME} characters.`)
  const method = (typeof raw.method === 'string' ? raw.method.trim().toUpperCase() : 'GET') as OwnMethod
  if (!OWN_METHODS.includes(method)) refuse(`${field}.method`, `${where}: the method is one of ${OWN_METHODS.join(', ')}.`)
  const path = typeof raw.path === 'string' ? raw.path.trim() : ''
  const wrong = pathProblem(path)
  if (wrong) refuse(`${field}.path`, `${where}: ${wrong}`)
  const reads = flag(raw.reads, `${field}.reads`, `${where}: reads`, method === 'GET')
  // Some APIs search with POST; the others change something by their meaning.
  if (reads && method !== 'GET' && method !== 'POST') refuse(`${field}.reads`, `${where}: ${method} changes something, so it does not only read.`)
  return { name, description: about(raw.description, `${field}.description`, where, 1_000), method, path, reads, parameters: readParameters(raw.parameters, `${field}.parameters`, where, { method, path }) }
}

/** A tool.json as it is used, with every field in its place. Throws an OwnToolError the person can act on. */
export function readTool(raw: unknown): OwnTool {
  if (!isRecord(raw)) return refuse('', 'A tool is an object with a kind, "api" or "program".')
  const description = () => about(raw.description, 'description', 'The tool', 1_000)
  if (raw.kind === 'api') {
    known(raw, ['kind', 'description', 'address', 'secret', 'actions'], '', 'The tool')
    const secret = raw.secret === undefined || raw.secret === null ? '' : typeof raw.secret === 'string' ? raw.secret.trim() : refuse('secret', 'Give the name of one secret.')
    const wrong = secret && nameProblem(secret)
    if (wrong) refuse('secret', `The secret's name: ${wrong}`)
    const place = cleanAddress(raw.address, secret)
    if ('problem' in place) return refuse('address', place.problem)
    if (!Array.isArray(raw.actions) || !raw.actions.length) return refuse('actions', 'An API tool needs at least one action.')
    if (raw.actions.length > MAX_ACTIONS) refuse('actions', `There are too many actions (${MAX_ACTIONS} at most).`)
    const actions = raw.actions.map(readAction)
    actions.forEach((action, at) => {
      if (actions.slice(0, at).some((other) => other.name.toLowerCase() === action.name.toLowerCase())) refuse(`actions.${at}.name`, `There are two actions called ${action.name}.`)
    })
    return { kind: 'api', description: description(), address: place.address, secret, actions }
  }
  if (raw.kind === 'program') {
    known(raw, ['kind', 'description', 'language', 'secrets', 'timeout', 'parameters'], '', 'The tool')
    const language = raw.language === undefined ? 'javascript' : raw.language
    if (language !== 'javascript' && language !== 'python') return refuse('language', 'The language is "javascript" or "python".')
    const secrets = raw.secrets === undefined ? [] : raw.secrets
    if (!Array.isArray(secrets) || secrets.length > 10 || !secrets.every((name): name is string => typeof name === 'string')) return refuse('secrets', 'Give the names of up to 10 secrets as a list.')
    for (const name of secrets) if (nameProblem(name)) refuse('secrets', `A secret's name: ${nameProblem(name)}`)
    const timeout = raw.timeout === undefined ? DEFAULT_TIMEOUT : raw.timeout
    if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT) return refuse('timeout', `The time limit is 1 to ${MAX_TIMEOUT} seconds.`)
    return { kind: 'program', description: description(), language, secrets: [...new Set(secrets)], timeout, parameters: readParameters(raw.parameters, 'parameters', 'The tool', null) }
  }
  return refuse('kind', 'The kind is "api" or "program".')
}

/** The encoding a Python file names in its first two lines, unless it is utf-8. Python would read the program by it. */
function otherEncoding(script: string): string | null {
  const text = script.replace(/^\uFEFF/, '')
  // Python ends a line at a lone return too.
  const first = [text.split('\n').slice(0, 2), text.split(/\r\n?|\n/).slice(0, 2)].flat().filter((entry) => /^\s*#/.test(entry))
  return first.flatMap((entry) => [...entry.matchAll(/coding[:=][ \t]*([-\w.]+)/g)]).find(([, name]) => !/^utf[-_]?8$/i.test(name))?.[1] ?? null
}

/** The script as it is kept, or what is wrong with it. */
export function readScript(tool: OwnTool, script: unknown): string {
  if (tool.kind === 'api') return ''
  if (typeof script !== 'string' || !script.trim()) return refuse('script', 'Write the program.')
  if (script.length > MAX_SCRIPT) return refuse('script', `The program is too long (${MAX_SCRIPT.toLocaleString('en')} characters at most).`)
  if (script.includes('\0')) return refuse('script', 'The program has a character that cannot be kept.')
  const other = tool.kind === 'program' && tool.language === 'python' && otherEncoding(script)
  return other ? refuse('script', `The program says that it is written in ${other.slice(0, 40)}. Python would then run something else than is shown, so only utf-8 is taken. Remove that comment.`) : script
}

/** One exact tool, for a rule that holds for no other: its place, name and digest. */
export const ownVersion = ({ id, digest }: { id: string; digest: string }): string => `${id}:${digest}`
export const isOwnVersion = (match: string): boolean => /^(?:user|project):[a-z0-9-]+:[0-9a-f]{64}$/.test(match)

/** The text of its tool.json. */
export const toolText = (tool: OwnTool): string => `${JSON.stringify(tool, null, 2)}\n`

export const secretsOf = (tool: OwnTool): string[] => (tool.kind === 'program' ? tool.secrets : tool.secret ? [tool.secret] : [])

/** What the tool can be asked to do. A program has one action, and nobody can tell that it only reads. */
export const actionsOf = (tool: OwnTool): { name: string; description: string; reads: boolean; parameters: OwnParameter[] }[] =>
  tool.kind === 'api' ? tool.actions : [{ name: RUN, description: tool.description, reads: false, parameters: tool.parameters }]

/** The parameters as model APIs describe them. */
export const schemaOf = (parameters: OwnParameter[]): Record<string, unknown> => ({
  type: 'object',
  properties: Object.fromEntries(parameters.map(({ name, type, description }) => [name, { type, ...(description ? { description } : {}), ...(type === 'array' ? { items: {} } : {}) }])),
  required: parameters.filter((entry) => entry.required).map((entry) => entry.name),
})

/** The input as the parameters say, or what is wrong with it. */
export function readInput(parameters: OwnParameter[], input: unknown): Record<string, unknown> {
  const given = input === undefined || input === null ? {} : isRecord(input) ? input : refuse('', 'The input is an object with the parameters.')
  const names = parameters.map((entry) => entry.name)
  const other = Object.keys(given).find((name) => !names.includes(name))
  if (other !== undefined) refuse(other, `There is no parameter ${JSON.stringify(other.slice(0, 80))}. ${names.length ? `It takes: ${names.join(', ')}.` : 'It takes none.'}`)
  const found: [string, unknown][] = []
  for (const { name, type, required } of parameters) {
    const value = Object.hasOwn(given, name) ? given[name] : undefined
    if (value === undefined || value === null) {
      if (required) refuse(name, `${name} is needed.`)
      continue
    }
    const wrong = () => refuse(name, `${name} must be ${type === 'array' ? 'a list' : type === 'integer' ? 'a whole number' : type === 'object' ? 'an object' : type === 'boolean' ? 'true or false' : type === 'number' ? 'a number' : 'text'}.`)
    const right =
      type === 'string' ? (typeof value === 'number' || typeof value === 'boolean' ? String(value) : typeof value === 'string' ? value : wrong())
      : type === 'boolean' ? (typeof value === 'boolean' ? value : wrong())
      : type === 'array' ? (Array.isArray(value) ? value : wrong())
      : type === 'object' ? (isRecord(value) ? value : wrong())
      : typeof value === 'number' && Number.isFinite(value) && (type === 'number' || Number.isInteger(value)) ? value : wrong()
    found.push([name, right])
  }
  return Object.fromEntries(found)
}
