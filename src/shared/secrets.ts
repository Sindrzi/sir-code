// A project's keys and passwords: what a secret is, and what may be one. The
// form, the server and the desktop service (electron/secrets.mjs) check the
// same rules. The values themselves are only ever in the service.

export type SecretScope = 'chat' | 'project' | 'all'
/** `bearer`: a key sent in a header. `basic`: user name and password. `value`: any text. */
export type SecretKind = 'bearer' | 'basic' | 'value'

export const SECRET_KINDS: { id: SecretKind; label: string; detail: string }[] = [
  { id: 'bearer', label: 'API key or token', detail: 'Sent in a header.' },
  { id: 'basic', label: 'User name and password', detail: 'Programs get NAME_USERNAME and NAME_PASSWORD.' },
  { id: 'value', label: 'Other text', detail: 'A connection string or a private key. May have several lines.' },
]

export type SecretFields = {
  scope: SecretScope
  name: string
  label: string
  kind: SecretKind
  /** The one host the key is sent to by http_request; '' for none. */
  host: string
  header: string
  prefix: string
  username: string
  /** Programs may get it as a variable. */
  env: boolean
  /** Auto may use it without a question. */
  withoutAsking: boolean
  note: string
}

/** A secret as everybody but the service sees it: never with its value. */
export type Secret = SecretFields & {
  id: string
  /** The chat or project; '' for everywhere. */
  scopeId: string
  /** The chat's or project's name, or null when it is gone. */
  placeName?: string | null
  /** Why it cannot be used on this computer as it is, or absent. */
  locked?: string
  createdAt: number
  updatedAt: number
  usedAt: number | null
}

export type SecretList = {
  items: Secret[]
  /** What seals the values: the system's key store, or a key file beside them. */
  protection: 'system' | 'file'
  /** Whether a PIN was chosen. */
  pin: boolean
  /** How many replaced or deleted values are kept, sealed, only to hide them from the agent; absent for none. */
  retired?: number
}

/** What the agent suggests; the person can change all of it in the form. */
export type SecretRequest = Omit<SecretFields, 'env' | 'withoutAsking'> & {
  id: string
  conversationId: string
  projectId: string | null
}

/** Shorter values would hide half of every text, so they cannot be kept. */
export const MIN_SECRET = 4
export const MAX_SECRET = 32_000
export const MIN_PIN = 4

export const secretMark = (name: string): string => `[secret ${name}]`

/** The variables a program gets for a secret. */
export const secretVariables = ({ name, kind }: Pick<SecretFields, 'name' | 'kind'>): string[] => (kind === 'basic' ? [`${name}_USERNAME`, `${name}_PASSWORD`] : [name])

/** Variables that change which code a program loads, where it looks or whom it trusts. */
const STEERS =
  /^(?:LD_.*|DYLD_.*|.*_PROXY|LC_.*|XDG_.*|SIRCODE_.*|ELECTRON_.*|NPM_CONFIG_.*|BASH_.*|GIT_CONFIG.*|GIT_(?:SSH|SSH_COMMAND|EXEC_PATH|ASKPASS|PAGER|EDITOR|SEQUENCE_EDITOR|EXTERNAL_DIFF|TEMPLATE_DIR|DIR|WORK_TREE)|PYTHON(?!_).*|PERL5?(?:LIB|OPT|DB)|RUBY(?:LIB|OPT)|NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED)|BUN_(?:OPTIONS|INSTALL|CONFIG.*)|(?:_JAVA|JDK_JAVA|JAVA_TOOL)_OPTIONS|JAVA_HOME|CLASSPATH|GOFLAGS|GOPATH|GOROOT|MAKEFLAGS|RUSTC.*|CARGO_HOME|CC|CXX|PATH|PATHEXT|PS4|PSMODULEPATH|PROMPT_COMMAND|SHELL|SHELLOPTS|BASHOPTS|ENV|IFS|CDPATH|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USER|USERNAME|LOGNAME|PWD|OLDPWD|TMP|TEMP|TMPDIR|TERM|LANG|LANGUAGE|EDITOR|VISUAL|PAGER|MANPAGER|BROWSER|LESSOPEN|LESSCLOSE|SSH_ASKPASS|SSH_AUTH_SOCK|SSL_CERT_(?:FILE|DIR)|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|CURL_HOME|COMSPEC|SYSTEMROOT|WINDIR|SYSTEMDRIVE|APPDATA|LOCALAPPDATA|PROGRAM(?:DATA|FILES))$/

/** Why this cannot be a secret's name, or null. */
export function nameProblem(name: string, kind: SecretKind = 'value'): string | null {
  if (!name) return 'Give it a name.'
  if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(name)) return 'Use capital letters, digits and _, not starting with a digit, up to 64 characters.'
  const variables = secretVariables({ name, kind })
  if (variables.some((variable) => variable.length > 64)) return 'That name is too long: _PASSWORD is added to it.'
  if (variables.some((variable) => STEERS.test(variable))) return `${name} changes how programs work, so it cannot be a secret.`
  return null
}

