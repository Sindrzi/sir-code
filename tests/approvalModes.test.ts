import { expect, test } from 'bun:test'

import { modeCommand, parseSlashCommand } from '../src/shared/commands'
import { isApprovalMode, nextApprovalMode } from '../src/shared/config'

const read = (line: string) => {
  const parsed = parseSlashCommand(line)
  return parsed && modeCommand(parsed.command.name, parsed.arg)
}

test('plan is a mode and Shift+Tab goes round all four', () => {
  for (const mode of ['ask', 'auto', 'all', 'plan']) expect(isApprovalMode(mode)).toBe(true)
  expect(isApprovalMode('edit')).toBe(false)
  expect(nextApprovalMode('ask')).toBe('auto')
  expect(nextApprovalMode('auto')).toBe('all')
  expect(nextApprovalMode('all')).toBe('plan')
  expect(nextApprovalMode('plan')).toBe('ask')
})

test('mode commands switch, and carry the text that follows', () => {
  expect(read('/plan')).toEqual({ mode: 'plan', text: '' })
  expect(read('/auto')).toEqual({ mode: 'all', text: '' })
  expect(read('/guarded')).toEqual({ mode: 'auto', text: '' })
  expect(read('/ask')).toEqual({ mode: 'ask', text: '' })
  expect(read('/mode plan')).toEqual({ mode: 'plan', text: '' })
  expect(read('/mode AUTO')).toEqual({ mode: 'all', text: '' })
  expect(read('/plan fix the login page\nand test it')).toEqual({ mode: 'plan', text: 'fix the login page\nand test it' })
  expect(read('/mode ask fix it')).toEqual({ mode: 'ask', text: 'fix it' })
})

test('/mode alone or with a wrong name says how to use it', () => {
  expect(read('/mode')).toEqual({ error: 'Usage: /mode <auto|guarded|plan|ask>' })
  expect(read('/mode planning')).toEqual({ error: 'Usage: /mode <auto|guarded|plan|ask>' })
})

test('other commands are not mode commands', () => {
  expect(read('/compact')).toBe(null)
  expect(parseSlashCommand('/planet earth')).toBe(null)
})
