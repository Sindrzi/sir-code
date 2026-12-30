import { plainMentions } from './mentions'

/** How long a chat's name may be, in characters as a person counts them. */
const LONGEST = 48
const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** The text as it is when it is short enough for a name, else its beginning, cut at a word. */
export function cutTitle(text: string): string {
  let count = 0
  for (const { index } of characters.segment(text)) {
    if (count++ < LONGEST) continue
    const cut = text.slice(0, index)
    const space = cut.lastIndexOf(' ')
    return (space > LONGEST / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?…–—-]+$/, '')
  }
  return text
}

/** How a file that travels inside the message is announced (attachmentText in desktop.ts). */
const ATTACHED = /^(?:Attached file|Attached image|Added to the workspace): (.+?)(?: \([^()]*\))?$/
/** The line that opens or closes a block of code. */
export const FENCE = /^\s*(?:`{3,}[^`]*|~{3,}.*)$/

/** A conversation title from its first message: the first line with words, cut at a word. */
export function titleFrom(content: string): string {
  const first = plainMentions(content).split(/\r?\n/).find((part) => part.trim() && !FENCE.test(part)) ?? ''
  const line = first.replace(/\s+/g, ' ').trim().replace(ATTACHED, (_, path: string) => path.split(/[\\/]/).pop() || path)
  const title = cutTitle(line)
  return title === line ? line || 'New chat' : `${title}…`
}
