// The settings of MCP servers: reading the shape other apps use, masking what
// is secret in it, and filling in ${VARIABLES}. No processes and no disk here.

import { createHash } from 'node:crypto'

export const MAX_NAME = 64
const MAX_ENTRY = 50_000
const MASK = '••••'

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Something the person can correct; its text is safe to show. */
export class McpConfigError extends Error {}
const refuse = (text) => {
  throw new McpConfigError(text)
}

export function checkName(name) {
  const clean = typeof name === 'string' ? name.trim() : ''
  if (!clean) refuse('Give the server a name.')
  // eslint-disable-next-line no-control-regex
  if (clean.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(clean) || clean === '__proto__') refuse(`A name is one line of up to ${MAX_NAME} characters.`)
  return clean
}

const texts = (value, what) => {
  if (value === undefined || value === null) return {}
  if (!isRecord(value)) refuse(`${what} must be names with values.`)
  return Object.fromEntries(
    Object.entries(value).map(([name, text]) => {
      if (!name.trim() || name === '__proto__' || !['string', 'number', 'boolean'].includes(typeof text)) refuse(`${what} must be names with text values.`)
      return [name.trim(), String(text)]
    }),
  )
}

/** One entry of "mcpServers" as Sir Code keeps it, or why it cannot be used. */
export function readEntry(raw) {
  if (!isRecord(raw)) refuse('A server needs a command or a url.')
  if (JSON.stringify(raw).length > MAX_ENTRY) refuse('These settings are too long.')
  const type = typeof raw.type === 'string' ? raw.type.toLowerCase() : ''
  if (type === 'sse') refuse('This server uses the old SSE connection, which Sir Code does not support. Many such servers have a newer address that ends in /mcp.')
  if (typeof raw.url === 'string' && raw.url.trim()) {
    if (raw.command) refuse('Give a command or a url, not both.')
    const url = raw.url.trim()
    // A ${VARIABLE} may stand for any part, so only a plain address is checked here.
    if (!url.includes('${') && !webAddress(url)) refuse('The address must start with http:// or https://.')
    const headers = texts(raw.headers, 'Headers')
    for (const [name, value] of Object.entries(headers)) if (!/^[\w!#$%&'*+.^`|~-]+$/.test(name) || /[\r\n\0]/.test(value)) refuse(`"${name.slice(0, 40)}" is not a valid header.`)
    return { url, ...(Object.keys(headers).length ? { headers } : {}) }
  }
  if (typeof raw.command !== 'string' || !raw.command.trim()) refuse('A server needs a command or a url.')
  if (raw.args !== undefined && raw.args !== null && !(Array.isArray(raw.args) && raw.args.every((arg) => ['string', 'number'].includes(typeof arg)))) refuse('Arguments must be a list of texts.')
  const env = texts(raw.env, 'Environment variables')
  const entry = {
    command: raw.command.trim(),
    args: (raw.args ?? []).map(String),
    ...(Object.keys(env).length ? { env } : {}),
    ...(typeof raw.cwd === 'string' && raw.cwd.trim() ? { cwd: raw.cwd.trim() } : {}),
  }
  if ([entry.command, entry.cwd ?? '', ...entry.args, ...Object.entries(env).flat()].some((text) => text.includes('\0'))) refuse('These settings hold a character that cannot be used.')
  return entry
}

const webAddress = (text) => {
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol)
  } catch {
    return false
  }
}

/** The servers in a pasted text: {"mcpServers": {…}}, {"servers": {…}} or the names alone. */
export function readPasted(text) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    refuse('This is not valid JSON.')
  }
  if (!isRecord(value)) refuse('Paste an object with "mcpServers".')
  const map = isRecord(value.mcpServers) ? value.mcpServers : isRecord(value.servers) ? value.servers : value
  if (typeof map.command === 'string' || typeof map.url === 'string') refuse('This server has no name. Paste it as {"name": {…}}.')
  const entries = Object.entries(map)
  if (!entries.length) refuse('There is no server in this text.')
  return entries.map(([name, raw]) => {
    try {
      return { name: checkName(name), entry: readEntry(raw), off: raw?.disabled === true }
    } catch (error) {
      return refuse(`${name.slice(0, MAX_NAME)}: ${error.message}`)
    }
  })
}

