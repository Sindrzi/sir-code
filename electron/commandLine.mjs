// Cuts a command line into commands and their arguments, for bash, PowerShell
// and cmd at once: which of them reads the line is not known. It decides nothing
// about what a line may do; protectedPlaces.mjs does.

/** Deeper than this, `$(` is only two signs. */
const DEEPEST = 20
/** What `$(...)` or `` `...` `` leaves in its argument; the inside is a command of its own. */
const PUT_IN = '$()'
/** So many arguments of one word with braces. */
const MOST_BRACES = 50

/** `>|` writes over a file whatever `noclobber` says. */
const REDIRECT = /[<>]+(?:&[\d-]?|(?<=>)\|)?/y
const BETWEEN = /[;|&\n)]+/y
const PLAIN = /[^\s"'`$\\;|&<>()*?[{},]+/y
/** A Windows path, which no `\` at its end joins to what follows. */
const WINDOWS_PATH = /^(?:[A-Za-z]:|\.{1,2}$|\\)/
/** A name that in quotes may end with a `\`, when the quotes after it are pairs. */
const NAME = /^[\p{L}\p{N}_.$%:~@-][\p{L}\p{N}_ .$%:~@-]*$/u
const [COMMA, OPEN, CLOSE] = ['\u0001', '\u0002', '\u0003']
/** What a `{` right behind it, or after a space, opens a block for. */
const OPENS = /^(?:else|try|finally|do|begin|process|end|%|\?|foreach|foreach-object|where-object|-scriptblock|-process|-begin|-end|-filterscript)$/i
/** cmd's words for a comment. */
const REMARK = /@?(?:rem|::)(?=\s)/iy
/** A sign of a name, in any language. */
const LETTER = /[\p{L}\p{N}_.-]/u
/** Quoted commas and braces are only text. */
const hidden = (text) => text.replace(/[,{}]/g, (sign) => (sign === ',' ? COMMA : sign === '{' ? OPEN : CLOSE))
const shown = (text) => text.replace(/[\u0001-\u0003]/g, (sign) => (sign === COMMA ? ',' : sign === OPEN ? '{' : '}'))

/**
 * The commands of a line in their order, each as `{ words, inner, before, after }`:
 * `inner` are the commands put into its words, `before` and `after` the signs
 * around it. A word is `{ raw, bare, open, wild, target }`: as written, without
 * its quotes, the same with only the commas and braces that are signs, whether a
 * wildcard stands outside quotes, and 'out' where output goes, 'in' where input comes from.
 */
export function cutLine(line) {
  let at = 0
  /** From here on there is no more of that quote, so one alone is no quote. */
  const none = { '"': false, "'": false, '`': false }
  const closes = (quote, from) => {
    if (none[quote]) return -1
    const found = line.indexOf(quote, from)
    if (found < 0) none[quote] = true
    return found
  }

  /** How many `"` stand from each place on. */
  let left = null
  const quotesFrom = (from) => {
    if (!left) {
      left = new Int32Array(line.length + 1)
      for (let index = line.length - 1; index >= 0; index--) left[index] = left[index + 1] + (line[index] === '"' ? 1 : 0)
    }
    return left[Math.min(from, line.length)]
  }
  /** Where the comment ends that is being read. */
  let comment = 0

  /** Up to the bracket that closes what is read, or the end of the line. */
  const read = (deep) => {
    const commands = []
    let command = { words: [], inner: [], before: ';' }
    let word = null
    let target = false
    let groups = 0
    /** Blocks that are open, and where the last `(...)` ended, with the spaces after it. */
    let blocks = 0
    let bracketEnd = -1
    const add = (raw, bare = raw, open = bare) => {
      word ??= { raw: '', bare: '', open: '', start: '', wild: false, target, folders: 0 }
      word.raw += raw
      word.bare += bare
      // To look at the whole of a long word at each of its signs would take ever longer.
      if (word.start.length < 3) word.start = word.bare.slice(0, 3)
      word.open += open
    }
    const endWord = () => {
      if (!word) return
      const { raw, bare, open, wild } = word
      command.words.push({ raw, bare, open, wild, target })
      word = null
      target = false
    }
    const endCommand = (sign) => {
      endWord()
      if (command.words.length) commands.push({ ...command, after: sign })
      command = { words: [], inner: [], before: sign }
      target = false
    }
    const putIn = () => {
      command.inner.push(...read(deep + 1))
      return PUT_IN
    }
    /** Whether a `\` is the end of a Windows path, or else joins the next sign to the word. */
    const endsPath = (text, folders) => WINDOWS_PATH.test(text) || folders > 0
    /** `...` with a command in it. Without a space it is as good as text, or PowerShell's sign for the next letter. */
    const backtick = (end) => {
      const close = deep < DEEPEST ? closes('`', at + 1) : -1
      if (close < 0 || close >= end || !/\s/.test(line.slice(at + 1, close))) return null
      command.inner.push(...cutLine(line.slice(at + 1, close)))
      at = close + 1
      return PUT_IN
    }
    const readQuoted = () => {
      let [raw, bare, folders] = ['"', '', 0]
      at++
      while (at < line.length && line[at] !== '"') {
        const [sign, next] = [line[at], line[at + 1]]
        let text = sign
        if (sign === '$' && next === '(' && deep < DEEPEST) {
          at += 2
          text = putIn()
        } else if (sign === '`') {
          const put = backtick(line.length)
          if (put) text = put
          else at++
          raw += text
          bare += put ?? ''
          continue
        } else if (sign === '\\' && next !== undefined) {
          const isEnd = next === '"' && /^(?:$|[\s;|&,)])/.test(line.slice(at + 2, at + 3)) && (WINDOWS_PATH.test(bare) || (folders > 0 && !/\s/.test(bare)) || (NAME.test(bare) && quotesFrom(at + 2) % 2 === 0))
          if (LETTER.test(next)) folders++
          text = isEnd ? sign : sign + next
          at += text.length
          raw += text
          bare += text.replace('"', '')
          continue
        } else at++
        raw += text
        bare += text
      }
      at++
      add(`${raw}"`, bare, hidden(bare))
    }

    /** One in a comment, `# don't`, does not reach the next line. */
    const isQuote = (sign) => {
      const close = closes(sign, at + 1)
      return close >= 0 && (at >= comment || close < comment)
    }

    while (at < line.length) {
      const sign = line[at]
      const next = line[at + 1]
      REMARK.lastIndex = at
      if (!word && at >= comment && (sign === '#' || (!command.words.length && REMARK.test(line)))) {
        comment = line.indexOf('\n', at)
        if (comment < 0) comment = line.length
      }
      PLAIN.lastIndex = at
      const plain = PLAIN.exec(line)?.[0]
      if (plain) {
        at += plain.length
        add(plain, plain.replace(/\^/g, ''))
      } else if (sign === '<' || sign === '>') {
        // `2>` and `&>`
        if (/^\d$/.test(word?.raw ?? '')) word = null
        endWord()
        REDIRECT.lastIndex = at
        const signs = REDIRECT.exec(line)[0]
        at += signs.length
        // `2>&1` needs no file.
        target = !/&[\d-]$/.test(signs) && (signs.includes('>') ? 'out' : 'in')
      } else if (sign === '&' && next === '>') at++
      else if (sign === ')' && deep && !groups) {
        at++
        break
      } else if (/[;|&\n)]/.test(sign)) {
        BETWEEN.lastIndex = at
        let signs = BETWEEN.exec(line)[0]
        // One bracket at a time, it may be the one that closes this.
        const bracket = signs.indexOf(')')
        if (bracket > 0) signs = signs.slice(0, bracket)
        else if (bracket === 0) {
          signs = ')'
          groups = Math.max(0, groups - 1)
        }
        // The `&` of `&>` belongs to what follows.
        if (signs.length > 1 && signs.endsWith('&') && line[at + signs.length] === '>') signs = signs.slice(0, -1)
        at += signs.length
        endCommand(signs)
      } else if (/\s/.test(sign)) {
        if (bracketEnd === at) bracketEnd++
        at++
        const isDo = /^do$/i.test(word?.raw ?? '') && /^for$/i.test(command.words[0]?.raw ?? '')
        endWord()
        // `for %i in (a b) do copy ...`
        if (isDo) endCommand('do')
      } else if (sign === '{' && (bracketEnd === at || (word ? !command.words.length && word.raw.length < 20 && OPENS.test(word.raw) : /\s/.test(next ?? '') || OPENS.test(command.words.at(-1)?.raw ?? '')))) {
        // A block, `{ cp a b }`, and not `{a,b}`: commands of their own.
        at++
        blocks++
        endCommand('{')
      } else if (sign === '}' && (word ? blocks > 0 && isWhole(word.raw) : blocks > 0 || /^(?:$|[\s;|&)])/.test(next ?? ''))) {
        at++
        blocks = Math.max(0, blocks - 1)
        endCommand('}')
      } else if (sign === '(' || (sign === '$' && next === '(')) {
        const isGroup = sign === '(' && !word && !command.words.length
        at += sign === '(' ? 1 : 2
        if (isGroup) {
          groups++
          endCommand('(')
        } else if (deep < DEEPEST) {
          const before = command.inner.length
          const put = putIn()
          const list = sign === '(' && /^(?:-[A-Za-z]\w*:)?@?$/.test(word?.raw ?? '') ? listOf(command.inner.slice(before)) : null
          if (list && word) word.open = word.open.replace(/@$/, '')
          add(put, put, list ?? put)
          if (sign === '(') bracketEnd = at
        } else add('$')
      } else if (sign === '$' && next === "'" && closes("'", at + 2) >= 0) {
        // `$'a'` is a text like any other.
        at++
        add(sign, '')
      } else if (sign === '"' && isQuote(sign)) readQuoted()
      else if (sign === "'" && isQuote(sign)) {
        const text = line.slice(at + 1, closes("'", at + 1))
        at += text.length + 2
        add(`'${text}'`, text, hidden(text))
      } else if (sign === '`') {
        const put = backtick(line.length)
        if (put) add(put)
        else {
          at++
          // At the end of a word it is nothing at all.
          if (word) word.raw += sign
        }
      } else if (sign === '\\') {
        // `..\a\, b` and `(rm ..\a\)`: the sign after it is one.
        const isLast = word && ((next === ',' && (/\s/.test(line[at + 2] ?? '') || endsPath(word.start, word.folders))) || (next === ')' && (deep > 0 || groups > 0) && !word.raw.includes('\\(')))
        const joins = next !== undefined && /[\s"'`;|&<>]/.test(next) && !endsPath(word?.start ?? '', word?.folders ?? 0)
        const text = joins || (!isLast && next !== undefined && /[()\\,{}*?[$]/.test(next)) ? sign + next : sign
        at += text.length
        add(text, text.replace(/["'`]/, ''), /[,{}]/.test(text) ? hidden(text) : undefined)
        if (/[*?[]/.test(text)) word.wild = true
        if (next !== undefined && (next === '*' || LETTER.test(next))) word.folders++
      } else {
        at++
        if (sign !== '"' && sign !== "'") add(sign)
        if (/[*?[{]/.test(sign) && word) word.wild = true
      }
    }
    endCommand(';')
    return commands
  }
  // A bracket too many does not end the line.
  return read(0)
}

/** Whether every `{` in a word has its `}`. */
const isWhole = (raw) => raw.split('{').length === raw.split('}').length
/** What stands in `('a', 'b')` of PowerShell as `a,b`, also over several lines; null when that is a command. */
const listOf = (commands) => (commands.length && commands.every(({ words }) => /^,?["']/.test(words[0].raw)) ? commands.flatMap(({ words }) => words.map(({ open }) => open.replace(/^,|,$/g, ''))).join(',') : null)

/** `a{b,c}` as `ab` and `ac`. */
function braces(open) {
  let texts = [open]
  for (let round = 0; round < 10 && texts.length < MOST_BRACES; round++) {
    const next = texts.flatMap((text) => {
      const [whole, list] = /(?<!\$)\{([^{}]*,[^{}]*)\}/.exec(text) ?? []
      return whole ? list.split(',').map((each) => text.replace(whole, () => each)) : [text]
    })
    if (next.length === texts.length) break
    texts = next.slice(0, MOST_BRACES)
  }
  return texts
}

/**
 * The words of a command as arguments, each `{ values, option, of }`. `a,b` is one
 * with both values, `a{b,c}` is two, and the value of `--name=value` or
 * `-Name:value` comes after its option, with that as `of`.
 */
export const argumentsOf = (words, isOption) =>
  words.flatMap(({ open }) => {
    const [, name, value] = /^(--?[A-Za-z][\w-]*)[:=]([^]+)$/.exec(open) ?? []
    if (name) return [{ option: name, values: [] }, { of: name, values: braces(value).flatMap(listed) }]
    return braces(open).map((each) => (isOption(shown(each)) ? { option: shown(each), values: [] } : { values: listed(each) }))
  })
/** The parts of a list, and the whole, which bash takes for one name. */
const listed = (open) => [...new Set([open, ...(open.includes(',') ? open.split(',') : [])])].filter(Boolean).map(shown)
