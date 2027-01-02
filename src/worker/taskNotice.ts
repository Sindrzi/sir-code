// What the model and the person are told when background work ends, and how
// the notice reaches the chat.

import type { TaskKind, TaskNoticeMeta } from '../shared/taskNotice'

export type TaskRecord = {
  id: string
  conversationId: string
  /** The helper that started it and is told about it; null for the chat. */
  subagentId: string | null
  replyId: string | null
  kind: TaskKind
  title: string
  tool: string
  status: 'running' | 'done' | 'error' | 'stopped'
  output: string
  exitCode: number | null
  logPath: string | null
  /** What it runs: the desktop service's command id, a helper, or a chat. */
  refId: string | null
  startedAt: number
  finishedAt: number | null
}

const RESULT_CHARS = 4_000

const statusOf = (task: TaskRecord): TaskNoticeMeta['status'] => (task.status === 'error' ? 'failed' : task.status === 'stopped' ? 'stopped' : 'completed')

const summaryOf = (task: TaskRecord): string => {
  const name = task.title.trim().replace(/\s+/g, ' ').slice(0, 200)
  const status = statusOf(task)
  const ended = status === 'completed' ? 'finished' : status === 'failed' ? 'failed' : 'was stopped'
  if (task.kind === 'command') return `Command "${name}" ${ended}${task.exitCode === null ? '' : ` with exit code ${task.exitCode}`}`
  if (task.kind === 'subagent') return `Subagent "${name}" ${ended}`
  if (task.kind === 'chat') return `Chat "${name}" ${ended}`
  if (task.kind === 'wait') return `The wait for "${name}" ${status === 'completed' ? 'is over: it happened' : status === 'failed' ? 'ended without it' : 'was stopped'}`
  return `Tool ${name} ${ended}`
}

export function noticeText(task: TaskRecord): string {
  const output = task.output.trim()
  const result = output.length > RESULT_CHARS ? `${output.slice(0, RESULT_CHARS)}\n… [cut; task_output with this task id returns more]` : output
  return [
    '# Background task finished',
    `task id: ${task.id}`,
    `kind: ${task.kind}`,
    `status: ${statusOf(task)}`,
    `summary: ${summaryOf(task)}`,
    ...(task.logPath ? [`output file: ${task.logPath}`] : []),
    'result:',
    result || '(no output)',
  ].join('\n')
}

export const noticeMeta = (task: TaskRecord, opts: { undelivered?: TaskNoticeMeta['undelivered'] } = {}): TaskNoticeMeta => ({
  taskId: task.id,
  kind: task.kind,
  title: task.title,
  status: statusOf(task),
  summary: summaryOf(task),
  ...(task.exitCode === null ? {} : { exitCode: task.exitCode }),
  ...(opts.undelivered ? { undelivered: opts.undelivered } : {}),
})

/**
 * How a notice gets to the model: into the reply that is running, by waking
 * the chat when none is, or not at all when a reply has already read it.
 */
export function deliveryPlan(state: { replyAlive: boolean; steerTaken: boolean; replyEnded: boolean }): 'steer' | 'wake' | 'none' {
  if (state.steerTaken) return 'none'
  return state.replyAlive && !state.replyEnded ? 'steer' : 'wake'
}
