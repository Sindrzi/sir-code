// The text form of an @ mention, shared by the composer, the messages and the
// Worker. A message is saved as plain text, so a mention is written into it:
//
//   @src/app/main.ts                a file or a folder/ in the chat's folder
//   @[Trip plan](chat:ID)           another chat
//   @[image.png](attachment:REF)    a file attached here or in another chat
//   @[Report](artifact:ID)          an artifact
//   @[my file.txt](file:my%20file.txt)  a path the short form cannot hold
//
// An attachment's REF is the full path of the kept file, or MESSAGE.N for the
// N-th file of an earlier message, or local-… when it only travels inside the
// message itself. The composer shows the long forms as @[label].

import type { FileFacts } from './fileFacts'

export type MentionKind = 'chat' | 'file' | 'folder' | 'attachment' | 'artifact'

export type MentionTarget = { kind: MentionKind; ref: string; label: string }

/** A mention found in a text; `start` and `end` cover the whole token. */
export type Mention = MentionTarget & { start: number; end: number }

/** One row of the @ menu. */
export type MentionItem = MentionTarget & {
  /** What tells it apart: the folder, the chat it came from, its kind. */
  detail?: string
  updatedAt?: number
}

export type MentionResults = {
  files: MentionItem[]
  attachments: MentionItem[]
  artifacts: MentionItem[]
  chats: MentionItem[]
  /** The folder was too large to look through completely. */
  truncated?: boolean
}

/** What opening a mention shows. */
export type MentionPreview = {
  type: 'text' | 'image' | 'binary' | 'folder'
  name: string
  path?: string
  bytes?: number
  facts?: FileFacts
  mediaType?: string
  url?: string
  downloadUrl?: string
  content?: string
  truncated?: boolean
  listing?: string[]
}

