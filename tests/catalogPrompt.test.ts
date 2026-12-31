import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { CATEGORIES, toolsIn } from '../src/worker/toolCatalog'

import { catalogPrompt, META_TOOLS, openToolsResult, rankCategories, searchToolsResult } from '../src/worker/catalogPrompt'
import { categoryGuide, toolsGuide } from '../src/worker/toolGuide'
import { ALL_TOOLS } from '../src/worker/tools'

const available = { unavailable: () => null }

test('meta tools are open_tools and search_tools', () => {
  expect(META_TOOLS.map((tool) => tool.function.name)).toEqual(['open_tools', 'search_tools'])
})

test('prompt lists five categories and folds the rest', () => {
  const text = catalogPrompt(rankCategories({}), {})
  expect(text.split('\n').filter((line) => line.startsWith('- ')).length).toBe(5)
  expect(text.split('\n').filter((line) => line.startsWith('More:')).length).toBe(1)
  expect(text).toContain('open_tools')
  expect(text).toContain('search_tools')
})

test('usage moves a category up', () => {
  expect(rankCategories({})[0]).toBe('browser')
  expect(rankCategories({ terminal_read: 9, web_click: 2 })[0]).toBe('terminal')
  expect(rankCategories({ nope: 50 })).toEqual(rankCategories({}))
})

test('hidden categories are left out', () => {
  const text = catalogPrompt(rankCategories({}), { hidden: ['chats', 'subagents'] })
  const ids = text.split('\n').flatMap((line) => (line.startsWith('- ') ? [line.slice(2).split(' ')[0]] : line.startsWith('More:') ? line.slice(5).split(',').map((id) => id.trim()) : []))
  expect(ids).not.toContain('chats')
  expect(ids).not.toContain('subagents')
  expect(ids).toContain('browser')
})

test('unknown category suggests the closest and opens nothing', () => {
  const result = openToolsResult(['browsr'], available)
  expect(result.error).toContain('"browser"')
  expect(result.open).toEqual([])
})

test('unavailable category says why and enables nothing', () => {
  const result = openToolsResult(['chrome', 'memory'], { unavailable: (id) => (id === 'chrome' ? 'The extension is not connected.' : null) })
  expect(result.output).toContain('The extension is not connected.')
  expect(result.open).toEqual(['memory'])
})

test('opening returns tools and the category guide', () => {
  const result = openToolsResult(['browser'], available)
  expect(result.open).toEqual(['browser'])
  expect(result.output).toContain('web_click')
  expect(result.output).toContain('The browser panel')
  expect(categoryGuide('browser')).toContain('The browser panel')
})

test('search returns hits to enable, and the catalog when nothing matches', () => {
  const hits = searchToolsResult('screenshot', [])
  expect(hits.tools).toContain('web_screenshot')
  expect(hits.output).toContain('web_screenshot')
  const none = searchToolsResult('kliknij', rankCategories({}))
  expect(none.tools).toEqual([])
  expect(none.output).toContain('No tool matches')
  expect(none.output).toContain('More:')
})

test('core guide shrank by at least half', () => {
  const BEFORE = 17771
  expect(toolsGuide().length).toBeLessThan(BEFORE / 2)
  expect(toolsGuide()).toContain('# More tools')
})

test('search_tools leaves out hidden categories', () => {
  const found = searchToolsResult('rename chat', ['chats', 'memory'], { hidden: ['chats'] })
  expect(found.tools.some((name) => toolsIn('chats').includes(name))).toBe(false)
  expect(found.output).not.toContain('[chats')
})

test('search_tools honours its limit', () => {
  const found = searchToolsResult({ query: 'screenshot capture page click', limit: 3 }, [])
  expect(found.tools.length).toBeLessThanOrEqual(3)
  expect(found.output.split('\n').filter((line) => line.startsWith('- ')).length).toBeLessThanOrEqual(3)
})

test('hidden categories stay hidden with semantic hits', () => {
  const found = searchToolsResult({ query: 'change the chat title' }, [], { hidden: ['chats'], semantic: new Map([['update_chat', 0.9]]) })
  expect(found.tools).not.toContain('update_chat')
})

test('every section of the guide is sent somewhere', () => {
  const source = readFileSync(new URL('../src/worker/toolGuide.ts', import.meta.url), 'utf8')
  const sections = [...source.matchAll(/^## .+$/gm)].map(([heading]) => heading)
  const sent = [toolsGuide(), ...CATEGORIES.map(({ id }) => categoryGuide(id))].join('\n').split('\n')
  expect(sections.length).toBeGreaterThan(10)
  expect(sections.filter((heading) => !sent.includes(heading))).toEqual([])
})

test('a section travels with the tools it is about', () => {
  for (const words of ['request_secret', '[secret NAME]', 'output_file']) expect(toolsGuide()).toContain(words)
  expect(categoryGuide('decide')).toContain('near 50%')
  expect(categoryGuide('files')).toContain('write_env_file')
  expect(categoryGuide('system')).toContain('wait_for_http')
  expect(categoryGuide('terminal')).toContain('terminal_shell')
})

test('the tool for a .env file says to tell the person about plain text', () => {
  expect(ALL_TOOLS.find((tool) => tool.function.name === 'write_env_file')!.function.description).toContain('Say that it is in plain text')
})

test('the agent is told when to wait for an event, and when not', () => {
  // The rule travels with every reply; the cases come with the category.
  for (const words of ['call wait_for', '"when" or "once"', 'Do not ask them to write to you']) expect(toolsGuide()).toContain(words)
  for (const words of ['Roblox Studio', 'new_line', 'wait_for_http', 'schedule_task', 'ask_questions']) expect(categoryGuide('tasks')).toContain(words)
})
