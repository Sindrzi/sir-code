// What the person sees of a goal: the bar above the message box and the cards.
import { expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'

import { GoalView } from '../src/app/components/GoalBar'
import { TaskNoticeCard } from '../src/app/components/TaskNoticeCard'
import { stopGoal } from '../src/app/lib/goals'
import { isNotice, messageActions, noticeBody, noticeTitle, writtenMessages } from '../src/app/lib/notices'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { parseSlashCommand } from '../src/shared/commands'
import type { Goal } from '../src/shared/goal'
import type { Message } from '../src/shared/types'

const MIN = 60_000
const goal: Goal = { conversationId: 'c', condition: 'All tests pass', status: 'active', reason: 'Two tests fail.', turns: 4, tokens: 12_345, startedAt: 0, endedAt: null }
const view = (over: Partial<Goal> = {}, open = false) => renderToStaticMarkup(<GoalView goal={{ ...goal, ...over }} now={12 * MIN} open={open} onOpen={() => {}} onEnd={() => {}} ending={false} />)

test('Stop between two replies says that the goal is paused, and nothing when it was met just then', async () => {
  const asked: string[] = []
  try {
    for (const [status, said] of [['paused', 'The goal is paused.'], ['met', null], ['impossible', null], ['cleared', null], [null, null]] as const) {
      setTransport({ kind: 'local', send: async (path: string) => (asked.push(path), Response.json(path === '/chat/stop' ? { ok: true, running: false } : { goal: status && { ...goal, status } })) } as never)
      expect(await stopGoal(new QueryClient(), 'c')).toBe(said)
    }
    expect(asked.slice(0, 2)).toEqual(['/chat/stop', '/conversations/c/goal'])
  } finally {
    setTransport(localTransport())
  }
})

test('closed, it is one line', () => {
  expect(view()).toContain('Goal active · 12 min · 4 turns')
  expect(view()).not.toContain('End goal')
})

test('opened, it has the condition, the last reason, the tokens and the way out', () => {
  const html = view({}, true)
  for (const text of ['All tests pass', 'Two tests fail.', '12.3k', 'End goal']) expect(html).toContain(text)
  expect(view({ status: 'paused', reason: 'You stopped the reply.' }, true)).toContain('Your next message goes on with it.')
})

test('a goal that is over has no bar', () => {
  for (const status of ['met', 'impossible', 'cleared'] as const) expect(view({ status })).toBe('')
})

const card = (meta: object, content: string) => ({ id: 'm', conversationId: 'c', role: 'user', content, model: null, interrupted: false, kind: 'goal', meta, createdAt: 1 }) as Message

test('its rows are cards, not messages of the person', () => {
  const row = card({ goal: 'not_yet', reason: 'Two tests fail.', goalId: 'g' }, '# Goal not met yet\nTwo tests fail.\nfor the model')
  expect(isNotice(row)).toBe(true)
  expect(messageActions(row)).toEqual([])
  expect(writtenMessages([row])).toEqual([])
  expect(noticeTitle(row)).toBe('Goal not met yet: Two tests fail.')
  expect(noticeBody(row).text).toBe('Two tests fail.')
  expect(renderToStaticMarkup(<TaskNoticeCard message={row} />)).toContain('Goal not met yet: Two tests fail.')
  // A card without its details, from a file.
  expect(noticeTitle({ ...row, meta: undefined })).toBe('Goal')
  const waiting = card({ goal: 'check_in', reason: '' }, '# Goal: still waiting\nThis has been running:\n- task-1: command\nfor the model')
  expect(noticeTitle(waiting)).toBe('Goal is waiting for background work')
})

test('/goal is a command of the app', () => {
  expect(parseSlashCommand('/goal All tests pass')).toMatchObject({ command: { name: 'goal' }, arg: 'All tests pass' })
})
