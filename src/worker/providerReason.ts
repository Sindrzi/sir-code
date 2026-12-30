// A provider's own words for a refusal, safe to show: short, on one line and
// without a key that it repeats, whole or in part. What looks like a key goes
// by its shape, whoever made it, and rather too much goes than too little.

/** What a request was sent with: its key, and the names of its own that may be repeated. */
export type Asked = { key?: string; names?: string[] }

const MASK = '•••'
const LONGEST = 160
/** More than this of a text is not looked at. */
const LOOKED_AT = 2_000
/** So many characters in a row of the key in use give it away. */
const PIECE = 6

/** Everything a key is written with, also cut (`sk-12…89ab`, `sk-1****`) or encoded for an address. */
const RUN = /[\w+/=~%.*…•-]+/g
const CUT = /\.{2,}|[…*•]/
const UNIT = '(?:[kmbt]|[kmgt]i?b|ms|s|secs?|min|mins|h|hrs?|d|px|x|khz|hz|st|nd|rd|th|z|tokens?|usd|eur|%)'
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*'
/** Letters with digits that are no key: amounts, times, dates, sizes and a few names. */
const PLAIN = new RegExp(
  `^(?:[~+-]?[\\d.]+-?${UNIT}|(?:\\d+(?:\\.\\d+)?(?:ms|[hmsd]))+|\\d+x\\d+|\\d+-(?:second|minute|hour|day|week|month|year|token|bit)s?|\\d{4}-\\d\\d-\\d\\dT\\d\\d|\\d{1,2}-?${MONTH}-?\\d{2,4}|${MONTH}-?\\d{1,4}|oauth2|base64|sha-?256)$`,
  'i',
)
/** Letters as words and names have them: request, Request, HTTP, OpenRouter, OpenAIError. */
const WRITTEN = /^[a-z]*(?:[A-Z][a-z]{2,}|[A-Z]{2,5}(?=[A-Z][a-z]{2}|$))*$/

function looksLikeKey(word: string): boolean {
  if (!/[a-z\d]/i.test(word)) return false
  const parts = word.split(/[^a-z\d]+/i).filter(Boolean)
  const odd = parts.some((part) => (/^[a-z]+$/i.test(part) ? part.length >= 24 || (part.length >= PIECE && !WRITTEN.test(part) && !/^[A-Z]+$/.test(part)) : /^\d{16,}$/.test(part)))
  // "Please wait..." is no cut key.
  if (CUT.test(word)) return odd || !/^(?:\.{2,}|…)?[a-z]+(?:\.{2,}|…)?$/i.test(word)
  return odd || (/[a-z]/i.test(word) && /\d/.test(word) && parts.join('').length >= PIECE && !PLAIN.test(word))
}

/** Without the signs a sentence puts around a word; dots that cut a key stay. */
const maskWord = (word: string) => {
  const [, before, inner, after] = /^([-_~+]*)(.*?)((?:(?<!\.)\.)?)$/.exec(word) ?? ['', '', word, '']
  return looksLikeKey(inner) ? `${MASK}${after}` : before + inner + after
}

/** Words between "=" and, in an address or a path, between "/". Elsewhere a "/" may be part of a key. */
const maskRun = (run: string) =>
  run
    .split(/(=+(?=[^=]))/)
    .map((side, at) => {
      const words = side.split('/')
      if (!at && side.startsWith('/')) return words.map(maskWord).join('/')
      return words.some((word) => maskWord(word) !== word) ? `${MASK}${/[^.]\.$/.test(side) ? '.' : ''}` : side
    })
    .join('')

const lower = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

/** Takes out the words that hold a piece of the key in use. */
function maskKnown(text: string, key: string): string {
  if (key.length < 4) return text
  const size = Math.min(PIECE, key.length)
  const pieces = new Set([key, encodeURIComponent(key.replace(/[\uD800-\uDFFF]/g, ''))].flatMap((form) => Array.from({ length: form.length - size + 1 }, (_, at) => lower(form.slice(at, at + size)))))
  const small = lower(text)
  const inWord = (at: number) => /[\w+~%.*…•-]/.test(text[at] ?? ' ')
  let out = ''
  let done = 0
  for (let at = 0; at + size <= text.length; at++) {
    if (!pieces.has(small.slice(at, at + size))) continue
    // A very short key may be a part of any word.
    if (size < PIECE && (inWord(at - 1) || inWord(at + size))) continue
    let from = at
    let to = at + size
    while (from > done && inWord(from - 1)) from--
    while (to < text.length && inWord(to)) to++
    if (text[to - 1] === '.' && text[to - 2] !== '.') to--
    out += text.slice(done, from) + MASK
    done = to
    at = Math.max(at, to - 1)
  }
  return out + text.slice(done)
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')

/** Takes every key and piece of one out of a text. */
export function maskKeys(said: string, { key = '', names = [] }: Asked = {}): string {
  const text = said.replace(/\u001B\[[\d;]*[a-z]/gi, '').replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '')
  const own = names.flatMap((name) => [name, name.slice(name.lastIndexOf('/') + 1), name.replace(/:\d+$/, '')]).filter(Boolean)
  const mask = (part: string) => maskKnown(part, key).replace(RUN, maskRun)
  if (!own.length) return mask(text)
  const kept = new RegExp(`(?<![\\w.-])(${own.sort((a, b) => b.length - a.length).map(escaped).join('|')})(?![\\w-]|\\.\\w)`, 'gi')
  // A split by one group has the names at the odd places.
  return text.split(kept).map((part, at) => (at % 2 ? part : mask(part))).join('')
}

/** A provider's text as it may be shown; empty for what is no text. */
export function shownReason(said: unknown, asked: Asked = {}): string {
  if (typeof said !== 'string') return ''
  // A key cut off at the end might no longer look like one.
  const text = said.length > LOOKED_AT ? said.slice(0, LOOKED_AT).replace(/\S+$/, '') : said
  const masked = maskKeys(text, asked).trim()
  let shown = ''
  for (const { segment } of new Intl.Segmenter().segment(masked)) {
    if (shown.length + segment.length > LONGEST) break
    shown += segment
  }
  return shown.trim()
}

/** The reason in an error's body, in any of the shapes providers use; empty without one. */
export function reasonOf(body: unknown, asked?: Asked): string {
  const { error, message, detail } = (body ?? {}) as { error?: unknown; message?: unknown; detail?: unknown }
  return shownReason([(error as { message?: unknown } | null | undefined)?.message, error, message, detail].find((value) => typeof value === 'string' && value.trim()), asked)
}
