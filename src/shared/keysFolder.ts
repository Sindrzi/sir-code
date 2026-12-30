// Whether a command line could reach the app's own keys in a `.sircode` folder.
// The Worker asks this before a command runs, and the desktop service before a
// line goes to a terminal, whose folder it remembers.
//
// One rule: a line that names `.sircode`, or starts below it and goes up, is
// free only when every sign in it is understood and no way up can end at
// `.sircode`. A line that starts below it and names neither is free unless its
// signs could turn into a way up. It is a net for command lines, no wall: a
// line, script or program that computes the path while it runs is not seen.
// That is accepted, and not to be chased with more rules.

/**
 * How far below `.sircode` a command starts, at least. Null when it is
 * somewhere else; 0 when it is, or could be, in the folder itself.
 */
export type Below = number | null
export type KeysVerdict = { asks: boolean; below: Below }

/** A line that touches the folder is not read further than this. */
const LONGEST = 10_000

/** Quotes and signs that a shell drops: .sir"c"ode, .sir\code, .sir^code. */
const DROPPED = /["'`^\u2018-\u201f]/g
/** `$""` and `$''` are only quotes. */
const EMPTY_SIGN = /\$(?=["'])/g
/** The folder, its keys, and the desktop app's own sign-ins. */
const NAMED = /\.sircode|sircod~\d|\b(?:secrets-key|local-key)\b|\b(?:chatgpt-auth|search-apis)\.json|\bpreview-token\b/i

const looksLike = (glob: string) => {
  // Longer than any spelling of the name, or slow to try: this only decides whether to ask.
  if (glob.length > 100 || glob.split('*').length > 4) return true
  const pattern = glob.replace(/\[[^\]]*\]|\{[^}]*\}/g, '?').replace(/[^\w.*?]/g, '').replace(/\./g, '\\.').replace(/\*+/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${pattern}$`, 'i').test('.sircode')
}

/** The files with the keys in that folder. */
const KEY_FILES = ['local-key', 'secrets.json', 'secrets-key', 'mcp.json', 'mcp-tools.json', 'own-tools.json']
/** A part of a path as a pattern for names, or null when it is no wildcard. */
const patternOf = (part: string) =>
  !/[*?[]/.test(part) ? null : part.length > 100 || part.split('*').length > 4 ? /^/ : new RegExp(`^${part.replace(/\[[^\]]*\]/g, '?').replace(/[^\w.*?-]/g, '').replace(/\./g, '\\.').replace(/\*+/g, '.*').replace(/\?/g, '.')}$`, 'i')
const isKeyName = (part: string) => {
  const pattern = patternOf(part)
  return KEY_FILES.some((name) => (pattern ? pattern.test(name) : name === part.toLowerCase()))
}
const letters = (part: string) => part.replace(/\[[^\]]*\]/g, '').replace(/\W/g, '').length

/** `*sircode/x`, `.*\/secrets.json`: wildcards for the folder, with what follows them. */
function wildcards(line: string): boolean {
  const parts = line.split(/([/\s;|&<>(),=]+)/)
  return parts.some((part, index) => {
    const pattern = patternOf(part)
    if (!pattern?.test('.sircode')) return false
    if (/sirc/i.test(part)) return true
    if (!parts[index + 1]?.startsWith('/')) return false
    const next = parts[index + 2] ?? ''
    // `**/*.json` and `packages/*/*.json` are too common to be about the keys.
    return isKeyName(next) && (part.startsWith('.') || !patternOf(next) || letters(next.replace(/\.json$/i, '')) > 2 || letters(part) > 2)
  })
}

/** Whether a text names the folder or its keys in any of the usual spellings. */
function mentions(text: string): boolean {
  const plain = text.replace(/[\\^`]\r?\n/g, '').replace(EMPTY_SIGN, '').replace(DROPPED, '')
  // sh drops a backslash, Windows takes it for a separator.
  return [plain.replace(/\\/g, ''), plain.replace(/\\/g, '/')].some((line) => {
    if (NAMED.test(line)) return true
    const list = line.indexOf('.{')
    if (list >= 0 && /sircode/i.test(line.slice(list))) return true
    if (wildcards(line)) return true
    return [...line.matchAll(/(?:^|[\s/=:~])(\.[[{?s][\w*?[\]{},!-]*)/gi)].some(([, glob]) => /[*?[{]/.test(glob) && looksLike(glob))
  })
}

const FOLDER = /^\.sircode$/i
/** What may follow `.sircode`: results, artifacts, plans, worktrees, notes. */
const OTHER_PART = /^(?!local-key|secrets|mcp|own-tools)[\w-]+(?:\.local)?(?:\.md)?$/i
const partsOf = (path: string) => path.split(/[\\/]+/).filter((part) => part && part !== '.')

/** How far below `.sircode` a plain path ends, or null when it could be about the keys. */
function depthOf(path: string): number | null {
  // The colon of a drive, and no other.
  const parts = partsOf(path.replace(/^[A-Za-z]:(?=[\\/])/, ''))
  let depth = 0
  for (const [index, part] of parts.entries()) {
    if (FOLDER.test(part)) {
      if (!OTHER_PART.test(parts[index + 1] ?? '')) return null
      depth = parts.length - index - 1
    } else if (!/^[\w .@+*~-]+$/.test(part) || part.includes('..') || /[ .]$/.test(part) || /^\..*[*?]/.test(part) || (depth > 0 && part.includes('~'))) return null
  }
  return depth || null
}

/** Signs that make a shell put in, or run, something else than what is written. */
const SIGNS = /[$%^`!\u2018-\u201f]|[^\P{Cc}\t\r\n]/u
/** Words that go up without two dots. */
const UP = /dirname|split-path|(?:\.|(?<![\w-])-)(?:ps)?parent(?:path)?(?![a-z])|getparent|pardir|getdirectoryname/i
/** Words that repeat a step, give a command another name, or lead a name elsewhere. */
const AGAIN = /^(?:for|foreach|foreach-object|forfiles|while|until|do|repeat|function|alias|doskey|set-alias|new-alias|sal|nal|eval|iex|invoke-expression|xargs|parallel|-exec|-execdir|-ok|-okdir|ln|mklink|junction|symboliclink|hardlink)$/i
/** Commands that never move the shell, and name each file by itself. */
const FILES = /^(?:cat|type|gc|get-content|more|less|head|tail|ls|dir|gci|get-childitem|gi|get-item|test-path|copy|cp|cpi|copy-item|move|mv|mi|move-item|del|erase|rm|ri|remove-item|ren|rename-item|md|mkdir|rmdir|rd|touch|stat|wc|diff|fc|cmp|echo|grep|rg|findstr|select-string|sort|tee)$/i
/** Programs: they do not move the shell either, but one of their options may move them. */
const PROGRAMS = /^(?:git|gh|find|sed|node|bun|bunx|npm|npx|pnpm|yarn|deno|python3?|py|pip3?|tsc|eslint|prettier|cargo|go|make|cmake|dotnet|java|tar)$/i
const MOVE = /^(?:cd|chdir|pushd|sl|set-location|push-location)$/i

/** One word of a command line, with its quotes as written. */
type Word = { raw: string; quoted: boolean }
/** `sign` is what stands before it. */
type Step = { words: Word[]; sign: string }

/** The commands of a line and their words; null when a sign is not plainly text or a separator. */
function stepsOf(text: string): Step[] | null {
  const steps: Step[] = [{ words: [], sign: ';' }]
  let raw = ''
  let quote = ''
  const endWord = () => {
    if (!raw) return
    const whole = /^(["'])([^"']*)\1$/.exec(raw)
    steps.at(-1)!.words.push(whole ? { raw: whole[2], quoted: true } : { raw, quoted: false })
    raw = ''
  }
  for (let at = 0; at < text.length; at++) {
    const sign = text[at]
    if (sign === '\\' && /["'\s]/.test(text[at + 1] ?? '')) return null
    if (quote) {
      raw += sign
      if (sign === quote) quote = ''
    } else if (sign === '"' || sign === "'") {
      raw += sign
      quote = sign
    } else if (/[()[\]{}]/.test(sign)) return null
    else if (/[;&|\r\n]/.test(sign)) {
      endWord()
      const twice = (sign === '&' || sign === '|') && text[at + 1] === sign
      if (twice) at++
      steps.push({ words: [], sign: twice ? sign + sign : sign })
    } else if (/[\s<>]/.test(sign)) endWord()
    else raw += sign
  }
  endWord()
  return quote ? null : steps
}

/** How far up a plain relative path goes on its way; 0 for a word without a way up, null when it is not plain. */
function climb({ raw }: Word): number | null {
  const steps = raw.split(/[\\/]+/)
  const dropped = raw.replace(/[\\"']/g, '')
  const ups = steps.filter((part) => part === '..').length
  // `.\./` is one step up in sh, and `"."./` in every shell.
  if (dropped.split('/').filter((part) => part === '..').length > ups) return null
  if (!raw.includes('..')) return dropped.includes('..') || steps.some((part) => /^[. ]+$/.test(part) && part !== '.' && steps.length > 1) || /^\.[^\\/]*[*?]/.test(raw) || /[\\/]\.[^\\/]*[*?]/.test(raw) ? null : 0
  // main..topic names commits, not a folder.
  if (/^[\w@][\w@~/-]*\.{2,3}[\w@][\w@~/-]*$/.test(raw) && !ups) return 0
  let level = 0
  let most = 0
  for (const [index, part] of steps.entries()) {
    if (part === '..') most = Math.max(most, --level * -1)
    else if (part === '.' || (!part && index === steps.length - 1)) continue
    else if (!/^[\w.@+-]+$/.test(part) || part.includes('..')) return null
    else level++
  }
  return most
}

/** `..` as a part of a path, also `cd..` and `x../`. */
const TWO_DOTS = /(?:^|[^\w.])\.\.(?=$|[^\w.])|\b(?:cd|chdir|pushd|dir|type)\.\.|\w\.\.\//i
/** Text that is cut, and can so become two dots or a folder above. */
const CUT = /\$\{(?!#?\w+(?:\[[@*\w]\])?(?::[-=+?][\w/ -]*)?\})|[%!]\w+:(?:~|[^%!\s]*=[^%!]*[%!])|%~[a-z]*p|\\(?:x2e|u0*2e|u\{0*2e|0?56|N\{)|\[char\]|\.\s*\*\s*\d|\+=\s*\./i
/** Where the shell is, and what could cut it. */
const PLACE = /\bpwd\b|get-location|%cd%|\bcwd\b|resolve-path|show-toplevel|git-common-dir|worktree list|[`(]\s*ls\s+-\w*a/i
const CUTTER = /\b(?:sed|cut|awk|perl|tr|expr|rev(?!-)|substring|split|replace|remove|trim\w*)\b|\bgrep\s+-\w*o|\b(?:head|tail)\b|\[\d*\.\./i
/** Words that decode a text or stand for a folder above: `.Parent` and `-Parent`, not the plain word or `--no-parent`. */
const ABOVE = /base64|xxd|dirname|split-path|getdirectoryname|pardir|psparent|realpath|getparent|(?:\.|(?<![\w-])-)parent(?:path)?(?![a-z])/i
/** Signs that put what a command prints, or a variable, into a path. Without one such a word is only searched for or printed. */
const PUTS_IN = /[$`(%|]/
const MOVES_BY_SIGN = /(?:^|[\s;&|({"'`])(?:cd|chdir|pushd|sl|set-location|push-location)(?![\w-])[^;&|\n]*[$%`!*?[{]/i

/** Stand for a sign that could be a dot, a sign with a dot in it, and anything else. */
const [MAYBE, DOTTED, OTHER] = ['\u0001', '\u0002', '\u0003']
const VARIABLE = /\$\{[^{}\s]*\}|\$env:\w+|\$\w+|\$[?#@*!$-]|%\w+%|!\w+!|%%?[\d.]*\w|\{\d*\}|[*?]+/gi
const LONE_DOT = /(?:^|[\s/=:|<(,])\.(?=$|[\s/;|),])/
/** Whether signs in the text could turn into `..`: `.$x.`, `{.,x}.`, `.*`, and `$d$d` where a dot stands alone. */
function dotsFromSigns(text: string): boolean {
  let line = text
    .replace(EMPTY_SIGN, '')
    .replace(/["'\u2018-\u201f]/g, '')
    // `[^a]` before the ^ goes, which cmd drops.
    .replace(/\[([^\]\s]*)\]/g, (_, set: string) => (/^(?:\w-\w|\w)*$/.test(set) ? OTHER : MAYBE))
    .replace(/\^/g, '')
    // bash's own wildcards: @(.|x), !(a)
    .replace(/[@?!+*]\(([^()\s]*)\)/g, (sign, set: string) => (set.includes('.') ? DOTTED : sign.startsWith('!') ? MAYBE : OTHER))
  const texts: string[] = []
  /** What a command puts in. With a lone dot in it, it may make a whole path: `$(echo xx | sed s/x/./g)/a`, also by way of a variable. */
  const put = (_: string, inner: string, slash: string, at: number, whole: string) => {
    texts.push(inner)
    const name = /(\w+)=$/.exec(whole.slice(Math.max(0, at - 100), at))?.[1]
    const beforeSlash = slash || (name && (whole.includes(`$${name}/`) || whole.includes(`\${${name}}/`)))
    return (beforeSlash && LONE_DOT.test(inner) ? DOTTED + DOTTED : MAYBE) + slash
  }
  line = line.replace(/`([^`]*)`(\/?)/g, put).replace(/`/g, '')
  // From the inside out; one that is never closed or too deep stays as it is.
  for (let round = 0; round < 10 && line.includes('$('); round++) line = line.replace(/\$\(([^()]*)\)(\/?)/g, put).replace(/(?<!\$)\(([^()$]*)\)/g, `${OTHER}$1${OTHER}`)
  texts.push(line)
  line = texts.join('\n').replace(VARIABLE, MAYBE)
  for (let round = 0; round < 10 && line.includes('{'); round++)
    line = line.replace(/\{([^{}\s]*)\}/g, (_, inner: string) => {
      const dots = inner.split(',').filter((each) => /^[.\u0001\u0002]*$/.test(each))
      return dots.some((each) => /[.\u0002]/.test(each)) ? DOTTED : dots.length ? MAYBE : OTHER
    })
  const alone = LONE_DOT.test(line)
  return line.split(/[\s/;|&<>=:]+/).some((part) => {
    // Brackets, commas and plus signs only join.
    const plain = part.replace(/[(){},+$]/g, '')
    if (plain === '..') return true
    return plain.length > 1 && /^[.\u0001\u0002]+$/.test(plain) && !/^\.+$/.test(plain) && (alone || /[.\u0002]/.test(plain))
  })
}

/** Whether a line that starts below the folder and names neither it nor `..` could go up all the same. */
const couldGoUp = (text: string) => CUT.test(text) || CUT.test(text.replace(DROPPED, '')) || (ABOVE.test(text) && PUTS_IN.test(text)) || (PLACE.test(text) && CUTTER.test(text)) || MOVES_BY_SIGN.test(text) || dotsFromSigns(text.replace(/\\/g, '')) || dotsFromSigns(text.replace(/\\(?=[()])/g, '').replace(/\\/g, '/'))

/**
 * The line without the `..` and `$name.` that are only words of a quoted text,
 * as in a commit message, and how many there were. Whoever runs such a text
 * goes up one folder for each at most, so there have to be fewer than `below`.
 */
function withoutProse(text: string, below: number): { text: string; ups: number } {
  let ups = 0
  const rest = text.replace(/"[^"]*"|'[^']*'/g, '')
  if (rest.split(/[\s;&|(){}]+/).some((word) => AGAIN.test(word))) return { text, ups: 0 }
  const plain = text.replace(/"[^"]*"|'[^']*'/g, (quoted) =>
    !/\s/.test(quoted.slice(1, -1).trim()) || /[;&|<>`\\(){}\r\n]/.test(quoted)
      ? quoted
      : quoted.replace(/(?<=^.|\s)(?:\.\.|\$\w+\.)(?=\s|.$)/g, () => {
          ups++
          return 'x'
        }),
  )
  return ups < below ? { text: plain, ups } : { text, ups: 0 }
}

/** What stands before a message of git, and before the name of a test. */
const MESSAGE = /^\s*git\s(?:[^]*\s)?(?:commit|tag|stash|merge|notes)\s(?:[^]*\s)?-\w*m\s*$/i
const TEST_NAME = /^\s*(?:bunx?|npx|npm|pnpm|yarn|vitest|jest)\s[^]*\s-t\s*$/i
/** Quoted texts in which PowerShell sees no other end: it takes a curly quote for a straight one of its kind. */
const WHOLE = /"[^"\u201c-\u201f]*"|'[^'\u2018-\u201b]*'/g
/** The line with each message and name of a test as one plain word: no shell and no program takes them for a path. */
function withoutMessages(text: string): string {
  if (!/\s-\w*[mt]\s*["']/.test(text) || text.length > LONGEST || /[\\`^]["']/.test(text) || /[\u2018-\u201f]/.test(text.replace(WHOLE, ''))) return text
  /** The command so far, without what is quoted in it. */
  let command = ''
  return text.replace(/("[^"]*"|'[^']*')|[^"']+|["']/g, (piece, quoted?: string) => {
    if (!quoted) {
      command = (command + piece).split(/[;&|\r\n(){}]/).at(-1)!
      return piece
    }
    // A name of a test with no space could be a path.
    const told = MESSAGE.test(command) || (TEST_NAME.test(command) && /\s/.test(quoted))
    command += 'x'
    // cmd does not take ' for a quote.
    const plain = quoted.startsWith('"') ? !/[$`\\]/.test(quoted) : !/[&|<>\\\r\n]/.test(quoted)
    return told && plain ? 'x' : piece
  })
}
/** The line with the variable of a loop over plain names as such a name: `for d in packages/*; do (cd "$d" && ...`. */
function withoutPlainLoops(text: string): string {
  const [loop, name] = /(?<![^\s;&|(])for\s+(\w+)\s+in((?:\s+[\w@][\w@*/-]*(?:(?<=[\w*])\.[\w*]+)*)+)\s*[;\n]/.exec(text) ?? []
  if (!name || new RegExp(`\\b${name}\\b\\s*(?:\\+?=|\\[)|(?:read|for|printf|declare|local|unset|mapfile|getopts)\\b[^;\\n]*\\b${name}\\b`).test(text.replace(loop!, ''))) return text
  const from = text.indexOf(loop!) + loop!.length
  return text.slice(0, from) + text.slice(from).replace(new RegExp(`\\$(?:${name}(?!\\w)|\\{${name}\\})`, 'g'), 'x')
}

/** A word of `onlyReads`, without its quotes, and whether it had some. */
type Plain = { text: string; quoted: boolean }

/** The parts of a pipe and their words, when every sign of the line is on the list here; else null. */
function plainPipe(line: string): Plain[][] | null {
  const parts: Plain[][] = [[]]
  const word = /[ \t]+|\|(?!\|)|2>\/dev\/null(?=[ \t|]|$)|\\;(?=[ \t|]|$)|"([\w .*?+@:=~\/;-]*)"(?=[ \t|]|$)|'([\w.*?+@:=~\/;-]*)'(?=[ \t|]|$)|(?:[\w.+@:=~\/-]+|\{\})(?=[ \t|]|$)/y
  while (word.lastIndex < line.length) {
    const [found, double, single] = word.exec(line) ?? []
    if (found === undefined) return null
    if (found === '|') parts.push([])
    else if (found.trim() && found !== '2>/dev/null') parts.at(-1)!.push({ text: found === '\\;' ? ';' : (double ?? single ?? found), quoted: (double ?? single) !== undefined })
  }
  return parts.every((part) => part.length && !part[0].quoted) ? parts : null
}

/** A path as it is written: in the home folder, from the root or in the shell's folder, and never up. */
const isPath = ({ text, quoted }: Plain) => !quoted && /^(?:~?\/)?[\w.@+][\w.@+-]*(?:\/[\w.@+-]+)*\/?$/.test(text) && !text.includes('..')
const isItself = (word: Plain) => isPath(word) && /(?:^|\/)\.sircode\/?$/i.test(word.text)
/** In a part of the folder that has no keys. */
const isDeep = (word: Plain) => isPath(word) && mentions(word.text) && depthOf(word.text) !== null

/** Tests of `find`, with what may stand behind them. */
const TESTS: Record<string, RegExp> = {
  '-name': /^[^-]/, '-iname': /^[^-]/, '-type': /^[dfl]$/, '-maxdepth': /^\d+$/, '-mindepth': /^\d+$/, '-size': /^[+-]?\d+[bcwkMG]?$/,
  '-mtime': /^[+-]?\d+$/, '-atime': /^[+-]?\d+$/, '-ctime': /^[+-]?\d+$/, '-mmin': /^[+-]?\d+$/, '-amin': /^[+-]?\d+$/, '-cmin': /^[+-]?\d+$/,
}
/** Commands that read what they are given, or the pipe, with their options; those of a second kind have a number behind them. */
const OPTIONS: Record<string, [RegExp, RegExp?]> = {
  sort: [/^-[bdfghinrRuVz]+$/], head: [/^-(?:q|n?\d+)$/, /^-[nc]$/], tail: [/^-(?:q|n?\d+)$/, /^-[nc]$/], wc: [/^-[lwcmL]+$/], grep: [/^-[acFEhHilLnoqsvwx]+$/, /^-[ABCm]$/], cat: [/^-n$/], cp: [/^-n$/],
}
/** What is left of a command's words behind its options; null when one of them is not on the list. */
function operands([name, ...words]: Plain[]): Plain[] | null {
  const [plain, numbered] = OPTIONS[name.text]
  let at = 0
  for (; words[at]?.text.startsWith('-'); at++) if (!plain.test(words[at].text) && !(numbered?.test(words[at].text) && /^\d+$/.test(words[++at]?.text ?? ''))) return null
  return words.slice(at)
}

/** Whether a `find` only prints names, or with `reads`, also what is in files of folders without keys. */
function findIsPlain([, ...words]: Plain[]): { reads: boolean; deep: boolean; zero: boolean } | null {
  let at = words.findIndex(({ text }) => text.startsWith('-'))
  if (at < 0) at = words.length
  const folders = words.slice(0, at)
  if (!folders.length || !folders.every((word) => isItself(word) || isDeep(word) || (isPath(word) && !mentions(word.text)))) return null
  const deep = folders.every(isDeep)
  let [reads, zero] = [false, false]
  for (; at < words.length; at++) {
    const { text } = words[at]
    if (text === '-print0') zero = true
    else if (text === '-exec') {
      const end = words.findIndex((word, index) => index > at && (word.text === ';' || (word.text === '+' && words[index - 1].text === '{}')))
      const run = words.slice(at + 1, end)
      const name = run[0]?.text
      const given = end > at && !run[0]?.quoted && /^(?:cat|cp|wc|grep|head)$/.test(name) ? operands(run) : null
      const [first, second] = given ?? []
      const isFine = name === 'cp' ? given?.length === 2 && first.text === '{}' && isPath(second) && !mentions(second.text) : name === 'grep' ? given?.length === 2 && first.text !== '{}' && second.text === '{}' : given?.length === 1 && first.text === '{}'
      if (!deep || !isFine) return null
      reads = true
      at = end
    } else if (Object.hasOwn(TESTS, text)) {
      if (!TESTS[text].test(words[++at]?.text ?? '')) return null
    } else if (text !== '-print') return null
  }
  return { reads, deep, zero }
}

/**
 * Whether the whole line only shows names in the folder, or files in a part of
 * it without keys. This is a list of what is allowed: a line with anything
 * else in it is judged like every other, and asks when in doubt.
 */
function onlyReads(text: string): boolean {
  const line = text.replace(/\r?\n$/, '')
  // Shown and nothing else, whatever it says; a key's name in it asks all the same.
  const said = /^[ \t]*echo[ \t]+"([^"$`\\%!\r\n\u2018-\u201f]*)"[ \t]*$/.exec(line)?.[1]
  if (said !== undefined) return said.split(/[\s<>|&;()]+/).every((word) => !mentions(word) || depthOf(word) !== null)
  const parts = plainPipe(line)
  if (!parts) return false
  const [first, ...rest] = parts
  if (first[0].text === 'ls') {
    const folders = first.slice(1).filter(({ text }) => !/^-[1aAFhlrRSt]+$/.test(text))
    if (!folders.every((word) => isItself(word) || isDeep(word) || (isPath(word) && !mentions(word.text)))) return false
  } else if (first[0].text === 'find') {
    const found = findIsPlain(first)
    if (!found) return false
    if (rest[0]?.[0].text === 'xargs') {
      const [, zero, ...run] = rest.shift()!
      const given = zero?.text === '-0' && /^(?:cat|wc|grep|head)$/.test(run[0]?.text) && !run[0].quoted ? operands(run) : null
      // The names come with a sign between them that no name has.
      if (!found.deep || found.reads || !found.zero || given?.length !== (run[0]?.text === 'grep' ? 1 : 0)) return false
    }
  } else return false
  // The rest only gets text: no file, and nothing that opens one.
  return rest.every((part) => /^(?:sort|head|tail|wc|grep)$/.test(part[0].text) && operands(part)?.length === (part[0].text === 'grep' ? 1 : 0))
}

/** What a command line does that starts `below` the folder, and where it can leave the shell. */
export function judgeKeys(line: string, below: Below = null): KeysVerdict {
  const text = withoutMessages(line)
  const named = mentions(text)
  if (named && below !== 0 && line.length <= LONGEST && onlyReads(line)) return { asks: false, below }
  if (!named && below === null) return { asks: false, below: null }
  const asks: KeysVerdict = { asks: true, below: 0 }
  if (!named && below !== 0 && text.length <= LONGEST) {
    const prose = withoutProse(withoutPlainLoops(text), below ?? 0)
    const plain = prose.text.replace(/[\\^`]\r?\n/g, '').replace(DROPPED, '')
    const up = TWO_DOTS.test(plain.replace(/\\/g, '')) || TWO_DOTS.test(plain.replace(/\\/g, '/'))
    // Without a way up it stays at least as deep.
    if (!up) return couldGoUp(prose.text) ? asks : { asks: false, below: (below ?? 0) - prose.ups }
  }
  if (below === 0 || text.length > LONGEST || SIGNS.test(text) || UP.test(text)) return asks
  const steps = stepsOf(text)
  if (!steps) return asks
  // `floor` is the least depth the shell can be at, whatever failed. `here` is
  // the depth when all steps joined by && so far worked.
  let floor: number | null = below
  let here: number | null = below
  let sure = true
  let found = false
  for (const { words, sign } of steps) {
    if (sign !== '&&') {
      here = floor
      // What follows `a || cd b &&` also runs where `cd b` did not.
      sure = !sign.startsWith('|')
    }
    const ups: number[] = []
    let start = here
    let into: number | null = null
    for (const word of words) {
      if (!word.quoted && AGAIN.test(word.raw)) return asks
      if (mentions(word.raw)) {
        const depth = depthOf(word.raw)
        const dropped = word.raw.replace(/\\/g, '')
        if (depth === null || (NAMED.test(dropped) && dropped !== word.raw && word.raw.includes('/') && depthOf(dropped) === null)) return asks
        into = Math.min(into ?? depth, depth)
        found = true
        continue
      }
      const up = climb(word)
      if (up === null) return asks
      ups.push(up)
    }
    const first = words[0]?.quoted ? '' : (words[0]?.raw ?? '')
    const files = FILES.test(first)
    if (into !== null) start = Math.min(start ?? into, into)
    if (start === null) continue
    const up = files ? Math.max(0, ...ups) : ups.reduce((sum, each) => sum + each, 0)
    if (up >= start) return asks
    if (files || PROGRAMS.test(first) || !words.length) continue
    // Anything else may have moved the shell.
    floor = Math.min(floor ?? start, start - up)
    const [, to] = words
    const deeper = MOVE.test(first) && words.length === 2 && into === null && up === 0 && !to.raw.includes('..') && /^[\w.@][\w.@\\/ -]*$/.test(to.raw)
    // sh reads `a\b` as one name.
    here = sure && deeper ? (here ?? floor) + partsOf(to.raw.replace(/\\/g, '')).length : floor
  }
  // Named across words, or in a way that no word shows.
  if (named && !found) return asks
  return { asks: false, below: floor }
}

/** How far below `.sircode` a folder is. 0 for the folder itself, a name of the keys, and every odd spelling. */
export function belowKeys(folder: string | null | undefined, cwd?: unknown): Below {
  const given = typeof cwd === 'string' ? cwd.trim() : ''
  if (given && mentions(given) && depthOf(given) === null) return 0
  // On Windows the file tools read "/src" as the chat's own src.
  const paths = /^(?:[\\/~]|[A-Za-z]:)/.test(given) ? [given, ...(/^\/(?!\/)/.test(given) ? [`${folder ?? ''}${given}`] : [])] : [`${folder ?? ''}/${given}`]
  const found = paths.map(depthIn).filter((below) => below !== null)
  return found.length ? Math.min(...found) : null
}

function depthIn(path: string): Below {
  const parts: string[] = []
  for (const part of partsOf(path)) {
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  const at = parts.findLastIndex((part) => FOLDER.test(part) || /^\.sircode[\s.:]/i.test(part))
  if (at < 0) return null
  return FOLDER.test(parts[at]) && OTHER_PART.test(parts[at + 1] ?? '') ? parts.length - at - 1 : 0
}
