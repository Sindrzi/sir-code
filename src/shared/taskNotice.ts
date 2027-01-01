// A notice that background work ended, as the chat shows it. Shared by the
// Worker, which writes it, and the app, which draws it like a tool card.

import { goalBody } from './goal'

export type TaskKind = 'tool' | 'command' | 'subagent' | 'chat' | 'wait' | 'persistent' | 'resumed'

/** Why the agent was not woken for a notice. */
export type Undelivered = 'limit' | 'error'

export const undeliveredText = (reason: Undelivered): string => (reason === 'limit' ? 'Not delivered: daily reply limit' : 'Not delivered')

export type TaskNoticeMeta = {
  taskId: string
  kind: TaskKind
  title: string
  status: 'completed' | 'failed' | 'stopped'
  summary: string
  exitCode?: number
  /** Why the agent was not woken for it. */
  undelivered?: Undelivered
}

const oneLine = (text: string, max = 80) => {
  const first = text.trim().split('\n')[0]!.trim()
  if (first.length > max) return `${first.slice(0, max - 1).trimEnd()}…`
  return text.trim().includes('\n') ? `${first}…` : first
}

/** The card's one line, e.g. `Subagent “General” finished`. */
export function noticeLabel(meta: TaskNoticeMeta): string {
  const ended = meta.status === 'completed' ? 'finished' : meta.status
  const title = oneLine(meta.title)
  const label =
    meta.kind === 'subagent'
      ? `Subagent “${title}” ${ended}`
      : meta.kind === 'chat'
        ? `Chat “${title}” ${ended}`
        : meta.kind === 'command'
          ? `Command ${ended} · ${title}${meta.exitCode === undefined ? '' : ` · exit ${meta.exitCode}`}`
          : meta.kind === 'wait'
            ? `${meta.status === 'completed' ? 'It happened' : meta.status === 'failed' ? 'Did not happen' : 'Wait stopped'} · ${title}`
            : // Not an end: the work goes on.
              meta.kind === 'persistent'
              ? 'Goes on after Sir Code was closed'
              : meta.kind === 'resumed'
                ? meta.title
                : `Task ${ended} · ${title}`
  if (!meta.undelivered) return label
  return `${label} · ${undeliveredText(meta.undelivered)}`
}

/** What an opened notice shows: the result, or the message itself, without what is written for the model. */
export function noticeBody(message: { content: string; kind?: string; meta?: unknown }): { text: string; logPath?: string } {
  const { content } = message
  if (message.kind === 'goal') return { text: goalBody(content, message.meta) }
  if (message.kind === 'message') {
    // A heading and a line about who wrote, then a blank line and the text.
    const header = /^# Message from [^\n]*\n[^\n]*\n\n/.exec(content)
    return { text: (header ? content.slice(header[0].length) : content).trim() }
  }
  const at = content.indexOf('\nresult:\n')
  if (at < 0) return { text: content.trim() }
  const logPath = /^output file: (.+)$/m.exec(content.slice(0, at))?.[1]
  const result = content
    .slice(at + '\nresult:\n'.length)
    // How to read the rest is advice for the model.
    .replace(/\n… \[cut; task_output [^\n]*\]$/, '\n… (shortened)')
    .trim()
  return { text: result === '(no output)' ? '' : result, ...(logPath ? { logPath } : {}) }
}
