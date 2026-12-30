import { expect, test } from 'bun:test'

import { CATEGORIES, CORE_TOOLS, categoryOf, isCatalogTool, toolsIn } from '../src/worker/toolCatalog'
import { ALL_TOOLS } from '../src/worker/tools'

const SPEC_CORE = [
  'ask_questions', 'request_secret', 'list_secrets', 'present_plan', 'todo_write', 'read_skill', 'list_files', 'find_files', 'read_file', 'read_many', 'write_file',
  'edit_file', 'edit_many', 'grep', 'run_command', 'web_search', 'fetch_url', 'attach_file', 'send_message', 'list_agents', 'open_tools', 'search_tools',
]
const names = ALL_TOOLS.map((tool) => tool.function.name)

test('every tool is core or in exactly one leaf category', () => {
  for (const name of names) {
    if (CORE_TOOLS.includes(name)) continue
    const holders = CATEGORIES.filter((category) => category.tools.includes(name))
    expect({ name, count: holders.length }).toEqual({ name, count: 1 })
    expect(categoryOf(name)).toBe(holders[0].id)
    expect(isCatalogTool(name)).toBe(true)
  }
})

test('categories name only real tools', () => {
  for (const category of CATEGORIES) for (const name of category.tools) expect(names).toContain(name)
})

test('core is exactly the spec list', () => {
  expect([...CORE_TOOLS]).toEqual(SPEC_CORE)
  for (const name of SPEC_CORE.filter((n) => n !== 'open_tools' && n !== 'search_tools')) expect(names).toContain(name)
  expect(isCatalogTool('read_file')).toBe(false)
  expect(categoryOf('read_file')).toBe(null)
  expect(categoryOf('no_such_tool')).toBe(null)
})

test('core schemas stay under 5000 tokens', () => {
  const core = ALL_TOOLS.filter((tool) => CORE_TOOLS.includes(tool.function.name))
  expect(JSON.stringify(core).length / 3.6).toBeLessThan(5000)
})

test('a category with more than 12 tools has subcategories', () => {
  for (const category of CATEGORIES.filter((c) => !c.parent)) {
    if (toolsIn(category.id).length > 12) expect(CATEGORIES.some((c) => c.parent === category.id)).toBe(true)
  }
})

test('browser holds the panel tools and computer use is its own', () => {
  expect(toolsIn('browser')).toContain('web_click')
  expect(toolsIn('browser')).toContain('preview_reload')
  expect(categoryOf('computer_use_mouse')?.startsWith('computer')).toBe(true)
  expect(toolsIn('nope')).toEqual([])
})
