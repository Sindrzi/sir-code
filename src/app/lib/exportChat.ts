import { withoutFileKey } from '../../shared/chatFile'
import { namedMentions } from '../../shared/mentions'
import type { Message, ToolCall } from '../../shared/types'
import type { ConversationPage } from './api'
import { isNotice, noticeBody, noticeTitle } from './notices'
import { platform } from './platform'

const date = (at: number) => new Date(at).toLocaleString()

/** A chat's or a plan's title as the name of a file, on any system. */
export const safeName = (title: string) =>
  title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    // Windows drops these from an end, and a name of dots alone is a folder.
    .replace(/^[. ]+|[. ]+$/g, '')
    // Windows reads these as devices, whatever follows the dot.
    .replace(/^(?=(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$))/i, '_') || 'chat'

const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** One block that folds. The text in it cannot close it. */
const folded = (title: string, parts: string[]) => ['<details>', `<summary>${escaped(title.replace(/\s+/g, ' ').trim())}</summary>`, '', ...parts.flatMap((part) => [part, '']), '</details>', '']
/** Text as it is, inside a fence longer than any in it. */
const fenced = (text: string, language = '') => {
  let longest = 2
  for (const [marks] of text.matchAll(/`{3,}/g)) longest = Math.max(longest, marks.length)
  const fence = '`'.repeat(longest + 1)
  return `${fence}${language}\n${text.replace(/\n$/, '')}\n${fence}`
}

const ENDED: Record<string, string> = { error: ' · failed', declined: ' · not allowed' }

function toolBlock(tool: ToolCall): string[] {
  const input = tool.input === undefined ? '' : typeof tool.input === 'string' ? tool.input : JSON.stringify(tool.input, null, 2)
  return folded(`${tool.name}${tool.title ? ` · ${tool.title}` : ''}${ENDED[tool.status] ?? ''}`, [
    ...(input ? ['Input:', fenced(input, typeof tool.input === 'string' ? '' : 'json')] : []),
    ...(tool.output ? ['Result:', fenced(tool.output)] : []),
    ...(tool.error ? ['Error:', fenced(tool.error)] : []),
    ...(tool.attachments?.length ? [`Files: ${tool.attachments.map((item) => escaped(item.name)).join(', ')}`] : []),
  ])
}

const thoughtBlock = (text: string) => folded('Thinking', [fenced(text.trim())])

/** What the reply did before its answer, in the order it did it. */
function workOf(message: Message): string[] {
  if (!message.activity?.length) return [...(message.reasoning ?? []).flatMap(thoughtBlock), ...(message.tools ?? []).flatMap(toolBlock)]
  return message.activity.flatMap((step) => {
    if (step.kind === 'tool') return toolBlock(step.tool)
    if (!step.text.trim()) return []
    return step.kind === 'thought' ? thoughtBlock(step.text) : [`_${step.text.trim().replace(/\s+/g, ' ')}_`, '']
  })
}

/** A chat as a Markdown document to read, with its thinking and its tools in blocks that fold. */
export function chatToMarkdown(page: ConversationPage): string {
  // Never `push(...many)`: a call takes only so many values, and a chat can hold more lines.
  const lines: (string | string[])[] = [`# ${page.conversation.title}`, '', `_Model: ${page.conversation.model} · exported ${date(Date.now())}_`, '']
  const timeline = [
    ...page.messages.map((message) => ({ at: message.createdAt, message, mark: null })),
    ...(page.marks ?? []).map((mark) => ({ at: mark.createdAt, message: null, mark })),
  ].sort((a, b) => a.at - b.at)

  for (const item of timeline) {
    if (item.mark) {
      lines.push(item.mark.text.split(/\r\n?|\n/).map((line) => `> ${line}`), '')
      continue
    }
    const message = item.message!
    if (isNotice(message)) {
      lines.push(`## ${noticeTitle(message)}`, '', noticeBody(message).text || '_(empty)_', '')
      continue
    }
    // Only the person's messages hold mentions; an @ in a reply is part of it.
    const text = (message.role === 'user' ? namedMentions(message.content) : message.content).trim()
    // A reply that stopped before its first word is not shown in the chat either.
    const work = message.role === 'assistant' ? workOf(message) : []
    if (text || work.length) lines.push(`## ${message.role === 'user' ? 'You' : 'Assistant'}`, '', work, ...(text ? [text, ''] : []))
  }
  return withoutFileKey(`${lines.flat().join('\n').trimEnd()}\n`)
}

/** Hands over a file to keep; false when the person changed their mind. */
export async function saveFile(name: string, content: Blob): Promise<boolean> {
  const { saveText } = platform()
  if (saveText) return saveText(name, await content.text())
  const url = URL.createObjectURL(content)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  link.remove()
  // A question where to save a large file can stay open for a while.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return true
}

/** Hands over a Markdown file to keep, and returns its name; null when the person changed their mind. */
export async function downloadMarkdown(title: string, text: string): Promise<string | null> {
  const name = `${safeName(title)}.md`
  return (await saveFile(name, new Blob([text], { type: 'text/markdown;charset=utf-8' }))) ? name : null
}
