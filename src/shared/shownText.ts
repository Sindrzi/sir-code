// Text of a tool call as a person has to see it before they say yes. Stricter
// than a page of text, looser than visibleText of ownTools.ts: that one is for
// programs, where a joiner has no business, this one keeps what real words and
// emoji need.

/** Characters nobody sees, or that move the text beside them, and the spaces of LOOKALIKE. */
const SPECIAL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/gu
/** Spaces that look like the usual one and are not it: two arguments drawn, one meant. */
const LOOKALIKE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/
/** Number and abbreviation signs that Unicode counts among them, though they are drawn. */
const DRAWN = /[\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}]/u
/** Scripts that spell words with joiners. */
const JOINED = '[\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}]'
const JOINED_BEFORE = new RegExp(`${JOINED}$`, 'u')
const JOINED_AFTER = new RegExp(`^${JOINED}`, 'u')

/** Whether the character does its real work here: it joins an emoji or letters, or picks the look of the one before it. */
function belongs(char: string, before: string, after: string): boolean {
  if (char === '\u200D' && /\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?$/u.test(before) && /^\p{Extended_Pictographic}/u.test(after)) return true
  if (char === '\u200D' || char === '\u200C') return JOINED_BEFORE.test(before) && JOINED_AFTER.test(after)
  if (char === '\uFE0E' || char === '\uFE0F') return /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}]$/u.test(before) || (/[0-9#*]$/.test(before) && after.startsWith('\u20E3'))
  // The form of one Han character, as in Japanese names.
  return /[\u{E0100}-\u{E01EF}]/u.test(char) && /\p{Script=Han}$/u.test(before)
}

const spelled = (char: string): string => {
  const code = char.codePointAt(0)!
  if (char === '\r') return '\\r'
  const hex = code.toString(16)
  return code < 0x100 ? `\\x${hex.padStart(2, '0')}` : code < 0x10000 ? `\\u${hex.padStart(4, '0')}` : `\\u{${hex}}`
}

/** Fields that people read as sentences, where a no-break space is ordinary. */
const PROSE = new Set(['message', 'task', 'prompt', 'content', 'description', 'title', 'question', 'query'])
/** Whether a field of a tool holds prose. Not for connected tools: only they know what their fields are. */
export const isProse = (tool: string, key: string): boolean => !tool.startsWith('mcp__') && !tool.startsWith('own__') && (PROSE.has(key) || (key === 'text' && (tool === 'speak' || tool === 'artifact_create')))

/** Spells out what could hide or reorder a part of the text, and outside prose the unusual spaces; line ends and tabs stay. */
export const shownText = (text: string, prose = false): string =>
  // In one pass, so that each character is judged by what stands around it in the text itself.
  text.replace(SPECIAL, (char, at: number) => {
    if (char === '\n' || char === '\t' || DRAWN.test(char)) return char
    if (LOOKALIKE.test(char)) return prose ? char : spelled(char)
    const end = at + char.length
    return belongs(char, text.slice(Math.max(0, at - 4), at), text.slice(end, end + 2)) ? char : spelled(char)
  })

/** The same for a value that has one line, so that it cannot start another. */
export const shownLine = (text: string): string => shownText(text).replace(/\n/g, '\\n').replace(/\t/g, '\\t')

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u
/** What ends a word of a command: white space and every ASCII sign but the ones names are made with. */
const BETWEEN = /([\s!-,/:-@[-^`{-~]+)/u

/**
 * The text in pieces, with each word that holds right-to-left letters on its
 * own. Drawn apart, such words stay in the order they are written in; side by
 * side they would trade places, and with them the arguments of a command.
 */
export function inOrder(text: string): { text: string; rtl: boolean }[] {
  if (!RTL.test(text)) return [{ text, rtl: false }]
  const pieces: { text: string; rtl: boolean }[] = []
  for (const word of text.split(BETWEEN)) {
    const last = pieces.at(-1)
    if (RTL.test(word)) pieces.push({ text: word, rtl: true })
    else if (last && !last.rtl) last.text += word
    else if (word) pieces.push({ text: word, rtl: false })
  }
  return pieces
}