/** A host as it is compared, or why it cannot be one. '' stands for no host. */
export function cleanHost(raw: string): { host: string } | { problem: string } {
  const typed = raw.trim()
  if (!typed) return { host: '' }
  const problem = 'Give only a host name, for example api.example.com.'
  if (/[\s/\\?#@:*%[\]]/.test(typed)) return { problem }
  let host = ''
  try {
    host = new URL(`https://${typed}`).hostname
  } catch {
    return { problem }
  }
  if (host.length > 253 || !/^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) return { problem }
  return /^[\d.]+$/.test(host) ? { problem: 'An IP address cannot be used. Give the host name.' } : { host }
}

/** Headers that belong to the connection, not to a key. */
const NOT_A_KEY = /^(?:host|connection|content-.*|transfer-encoding|te|trailer|upgrade|expect|keep-alive|proxy-.*|sec-.*|origin|referer|user-agent|accept.*)$/i

export const headerProblem = (header: string): string | null =>
  !/^[A-Za-z0-9-]{1,64}$/.test(header) ? 'A header has letters, digits and dashes.' : NOT_A_KEY.test(header) ? `The header ${header} cannot carry a key.` : null

// eslint-disable-next-line no-control-regex
const line = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim() : '')

/** The fields of a secret, cleaned, or what is wrong with one of them. */
export function cleanSecret(input: Record<string, unknown>): { fields: SecretFields } | { field: string; problem: string } {
  const kind = SECRET_KINDS.some((entry) => entry.id === input.kind) ? (input.kind as SecretKind) : null
  if (!kind) return { field: 'kind', problem: 'Choose what kind of secret it is.' }
  const scope = input.scope
  if (scope !== 'chat' && scope !== 'project' && scope !== 'all') return { field: 'scope', problem: 'Choose where it belongs.' }
  const name = line(input.name, 80)
  const wrongName = nameProblem(name, kind)
  if (wrongName) return { field: 'name', problem: wrongName }
  const place = kind === 'value' ? { host: '' } : cleanHost(typeof input.host === 'string' ? input.host : '')
  if ('problem' in place) return { field: 'host', problem: place.problem }
  const header = kind === 'bearer' ? line(input.header, 80) || 'Authorization' : ''
  const wrongHeader = header && headerProblem(header)
  if (wrongHeader) return { field: 'header', problem: wrongHeader }
  const prefix = kind !== 'bearer' ? '' : typeof input.prefix === 'string' ? line(input.prefix, 40) : header.toLowerCase() === 'authorization' ? 'Bearer' : ''
  if (!/^[\x20-\x7e]*$/.test(prefix)) return { field: 'prefix', problem: 'The word before the key has plain letters only.' }
  const username = kind === 'basic' ? line(input.username, 200) : ''
  if (kind === 'basic' && !username) return { field: 'username', problem: 'Give the user name.' }
  if (username.includes(':')) return { field: 'username', problem: 'A user name cannot have a colon.' }
  const env = kind === 'value' || input.env !== false
  if (!env && !place.host) return { field: 'env', problem: 'Give a host, or let programs use it.' }
  return { fields: { scope, name, label: line(input.label, 80), kind, host: place.host, header, prefix, username, env, withoutAsking: input.withoutAsking === true, note: line(input.note, 300) } }
}

/** The value as it is kept, or what is wrong with it. The text never repeats the value. */
export function cleanValue(value: unknown, kind: SecretKind): { value: string } | { problem: string } {
  if (typeof value !== 'string' || !value.trim()) return { problem: kind === 'basic' ? 'Give the password.' : 'Give the value.' }
  // A key copied from a page often brings a line break along.
  const kept = kind === 'value' ? value : kind === 'bearer' ? value.trim() : value.replace(/[\r\n]+$/, '')
  if (kept.trim().length < MIN_SECRET) return { problem: `It needs at least ${MIN_SECRET} characters: a shorter one cannot be hidden in what programs print.` }
  if (kept.length > MAX_SECRET) return { problem: 'That is too long for a secret.' }
  if (kept.includes('\0')) return { problem: 'It has a character that no program can take.' }
  if (kind === 'bearer' && !/^[\x20-\x7e]+$/.test(kept)) return { problem: 'A key has plain letters, digits and signs, on one line.' }
  if (kind === 'basic' && /[\r\n]/.test(kept)) return { problem: 'A password has one line.' }
  return { value: kept }
}

/** The first words of what the model is told once the form is closed; the chat reads them for its own notice. */
export const secretAdded = (name: string): string => `Secret added: ${name}.`
export const secretDeclined = (name: string): string => `Secret request declined: ${name}.`

/** How the form of a request_secret call ended, or null where none was filled in or declined. */
export function secretOutcome(output: string | undefined): { added: boolean; name: string } | null {
  const [, added, name] = /^Secret (added|request declined): ([A-Z_][A-Z0-9_]{0,63})\./.exec(output ?? '') ?? []
  return name ? { added: added === 'added', name } : null
}
