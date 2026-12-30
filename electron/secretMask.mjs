// Takes the values of secrets out of everything a tool gives back. A safety
// net, not a wall: it knows a value as it is and in the encodings programs
// commonly print, not one that a program changed on purpose.

import { MIN_SECRET, secretMark } from '../src/shared/secrets.ts'

/** A line of a longer value counts by itself from this length on, and what follows a telling name from that one. */
const LINE = 8
const PART = 6
/** A value of this length on is also known by some of its first or last letters, for where a text was cut. */
const LONG = 24
const ANCHOR = 12
/** What stands in many files and gives nothing away. */
const USUAL = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|(?:pre)?production|development|staging|testing|default|require[d]?|prefer(?:red)?|disabled?|enabled?|verify-full|postgres(?:ql)?|mongodb|service_account|username|password|us-(?:east|west)-\d|eu-(?:west|central|north)-\d|\d{4}-\d\d-\d\d)$/i
const isUsualLine = (line) => /^-{2,}.*-{2,}$/.test(line) || /^(?:Proc-Type|Version|Comment):/i.test(line) || /^\[[\w .-]+\]$/.test(line) || /^(.)\1*$/.test(line)
/** Names whose value is a secret. */
const TELLING = /key|token|passw|passphrase|pwd|secret|credential|private|signature|(?:^|[_.\s-])(?:auth|pass|pin|sig|jwt|bearer|cookie)(?:[_.\s-]|$)|(?:Auth|Pass|Pin)$/i
/** The name and the value in `key: value`, `KEY=value` or `"key": "value",`. */
function partsOf(line) {
  const [, key, rest] = /^(?:export\s+|set\s+|\$env:|-\s+)?["']?([\w.-]+)["']?\s*[:=]\s*(\S.*)$/is.exec(line) ?? []
  return key === undefined || rest.startsWith('//') ? null : { key, part: rest.replace(/(\S)\s+#.*$/s, '$1').replace(/[,;]$/, '').replace(/^(["'])(.*)\1$/s, '$2') }
}
/** How often letters turn into digits and back, or small ones into capitals: often in what a machine drew, seldom in words. */
function changes(text) {
  const plain = text.replace(/[^A-Za-z0-9]/g, '')
  return { size: plain.length, count: plain.match(/[a-z](?=[A-Z0-9])|[A-Z](?=\d)|\d(?=[A-Za-z])/g)?.length ?? 0 }
}
function drawn(text) {
  const { size, count } = changes(text)
  return size >= 12 && count >= 3 && count / size >= 0.2
}
/** A web or mail address or a host, without a password or anything drawn in it. */
function isAddress(text) {
  if (/^[^\s@/:]+@[\w-]+(?:\.[\w-]+)+$/.test(text) || /^[a-z][\w-]*(?:\.[a-z][\w-]*)+(?::\d+)?$/i.test(text)) return true
  const [, before, rest] = /^[a-z][\w+.-]*:\/\/([^/\s@]*@)?[^/\s?#]*(\S*)$/i.exec(text) ?? []
  return rest !== undefined && !before && !rest.split(/[/?&=#]/).some(drawn)
}
const looksDrawn = (text) => !isAddress(text) && text.split(/\s+/).some(drawn)
/** Words that stand in any text: a project's name, `sunshine`. */
const isPlain = (text) => text.length <= 20 && /^[a-z]+(?:[-_. ][a-z]+)*$/i.test(text) && !drawn(text)
/** Inside other base64 a value is known by its middle, if that is long enough to be sure. */
const CORE = 10
/** So much of a value's beginning gives too much away where a text was cut. */
const CUT = 8
/** How the tools say that they cut a text. */
const CUT_HERE = /\s*(?:…|\[cut|\(cut)/gi

const jsonInner = (text) => JSON.stringify(text).slice(1, -1)
const ascii = (text) => text.replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
const lowerHex = (text) => text.replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase())
const html = (text, quote) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, quote)

function urlForms(text) {
  let plain
  try {
    plain = encodeURIComponent(text)
  } catch {
    // Half of a surrogate pair has no address form.
    return []
  }
  const strict = plain.replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  const loose = encodeURI(text)
  return [plain, strict, loose, plain.replace(/%20/g, '+'), strict.replace(/%20/g, '+')].flatMap((form) => [form, lowerHex(form)])
}

function base64Forms(text) {
  const bytes = Buffer.from(text, 'utf8')
  const whole = bytes.toString('base64')
  const found = [whole, whole.replace(/=+$/, '')]
  // As part of a longer text it starts at one of three offsets; the letters
  // shared with its neighbours are left out.
  for (const shift of [0, 1, 2]) {
    const coded = Buffer.concat([Buffer.alloc(shift), bytes]).toString('base64')
    const core = coded.slice(shift && shift + 1, Math.floor(((shift + bytes.length) * 8) / 6))
    if (core.length >= CORE) found.push(core)
  }
  return found.flatMap((form) => [form, form.replace(/\+/g, '-').replace(/\//g, '_')])
}

/** The passwords that stand in an address, a connection string or a login (`name:password`, also with a host before it). */
function passwordsIn(text) {
  const found = [...text.matchAll(/[a-z][\w+.-]*:\/\/[^\s/:@]*:([^\s@]+)@/gi), ...text.matchAll(/(?:^|;)\s*(?:password|pwd)\s*=\s*([^;\s]+)/gi)].map((match) => match[1])
  const login = /^[^\s:/]+:(?:\d+|\*):[^\s:]*:[^\s:]*:(\S+)$/.exec(text)?.[1] ?? /^[^\s:=/]+:([^\s/]\S*)$/.exec(text)?.[1]
  if (login && login.length >= LINE && (/\d/.test(login) ? /[a-z]/i : /[a-z][A-Z]/).test(login) && !isAddress(login)) found.push(login)
  return found.flatMap((password) => {
    try {
      return [password, decodeURIComponent(password)]
    } catch {
      return [password]
    }
  })
}
/** Those that are safe to look for alone. */
const alone = (passwords) => passwords.filter((password) => password.length >= PART && !isPlain(password))

/** What counts by itself behind a name; `line` is both together. */
function secretPart(key, part, line) {
  if (/\n|\\n/.test(part)) return [part, ...secretsIn(part.replace(/\\r|\\n/g, '\n'))]
  const passwords = passwordsIn(part)
  if (passwords.length) return [...(line ? [line] : []), part, ...alone(passwords)]
  const telling = TELLING.test(key)
  if (!(telling || looksDrawn(part)) || isAddress(part) || USUAL.test(part)) return []
  return [...(line && line.length >= LINE ? [line] : []), ...(part.length >= PART && !isPlain(part) ? [part] : [])]
}

/** The pieces of a longer value that are secret by themselves. Names, addresses and words in it are not: they stand in many files. */
function secretsIn(value) {
  if (/^\s*[[{]/.test(value)) {
    try {
      const walk = (each, key) =>
        typeof each === 'string' ? secretPart(key, each) : each && typeof each === 'object' ? Object.entries(each).flatMap(([name, inner]) => walk(inner, Array.isArray(each) ? key : name)) : []
      return walk(JSON.parse(value), '')
    } catch {
      // Not JSON after all.
    }
  }
  if (!/[\r\n]/.test(value)) {
    // A key copied out of JSON has its line breaks as letters.
    const real = value.replace(/\\r|\\n/g, '\n')
    return [...alone(passwordsIn(value.trim())), ...(real === value ? [] : [real, ...secretsIn(real)])]
  }
  const lines = value.split(/[\r\n]+/).map((line) => line.trim()).filter((line) => line && !isUsualLine(line))
  return lines.flatMap((line) => {
    const named = partsOf(line)
    const passwords = named && TELLING.test(named.key) ? [] : passwordsIn(line)
    if (passwords.length) return [line, ...alone(passwords), ...(/\s#/.test(line) ? [line.replace(/\s+#.*$/, '')] : [])]
    // The `=` at the end of base64 is no name with a value.
    if (named && !(/^[\w+/.-]+={0,2}$/.test(line) && drawn(line))) return secretPart(named.key, named.part, line)
    return line.length >= LINE && !isPlain(line) && !isAddress(line) ? [line] : []
  })
}

/** How the keys of well-known services begin. */
const KNOWN = /^(?:sk-ant-(?:[a-z]+\d\d-)?|sk-(?:proj|svcacct|admin|or-v1|lf)-|sk-|(?:sk|pk|rk)_(?:live|test)_|whsec_|gh[a-z]_|github_pat_|glpat-|xox[a-z]-|xapp-|AIza(?:Sy)?|A[KS]IA|npm_|pypi-|hf_|SG\.|ya29\.|dop_v1_|shp[a-z]{2}_|r8_|gsk_|xai-|pplx-|tvly-|lin_api_|eyJ[\w-]*\.|-----[^\r\n]*-----\s*|[a-z][\w+.-]*:\/\/(?:(?=[^/\s]*@)|[^/\s]*\/)|(?:[\w .-]+=[^\s;=]*;)+(?:[\w .-]+=)?|[\w.-]+\s*[:=]\s*(?=[^\s=]))/i
const openOf = (text) => KNOWN.exec(text)?.[0].length ?? 0

/**
 * Two places in a long value by which a piece of it is known, when only that
 * is there: near its start and near its end. Both are where it looks drawn, so
 * no beginning that everybody knows and no word counts.
 */
function anchorsOf(text, open) {
  if (text.length < LONG || /^[[{\s]/.test(text)) return []
  const fits = (at) => !/\s/.test(text.slice(at, at + ANCHOR)) && changes(text.slice(at, at + ANCHOR)).count >= 3
  let first = open
  if (text.length - first < ANCHOR) return []
  while (first + ANCHOR <= text.length && !fits(first)) first++
  if (first + ANCHOR > text.length) return []
  let last = text.length - ANCHOR
  while (last > first && !fits(last)) last--
  return last > first ? [first, last] : [first]
}

/** Every way a secret's value may show up, as `{ name, text, open, anchors, mark }`. `open` letters of it are no secret; `mark` stands in its place instead of the name. */
export function formsOf({ name, value, username, mark }) {
  const texts = [value, value.trim(), value.replace(/\n/g, '\r\n'), ...secretsIn(value)]
  /** The forms that a piece is looked for in, each with how much of its start is known to everybody. */
  const whole = new Map()
  const forms = texts.flatMap((text) => {
    const json = jsonInner(text)
    const open = openOf(text)
    whole.set(text, open)
    whole.set(Buffer.from(text, 'utf8').toString('base64'), Math.ceil((open * 4) / 3))
    return [text, json, ascii(json), json.replace(/\//g, '\\/'), html(text, "'"), html(text, '&#39;'), html(text, '&#x27;'), ...urlForms(text), ...base64Forms(text)]
  })
  if (username) forms.push(...base64Forms(`${username}:${value}`))
  return [...new Set(forms)].filter((text) => text.length >= MIN_SECRET).map((text) => ({ name, text, open: whole.get(text) ?? openOf(text), ...(mark ? { mark } : {}), ...(whole.has(text) ? { anchors: anchorsOf(text, whole.get(text)) } : {}) }))
}

const markOf = ({ name, mark }) => mark ?? secretMark(name)

/** A number for four letters; most places of a text have one that no value has. */
const codeAt = (text, at) => (((text.charCodeAt(at) * 31 + text.charCodeAt(at + 1)) * 31 + text.charCodeAt(at + 2)) * 31 + text.charCodeAt(at + 3)) & 0x3ffff
const INDEXES = new WeakMap()
/**
 * All forms, found by their first four letters, so that one pass over a text
 * looks for thousands of them. Kept for as long as the list itself is.
 */
function indexOf(forms) {
  const kept = INDEXES.get(forms)
  if (kept) return kept
  const index = { starts: new Map(), anchors: new Map(), seen: new Uint8Array(0x40000), short: new Map(), longest: 0 }
  const add = (map, key, entry) => (map.get(key)?.push(entry) ?? map.set(key, [entry]))
  for (const form of forms) {
    const { text, anchors = [] } = form
    index.longest = Math.max(index.longest, text.length)
    const code = codeAt(text, 0)
    index.seen[code] |= 1
    add(index.starts, code, form)
    for (const from of anchors) {
      const at = codeAt(text, from)
      index.seen[at] |= 2
      add(index.anchors, at, { form, from, anchor: text.slice(from, from + ANCHOR) })
    }
    for (let size = 1; size < MIN_SECRET; size++) add(index.short, text.slice(0, size), form)
  }
  INDEXES.set(forms, index)
  return index
}

/** Where values stand in a text, joined where they overlap, in order. */
function spansIn(text, forms) {
  const { seen, starts, anchors } = indexOf(forms)
  const found = []
  /** How far each anchor's last piece went. */
  const after = new Map()
  for (let at = 0; at + MIN_SECRET <= text.length; at++) {
    const code = codeAt(text, at)
    if (!seen[code]) continue
    if (seen[code] & 1) {
      for (const { name, mark, text: form } of starts.get(code)) if (text.startsWith(form, at)) found.push({ start: at, end: at + form.length, name, mark })
    }
    if (!(seen[code] & 2)) continue
    // A piece of it: as far as the text follows the value to both sides.
    for (const entry of anchors.get(code)) {
      const { from, anchor, form: { name, mark, text: form } } = entry
      if (at < (after.get(entry) ?? 0) || !text.startsWith(anchor, at)) continue
      let start = at
      let end = at + anchor.length
      while (start > 0 && start - at + from > 0 && text[start - 1] === form[start - at + from - 1]) start--
      while (end < text.length && end - at + from < form.length && text[end] === form[end - at + from]) end++
      found.push({ start, end, name, mark })
      after.set(entry, end)
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end)
  const spans = []
  for (const span of found) {
    const before = spans.at(-1)
    if (before && span.start < before.end) before.end = Math.max(before.end, span.end)
    else spans.push(span)
  }
  return spans
}

/**
 * The start of a value that a text ends in at `end`, or null. `least` is how
 * much of it counts; with `closed`, only what goes beyond a known beginning.
 */
function begunAt(text, end, forms, least, closed) {
  const { seen, starts, short, longest } = indexOf(forms)
  for (let start = Math.max(0, end - longest + 1); start < end; start++) {
    const size = end - start
    let some
    if (size < MIN_SECRET) some = short.get(text.slice(start, end))
    else {
      const code = codeAt(text, start)
      if (seen[code] & 1) some = starts.get(code)
    }
    for (const { name, mark, text: form, open = 0 } of some ?? []) {
      const enough = Math.max(1, Math.min(closed && open ? open + Math.ceil(least / 2) : least, Math.ceil(form.length / 2)), closed && open ? Math.min(open + 2, form.length) : 0)
      if (size < form.length && size >= enough && form.startsWith(text.slice(start, end))) return { start, name, mark }
    }
  }
  return null
}

/**
 * Hides values in a text that comes in pieces. A piece that ends in what may
 * be the start of a value is held back until the rest arrives. `forms` is
 * asked each time, so a secret saved meanwhile counts too. `held` is the
 * shortest beginning to hold back: where somebody watches what they type, a
 * letter or two should not wait.
 */
export function createStreamMask(forms, held = 1) {
  let raw = ''
  /** How much of `raw` is given out already. */
  let done = 0
  const out = (last) => {
    const known = forms()
    if (!known.length) {
      const rest = raw.slice(done)
      raw = ''
      done = 0
      return rest
    }
    // Cut off for good, a long beginning is hidden as well.
    const begun = begunAt(raw, raw.length, known, last ? CUT : held, last)
    const stop = begun ? begun.start : raw.length
    let text = ''
    for (const span of spansIn(raw, known)) {
      if (span.end <= done) continue
      if (span.start >= stop) break
      text += raw.slice(done, Math.max(done, span.start)) + markOf(span)
      done = span.end
    }
    if (stop > done) {
      text += raw.slice(done, stop)
      done = stop
    }
    if (last && begun && done < raw.length) {
      text += markOf(begun)
      done = raw.length
    }
    // What is still needed to know a value that began before.
    const keep = indexOf(known).longest
    const drop = Math.max(0, done - keep)
    raw = raw.slice(drop)
    done -= drop
    return text
  }
  return {
    push(text) {
      raw += text
      return out(false)
    },
    end: () => out(true),
  }
}

/** The mask over whole texts and answers. `forms` gives what is known now. */
export function createMask(forms) {
  const text = (value) => {
    const known = forms()
    if (!known.length || typeof value !== 'string' || value.length < MIN_SECRET) return value
    const spans = spansIn(value, known)
    // A tool that cut its text may have cut a value in two.
    for (const cut of value.matchAll(CUT_HERE)) {
      if (spans.some((span) => span.start < cut.index && span.end >= cut.index)) continue
      const begun = begunAt(value, cut.index, known, CUT, true)
      if (begun) spans.push({ ...begun, end: cut.index })
    }
    if (!spans.length) return value
    spans.sort((a, b) => a.start - b.start)
    let result = ''
    let at = 0
    for (const span of spans) {
      if (span.start < at) continue
      result += value.slice(at, span.start) + markOf(span)
      at = span.end
    }
    return result + value.slice(at)
  }
  /** Every text in an answer, however deep. Pictures and sound go as they are. `own` are the names the answer itself is made of. */
  const deep = (value, key, own = false) => {
    if (typeof value === 'string') return key === 'dataUrl' ? value : text(value)
    if (Array.isArray(value)) return value.map((entry) => deep(entry))
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, entry]) => [own ? name : text(name), deep(entry, name)]))
    return value
  }
  return {
    text,
    /** The outermost names are the service's own words, so they stay even where a value is the same word. */
    deep: (value) => (forms().length ? deep(value, undefined, true) : value),
    /** For a text that is about to be cut, or that something else has cut: hides a value broken at its end too. */
    ending: (value) => {
      if (!forms().length || typeof value !== 'string') return value
      const stream = createStreamMask(forms)
      return stream.push(value) + stream.end()
    },
    stream: (held) => createStreamMask(forms, held),
    /** Whether bytes of a file hold a value. */
    holds: (bytes) => forms().length > 0 && spansIn(bytes.toString('utf8'), forms()).length > 0,
  }
}

/** Joins letters of several bytes that fall on the edge of two chunks. */
export function wholeLetters() {
  let rest = Buffer.alloc(0)
  return {
    push(chunk) {
      const bytes = rest.length ? Buffer.concat([rest, chunk]) : chunk
      let cut = bytes.length
      for (let back = 1; back <= Math.min(3, bytes.length); back++) {
        const byte = bytes[bytes.length - back]
        if (byte < 0x80) break
        if (byte >= 0xc0) {
          const needs = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2
          if (needs > back) cut = bytes.length - back
          break
        }
      }
      rest = Buffer.from(bytes.subarray(cut))
      return bytes.subarray(0, cut)
    },
    end() {
      const last = rest
      rest = Buffer.alloc(0)
      return last
    },
  }
}
