// The rules behind the @ menu, without any disk access: how well a name matches
// what was typed, which files are never offered, and what .gitignore says. The
// Worker uses the same scoring for chats and attachments.

const LETTERS = { ł: 'l', đ: 'd', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe' }
const fold = (value) =>
  String(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[łđøßæœ]/g, (char) => LETTERS[char])

const isSubsequence = (needle, text) => {
  let at = 0
  for (const char of needle) {
    at = text.indexOf(char, at)
    if (at < 0) return false
    at++
  }
  return true
}

/** How well one word matches; 0 means not at all. */
function wordScore(word, name, path) {
  if (word.includes('/')) {
    if (path === word) return 100
    if (path.startsWith(word)) return 85
    if (path.includes(`/${word}`)) return 70
    return path.includes(word) ? 50 : 0
  }
  if (name === word) return 100
  if (name.startsWith(word)) return 85
  const at = name.indexOf(word)
  if (at > 0) return /[a-z0-9]/.test(name[at - 1]) ? 55 : 70
  if (path.includes(word)) return 40
  if (word.length < 2) return 0
  if (isSubsequence(word, name)) return 25
  return word.length > 2 && isSubsequence(word, path) ? 10 : 0
}

/** Every typed word must match the name or the path. Accents and case are ignored. */
export function fuzzyScore(query, name, path = '') {
  const words = fold(query).replace(/\\/g, '/').split(/\s+/).filter(Boolean)
  const foldedName = fold(name)
  const foldedPath = fold(path).replace(/\\/g, '/')
  let total = 0
  for (const word of words) {
    const score = wordScore(word, foldedName, foldedPath)
    if (!score) return 0
    total += score
  }
  // Shorter and shallower first when everything else is equal.
  return (words.length ? total / words.length : 1) + 1 / (1 + (foldedPath || foldedName).length + foldedPath.split('/').length * 10)
}

const SECRET_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.kube'])
const SECRET_FILE =
  /^(?:\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.npmrc|\.netrc|_netrc|\.pgpass|\.git-credentials|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|.*\.(?:pem|key|p12|pfx|ppk|jks|keystore|kdbx))$/

/** Files that hold keys: never listed, never read into a message. */
export function isSecret(file) {
  const parts = String(file)
    .split(/[\\/]+/)
    // Windows opens ".env." and ".env::$DATA" as ".env".
    .map((part) => part.toLowerCase().replace(/:.*$/, '').replace(/[. ]+$/, ''))
    .filter(Boolean)
  return parts.some((part) => SECRET_DIRS.has(part)) || SECRET_FILE.test(parts.at(-1) ?? '')
}

/** Text that is a private key whatever the file is called. */
export const holdsPrivateKey = (text) => /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)

const escape = (value) => value.replace(/[.+^${}()|[\]\\]/g, '\\$&')

/** The rules of one .gitignore; `base` is its folder, relative to the top. */
export function ignoreRules(text, base = '') {
  const rules = []
  for (const raw of String(text).split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, '')
    if (!line || line.startsWith('#')) continue
    const negate = line.startsWith('!')
    if (negate) line = line.slice(1)
    line = line.replace(/^\\(?=[#!])/, '')
    const dirOnly = line.endsWith('/')
    if (dirOnly) line = line.slice(0, -1)
    const anchored = line.includes('/')
    if (line.startsWith('/')) line = line.slice(1)
    if (!line) continue
    let source = ''
    for (let i = 0; i < line.length; i++) {
      if (line.startsWith('**/', i)) {
        source += '(?:.*/)?'
        i += 2
      } else if (line.startsWith('**', i)) {
        source += '.*'
        i++
      } else if (line[i] === '*') source += '[^/]*'
      else if (line[i] === '?') source += '[^/]'
      else if (line[i] === '[' && line.indexOf(']', i + 2) > 0) {
        const end = line.indexOf(']', i + 2)
        source += `[${line.slice(i + 1, end).replace(/^!/, '^').replace(/[\\[]/g, '\\$&')}]`
        i = end
      } else source += escape(line[i])
    }
    try {
      rules.push({ negate, dirOnly, regex: new RegExp(`^${base ? `${escape(base)}/` : ''}${anchored ? '' : '(?:.*/)?'}${source}$`) })
    } catch {
      /* a broken pattern ignores nothing */
    }
  }
  return rules
}

/** Whether the last matching rule ignores this path. Parents are checked by the walk. */
export function isIgnored(rules, path, dir = false) {
  for (let at = rules.length - 1; at >= 0; at--) {
    const rule = rules[at]
    if ((!rule.dirOnly || dir) && rule.regex.test(path)) return !rule.negate
  }
  return false
}

/** Folders that only hold downloaded or generated files. */
export const SKIPPED = new Set([
  'node_modules', '.git', '.hg', '.svn', '.cache', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.svelte-kit', '.turbo',
  'coverage', '__pycache__', '.venv', 'venv', '.wrangler', '.sircode', '.quill', '$recycle.bin', 'system volume information',
])

/** A file name every system accepts, without any folder in front of it. */
export function safeName(name) {
  const base = String(name ?? '').replace(/^[a-z]:(?=[\\/])/i, '').split(/[\\/]/).pop() ?? ''
  let clean = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim()
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(clean)) clean = `_${clean}`
  if (!clean) return 'file'
  const extension = /(?<=.)\.[^.]*$/.exec(clean)?.[0] ?? ''
  return `${clean.slice(0, clean.length - extension.length).slice(0, 100)}${extension.slice(0, 20)}`
}