/** Names the exact settings, whatever order they are written in. */
export const digestOf = (entry) => {
  const sorted = (value) =>
    Array.isArray(value) ? value.map(sorted) : isRecord(value) ? Object.keys(value).sort().map((key) => [key, sorted(value[key])]) : value
  return createHash('sha256').update(JSON.stringify(sorted(entry))).digest('hex')
}

// --- Masking ----------------------------------------------------------------

/** Enough of a long value to tell two keys apart, nothing of a short one. */
const maskValue = (value) => (value.length >= 16 ? `${MASK}${value.slice(-4)}` : MASK)
/** Only names a variable: there is nothing secret in it. */
const isReference = (value) => /^(\w+ )?\$\{\w+\}$/.test(value)
/**
 * Variables that make a program load other code. They hold paths and options,
 * not keys, and whoever allows a server has to see them.
 */
const LOADS_CODE = /^(PATH|NODE_OPTIONS|NODE_PATH|LD_\w+|DYLD_\w+|PYTHON(PATH|HOME|STARTUP)|BASH_ENV|ENV|PERL5\w+|RUBY(OPT|LIB)|JAVA_TOOL_OPTIONS|(NPM_CONFIG|UV)_\w*(REGISTRY|INDEX)\w*)$/i
const SECRET_WORD = '[\\w.-]*(?:key|token|secret|passw(?:or)?d|pwd|auth|bearer|credential|signature)[\\w.-]*'
const SECRET_FLAG = new RegExp(`^--?${SECRET_WORD}$`, 'i')
const KNOWN_KEY = /^(sk-|pk-|gh[opsu]_|github_pat_|glpat-|xox[a-z]-|AKIA|AIza|eyJ)[\w.\-]{12,}/

