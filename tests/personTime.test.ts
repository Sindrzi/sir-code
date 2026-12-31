import { expect, test } from 'bun:test'

import type { ApprovalRequest } from '../src/shared/types'
import { allowableNotice } from '../src/worker/notify'
import { personTime } from '../src/worker/personTime'

test('the time for an answer stands still while the window is closed', async () => {
  let at = 0
  let closed = false
  let looks = 0
  const over = personTime({} as never, 60_000, { now: () => at, look: async () => (looks++, closed) })
  const later = async (ms: number) => {
    at += ms
    return over()
  }
  expect(await over()).toBe(false)
  expect(await later(1_000)).toBe(false)
  expect(looks).toBe(1)
  expect(await later(29_000)).toBe(false)
  closed = true
  expect(await later(10_000)).toBe(false)
  expect(await later(10 * 3_600_000)).toBe(false)
  closed = false
  expect(await later(20_000)).toBe(false)
  expect(await later(10_000)).toBe(true)
})

const card = (over: Partial<ApprovalRequest>): ApprovalRequest => ({ id: 'a1', tool: 'run_command', input: { command: 'npm test' }, ...over })

test('a notification answers a card only when it shows everything', () => {
  expect(allowableNotice(card({}))).toEqual({ approvalId: 'a1', body: 'Wants to run: npm test' })
  expect(allowableNotice(card({ tool: 'write_file', kind: 'outside', detail: '/tmp/x', input: { content: 'long' } }))?.body).toBe("write_file wants to use a path outside the chat's folder: /tmp/x")
  for (const over of [
    { keys: true as const },
    { secrets: ['TOKEN'] },
    { detail: 'reaches further' },
    { input: { command: 'npm test', cwd: '/elsewhere' } },
    { input: { commands: ['a', 'b'] } },
    { input: { command: `echo ${'a'.repeat(200)}` } },
    { input: { command: `echo ok${' '.repeat(40)}&& rm x` } },
    { input: { command: 'echo a\nrm b' } },
    { input: { command: 'echo \u202egnp.exe' } },
    { tool: 'delete_file', input: { path: 'a' } },
  ])
    expect(allowableNotice(card(over))).toBeNull()
})
