// What the app does when the person changes the mode in a chat that exists.
import { afterEach, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { ApprovalCard } from '../src/app/components/ApprovalCard'
import { pickerHint, replyModeToSay } from '../src/app/components/ApprovalPicker'
import { Approval } from '../src/app/components/Subagents'
import { pickMode } from '../src/app/lib/chatMode'
import type { SubagentDetail } from '../src/shared/types'

const realFetch = globalThis.fetch
afterEach(() => void (globalThis.fetch = realFetch))

/** Records what is sent about chats; the first request takes a while. Requests an earlier test file still makes go past it. */
const listen = () => {
  const sent: string[] = []
  let slow = 60
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (!/\/conversations\//.test(String(url))) return realFetch(url, init)
    const wait = slow
    slow = 0
    await Bun.sleep(wait)
    sent.push(`${String(url).replace(/^.*\/conversations\//, '')} ${String(init.body)}`)
    return Response.json({ mode: 'ask' })
  }) as unknown as typeof fetch
  return sent
}
const fail = (error: unknown) => {
  throw error
}

test('choices for one chat arrive in the order they were made', async () => {
  const sent = listen()
  pickMode('a', 'ask', fail)
  pickMode('a', 'plan', fail)
  await Bun.sleep(120)
  expect(sent).toEqual(['a/approvals {"mode":"ask"}', 'a/approvals {"mode":"plan"}'])
})

test('Auto passed on the way to Plan is never sent', async () => {
  const sent = listen()
  pickMode('b', 'auto', fail)
  await Bun.sleep(100)
  pickMode('b', 'plan', fail)
  await Bun.sleep(900)
  expect(sent).toEqual(['b/approvals {"mode":"plan"}'])
  pickMode('b', 'auto', fail)
  await Bun.sleep(900)
  expect(sent.at(-1)).toBe('b/approvals {"mode":"auto"}')
})

test('a change that did not arrive is said', async () => {
  globalThis.fetch = (async () => Response.json({ error: 'not_found', message: 'This chat no longer exists.' }, { status: 404 })) as unknown as typeof fetch
  const said: string[] = []
  pickMode('c', 'ask', (error) => said.push((error as Error).message))
  await Bun.sleep(30)
  expect(said).toEqual(['This chat no longer exists.'])
})

test('a card says why it asks although Auto is on', () => {
  const auto = 'Auto is on, but a rule of yours asks about this.'
  expect(renderToStaticMarkup(<ApprovalCard approval={{ id: 'a', tool: 'run_command', input: { command: 'x' }, auto }} onDecide={async () => {}} />)).toContain(auto)
  const detail = { subagent: { pendingApproval: { id: 'a', tool: 'run_command', input: {}, createdAt: 1, auto } } } as unknown as SubagentDetail
  expect(renderToStaticMarkup(<Approval detail={detail} onDecide={() => {}} deciding={false} />)).toContain(auto)
})

test('Plan says when it counts, and a reply in another mode is named', () => {
  expect(pickerHint({ id: 'plan', name: 'Plan' })).toContain('Counts from your next message')
  expect(pickerHint({ id: 'auto', name: 'Auto' })).toContain('outside the chat’s folder')
  expect(pickerHint({ id: 'ask', name: 'Ask' })).toBe('Ask (Shift+Tab)')
  expect(replyModeToSay('ask', 'auto', false)).toBe('ask')
  expect(replyModeToSay('auto', 'ask', false)).toBe('auto')
  for (const [reply, shown, picked] of [['ask', 'ask', false], ['ask', 'auto', true], ['plan', 'auto', false], ['ask', 'plan', false], [null, 'auto', false]] as const) expect(replyModeToSay(reply, shown, picked)).toBe(null)
})