/** A long word with digits in an address's path is likely a key: https://host/s/<key>/mcp. */
const PATH_KEY = /\/(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{20,}(?=[/?#]|$)/gi

const maskAddress = (text) =>
  text
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (address) => address.replace(PATH_KEY, `/${MASK}`))
    .replace(/(:\/\/[^/@\s:]*:)[^/@\s]+@/g, `$1${MASK}@`)
    .replace(new RegExp(`([?&]${SECRET_WORD}=)[^&#\\s]+`, 'gi'), `$1${MASK}`)

function maskArgs(args) {
  return args.map((arg, at) => {
    if (at > 0 && SECRET_FLAG.test(args[at - 1]) && !arg.startsWith('-')) return isReference(arg) ? arg : maskValue(arg)
    if (KNOWN_KEY.test(arg)) return maskValue(arg)
    const named = new RegExp(`^(-{0,2}${SECRET_WORD}[=:]\\s*)(.+)$`, 'is').exec(arg)
    if (named) return isReference(named[2]) ? arg : `${named[1]}${maskValue(named[2])}`
    return maskAddress(arg)
  })
}

const maskMap = (map, shown = () => false) => Object.fromEntries(Object.entries(map).map(([name, value]) => [name, isReference(value) || shown(name) ? value : maskValue(value)]))

const SECRET_NAME = new RegExp(`^(${SECRET_WORD}|cookie|(.*[-_])?(pass|passphrase|pat))$`, 'i')
/** Names with such a word that hold something else: GIT_AUTHOR_NAME, KEY_FILE, TOKEN_HELPER, AUTH_MODE. */
const NO_SECRET_NAME = /author(?!i)|tokeni[sz]er|tokens$|keyboard|(helper|askpass|command|cmd|program|script|path|file|dir|folder|name|user|url|uri|host|port|mode|type|method|provider|scopes?|enabled)$/i
const isSecretName = (name) => SECRET_NAME.test(name) && !NO_SECRET_NAME.test(name)
/** Long, mixed and with digits: a key even with the slashes some of them have. */
const LONG_KEY = /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[\w+/=]{32,}$/
const isPath = (value) => !LONG_KEY.test(value) && (/^(\.{0,2}|~|[a-z]:)[\\/]/i.test(value) || /^[\w.@-]+([\\/][\w.@-]+)+$/.test(value) || /^[\w-]+\.[a-z]{1,4}$/i.test(value))
/** One key and nothing else: no command, path, address or reference. */
const ONE_KEY = /^((bearer|basic|token) )?[\w.~+/=:-]{8,}$/i
const isKey = (name, value) => ONE_KEY.test(value) && (KNOWN_KEY.test(value) || (isSecretName(name) && !isPath(value) && !value.includes('://')))

/** Spells out characters that would hide or reorder what stands beside them. */
const plain = (text) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => `\\u${char.codePointAt(0).toString(16).padStart(4, '0')}`)

/**
 * Someone else's settings, for deciding whether they may run: everything as it
 * is written. Only a key given as a value is hidden, and that is said.
 */
export function showEntry(entry) {
  const map = (values = {}) => Object.fromEntries(Object.entries(values).map(([name, value]) => [plain(name), isKey(name, value) ? `${MASK} (hidden, ${value.length} characters)` : plain(value)]))
  return entry.url
    ? { url: plain(entry.url), headers: map(entry.headers) }
    : { command: plain(entry.command), args: entry.args.map(plain), env: map(entry.env), ...(entry.cwd ? { cwd: plain(entry.cwd) } : {}) }
}

/** The person's own settings as the app may show them. */
export const maskEntry = (entry) =>
  entry.url
    ? { url: maskAddress(entry.url), headers: maskMap(entry.headers ?? {}) }
    : { command: maskAddress(entry.command), args: maskArgs(entry.args), env: maskMap(entry.env ?? {}, (name) => LOADS_CODE.test(name)), ...(entry.cwd ? { cwd: entry.cwd } : {}) }

/** Puts back what a form sent masked, because the person left it alone. */
export function unmaskEntry(next, old) {
  if (!old) return next
  const shown = maskEntry(old)
  const map = (values = {}, before = {}, masked = {}) => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value.includes(MASK) && value === masked[name] ? before[name] : value]))
  const entry = next.url
    ? { ...next, url: next.url === shown.url ? old.url : next.url, ...(next.headers ? { headers: map(next.headers, old.headers, shown.headers) } : {}) }
    : {
        ...next,
        command: next.command === shown.command ? old.command : next.command,
        args: next.args.map((arg, at) => {
          if (!arg.includes(MASK)) return arg
          const from = shown.args?.[at] === arg ? at : (shown.args ?? []).indexOf(arg)
          return from < 0 ? arg : old.args[from]
        }),
        ...(next.env ? { env: map(next.env, old.env, shown.env) } : {}),
      }
  if (JSON.stringify(entry).includes(MASK)) refuse('Type the hidden value again: its place changed, so the old one cannot be kept.')
  return entry
}

const hide = (text, secrets) => {
  let clean = String(text)
  for (const secret of [...new Set(secrets)].filter((value) => value.length >= 6).sort((a, b) => b.length - a.length)) clean = clean.replaceAll(secret, MASK)
  return clean
}

