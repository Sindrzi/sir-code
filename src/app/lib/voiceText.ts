// The text side of the voice mode: which parts of a streaming Markdown answer
// are spoken, sentence by sentence, and small rules about what was heard.
// Pure, so every rule is tested without sound.

import { embedPieces, lastName } from '../../shared/pathText'

const NOTICES: Record<string, { code: string; table: string; formula: string }> = {
  en: { code: 'The code is in the chat.', table: 'The table is in the chat.', formula: 'The formula is in the chat.' },
  pl: { code: 'Kod jest na czacie.', table: 'Tabela jest na czacie.', formula: 'Wzór jest na czacie.' },
  de: { code: 'Der Code steht im Chat.', table: 'Die Tabelle steht im Chat.', formula: 'Die Formel steht im Chat.' },
  es: { code: 'El código está en el chat.', table: 'La tabla está en el chat.', formula: 'La fórmula está en el chat.' },
  fr: { code: 'Le code est dans le chat.', table: 'Le tableau est dans le chat.', formula: 'La formule est dans le chat.' },
}

const COMMON: Record<string, Set<string>> = {
  en: new Set('the and is it of to in that this for you are with not have was but'.split(' ')),
  pl: new Set('i jest nie się to na że w z do który która które oto co jak ale tak czy są już mam'.split(' ')),
  de: new Set('der die das und ist nicht ein eine es ich zu mit auf den von für sie'.split(' ')),
  es: new Set('el la los que de es en un una no por con para está lo se y'.split(' ')),
  fr: new Set('le la les est et un une que de pas je vous dans pour ce il en des'.split(' ')),
}

const base = (language: string) => language.toLowerCase().split('-')[0]

/** The language of a short text, by its most ordinary words; else the fallback. */
export function guessLanguage(text: string, fallback: string): string {
  if (/[іїєґ]/i.test(text)) return 'uk'
  if (/\p{Script=Cyrillic}/u.test(text)) return 'ru'
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja'
  if (/\p{Script=Hangul}/u.test(text)) return 'ko'
  if (/\p{Script=Han}/u.test(text)) return 'zh'
  const scores: Record<string, number> = {}
  for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
    for (const [language, words] of Object.entries(COMMON)) if (words.has(word)) scores[language] = (scores[language] ?? 0) + 1
    if (/[ąęłńśźż]/.test(word)) scores.pl = (scores.pl ?? 0) + 1
  }
  const [best, second] = Object.entries(scores).sort((a, b) => b[1] - a[1])
  return best && best[1] > (second?.[1] ?? 0) ? best[0] : base(fallback || 'en')
}

/** One piece of Markdown as it should be said: no marks, no addresses. */
export function cleanSpeech(markdown: string): string {
  const text = embedPieces(markdown)
    .map((piece) => (piece.file ? lastName(piece.file) : piece.text))
    .join('')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\^[^\]]*\]/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<?\bhttps?:\/\/(?:www\.)?([^\s/<>)]+)[^\s<>)]*>?/g, '$1')
    .replace(/<\/?[a-z][^<>]*>/gi, ' ')
    .replace(/^(?:\s*>)+\s?/, '')
    .replace(/^\s*(?:[-*+•]\s+)?(?:\[[ xX]\]\s+)?/, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/\s#+\s*$/, '')
    .replace(/\*+|~~|`+/g, '')
    .replace(/_+/g, ' ')
    .replace(/[|\\#]/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u200d\ufe0f\u20e3]/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .trim()
  return /[\p{L}\p{N}]/u.test(text) ? text : ''
}

const SHORT = new Set(
  'e.g i.e etc dr mr mrs ms prof st vs no nr np m.in itd itp tzn tj ok ul al inż mgr ww wg z.b bzw ca d.h u.a sr sra p.ej p.ex cf approx fig vol'.split(' '),
)
/** A sentence with no end in sight is cut at a pause around here. */
const LONG = 240

/** Whether a "." at this place belongs to a number, an initial or an abbreviation. */
const notAnEnd = (line: string, at: number) => {
  if (line[at] !== '.') return false
  const word = /[\p{L}\p{N}.]*$/u.exec(line.slice(0, at))?.[0].toLowerCase() ?? ''
  if (SHORT.has(word)) return true
  if (/^\p{L}$/u.test(word)) return true
  // "1. First": the number of a list item.
  return /^\s*\d{1,3}$/.test(line.slice(0, at))
}

const openLink = (text: string) => {
  const open = text.lastIndexOf('[')
  return open >= 0 && !/^\[[^\]]*\](?!\()/.test(text.slice(open)) && !/^\[[^\]]*\]\([^)]*\)/.test(text.slice(open))
}

/**
 * What is spoken at once: a whole sentence, or a part of one. After a part with
 * `end: false` the next piece goes on with the same sentence; the last part can
 * be empty, when nothing more came.
 */
export type Piece = string | { text: string; end: boolean }

/** Where the first sentence of a line ends, or -1 while that is not known. `cut` when it goes on after that. */
function sentenceEnd(line: string, whole: boolean): { end: number; cut: boolean } {
  for (const match of line.matchAll(/[.!?…]+["'”’»)\]*_]*(?=\s)|[。！？]/g)) {
    if (notAnEnd(line, match.index)) continue
    const end = match.index + match[0].length
    const before = line.slice(0, end)
    if (openLink(before) || (before.match(/`/g)?.length ?? 0) % 2) continue
    return { end, cut: false }
  }
  if (line.length > LONG) {
    const head = line.slice(0, LONG)
    const pause = Math.max(...[', ', '; ', ': ', ' – ', ' — '].map((mark) => head.lastIndexOf(mark)))
    const cut = pause > LONG / 3 ? pause + 1 : head.lastIndexOf(' ')
    if (cut > 0 && !openLink(line.slice(0, cut))) return { end: cut, cut: true }
  }
  return { end: whole ? line.length : -1, cut: false }
}

