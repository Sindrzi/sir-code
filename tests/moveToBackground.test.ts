import { expect, test } from 'bun:test'

import { canMoveToBackground, isMoveShortcut, newestRunningCall } from '../src/app/lib/moveToBackground'
import type { ActivityStep, ToolCall } from '../src/shared/types'

const call = (over: Partial<ToolCall>): ToolCall => ({ id: '1', name: 'run_command', status: 'running', input: {}, ...over })
const step = (over: Partial<ToolCall>): ActivityStep => ({ kind: 'tool', tool: call(over), startedAt: 1, ms: 0 })

test('only running work that can outlive the call can be moved', () => {
  expect(canMoveToBackground(call({}))).toBe(true)
  expect(canMoveToBackground(call({ name: 'wait_subagent' }))).toBe(true)
  expect(canMoveToBackground(call({ name: 'ask_questions' }))).toBe(false)
  expect(canMoveToBackground(call({ name: 'task_output' }))).toBe(false)
  expect(canMoveToBackground(call({ status: 'completed' }))).toBe(false)
  expect(canMoveToBackground(call({ status: 'pending' }))).toBe(false)
  expect(canMoveToBackground(call({ input: { run_in_background: true } }))).toBe(false)
})

test('the shortcut takes the newest running call', () => {
  const turn = { assistantMessageId: 'r1', approval: null, status: 'streaming' as const }
  const activity = [step({ id: '1' }), step({ id: '2' }), step({ id: '3', status: 'completed' })]
  expect(newestRunningCall({ ...turn, activity })?.id).toBe('2')
  expect(newestRunningCall({ ...turn, activity: [] })).toBe(null)
  expect(newestRunningCall({ ...turn, activity, assistantMessageId: null })).toBe(null)
  expect(newestRunningCall({ ...turn, activity, status: 'error' })).toBe(null)
  // The call is held for the person's yes or no: nothing runs yet.
  expect(newestRunningCall({ ...turn, activity, approval: { id: 'a', tool: 'read_file' } })).toBe(null)
})

test('Ctrl+B, or Cmd+B on a Mac, and nothing near it', () => {
  const key = (over: object) => ({ key: 'b', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, repeat: false, ...over })
  expect(isMoveShortcut(key({ ctrlKey: true }), false)).toBe(true)
  expect(isMoveShortcut(key({ metaKey: true }), true)).toBe(true)
  // Ctrl+B moves the caret on a Mac.
  expect(isMoveShortcut(key({ ctrlKey: true }), true)).toBe(false)
  expect(isMoveShortcut(key({ ctrlKey: true, shiftKey: true }), false)).toBe(false)
  expect(isMoveShortcut(key({ ctrlKey: true, altKey: true }), false)).toBe(false)
  expect(isMoveShortcut(key({ ctrlKey: true, repeat: true }), false)).toBe(false)
  expect(isMoveShortcut(key({}), false)).toBe(false)
})
