import { expect, test } from 'bun:test'

import { noticeLabel } from '../src/shared/taskNotice'
import { deliveryPlan, noticeMeta, noticeText, type TaskRecord } from '../src/worker/taskNotice'

const task = (over: Partial<TaskRecord>): TaskRecord => ({
  id: 'task-1',
  conversationId: 'c1',
  subagentId: null,
  replyId: 'r1',
  kind: 'command',
  title: 'npm test',
  tool: 'run_command',
  status: 'done',
  output: 'ok',
  exitCode: 0,
  logPath: '/w/.sircode/tasks/cmd-1.log',
  refId: 'cmd-1',
  startedAt: 1,
  finishedAt: 2,
  ...over,
})

test('notice text follows the Claude Code shape', () => {
  const text = noticeText(task({ output: 'x'.repeat(9_000) }))
  expect(text.startsWith('# Background task finished\n')).toBe(true)
  for (const line of ['task id: task-1', 'kind: command', 'status: completed', 'summary: Command "npm test" finished with exit code 0', 'output file: /w/.sircode/tasks/cmd-1.log']) {
    expect(text.split('\n')).toContain(line)
  }
  const result = text.slice(text.indexOf('result:\n') + 8)
  expect(result.startsWith('x'.repeat(4_000))).toBe(true)
  expect(result).not.toContain('x'.repeat(4_001))
  expect(result).toContain('task_output')
})

test('a command that failed says so', () => {
  const text = noticeText(task({ exitCode: 2, status: 'error' }))
  expect(text).toContain('status: failed')
  expect(text).toContain('summary: Command "npm test" failed with exit code 2')
})

test('labels', () => {
  const label = (over: Partial<TaskRecord>, opts?: Parameters<typeof noticeMeta>[1]) => noticeLabel(noticeMeta(task(over), opts))
  expect(label({ kind: 'subagent', title: 'General' })).toBe('Subagent “General” finished')
  expect(label({})).toBe('Command finished · npm test · exit 0')
  expect(label({ status: 'error', exitCode: 1 })).toBe('Command failed · npm test · exit 1')
  expect(label({ status: 'stopped', exitCode: null })).toBe('Command stopped · npm test')
  expect(label({ kind: 'tool', title: 'fetch_url', tool: 'fetch_url', status: 'error', exitCode: null })).toBe('Task failed · fetch_url')
  expect(label({ kind: 'chat', title: 'Docs', status: 'stopped', exitCode: null })).toBe('Chat “Docs” stopped')
  expect(label({}, { undelivered: 'limit' })).toBe('Command finished · npm test · exit 0 · Not delivered: daily reply limit')
  expect(label({ title: `first\n${'y'.repeat(200)}` })).toBe('Command finished · first… · exit 0')
})

test('delivery plan', () => {
  expect(deliveryPlan({ replyAlive: true, steerTaken: false, replyEnded: false })).toBe('steer')
  expect(deliveryPlan({ replyAlive: false, steerTaken: false, replyEnded: false })).toBe('wake')
  // The reply ended without reading the notice: it must not be lost.
  expect(deliveryPlan({ replyAlive: false, steerTaken: false, replyEnded: true })).toBe('wake')
  // It was read just before the end: it must not arrive twice.
  expect(deliveryPlan({ replyAlive: false, steerTaken: true, replyEnded: true })).toBe('none')
  expect(deliveryPlan({ replyAlive: true, steerTaken: true, replyEnded: false })).toBe('none')
})

test('two tasks ending in an idle chat start one reply', () => {
  // The first wakes the chat; by the time the second is delivered a reply is running.
  expect(deliveryPlan({ replyAlive: false, steerTaken: false, replyEnded: false })).toBe('wake')
  expect(deliveryPlan({ replyAlive: true, steerTaken: false, replyEnded: false })).toBe('steer')
})
