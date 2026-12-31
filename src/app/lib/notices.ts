// Rows in a chat the person did not write: a notice that background work
// ended, a message from another chat or helper, or the state of the goal. The stored text is written
// for the model; these take out what the person should read.

import { messageLabel, type AgentMessageMeta } from '../../shared/agentMessage'
import { goalLabel, type GoalNoticeMeta } from '../../shared/goal'
import { noticeLabel, undeliveredText, type TaskNoticeMeta } from '../../shared/taskNotice'
import type { Message } from '../../shared/types'

export { noticeBody } from '../../shared/taskNotice'

export type MessageAction = 'copy' | 'edit' | 'retry'

/** The parts of a row that make it a notice, in a chat or in a helper's session. */
export type NoticeRow = Pick<Message, 'content' | 'kind' | 'meta'>

export const isNotice = (message: Pick<Message, 'kind'>): boolean => message.kind === 'task' || message.kind === 'message' || message.kind === 'goal'

/** The messages the person wrote; notices stand as their rows too. */
export const writtenMessages = (messages: Message[]) => messages.filter((message) => message.role === 'user' && !isNotice(message))

/** Whether the chat ends with a question of the person's. Notices are neither questions nor answers. */
export const isUnanswered = (messages: Message[]): boolean => messages.findLast((message) => !isNotice(message))?.role === 'user'

/** What the person can do with a message. Notices are records: nothing. */
export function messageActions(message: Message): MessageAction[] {
  if (isNotice(message)) return []
  return message.role === 'user' ? ['copy', 'edit'] : ['copy', 'retry']
}

export const taskMeta = (message: NoticeRow): TaskNoticeMeta | null =>
  message.kind === 'task' && message.meta && 'taskId' in message.meta ? message.meta : null

export const agentMeta = (message: NoticeRow): AgentMessageMeta | null =>
  message.kind === 'message' && message.meta && 'from' in message.meta ? message.meta : null

export const goalMeta = (message: NoticeRow): GoalNoticeMeta | null =>
  message.kind === 'goal' && message.meta && 'goal' in message.meta ? message.meta : null

/** The notice in one line, with why it was not delivered when it was not. */
export function noticeTitle(message: NoticeRow): string {
  const task = taskMeta(message)
  if (task) return noticeLabel(task)
  if (message.kind === 'task') return 'Background task finished'
  const goal = goalMeta(message)
  if (goal) return goal.undelivered ? `${goalLabel(goal)} · ${undeliveredText(goal.undelivered)}` : goalLabel(goal)
  if (message.kind === 'goal') return 'Goal'
  const agent = agentMeta(message)
  if (!agent) return 'Message from another session'
  const label = messageLabel(agent.from.kind, agent.from.title)
  return agent.undelivered ? `${label} · ${undeliveredText(agent.undelivered)}` : label
}
