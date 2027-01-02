// The three places Sir Code keeps its own things in: every `.sircode` folder,
// the desktop app's data folder and the server's state. Whether a tool, a
// folder to start in, a preview or a command may touch one is answered here
// and nowhere else, for the path as given and for the place it really is.
//
// For command lines it is a net, no wall, and it has two rules. A path written
// anywhere in the line, also inside a quoted script, that leads into a place
// asks. A folder above a place asks only as a whole argument of a command that
// copies, moves, packs, deletes or searches files. A line or a program that
// computes a path while it runs, or a script that takes a whole folder along, is
// not seen; that is accepted, and not to be chased with more rules: each one
// brought questions about ordinary lines (tests/ordinaryLines.ts).
//
// The person's own `.sircode` is one of the places like any other. But what
// steers every chat from there (STEERS) no chat changes without a question, also
// one whose folder is `~`: a tool that writes there asks, and a line that sends
// output there or copies, moves or deletes there. Reading it is no question more.
//
// The keys of AI providers are in a fourth place, the system's key manager. A
// line that asks it for the entries of "Sir Code" asks too.

import { lstatSync, readdirSync, statSync } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { belowKeys } from '../src/shared/keysFolder.ts'
import { argumentsOf, cutLine } from './commandLine.mjs'
import { isKeyFile } from './local-key.mjs'
import { realPlace } from './resolvePaths.mjs'

export const within = (folder, target) => {
  const rel = path.relative(folder, target)
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}
/** Null when it cannot be told: a link to nothing, a folder nobody may read. */
export const realOf = (target) => {
  try {
    return realPlace(target)
  } catch {
    return null
  }
}

/** The desktop app's sign-ins, keys, paired phones and the place of the chats. */
const PRIVATE_DATA = /^(?:(?:chatgpt-auth|search-apis)\.json|preview-token|phone|sync)(?:$|[\\/.: ])/i
/** Folders looked through for a `.sircode` before a project is moved or deleted. */
const MOST_FOLDERS = 5_000
const SKIPPED = new Set(['node_modules', '.git'])

// --- Command lines ----------------------------------------------------------

