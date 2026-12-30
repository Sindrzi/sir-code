import { expect, test } from 'bun:test'

import { capLines, LIST_TOOLS, NO_BACKGROUND, readCallOptions, withCallOptions } from '../src/worker/callOptions'
import { ALL_TOOLS, type ToolDef } from '../src/worker/tools'

const wrapped = new Map(withCallOptions(ALL_TOOLS).map((tool) => [tool.function.name, tool]))
const props = (tools: Map<string, ToolDef>, name: string) => (tools.get(name)!.function.parameters.properties ?? {}) as Record<string, unknown>

test('every tool gains timeout and background options', () => {
  expect(Object.keys(props(wrapped, 'run_command'))).toEqual(expect.arrayContaining(['timeout_seconds', 'run_in_background']))
  expect(Object.keys(props(wrapped, 'fetch_url'))).toEqual(expect.arrayContaining(['timeout_seconds', 'run_in_background']))
  expect(props(wrapped, 'ask_questions').run_in_background).toBeUndefined()
  for (const [name] of wrapped) expect('run_in_background' in props(wrapped, name)).toBe(!NO_BACKGROUND.has(name))
})

test('wrapping leaves the original definitions alone', () => {
  const original = ALL_TOOLS.find((tool) => tool.function.name === 'fetch_url')!
  expect((original.function.parameters.properties as Record<string, unknown>).run_in_background).toBeUndefined()
})

test('list tools gain max_results', () => {
  for (const name of ['grep', 'find_files', 'web_search', 'list_notes']) expect(props(wrapped, name).max_results).toBeDefined()
  const known = new Set(ALL_TOOLS.map((tool) => tool.function.name))
  for (const [name, param] of Object.entries(LIST_TOOLS)) {
    if (!known.has(name)) throw new Error(`${name} is not a tool`)
    const original = ALL_TOOLS.find((tool) => tool.function.name === name)!
    if (param) expect((original.function.parameters.properties as Record<string, unknown>)[param]).toBeDefined()
  }
})

test('options are read and stripped', () => {
  const grep = readCallOptions('grep', { pattern: 'x', max_results: 5, run_in_background: true })
  expect(grep.background).toBe(true)
  expect(grep.maxResults).toBe(5)
  expect(grep.input).toEqual({ pattern: 'x', max_results: 5 })
  const find = readCallOptions('find_files', { pattern: '*.ts', max_results: 5, timeout_seconds: 9 })
  expect(find.input).toEqual({ pattern: '*.ts', limit: 5 })
  expect(find.timeoutMs).toBe(9_000)
  expect(readCallOptions('list_notes', { max_results: 3 }).input).toEqual({})
})

test('a tool that cannot run in the background ignores the request', () => {
  expect(readCallOptions('ask_questions', { run_in_background: true }).background).toBe(false)
})

test('limits are clamped', () => {
  expect(readCallOptions('fetch_url', { timeout_seconds: 99999 }).timeoutMs).toBe(600_000)
  expect(readCallOptions('fetch_url', { timeout_seconds: 99999, run_in_background: true }).timeoutMs).toBe(7_200_000)
  expect(readCallOptions('run_command', { command: 'x' }).timeoutMs).toBe(30_000)
  // Work put in the background is expected to take a while.
  expect(readCallOptions('run_command', { command: 'x', run_in_background: true }).timeoutMs).toBe(7_200_000)
  expect(readCallOptions('grep', { max_results: -4 }).maxResults).toBe(1)
  expect(readCallOptions('grep', { max_results: 'many' }).maxResults).toBeNull()
})

test('run_command keeps its own timeout_seconds meaning', () => {
  const read = readCallOptions('run_command', { command: 'x', timeout_seconds: 300 })
  expect(read.timeoutMs).toBe(300_000)
  expect(read.input).toEqual({ command: 'x', timeout_seconds: 300 })
})

test('input that is not an object passes through', () => {
  expect(readCallOptions('grep', 'raw').input).toBe('raw')
  expect(readCallOptions('grep', null).background).toBe(false)
})

test('a list without its own limit is cut by lines', () => {
  expect(capLines('Notes (3):\n- a\n- b\n- c', 2)).toBe('Notes (3):\n- a\n- b\n(1 more line not shown; raise max_results to see it)')
  expect(capLines('Notes (1):\n- a', 2)).toBe('Notes (1):\n- a')
})
