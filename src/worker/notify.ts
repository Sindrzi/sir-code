// Telling the person that a chat finished, stopped or needs them. The Worker
// asks the desktop app, so it also works when no window shows the chat.

import type { Env } from './env'
import { callService } from './service'

export type PersonNotice = { kind: 'done' | 'error' | 'approval' | 'question'; conversationId: string; title: string; body: string }

const TITLE_CHARS = 80
const BODY_CHARS = 200
const TIMEOUT_MS = 1_500

const LEAD: Record<PersonNotice['kind'], string> = {
  done: 'Finished',
  error: 'Stopped with an error',
  approval: 'Needs your permission',
  question: 'Asks you',
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)

const plainLine = (line: string) =>
  line
    .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~)(?=\S)(.*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, '$1$2')
    .replace(/(^|\W)_(?=\S)([^_]*?\S)_(?!\w)/g, '$1$2')
    .replace(/`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** The first line worth reading, without its markdown. */
const firstLine = (markdown: string) => {
  const pick = (text: string) =>
    text
      .split('\n')
      .filter((line) => !/^\s*(?:```|~~~|[-*_=|: ]+$)/.test(line))
      .map(plainLine)
      .find(Boolean)
  return pick(markdown.replace(/^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1|$(?![\s\S]))/gm, '')) ?? pick(markdown) ?? ''
}

/** The notification's texts: the chat's name, then what happened in it. */
export function noticeFor(kind: PersonNotice['kind'], chatTitle: string, detail: string): Pick<PersonNotice, 'title' | 'body'> {
  const line = firstLine(detail)
  return {
    title: cut(chatTitle.replace(/\s+/g, ' ').trim() || 'Sir Code', TITLE_CHARS),
    body: line ? cut(`${LEAD[kind]}: ${line}`, BODY_CHARS) : `${LEAD[kind]}.`,
  }
}

/** Best effort: a missing desktop app must never break a reply. */
export async function notifyPerson(env: Env, notice: PersonNotice): Promise<void> {
  try {
    const response = await callService(env, '/notify', {
      json: notice,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    await response.body?.cancel()
  } catch {
    /* the desktop app is not running */
  }
}