const KIND = '(chat|file|attachment|artifact)'
/** What follows the label of a long mention. */
const ADDRESS = new RegExp(String.raw`\]\(${KIND}:([^()\s]+)\)`, 'y')
const ADDRESSED = new RegExp(String.raw`\]\(${KIND}:`, 'y')
const PLAIN = /@([^\s@()[\]<>"'`|*?]+)/y
/** An extension with a letter in it, so "@v1.2" stays a word. */
const EXTENSION = /\.(?=[\w-]*[a-z])[\w-]{1,12}$/i
const DOMAIN = /^[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|edu|gov|io|dev|pl|eu)$/i

const lastPart = (path: string) => path.replace(/\/$/, '').split('/').pop() || path

const decode = (value: string): string | null => {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}
const encodeRef = (value: string) =>
  value.replace(/[%\s()\u0000-\u001f]/g, (char) => (char === '(' ? '%28' : char === ')' ? '%29' : encodeURIComponent(char)))
const escapeLabel = (value: string) => value.replace(/[\\[\]]/g, '\\$&')
const unescapeLabel = (value: string) => value.replace(/\\(.)/g, '$1')

/** Where inline code is in a part without fences. A run of marks closes with the next one as long, in the same paragraph. */
function inlineCode(text: string): [number, number][] {
  const blanks = [...text.matchAll(/\n\s*\n/g)].map((match) => match.index)
  let paragraph = 0
  const marks = [...text.matchAll(/`+/g)].map(({ index, 0: run }) => {
    while (paragraph < blanks.length && blanks[paragraph] < index) paragraph++
    return { start: index, length: run.length, paragraph }
  })
  const closing: (number | undefined)[] = []
  const next = new Map<number, number>()
  for (let n = marks.length - 1; n >= 0; n--) {
    const same = next.get(marks[n].length)
    if (same !== undefined && marks[same].paragraph === marks[n].paragraph) closing[n] = same
    next.set(marks[n].length, n)
  }
  const ranges: [number, number][] = []
  for (let n = 0; n < marks.length; n++) {
    const close = closing[n]
    if (close === undefined) continue
    ranges.push([marks[n].start, marks[close].start + marks[close].length])
    n = close
  }
  return ranges
}

/** Where code is, as [start, end) pairs in order: an @ there is just code. */
function codeRanges(text: string): [number, number][] {
  const ranges: [number, number][] = []
  if (!text.includes('`') && !text.includes('~~~')) return ranges
  let at = 0
  let fence: { mark: string; start: number } | null = null
  let open = 0
  const inline = (from: number, to: number) => {
    for (const [start, end] of inlineCode(text.slice(from, to))) ranges.push([from + start, from + end])
  }
  for (const line of text.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark && mark[0] === fence.mark[0] && mark.length >= fence.mark.length && !line.trim().slice(mark.length).trim()) {
        ranges.push([fence.start, at + line.length])
        fence = null
        open = at + line.length
      }
    } else if (mark) {
      inline(open, at)
      fence = { mark, start: at }
    }
    at += line.length + 1
  }
  if (fence) ranges.push([fence.start, text.length])
  else inline(open, text.length)
  return ranges
}

/** Whether a place is code. Has to be asked from the start of the text to its end. */
function codeReader(text: string): (at: number) => boolean {
  const ranges = codeRanges(text)
  let n = 0
  return (at) => {
    while (n < ranges.length && ranges[n][1] <= at) n++
    return n < ranges.length && at >= ranges[n][0]
  }
}

/**
 * Where the label that begins at a place ends: at its `]`, or at whatever no
 * label holds. Labels that begin inside another end where that one does, so
 * the place is kept, and a text full of `@[` is read once.
 */
function labelReader(text: string): (from: number) => number {
  let end = 0
  return (from) => {
    if (from <= end) return end
    for (end = from; end < text.length && text[end] !== ']' && text[end] !== '\n'; end++) {
      if (text[end] !== '\\') continue
      // An escaped character; the end of a line cannot be one.
      if (end + 1 >= text.length || /[\n\r\u2028\u2029]/.test(text[end + 1])) break
      end++
    }
    return end
  }
}

/** A path without the signs of the sentence it ends. */
const withoutEnd = (path: string) => {
  let end = path.length
  while (end > 0 && '.,;:!?}”»…'.includes(path[end - 1])) end--
  return path.slice(0, end)
}

/** Every mention in a text, in order. Code and e-mail addresses are left alone. */
export function parseMentions(text: string): Mention[] {
  if (!text.includes('@')) return []
  const isCode = codeReader(text)
  const labelEnd = labelReader(text)
  /** The address after a label that ends at a place: undefined when there is none, null when nothing can have it. */
  let address: { at: number; found: { kind: 'chat' | 'file' | 'attachment' | 'artifact'; ref: string; end: number } | null | undefined } = { at: -1, found: undefined }
  const addressAt = (at: number) => {
    if (address.at === at) return address.found
    address = { at, found: undefined }
    ADDRESS.lastIndex = at
    const match = ADDRESS.exec(text)
    if (!match) return undefined
    const ref = decode(match[2])
    const kind = match[1] as 'chat' | 'file' | 'attachment' | 'artifact'
    const good = ref && !ref.includes('\0') && (kind !== 'chat' || /^[\w-]{1,64}$/.test(ref))
    return (address.found = good ? { kind, ref, end: at + match[0].length } : null)
  }
  const found: Mention[] = []
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (isCode(at)) continue
    if (text[at + 1] === '[') {
      const end = labelEnd(at + 2)
      const long = end > at + 2 ? addressAt(end) : undefined
      if (long === null) continue
      if (long) {
        const folder = long.kind === 'file' && long.ref.endsWith('/')
        found.push({ kind: folder ? 'folder' : long.kind, ref: long.ref, label: unescapeLabel(text.slice(at + 2, end)), start: at, end: long.end })
        at = long.end - 1
        continue
      }
    }
    if (at > 0 && !/[\s([{"'„“«]/.test(text[at - 1])) continue
    PLAIN.lastIndex = at
    const plain = withoutEnd(PLAIN.exec(text)?.[1] ?? '')
    if (!plain) continue
    const ref = plain.replace(/\\/g, '/')
    const folder = ref.endsWith('/') && ref.length > 1
    if (!folder && (!EXTENSION.test(lastPart(ref)) || DOMAIN.test(ref))) continue
    found.push({ kind: folder ? 'folder' : 'file', ref, label: lastPart(ref), start: at, end: at + 1 + plain.length })
    at += plain.length
  }
  return found
}

/** A name that fits on one line of a message. */
export const cleanLabel = (value: string) => {
  const line = value.replace(/\s+/g, ' ').trim()
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line || 'Untitled'
}

/** The text that stands for a picked item. */
export function mentionToken({ kind, ref, label }: MentionTarget): string {
  if (kind === 'file' || kind === 'folder') {
    const short = `@${ref}`
    const [found, more] = parseMentions(short)
    if (found && !more && found.ref === ref && found.end === short.length) return short
  }
  return `@[${escapeLabel(cleanLabel(label))}](${kind === 'folder' ? 'file' : kind}:${encodeRef(ref)})`
}

/** `@[label]`, the way the composer shows a long mention. */
export const shownToken = (label: string) => `@[${escapeLabel(cleanLabel(label))}]`

/** A text with every mention written anew. `token` is how it stands there. */
export const replaceMentions = (text: string, by: (mention: Mention, token: string) => string) => {
  let result = ''
  let at = 0
  for (const mention of parseMentions(text)) {
    result += text.slice(at, mention.start) + by(mention, text.slice(mention.start, mention.end))
    at = mention.end
  }
  return result + text.slice(at)
}

/** A message as the composer shows it: the addresses are hidden, the names stay. */
export const compactMentions = (text: string) =>
  replaceMentions(text, (_mention, token) => (token.startsWith('@[') ? token.slice(0, token.lastIndexOf('](') + 1) : token))

/** Where each mention's hidden address stands: in the text as it is, and where the name before it ends as it is shown. */
const hiddenIn = (text: string) => {
  let hidden = 0
  return parseMentions(text).flatMap(({ start, end }) => {
    if (!text.startsWith('@[', start)) return []
    const from = start + text.slice(start, end).lastIndexOf('](') + 1
    const found = { shownStart: start - hidden, shownEnd: from - hidden, from, to: end, length: end - from }
    hidden += found.length
    return [found]
  })
}
/** A place in a message as the composer shows it (compactMentions), for one in the whole text. */
export const shownOffset = (text: string, at: number): number => at - hiddenIn(text).reduce((sum, { from, to }) => sum + Math.max(0, Math.min(at, to) - from), 0)
/** The other way round. A place inside a name becomes the one behind it: nothing may be put into a mention. */
export function fullOffset(text: string, shown: number): number {
  let hidden = 0
  for (const mention of hiddenIn(text)) {
    if (shown <= mention.shownStart) break
    if (shown <= mention.shownEnd) return mention.to
    hidden += mention.length
  }
  return shown + hidden
}

/** A message with every mention reduced to its name, for titles. */
export const plainMentions = (text: string) => replaceMentions(text, (mention) => mention.label)

/** A message with named mentions reduced to their names. A path typed as it is stays whole. */
export const namedMentions = (text: string) => replaceMentions(text, (mention, token) => (token.startsWith('@[') ? mention.label : token))

/** Undoes compactMentions. `known` maps a label to its full token. */
export function expandLabels(shown: string, known: ReadonlyMap<string, string>): string {
  const isCode = codeReader(shown)
  const labelEnd = labelReader(shown)
  let result = ''
  let copied = 0
  for (let at = shown.indexOf('@['); at >= 0; at = shown.indexOf('@[', at + 1)) {
    const end = labelEnd(at + 2)
    if (end === at + 2 || shown[end] !== ']') continue
    ADDRESSED.lastIndex = end
    if (ADDRESSED.test(shown)) continue
    const token = isCode(at) ? undefined : known.get(unescapeLabel(shown.slice(at + 2, end)))
    if (token !== undefined) {
      result += shown.slice(copied, at) + token
      copied = end + 1
    }
    // What stands in a label is part of it.
    at = end
  }
  return result + shown.slice(copied)
}

/** The full token of every long mention in a text, by label. */
export const tokensByLabel = (text: string) =>
  new Map(parseMentions(text).flatMap(({ label, start, end }) => (text.startsWith('@[', start) ? [[label, text.slice(start, end)] as const] : [])))

/** image.png, then image-2.png: a mention finds its file by name. */
export function uniqueLabel(name: string, taken: { has(label: string): boolean }): string {
  const label = cleanLabel(name)
  if (!taken.has(label)) return label
  const dot = label.lastIndexOf('.')
  const [stem, extension] = dot > 0 ? [label.slice(0, dot), label.slice(dot)] : [label, '']
  for (let n = 2; ; n++) if (!taken.has(`${stem.slice(0, 60)}-${n}${extension}`)) return `${stem.slice(0, 60)}-${n}${extension}`
}

/** What is being typed after an @ at the caret, or null when that is no mention. */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  const line = text.lastIndexOf('\n', caret - 1) + 1
  const start = text.lastIndexOf('@', caret - 1)
  if (start < line || caret <= start) return null
  if (start > 0 && !/[\s(]/.test(text[start - 1])) return null
  const query = text.slice(start + 1, caret)
  // A few words are enough to find a chat by its title; more is a sentence.
  if (/^[\s[]/.test(query) || /\s\s/.test(query) || query.length > 60 || query.split(/\s/).length > 4) return null
  if (codeReader(text)(start) || (text.slice(line, start).match(/`/g)?.length ?? 0) % 2) return null
  // "@src/a.ts and": that mention is complete.
  if (/\s/.test(query) && parseMentions(text.slice(0, caret)).some((mention) => mention.start === start)) return null
  return { start, query }
}
