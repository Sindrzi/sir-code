import { expect, test } from 'bun:test'

import type { ModelInfo } from '../src/shared/types'
import { claudeLine } from '../src/app/components/ClaudeAgentCard'
import { bareModelName, chatModel, missingModel, modelProviders, pickModel } from '../src/app/lib/modelGroups'

const sonnet: ModelInfo = { id: 'ca:sonnet', name: 'Sonnet', description: '', provider: 'Claude Agent', images: true, multiplier: 1, efforts: [], available: true }
const other: ModelInfo = { ...sonnet, id: 'glm-5.2', name: 'GLM', provider: undefined }

test('Claude Agent is a provider of its own in the list', () => {
  expect(modelProviders([other, sonnet]).map(({ id, name }) => [id, name])).toEqual([['builtin', 'Built-in'], ['claude', 'Claude Agent']])
})

test('a chosen model of Claude stays chosen, and the app says what is missing', () => {
  expect(pickModel('ca:sonnet', [other])).toBe('ca:sonnet')
  expect(chatModel('ca:sonnet', 'glm-5.2', [other])).toBe('ca:sonnet')
  expect(bareModelName('ca:sonnet')).toBe('Claude Agent (sonnet)')
  expect(missingModel('ca:sonnet', { items: [other], claude: { reading: true, commands: [] } })).toBeNull()
  expect(missingModel('ca:sonnet', { items: [other], claude: { reading: false, commands: [], problem: 'Claude Code is not signed in.' } })).toBe('Claude Code is not signed in.')
  expect(missingModel('ca:sonnet', { items: [sonnet], claude: { reading: false, commands: [] } })).toBeNull()
})

test('the line for a terminal names the program so that each shell runs it', () => {
  expect(claudeLine('/usr/bin/claude', 'bash', 'auth login')).toBe('/usr/bin/claude auth login')
  expect(claudeLine('C:\\Program Files\\claude.exe', 'powershell', 'update')).toBe('& "C:\\Program Files\\claude.exe" update')
  expect(claudeLine('C:\\Program Files\\claude.exe', 'cmd', 'update')).toBe('"C:\\Program Files\\claude.exe" update')
})