/** So many words can be said by themselves without sounding cut off. */
const FIRST_WORDS = 4

/** Whether a pause stands inside a range, a list of numbers or a formula: between `before` and the word `after`. */
function insideNumbers(before: string, mark: string, after: string): boolean {
  // The clause is a formula itself.
  if (/(?:^|\s)[=<>≤≥≈≠+×÷·*/^∈→−-](?=\s|$)|\$[^\s\d][^$]*$/.test(before.replace(/\$[^$]+\$/g, ''))) return true
  const letters = (word: string) => word.replace(/[^\p{L}\p{N}]/gu, '')
  const words = before.trim().split(/\s+/)
  const last = words.at(-1) ?? ''
  const next = letters(after)
  // "5 cm – 10 cm": the number can have a word after it.
  if (/\d/.test(last + next) || !letters(last) || !next) return true
  return letters(last).length === 1 && (next.length === 1 || /[–—]/.test(mark))
}

/** Where the first pause of a reply is, once enough words stand before it and the word after it is there; else -1. */
function firstPause(line: string, whole: boolean): number {
  for (const match of line.matchAll(/[,;:–—]["'”’»)\]*_]*(?=\s)/g)) {
    const end = match.index + match[0].length
    const before = line.slice(0, end)
    if (openLink(before) || (before.match(/`/g)?.length ?? 0) % 2 || (before.match(/\(/g)?.length ?? 0) > (before.match(/\)/g)?.length ?? 0)) continue
    if ((cleanSpeech(before).match(/[\p{L}\p{N}'’]+/gu)?.length ?? 0) < FIRST_WORDS) continue
    const after = (whole ? /^\s+(\S+)/ : /^\s+(\S+)\s/).exec(line.slice(end))?.[1]
    if (after && !insideNumbers(line.slice(0, match.index), match[0], after)) return end
  }
  return -1
}

const FENCE = /^\s*(`{3,}|~{3,})/
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/

/**
 * Turns a growing answer into sentences to say. `update` gets the whole text so
 * far and returns what became sayable since the last call; `done` says the text
 * is final. Text taken back (a steer, or commentary moved to the timeline) only
 * moves its place back.
 */
export function createSpeechChunker(fallbackLanguage: string) {
  let seen = ''
  let at = 0
  let lineStart = true
  let block: 'text' | 'code' | 'math' = 'text'
  let fence = ''
  let table = false
  /** Something was said: only the start of a reply is in a hurry. */
  let started = false
  /** The sentence said last goes on. */
  let open = false
  const announced = new Set<string>()

  /** Ends the sentence of which nothing more will come. */
  const close = (): Piece[] => (open ? ((open = false), [{ text: '', end: true }]) : [])

  /** Whether text that was said already is gone. */
  const rewind = (text: string): boolean => {
    if (text.length >= at && text.startsWith(seen.slice(0, at))) return false
    let same = 0
    while (same < text.length && same < at && text[same] === seen[same]) same++
    // Other words may follow from here: go back to where their sentence
    // begins, unless the text was only cut back to a finished one.
    if (same < text.length || !/[.!?…]["')\]]*$/.test(text)) same = /^(?:[\s\S]*(?:[.!?…]["')\]]*\s+|\n))?/.exec(text.slice(0, same))![0].length
    at = same
    lineStart = at === 0 || text[at - 1] === '\n'
    block = 'text'
    table = false
    return true
  }

  const update = (text: string, done = false): Piece[] => {
    const out: Piece[] = rewind(text) ? close() : []
    seen = text
    const announce = (kind: 'code' | 'table' | 'formula') => {
      if (announced.has(kind)) return
      announced.add(kind)
      out.push((NOTICES[guessLanguage(text, fallbackLanguage)] ?? NOTICES[base(fallbackLanguage)] ?? NOTICES.en)[kind])
    }
    while (at < text.length) {
      const newline = text.indexOf('\n', at)
      const complete = newline >= 0
      const line = text.slice(at, complete ? newline : undefined)
      const nextLine = () => {
        at = complete ? newline + 1 : text.length
        lineStart = true
      }
      if (block !== 'text') {
        if (!complete && !done) break
        const closing = block === 'math' ? /\$\$\s*$/.test(line) : (FENCE.exec(line)?.[1] ?? '').startsWith(fence)
        if (closing) block = 'text'
        nextLine()
        continue
      }
      if (lineStart) {
        // The first characters may still turn out to be a fence, a table or a rule.
        if (!complete && !done && /^\s*([`~|$\-*_:=+>#\d.\s]*$|`{3}|~{3}|\||\$\$)/.test(line)) break
        const opening = FENCE.exec(line)?.[1]
        if (opening) {
          block = 'code'
          fence = opening
          announce('code')
          nextLine()
          continue
        }
        if (/^\s*\$\$/.test(line)) {
          if (!/\$\$.*\$\$\s*$/.test(line)) block = 'math'
          announce('formula')
          nextLine()
          continue
        }
        if (/^\s*\|/.test(line) || TABLE_RULE.test(line) || (table && line.includes('|'))) {
          table = true
          announce('table')
          nextLine()
          continue
        }
        table = false
        if (RULE.test(line)) {
          nextLine()
          continue
        }
      }
      let { end, cut } = sentenceEnd(line, complete || done)
      const pause = started || out.length ? -1 : firstPause(line, complete || done)
      if (pause >= 0 && (end < 0 || pause < end)) [end, cut] = [pause, true]
      if (end < 0) break
      const spoken = cleanSpeech(line.slice(0, end))
      // A heading or list item has no full stop; the voice needs the pause.
      const said = end === line.length && /[\p{L}\p{N})]$/u.test(spoken) ? `${spoken}.` : spoken
      if (said && (open || cut)) out.push({ text: said, end: !cut })
      else if (said) out.push(said)
      else if (!cut) out.push(...close())
      if (said) open = cut
      if (end >= line.length) nextLine()
      else {
        at += end
        lineStart = false
      }
    }
    if (done) out.push(...close())
    started ||= out.length > 0
    return out
  }

  return {
    update,
    close,
    /** Marks everything so far as said, without saying it. */
    skip(text: string) {
      rewind(text)
      seen = text
      const fences = text.split('\n').filter((line) => FENCE.test(line)).length
      block = fences % 2 ? 'code' : 'text'
      if (block === 'code') fence = '```'
      at = text.length
      started ||= at > 0
      lineStart = !text || text.endsWith('\n')
    },
  }
}

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** Whether what the microphone heard is only the app's own voice. */
export function isEcho(heard: string, spoken: string[]): boolean {
  const words = wordsOf(heard)
  if (words.length < 3) return false
  const said = new Set(spoken.flatMap(wordsOf))
  return words.filter((word) => said.has(word)).length / words.length >= 0.8
}

/** Speech models write these when they are given silence or noise. */
export function isNoiseTranscript(text: string): boolean {
  const line = text.trim()
  if (!/[\p{L}\p{N}]/u.test(line)) return true
  if (/^[[(][^\])]*[\])]$/.test(line)) return true
  return /amara\.org|^(thanks|thank you) for watching[.!]*$|^(napisy (stworzone )?przez .*|dziękuję za (oglądanie|obejrzenie)[.!]*|untertitel (von|der) .*|sous-titr\S* (par|réalisés) .*|subtítulos (por|realizados) .*)$/i.test(line)
}

/** Where spoken text goes in the draft; with a length, over the words that were selected. */
export type Place = { start: number; end: number }

/** The draft around spoken text, with the spaces that are missing between them. */
export function spokenPieces(value: string, { start, end }: Place, text: string) {
  const before = value.slice(0, start)
  const after = value.slice(end)
  return {
    before,
    lead: before && !/\s$/.test(before) && !/^[,.;:!?)]/.test(text) ? ' ' : '',
    tail: after && !/^[\s,.;:!?)]/.test(after) ? ' ' : '',
    after,
  }
}

/** One change of a text: `from` to `to` became `length` letters. */
export type Edit = { from: number; to: number; length: number }

/** What was changed. `caret`, where the edit ended, tells two equal letters apart. */
export function editBetween(before: string, after: string, caret?: number): Edit {
  const shorter = Math.min(before.length, after.length)
  const most = caret === undefined ? shorter : Math.min(shorter, Math.max(0, after.length - caret))
  let same = 0
  while (same < most && before[before.length - 1 - same] === after[after.length - 1 - same]) same++
  let from = 0
  while (from < shorter - same && before[from] === after[from]) from++
  return { from, to: before.length - same, length: after.length - same - from }
}

/** Where a place is after an edit. What is typed right at it stands behind the spoken text; an edit inside takes its length. */
export function shiftPlace(place: Place, { from, to, length }: Edit): Place {
  if (from >= place.end) return place
  const shift = length - (to - from)
  if (to <= place.start) return { start: place.start + shift, end: place.end + shift }
  const start = Math.min(from, place.start)
  return { start, end: start }
}
