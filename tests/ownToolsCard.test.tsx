// What the person sees before they say yes to a tool of their own.
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { Proposal } from '../src/app/components/OwnToolFacts'
import { type OwnProposal, readTool } from '../src/shared/ownTools'

const tool = readTool({ kind: 'program', description: 'Counts' })
const base: OwnProposal = { what: 'update', name: 'big', source: 'user', folder: '/home/ada/.sircode/tools/big', tool, script: 'console.log("ALL OF IT")', before: { tool, script: '1', allowed: true } }
const words = (proposal: OwnProposal) => {
  const html = renderToStaticMarkup(<Proposal proposal={proposal} />)
  return { open: html.replace(/<details.*<\/details>/s, ''), html }
}

test('a change that was not compared is shown whole and says why', () => {
  const { open } = words({ ...base, uncompared: true })
  expect(open).toContain('ALL OF IT')
  expect(open).toContain('Too much changed')
  expect(words({ ...base, before: undefined }).open).toContain('could not be read')
  expect(words({ ...base, before: { ...base.before!, allowed: false } }).open).toContain('have not allowed')
})

test('a compared change shows its lines, and one without a difference opens all', () => {
  const eq = [{ type: 'eq' as const, line: 'a' }]
  const { open } = words({ ...base, diff: { definition: eq, script: [{ type: 'add', line: 'NEW' }] } })
  expect(open).toContain('NEW')
  expect(open).not.toContain('ALL OF IT')
  expect(words({ ...base, diff: { definition: eq, script: eq } }).open).toContain('ALL OF IT')
})

test('a project\'s tool says that it takes the place of yours', () => {
  expect(words({ ...base, source: 'project', covers: true }).open).toContain('in place of yours')
})
