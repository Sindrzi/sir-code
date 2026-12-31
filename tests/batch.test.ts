import { expect, test } from 'bun:test'

import { groupSteps } from '../src/app/lib/batch'
import type { ActivityStep } from '../src/shared/types'
import { createRegistry } from '../src/worker/replyRegistry'

const tool = (id: string, batch?: string): ActivityStep => ({ kind: 'tool', tool: { id, name: 'read_file', status: 'completed', ...(batch ? { batch, batchSize: 2 } : {}) }, startedAt: 0, ms: 0 })

test('calls of one round make one step, and others stay as they are', () => {
  const grouped = groupSteps([tool('a'), tool('b', 'x'), tool('c', 'x'), tool('d', 'y'), { kind: 'note', text: 'n', startedAt: 0, ms: 0 }, tool('e')])
  expect(grouped.map((step) => (step.kind === 'batch' ? step.steps.map((item) => item.tool.id) : step.kind))).toEqual(['tool', ['b', 'c'], ['d'], 'note', 'tool'])
})

test('a batch can be let go of only while its reply runs', () => {
  const replies = createRegistry()
  expect(replies.detachBatch('r', 'x')).toBe(false)
  const entry = replies.begin('c', 'r')
  expect(replies.detachBatch('r', 'x')).toBe(true)
  expect(entry.detachedBatches.has('x')).toBe(true)
})