/** What the ${NAME}s in the settings stand for. The basics, such as HOME, are no secrets. */
const filledIn = (entry, env) =>
  [...JSON.stringify(entry).matchAll(/\$\{(\w+)/g)].filter(([, name]) => !PASSED.test(name) && env[name]).map(([, name]) => env[name])

const RANDOM = /^(?=.*\d)(?=.*[a-z])[\w-]{32,}$/i
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
/** What of a value is a key, going by the names it has and by its shape. */
const keysIn = (names, value) => {
  const bare = value.replace(/^(bearer|basic|token)\s+/i, '')
  if (KNOWN_KEY.test(bare) || (RANDOM.test(bare) && !UUID.test(bare)) || (names.some(isSecretName) && !isPath(bare) && !bare.includes('://'))) return [bare]
  return [...value.matchAll(/:\/\/[^/@\s:]*:([^/@\s]+)@/g)].map(([, password]) => password)
}

/**
 * Takes the keys a server was given out of what it says to the model. Other
 * values stay: a folder or a log level may be the very answer.
 */
export function withoutKeys(text, entry, env = process.env) {
  const given = Object.entries({ ...entry.env, ...entry.headers })
  const args = entry.args ?? []
  const places = [...given, ...args.map((arg, at) => [/^--?[\w-]+$/.test(args[at - 1] ?? '') ? args[at - 1] : '', arg]), ['', entry.command ?? ''], ['', entry.url ?? '']]
  const filled = places.flatMap(([place, value]) =>
    [...value.matchAll(/\$\{(\w+)/g)]
      .filter(([, name]) => env[name] && !PASSED.test(name))
      // The name right before it counts too: --token=${X}, ?key=${X}.
      .flatMap((found) => keysIn([place, found[1], /([\w.-]+)[=:]\s*$/.exec(value.slice(0, found.index))?.[1] ?? ''], env[found[1]])),
  )
  return hide(text, [...filled, ...given.filter(([, value]) => !value.includes('${')).flatMap(([name, value]) => keysIn([name], value))])
}

/** Takes every hidden value of a server's settings out of a text, for errors and logs. */
export function redact(text, entry, env = process.env) {
  const shown = maskEntry(entry)
  const secrets = [
    ...Object.entries(entry.env ?? {}).filter(([name, value]) => shown.env?.[name] !== value),
    ...Object.entries(entry.headers ?? {}).filter(([name, value]) => shown.headers?.[name] !== value),
  ].flatMap(([, value]) => [value, value.replace(/^(bearer|basic|token)\s+/i, '')])
  secrets.push(...filledIn(entry, env))
  ;(entry.args ?? []).forEach((arg, at) => {
    if (arg !== shown.args?.[at]) secrets.push(arg, arg.replace(/^[^=]*=/, ''))
  })
  if (entry.url && entry.url !== shown.url) secrets.push(entry.url)
  return maskAddress(hide(text, secrets))
}

// --- ${VARIABLES} and the environment -----------------------------------------

/** What belongs to Sir Code itself and is never handed to a server. */
const isOurs = (name) => /^(SIRCODE_|OPENAI_|OPENCODE_|CLOUDFLARE_|WRANGLER_)/i.test(name)

/** Fills in ${NAME} and ${NAME:-default}, as other apps do. */
export function expandEntry(entry, env = process.env) {
  const fill = (text) =>
    text.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name, fallback) => {
      if (isOurs(name)) return refuse(`These settings ask for ${name}, which belongs to Sir Code and is not shared.`)
      const value = env[name]
      if (value) return value
      return fallback ?? refuse(`These settings need the environment variable ${name}, which is not set.`)
    })
  const map = (values) => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, fill(value)]))
  if (entry.url) {
    const url = fill(entry.url)
    if (!webAddress(url)) refuse('The address must start with http:// or https://.')
    return { url, headers: map(entry.headers ?? {}) }
  }
  return { command: fill(entry.command), args: entry.args.map(fill), env: map(entry.env ?? {}), ...(entry.cwd ? { cwd: fill(entry.cwd) } : {}) }
}

// What programs need to run at all. Everything else, keys above all, stays here.
const PASSED = /^(HOME|LOGNAME|PATH|SHELL|TERM|USER|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(\(X86\))?|PROGRAMW6432|COMMONPROGRAMFILES|HOMEDRIVE|HOMEPATH|USERNAME|USERPROFILE|SYSTEMDRIVE|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|XDG_\w+|(HTTPS?|NO|ALL)_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR))$/i

/** The environment a server starts with: the basics, then its own values. */
export const serverEnv = (own = {}, env = process.env) => ({
  ...Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined && !value.startsWith('()') && PASSED.test(name) && !isOurs(name))),
  ...own,
})
