// A phone may answer an approval, not leave a lasting one or edit commands.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { ApprovalCard } from '../src/app/components/ApprovalCard'
import { CommandsView } from '../src/app/components/CommandsView'
import { PermissionRules } from '../src/app/components/PermissionRules'
import { browserPlatform, setPlatform } from '../src/app/lib/platform'

afterEach(() => setPlatform(browserPlatform()))

const render = (phone: boolean) => {
  setPlatform({ ...browserPlatform(), phone })
  const client = new QueryClient()
  client.setQueryData(['rules'], { items: [{ id: 'r', effect: 'allow', tool: 'run_command', match: 'bun test *', scope: 'all', place: '', placeName: '', createdAt: 1 }] })
  client.setQueryData(['projects'], { items: [] })
  client.setQueryData(['commands', { projectId: '' }], { commands: [{ name: 'today', scope: 'user', path: '/h/today.md', description: 'What changed', argumentHint: '', model: '', body: 'x', content: 'x' }], skipped: [], root: null })
  const approval = { id: 'a', tool: 'run_command', name: 'run_command', input: { command: 'bun test' }, always: { conversationId: 'c', options: [{ label: 'Only bun test', tool: 'run_command', matches: ['bun test'] }], scopes: [{ id: 'chat', label: 'This chat' }] } }
  const show = (node: React.ReactNode) => renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
  return { card: show(<ApprovalCard approval={approval as never} onDecide={async () => {}} />), rules: show(<PermissionRules />), commands: show(<CommandsView query="" />) }
}

test('on the computer rules and commands can be made and changed', () => {
  const { card, rules, commands } = render(false)
  expect(card).toContain('Always allow')
  for (const label of ['Add rule', 'Edit the rule', 'Remove the rule']) expect(rules).toContain(label)
  expect(commands).toContain('New command')
})

test('on a phone they are only shown', () => {
  const { card, rules, commands } = render(true)
  expect(card).toContain('Deny')
  expect(card).not.toContain('Always allow')
  expect(rules).toContain('bun test')
  expect(rules).not.toContain('<button')
  expect(rules).toContain('on the computer')
  expect(commands).toContain('/today')
  expect(commands).not.toContain('<button')
  expect(commands).toContain('on the computer')
})
