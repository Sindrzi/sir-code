import { expect, test } from 'bun:test'

import { CORE_TOOLS, toolsIn } from '../src/worker/toolCatalog'
import { activeToolNames, afterCall, enableTools, openCategories, parseToolState, serializeToolState, subagentToolState } from '../src/worker/toolState'

const empty = { open: [], tools: [], order: [] }
const coreWithoutMeta = CORE_TOOLS.filter((name) => name !== 'open_tools' && name !== 'search_tools')

test('empty or broken state parses as empty', () => {
  expect(parseToolState('')).toEqual(empty)
  expect(parseToolState('{x')).toEqual(empty)
  expect(parseToolState(null)).toEqual(empty)
  expect(parseToolState('{"open":"browser","tools":[1]}')).toEqual(empty)
  const state = openCategories(empty, ['memory'])
  expect(parseToolState(serializeToolState(state))).toEqual(state)
})

test('old conversation behaves as new', () => {
  expect(activeToolNames(parseToolState(''), [])).toEqual(coreWithoutMeta)
})

test('order is stable: core first, then enabled in enable order', () => {
  let state = openCategories(empty, ['memory'])
  state = openCategories(state, ['browser'])
  const names = activeToolNames(state, [])
  expect(names.slice(0, coreWithoutMeta.length)).toEqual(coreWithoutMeta)
  expect(names.indexOf('save_fact')).toBeLessThan(names.indexOf('web_click'))
  expect(openCategories(state, ['memory'])).toEqual(state)
  expect(new Set(names).size).toBe(names.length)
})

test('opening a parent opens its subcategories', () => {
  const names = activeToolNames(openCategories(empty, ['browser']), [])
  expect(names).toContain('web_click')
  expect(names).toContain('web_console')
})

test('unknown categories are ignored', () => {
  expect(openCategories(empty, ['nope'])).toEqual(empty)
})

test('calling an inactive catalog tool enables its category', () => {
  const after = afterCall(empty, 'web_click')
  expect(activeToolNames(after, [])).toContain('web_click')
  expect(activeToolNames(after, [])).toContain('web_type')
  expect(afterCall(empty, 'read_file')).toEqual(empty)
  expect(afterCall(empty, 'no_such')).toEqual(empty)
  expect(afterCall(after, 'web_type')).toEqual(after)
})

test('single tools from a search are enabled on their own', () => {
  const state = enableTools(empty, ['web_pdf_missing', 'web_screenshot', 'read_file', 'web_screenshot'])
  expect(state.tools).toEqual(['web_screenshot'])
  expect(activeToolNames(state, [])).toContain('web_screenshot')
  expect(activeToolNames(state, [])).not.toContain('web_click')
})

test('pinned categories come before opened ones and are not stored in state', () => {
  const state = openCategories(empty, ['memory'])
  const names = activeToolNames(state, ['terminal'])
  expect(names.indexOf('terminal_start')).toBeLessThan(names.indexOf('save_fact'))
  expect(state.open).toEqual(['memory'])
  expect(toolsIn('terminal').every((name) => names.includes(name))).toBe(true)
})

import { countToolUses, normalizePinned } from '../src/worker/toolState'
import { needsApproval } from '../src/shared/config'

test('tool uses are counted from saved reply meta, broken rows skipped', () => {
  const rows = [
    { tools: JSON.stringify([{ name: 'web_click' }, { name: 'web_click' }, { name: 'read_file' }]) },
    { tools: '{broken' },
    { tools: JSON.stringify([{ name: 'terminal_read' }, { nope: 1 }]) },
  ]
  expect(countToolUses(rows)).toEqual({ web_click: 2, read_file: 1, terminal_read: 1 })
})

test('pinned categories keep only known top-level ids, once', () => {
  expect(normalizePinned(['browser', 'x', 'browser', 'browser/act', 7])).toEqual(['browser'])
  expect(normalizePinned('["memory"]')).toEqual(['memory'])
  expect(normalizePinned('nope')).toEqual([])
})

test('a risky tool found by search still asks first', () => {
  expect(needsApproval('delete_file', {})).toBe(true)
  expect(needsApproval('http_request', { method: 'POST' })).toBe(true)
})

test('a helper starts with the valid categories its parent passed, in the parent order', () => {
  const state = subagentToolState(['browser', 'nope', 'browser', 'chats/manage'], ['files', 'browser'])
  expect(state.open).toEqual(['browser'])
  expect(state.tools).toEqual([])
  expect(state.order).toEqual(['files', 'browser'])
})

test('a helper given no list starts from the core', () => {
  expect(subagentToolState('x', [])).toEqual({ open: [], tools: [], order: [] })
  expect(subagentToolState(undefined, ['memory']).open).toEqual([])
})

test('a helper never gains blocked or hidden categories through pins or a direct call', () => {
  const { helperPinned, helperAfterCall } = require('../src/worker/toolState')
  expect(helperPinned(['chats', 'memory', 'subagents'], ['chats', 'subagents'])).toEqual(['memory'])
  const start = { open: [], tools: [], order: [] }
  expect(helperAfterCall(start, 'create_chats', ['chats'])).toBe(start)
  expect(helperAfterCall(start, 'spawn_subagent', ['chats', 'subagents'])).toBe(start)
  expect(helperAfterCall(start, 'save_fact', ['chats']).open).toEqual(['memory'])
})