const VARIABLE = /\$(\w+)|%(\w+)%/g
/** `x=a`, `$x = "a"`, `set x=a`, and `for x in a b`. */
const GIVEN = /(?<![\w-])(\w+)["']?\s*=\s*("[^"]*"|'[^']*'|[^\s;&|()"']+)|\bfor(?:each)?(?:\s+\(?|\(\s*)\$?(\w+)\s+in\s+((?:@?\([^()]*\)|[^;\n)])+)/gi
/** Every sign that can stand beside a path in a script. */
const BESIDE = /[\s"'`()[\]{}<>;,|&=@]|(?<![A-Za-z]):|(?<=\w\w):/
const WILD = /[*?[]|\{[^{}\s]*,/

/** What may stand before the name of a command. */
const BEFORE = /^(?:[{}!]|\$\(\)|do|then|else|elif|if|while|until|try|sudo|env|command|exec|time|nohup|nice|timeout|\d+[smh]?|\w+=.*|-.*)$/i
const GOES = /^(?:cd|chdir|pushd|sl|set-location|push-location)$/i
const GOES_BACK = /^(?:popd|pop-location)$/i
const SHELLS = /^(?:(?:ba|z|k|da)?sh|fish|powershell|pwsh|cmd)$/i
const RUNS_TEXT = /^(?:eval|iex|invoke-expression)$/i
/** Signs of a line that may skip a `cd`, or take it in a shell of its own. */
const UNSURE = /[(){}`]|(?<![\w-])(?:if|then|else|do|case)(?![\w-])/

/** These take a whole folder along to another place, which is the last word or behind an option. */
const CARRIES = /^(?:mv|move|mi|move-item|cp|copy|cpi|copy-item|rsync|robocopy|xcopy|scp|ln|ren|rename|rni|rename-item)$/i
const TO = /^(?:-t|--target-directory|-destination)$/i
/** Their values say what stays, or how names change. */
const NOT_TAKEN = /^--?(?:exclude|include|filter|transform|xform)/i
/** The folder that some programs work in. */
const WORKS_IN = /^(?:-C|--prefix|--cwd|--directory)$/
const TAKES = /^(?:rm|rd|rmdir|del|erase|ri|remove-item|zip|7z|7za|compress-archive|mklink)$/i
const GREP = /^(?:grep|egrep|fgrep|rg)$/i
/** Options of a search that have a word of their own behind them. */
const VALUED = /^-\w*[gmABCtef]$|^--(?:include|exclude|exclude-dir|glob|iglob|type|type-not|regexp|file|max-count|context|max-depth)$/
/** Print what a folder holds, at any depth. */
const LISTS = /^(?:find|fd|fdfind|gci|get-childitem|ls|dir)$/i
/** What a list of files is handed to, to be read or taken along. */
const HANDED_ON = /\s-(?:exec|ok|delete|fprint)|(?<![\w.-])(?:xargs|parallel|for|foreach|foreach-object|while|cat|gc|get-content|type|sls|select-string|cp|cpi|copy-item|mv|move-item|rm|ri|remove-item|tar|cpio|rsync)(?![\w-])|%\s*\{|\$\(|`/i

/** Links are only followed for so many paths of one line, out of so many looked for, wildcards only looked up in so many folders. */
const MOST_LINKS = 400
const MOST_NAMES = 5_000
const MOST_LOOKUPS = 40
/** Folders a shell may be in, moves that are followed in one line, and values of a variable. */
const MOST_FOLDERS_AT = 10
const MOST_MOVES = 50
const MOST_VALUES = 20
/** Commands that `find` runs in one that `find` runs. */
const MOST_FINDS = 3

/** What steers every chat, seen from the person's own `.sircode`. The settings files there are the keys' (local-key.mjs). */
const STEERS = /^(?:(?:sir|agents)\.md(?:$|[.: ])|(?:commands|skills|tools)(?:$|\/))/i
/** Commands that change what they name: those that take it away, and those that write it. */
const MOVES = /^(?:mv|move|mi|move-item|ren|rename|rni|rename-item)$/i
const REMOVES = /^(?:rm|rd|rmdir|del|erase|ri|remove-item|mklink)$/i
const WRITES = /^(?:tee|tee-object|touch|truncate|set-content|sc|add-content|ac|out-file|new-item|ni)$/i
/** Options of `find` with a command for each file it finds. */
const FIND_RUNS = /^-(?:exec|execdir|ok|okdir)$/
/** Options of `find` with a file it writes. */
const FIND_WRITES = /^-(?:fprint0?|fprintf|fls)$/
/** Options with a text behind them, not a path. */
const CONTENT = /^-(?:value|inputobject|encoding|itemtype)$/i

/** Programs that read the system's key manager, and the calls of Windows for it, which only a script makes. */
const READS_STORE = /^(?:cmdkey|secret-tool)$/i
const SECURITY = /^(?:(?:find|delete)-generic-password|dump-keychain)$/i
const STORE_CALL = /\bCred(?:Read|Enumerate)[AW]?\b/
/** These only search for such words, or say them. */
const SAYS = /^(?:git|gh|echo|printf|write-host|write-output|grep|egrep|fgrep|rg|findstr|select-string|sls)$/i
/** How the entries are called there; the usual folder of the app's chats is not meant. */
const OWN_ENTRIES = /\bsir\s+code\b(?!\s+workspace)/i

/** The folder itself, where a search names none. */
const HERE = { values: ['.'] }

const unique = (list) => [...new Set(list)]
const slashed = (file) => file.replace(/\\/g, '/')
/** sh drops a backslash, Windows takes it for a separator. */
const spellings = (text) => (text.includes('\\') ? [slashed(text.replace(/\\(?=[()])/g, '')), text.replace(/\\/g, '')] : [text])
/** Null for what is not there or cannot be read; a link to nothing is there. */
const statOf = (file, stat = lstatSync) => {
  try {
    return stat(file, { throwIfNoEntry: false }) ?? null
  } catch {
    return null
  }
}
const isFolder = (file) => Boolean(statOf(file, statSync)?.isDirectory())
/** The name of a program, however it is written. */
const nameOf = (word) => path.posix.basename(slashed(word)).replace(/\.exe$/i, '')
/** The start of a heredoc, with its last line; or a text, a sum or a `<<<` with such signs in it. */
const HEREDOC = /<<<|"(?:\\[^]|\$(?!\()|[^"\\$])*"|'[^']*'|\(\([^\n]{0,200}?\)\)|<<-?\s*["']?(\w+)/g
/** Whether a `\`, `^` or backtick at the end of a line joins the next one to it. */
function joinsNext(sign, before) {
  const word = /\S*$/.exec(before)[0]
  // The end of a Windows path, or of `...`.
  if (sign === '\\') return !/^["']?(?:[A-Za-z]:|\.{1,2}\\|\\)|[\p{L}\p{N}_.-]\\[\p{L}\p{N}_.-]/u.test(word)
  return sign === '^' || !word || before.split('`').length % 2 === 1
}
/** The text without its heredocs, and what stood in them. One that a shell reads stays. */
function withoutHeredocs(text) {
  if (!text.includes('<<')) return [text, '']
  const [kept, taken] = [[], []]
  let end = null
  for (const line of text.split('\n')) {
    if (end !== null) {
      if (line.trim() === end) end = null
      else taken.push(line)
      continue
    }
    kept.push(line)
    const start = [...line.matchAll(HEREDOC)].find(([, name]) => name)
    if (start && !line.slice(0, start.index).split(/[\s;|&]+/).some((word) => SHELLS.test(word))) end = start[1]
  }
  return [kept.join('\n'), taken.join('\n')]
}
/** Every text in a word that could be a path: the word, what is quoted in it, and all between other signs. */
function piecesOf(word, found = new Set(), deep = 0) {
  for (const text of unique([word, word.replace(/["'`^]/g, '')]))
    for (const spelled of spellings(text)) {
      if (!/["'`\n]/.test(spelled)) found.add(spelled).add(spelled.replace(/^-\w(?=[/~.])/, ''))
      for (const piece of spelled.split(BESIDE)) found.add(piece)
    }
  // Quoted in it once more, for a name with a space.
  if (deep < 3) for (const [, double, single, back] of word.matchAll(/"((?:\\[^]|[^"\\])*)"|'([^']*)'|`([^`]*)`/g)) {
    const inner = (double?.replace(/\\(?=["$`])/g, '') ?? single ?? back)
    if (/[\s"'`]/.test(inner)) piecesOf(inner, found, deep + 1)
  }
  found.delete('')
  return found
}

const partsOf = (file) => {
  const parts = []
  for (const part of file.replace(/^\/\/[?.]\//, '').split(/\/+/)) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts
}
/** Whether a part of a path, perhaps with wildcards, is this name. */
function isName(part, name) {
  if (!WILD.test(part)) return part.toLowerCase() === name.toLowerCase()
  const glob = part.replace(/\*+/g, '*')
  if (glob.length > 200 || glob.split('*').length > 5) return true
  const pattern = glob.replace(/\[[^\]]*\]/g, '?').replace(/\{[^{}\s]*,[^{}\s]*\}/g, '*').replace(/[^*?]+/g, (text) => text.replace(/[.\\+^$(){}|[\]]/g, '\\$&')).replace(/\*+/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${pattern}$`, 'i').test(name)
}
/**
 * What is left of the way from a path to a place, both as parts: nothing for a
 * path in it, some names for a folder above it, null for elsewhere.
 */
function restOf(parts, names) {
  for (const [index, name] of names.entries()) {
    if (index === parts.length) return names.slice(index)
    // No shell has names with a dot in `**`.
    if (parts[index] === '**') return names.slice(index).some((each) => each.startsWith('.')) ? null : []
    if (!isName(parts[index], name)) return null
  }
  // Only PowerShell has them in `*`, so this matters where a folder is taken along.
  return parts.length === names.length && /^[*?]/.test(parts.at(-1)) && names.at(-1).startsWith('.') ? names.slice(-1) : []
}

/** Values of the variables a program of ours starts with. */
const valueOf = (name) => process.env[name] ?? (process.platform === 'win32' ? Object.entries(process.env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] : undefined)

export function createPlaces({ keys = null, data = null, state = null } = {}) {
  const both = (folder) => (folder === null ? [] : [...new Set([folder, realOf(folder) ?? folder])])
  const isPrivate = (file, folders = both(data)) => isKeyFile(file) || folders.some((folder) => within(folder, file) && PRIVATE_DATA.test(path.relative(folder, file)))

  /** Whether a file, by its name or by where it really is, is one that steers every chat. */
  const steers = (target) => [target, realOf(target) ?? target].some((file) => both(keys).some((folder) => within(folder, file) && STEERS.test(slashed(path.relative(folder, file)))))

  /** What `judge` says, for a target as given and as it really is, each seen from its base. */
  function verdict(views, own, ofData, ofState) {
    if (views.some(([, at]) => isPrivate(at, ofData))) return 'refused'
    // A base further inside one of the app's folders has what is below itself.
    const holds = (folder, [from, at]) => within(folder, at) && !(from !== folder && within(folder, from) && within(from, at))
    if ([...ofData, ...ofState].some((folder) => views.some((view) => holds(folder, view)))) return 'asks'
    const named = ([from, at]) => (within(from, at) ? !own && belowKeys(path.sep + path.relative(from, at)) !== null : belowKeys(at) !== null)
    return views.some(named) ? 'asks' : 'free'
  }

  /**
   * What a target is, for a chat, a search or a preview that has `base`:
   * 'refused' for the keys themselves, 'asks' for the rest of the three places,
   * else 'free'. With `own`, as for a chat's folder, the `.sircode` in it is free.
   */
  function judge(base, target, { own = true } = {}) {
    const real = realOf(target)
    if (real === null) return isPrivate(target) ? 'refused' : 'asks'
    return verdict([[base, target], [realOf(base) ?? base, real]], own, both(data), both(state))
  }

  /** The same for what a search finds below `start`: only a link has to be looked up. */
  function judgeBelow(base, start, { own }) {
    const [ofData, ofState, realBase, realStart] = [both(data), both(state), realOf(base) ?? base, realOf(start) ?? start]
    return (found, isLink) => (isLink ? judge(base, found, { own }) : verdict([[base, found], [realBase, path.join(realStart, path.relative(start, found))]], own, ofData, ofState))
  }

  /** Whether the keys are right in this folder or its `.sircode`. */
  async function holdsKeys(folder) {
    for (const name of ['local-key', 'secrets.json', 'secrets-key', 'own-tools.json']) {
      for (const place of [folder, path.join(folder, '.sircode')]) {
        const file = path.join(await realpath(place).catch(() => place), name)
        if (isKeyFile(file) && (await lstat(file).catch(() => null))) return true
      }
    }
    return false
  }

  /** Whether one of the app's own folders is this one or in it, at any depth. */
  async function holds(target, { withState = true } = {}) {
    const real = realOf(target) ?? target
    if (await holdsKeys(real)) return true
    return [keys, data, ...(withState ? [state] : [])].some((folder) => both(folder).some((each) => within(real, each) || within(target, each)))
  }

  /**
   * A folder that a phone names, against those the computer knows: 'known' for
   * one of them and for a folder below one, 'own' for a place of the app and a
   * folder around one, else 'unknown'. What counts is where it really is.
   */
  async function judgeNamed(folder, known) {
    if (!path.isAbsolute(folder)) return 'unknown'
    const target = path.resolve(folder)
    // Looking at a network share hands it the person's Windows login.
    const isShare = (file) => process.platform === 'win32' && /^[\\/]{2}/.test(file)
    const bases = known.filter((base) => path.isAbsolute(base)).map((base) => path.resolve(base)).filter((base) => !isShare(base) || within(base, target))
    if (isShare(target) && !bases.some((base) => within(base, target))) return 'unknown'
    const real = realOf(target)
    if (real === null) return 'unknown'
    if (judge(path.parse(target).root, target, { own: false }) !== 'free') return 'own'
    const reals = [...new Set(bases.map(realOf))].filter((base) => base !== null)
    if (reals.some((base) => path.relative(base, real) === '')) return 'known'
    if (!reals.some((base) => within(base, real)) || !statSync(real, { throwIfNoEntry: false })?.isDirectory()) return 'unknown'
    return (await holds(target)) ? 'own' : 'known'
  }

  /** What moving or deleting a target would take along, besides what `judge` says of it. */
  async function judgeTaking(base, target) {
    if (await holds(target)) return 'refused'
    const real = realOf(target) ?? target
    if (within(realOf(base) ?? base, real)) return 'free'
    const folders = [real]
    for (let index = 0; index < folders.length; index++) {
      if (index > MOST_FOLDERS) return 'asks'
      for (const child of await readdir(folders[index], { withFileTypes: true }).catch(() => [])) {
        if (/^\.sircode$/i.test(child.name)) return 'asks'
        if (child.isDirectory() && !SKIPPED.has(child.name)) folders.push(path.join(folders[index], child.name))
      }
    }
    return 'free'
  }

  /**
   * Whether a command line could reach the app's data folder or the server's
   * state, or goes through a link to the keys in a `.sircode`. One that names
   * `.sircode` is judged by keysFolder.ts. `from` is where the shell may be:
   * `at` has the folders, `past` those it was in before; the answer has it for
   * the next line.
   */
  function judgeLine(line, from) {
    const guarded = unique([...both(data), ...both(state)]).map((folder) => partsOf(slashed(folder)))
    const home = both(keys).map((folder) => partsOf(slashed(folder)))
    const isSteering = (view) => home.some((names) => STEERS.test(view.slice(names.length).join('/')) && restOf(view.slice(0, names.length), names)?.length === 0)
    let at = unique(from.at)
    let past = from.past ?? []
    let asks = false
    /** How many commands were read, for the test that this stays in step with the length of the line. */
    let steps = 0
    let readsStore = false
    let [lookups, moves] = [0, 0]
    const reals = new Map()
    /** Where a path really is, or the path itself when that cannot be told or too many were looked up. */
    const real = (file) => {
      if (!reals.has(file)) {
        if (reals.size >= MOST_LINKS) return file
        reals.set(file, realOf(file) ?? file)
      }
      return reals.get(file)
    }
    /** Whether anything is there by that name; without it there is no link to follow. */
    const known = new Map()
    const isThere = (file) => {
      if (!known.has(file)) known.set(file, known.size < MOST_NAMES && Boolean(statOf(file)))
      return known.get(file)
    }

    const [text, heredocs] = withoutHeredocs(line.replace(/([\\^`])\r?\n/g, (whole, sign, start) => (joinsNext(sign, line.slice(Math.max(line.lastIndexOf('\n', start) + 1, start - 300), start)) ? '' : whole)).replace(/\$env:(?=\w)/gi, '$').replace(/\$\{(\w+)\}(?!\w)/g, '$$$1'))
    const handedOn = HANDED_ON.test(text.replace(/(?<=^|\s)#[^\n]*|^\s*@?(?:rem|::)\s[^\n]*/gim, (comment) => comment.replace(/["']/g, '')).replace(/"[^"]*"|'[^']*'/g, '""'))

    /** What the line gives its variables, else what a program of ours starts with. */
    const given = new Map()
    for (const [, name, value, each, list] of text.matchAll(GIVEN)) {
      const values = name ? [value.replace(/^["']|["']$/g, '')] : list.split(/[\s"'(),]+/).filter(Boolean)
      const key = (name ?? each).toLowerCase()
      given.set(key, [...(given.get(key) ?? []), ...values].slice(0, MOST_VALUES))
    }
    const valuesOf = (name) => (/^(?:PWD|CD)$/i.test(name) ? unique([...at, ...past]) : [valueOf(name), ...(given.get(name.toLowerCase()) ?? [])].filter((value) => value !== undefined)).slice(0, MOST_VALUES)
    const filled = (word) => {
      if (!/[$%]/.test(word) || word.length > 10_000) return [word]
      const texts = new Set()
      for (let round = 0, most = 1; round < most; round++) {
        let now = word
        for (let deep = 0; deep < 3 && /[$%]/.test(now) && now.length < 10_000; deep++)
          now = now.replace(VARIABLE, (whole, one, two) => {
            const values = valuesOf(one ?? two)
            most = Math.max(most, values.length)
            return values.length ? values[round % values.length] : whole
          })
        texts.add(slashed(now))
      }
      return texts
    }
    // Git Bash writes a drive as /c/.
    const spelledOut = (file) => (path.sep === '\\' ? file.replace(/^\/([a-z])(?=\/|$)/i, '$1:') : file).replace(/^~(?=\/|$)/, slashed(os.homedir()))
    const isFixed = (file) => /^(?:\/|[A-Za-z]:)/.test(file)

    /**
     * The paths a written one stands for, wildcards looked up, each with where it
     * really leads. The system follows each link before the `..` after it, `cd`
     * takes the `..` first.
     */
    const leadsTo = (full) => {
      const start = /^(?:[A-Za-z]:)?\/+/.exec(full)?.[0]
      if (!start || full.includes('\0')) return []
      let ends = [[start, start]]
      let plain = []
      const walk = () => {
        if (plain.length) ends = ends.map(([name, end]) => [path.join(name, ...plain), real(path.join(end, ...plain))])
        plain = []
      }
      for (const part of full.slice(start.length).split(/\/+/)) {
        if (!part || part === '.') continue
        if (part !== '..' && !WILD.test(part)) {
          plain.push(part)
          continue
        }
        walk()
        if (part === '..') ends = ends.map((pair) => pair.map((each) => path.dirname(each)))
        else
          ends = ends.flatMap(([name, end]) => {
            if (lookups++ >= MOST_LOOKUPS) return []
            try {
              const found = readdirSync(end).filter((each) => isName(part, each) && (!each.startsWith('.') || part.startsWith('.')))
              return found.slice(0, MOST_LINKS).map((each) => [path.join(name, each), real(path.join(end, each))])
            } catch {
              return []
            }
          }).slice(0, MOST_LINKS)
      }
      walk()
      if (!WILD.test(full)) ends.push([path.resolve(full), real(path.resolve(full))])
      return ends
    }

    const folderParts = new Map()
    const partsAt = (folder) => {
      if (!folderParts.has(folder)) folderParts.set(folder, partsOf(folder))
      return folderParts.get(folder)
    }
    /** Whether a path seen from these folders is in a place, and what is left of the way to each it is above. */
    const look = (file, dirs, quoted = false) => {
      const whole = spelledOut(file)
      const above = []
      let steering = false
      for (const dir of isFixed(whole) ? [''] : dirs) {
        const base = slashed(dir)
        const full = dir ? `${base}/${whole}` : whole
        const before = dir ? partsAt(base) : []
        const parts = whole.includes('..') ? partsOf(full) : [...before, ...partsOf(whole)]
        const own = before.length
        // In quotes, a wildcard at the start is a pattern unless it has some letters of a name.
        if (quoted && WILD.test(parts[own] ?? '') && !/\w.*\w/.test(parts[own])) continue
        const views = [parts]
        const variable = parts.findIndex((part) => /[$%]\w/.test(part))
        if (variable >= 0) {
          // Unknown where that is, but not what is behind it.
          if (guarded.some((names) => parts.slice(variable + 1).some((part) => isName(part, names.at(-1)) && /\w{3}/.test(part)))) return { in: true, above, steering }
        } else if (!dir || WILD.test(whole) || /^\.\.?(?:\/|$)/.test(whole) || isThere(path.join(dir, whole.split('/')[0]))) {
          for (const [name, end] of leadsTo(full)) {
            views.push(partsOf(slashed(end)))
            if (belowKeys(end) === 0 && belowKeys(name) !== 0) return { in: true, above, steering }
          }
        }
        if (views.some(isSteering)) steering = true
        for (const view of views) for (const names of guarded) {
          const rest = restOf(view, names)
          if (rest?.length === 0) return { in: true, above, steering }
          if (rest) above.push(rest)
        }
      }
      return { in: false, above, steering }
    }
    const leadsIn = (file, dirs, quoted) => [...filled(file)].some((each) => look(each, dirs, quoted).in)
    /** The same for a whole argument that is taken along. */
    const above = (args, dirs) => args.flatMap(({ values }) => values).flatMap(spellings).flatMap((each) => [...filled(each)]).flatMap((each) => look(each, dirs).above)

    /** Whether one of these paths steers every chat. */
    const changes = (files, dirs) => files.flatMap(spellings).flatMap((each) => [...filled(each)]).some((each) => look(each, dirs).steering)

    /** Where a shell in these folders is after a `cd` there. When that is not sure, it may also have stayed. */
    const move = (dirs, to, sure = false) =>
      unique(dirs.flatMap((dir) => {
        const folders = spellings(to).flatMap((each) => [...filled(each)]).map((each) => path.resolve(dir, spelledOut(each)))
        const there = folders.filter(isFolder)
        const next = there.length ? there : folders
        return [...next, ...next.map(real), ...(sure && there.length ? [] : [dir])]
      })).slice(0, MOST_FOLDERS_AT)

    const judgeStep = (words, { sure, deep, found = 0 }) => {
      steps++
      const comment = words.findIndex(({ raw }) => raw.startsWith('#'))
      let first = words.findIndex(({ bare, target }) => !target && !BEFORE.test(bare))
      // `for x in a`: what follows may be a command, `$(...)` or not.
      if (first >= 0 && words[first + 1]?.bare === 'in') first += 2
      const behind = words.slice(first + 1, comment < 0 ? undefined : comment).filter(({ target }) => !target)
      let command = first < 0 ? '' : nameOf(words[first]?.bare ?? '')
      // `cd..` and `cd\a`
      const joined = /^(?:cd|chdir)(?=[.\\/])/i.exec(words[first]?.bare ?? '')?.[0]
      if (joined) {
        command = 'cd'
        behind.unshift({ open: words[first].open.slice(joined.length) })
      }
      if (READS_STORE.test(command) || (/^security$/i.test(command) && behind.some(({ bare }) => SECURITY.test(bare))) || (!SAYS.test(command) && words.some(({ raw }) => STORE_CALL.test(raw)))) readsStore = true
      const isOption = (text) => /^-/.test(text) || (/^(?:robocopy|xcopy|copy|move|rd|rmdir|del|erase|dir|cd|chdir)$/i.test(command) && /^\/[a-z?-]{1,4}(?::.*)?$/i.test(text))
      const given = argumentsOf(behind, isOption)
      const options = given.flatMap(({ option }) => option ?? [])
      const has = (pattern) => options.some((each) => pattern.test(each))
      /** Without options, and without what stands behind one that has a value of its own. */
      const args = (own) => given.filter(({ option, of }, index) => !option && !of && !own?.test(given[index - 1]?.option ?? ''))
      /** What is written with its option, as in `-Path:a`. */
      const named = (own) => given.filter(({ of }) => of && !NOT_TAKEN.test(of) && !own?.test(of))

      // Some work in another folder than the shell.
      const elsewhere = given.filter(({ option }, index) => !option && WORKS_IN.test(given[index - 1]?.option ?? ''))
      const dirs = elsewhere.reduce((folders, { values }) => move(folders, values[0] ?? '.'), at)
      for (const { raw, wild } of words) {
        if (asks) break
        for (const piece of piecesOf(raw)) if (leadsIn(piece, dirs, !wild)) asks = true
      }

      // `bash -c "..."` is a line of its own; other quoted texts are not.
      const shell = words.findIndex(({ bare }) => SHELLS.test(nameOf(bare)))
      if (deep < 3 && (RUNS_TEXT.test(command) || (shell >= 0 && words.slice(shell + 1).some(({ bare }) => /^(?:-\w*c|-command|\/[ck])$/i.test(bare))))) {
        const outside = [at, past]
        for (const { raw } of words) {
          const [, double, single] = /^"([^]*)"$|^'([^]*)'$/.exec(raw) ?? []
          if (/\s/.test(double ?? single ?? '')) judgeSteps(double?.replace(/\\(?=["$`])/g, '') ?? single, deep + 1)
        }
        if (!RUNS_TEXT.test(command)) [at, past] = outside
      }

      /** The folders of `find`, which stand before its first test. */
      const foundIn = () => {
        let start = 0
        while (/^-(?:[HLP]|O\d*|D)$/.test(given[start]?.option ?? '')) start += given[start].option === '-D' ? 2 : 1
        const end = given.findIndex(({ option, values }, index) => index >= start && (option || /^[(!\\]/.test(values[0] ?? '')))
        return given.slice(start, end < 0 ? undefined : end)
      }
      const recursive = has(/^-\w*r|^--recursive$|^\/s$/i)
      let taken = []
      if (CARRIES.test(command)) {
        const [files, more] = [args(TO), named(TO)]
        taken = above([...more, ...(files.length + more.length > 1 && !has(TO) ? files.slice(0, -1) : files)], dirs)
      } else if (TAKES.test(command)) taken = above([...args(), ...named()], dirs)
      else if (/^tar$/i.test(command)) {
        // Unpacking takes nothing along.
        const unpacks = has(/^--(?:extract|get|list)$|^-\w*[xt]\w*$/) || /^\w*[xt]\w*$/.test(given[0]?.values[0] ?? '')
        if (!unpacks) taken = above([...args(WORKS_IN), ...named(WORKS_IN)], dirs)
      } else if (GREP.test(command) && (recursive || /^rg$/i.test(command))) {
        const found = args(VALUED)
        const files = has(/^-\w*[ef]$|^--(?:regexp|file|files)$/) ? found : found.slice(1)
        // rg leaves names with a dot out.
        const hidden = !/^rg$/i.test(command) || has(/^(?:-\w*u|--hidden|-\.)/)
        taken = above(files.length ? files : [HERE], dirs).filter((rest) => hidden || !rest.some((name) => name.startsWith('.')))
      } else if (LISTS.test(command) && handedOn && (recursive || /^(?:find|fd|fdfind)$/i.test(command))) {
        const files = /^find$/i.test(command) ? foundIn() : [...args(), ...named()]
        taken = above(files.length ? files : [HERE], dirs)
      }
      if (taken.length) asks = true

      // What it writes to, moves or deletes; what is copied is only read.
      let written = words.filter(({ target }) => target === 'out').map(({ bare }) => bare)
      const allOf = (own) => [...named(own), ...args(own)].flatMap(({ values }) => values)
      if (CARRIES.test(command)) {
        const files = args(TO).flatMap(({ values }) => values)
        const behindTo = given.filter(({ of }, index) => TO.test(of ?? given[index - 1]?.option ?? '')).flatMap(({ values }) => values)
        const to = behindTo.length ? behindTo : files.slice(-1)
        const from = [...named(TO).flatMap(({ values }) => values), ...files]
        written.push(...to, ...to.flatMap((folder) => from.map((each) => `${folder}/${path.posix.basename(slashed(each))}`)))
        if (MOVES.test(command)) written.push(...from)
      } else if (REMOVES.test(command) || WRITES.test(command) || (/^sed$/i.test(command) && has(/^-[A-Za-z]*i|^--in-place/))) written.push(...allOf(CONTENT))
      else if (/^find$/i.test(command)) {
        const folders = unique((foundIn().length ? foundIn() : [HERE]).flatMap(({ values }) => values))
        if (has(/^-delete$/)) written.push(...folders)
        given.forEach(({ option }, index) => FIND_WRITES.test(option ?? '') && written.push(...(given[index + 1]?.values ?? [])))
        // What it runs is a command too, with the folder for the files in it.
        const outside = [at, past]
        for (let index = 0; index < words.length; index++) {
          if (!FIND_RUNS.test(words[index].bare)) continue
          let end = index + 1
          while (end < words.length && !/^\\?;$/.test(words[end].bare) && !(words[end].bare === '+' && words[end - 1].bare === '{}')) end++
          const run = words.slice(index + 1, end)
          // Those inside belong to the command that is run, which reads them once.
          index = end
          if (found >= MOST_FINDS || folders.length > MOST_VALUES) {
            asks = true
            break
          }
          judgeStep(run.flatMap((word) => (word.bare.includes('{}') ? folders.map((folder) => ({ ...word, raw: word.raw.replace('{}', () => folder), bare: word.bare.replace('{}', () => folder), open: word.open.replace(/[{\u0002][}\u0003]/, () => folder) })) : [word])), { sure: false, deep, found: found + 1 })
        }
        ;[at, past] = outside
      } else if (/^tar$/i.test(command) && has(/^--(?:extract|get)$|^-\w*x\w*$/) || (/^tar$/i.test(command) && /^\w*x\w*$/.test(given[0]?.values[0] ?? ''))) written.push(...dirs)
      if (!asks && written.length && changes(written, dirs)) asks = true

      if (GOES_BACK.test(command) || (GOES.test(command) && given.at(-1)?.option === '-')) at = unique([...past, ...at]).slice(0, MOST_FOLDERS_AT)
      else if (GOES.test(command) && moves++ < MOST_MOVES) {
        const before = at
        at = move(at, [...named(), ...args()].at(-1)?.values[0] ?? '~', sure)
        past = unique([...before, ...past]).slice(0, MOST_FOLDERS_AT)
      }
    }

    const judgeSteps = (script, deep) => {
      const plain = !UNSURE.test(script.replace(/"[^"]*"|'[^']*'/g, '').replace(/\$\w+/g, ''))
      for (const command of cutLine(script)) judgeCommand(command, plain, deep)
    }
    const judgeCommand = ({ words, inner, before, after }, plain, deep) => {
      // What is put in runs first, in a shell of its own.
      const outside = [at, past]
      for (const each of inner) judgeCommand(each, false, deep)
      ;[at, past] = outside
      judgeStep(words, { sure: plain && /^[;\n]+$/.test(before) && !/^(?:\||&)$/.test(after), deep })
    }

    // A shell that is in one of the places asks whatever it does.
    asks = at.some((dir) => look(dir, ['']).in)
    judgeSteps(text, 0)
    if ((readsStore || STORE_CALL.test(heredocs)) && OWN_ENTRIES.test(line.replace(/["'`^\\]/g, ''))) asks = true
    if (!asks && heredocs) for (const piece of piecesOf(heredocs)) if (leadsIn(piece, at, true)) asks = true
    return { asks, from: { at, past }, steps }
  }

  return { judge, judgeBelow, judgeNamed, steers, holds, judgeTaking, judgeLine }
}
