import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { SLASH_COMMANDS } from '../src/shared/commands'
import { AI_PROVIDERS, EFFORT_LEVELS, MODELS } from '../src/shared/config'
import { SHORTCUT_GROUPS } from '../src/shared/shortcuts'
import { BUILT_IN } from '../src/worker/skills'
import { CATEGORIES, CORE_TOOLS } from '../src/worker/toolCatalog'
import { ALL_TOOLS } from '../src/worker/tools'

const guide = BUILT_IN.find((skill) => skill.name === 'sir-code')!
const section = (id: string) => guide.sections!.find((entry) => entry.id === id)!.content()
const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

test('the main text names every section', () => {
  for (const entry of guide.sections!) expect(guide.content()).toContain(`- ${entry.id} — ${entry.about}`)
  expect(new Set(guide.sections!.map((entry) => entry.id)).size).toBe(guide.sections!.length)
  expect(guide.content().length).toBeLessThan(6_000)
  for (const entry of guide.sections!) expect(entry.content().length).toBeLessThan(12_000)
})

test('every slash command, with how to write it', () => {
  for (const command of SLASH_COMMANDS) {
    expect(section('commands')).toContain(command.usage)
    expect(section('commands')).toContain(command.description)
  }
})

test('every tool and category', () => {
  const text = section('tools')
  for (const category of CATEGORIES) expect(text).toContain(category.id)
  for (const name of [...CORE_TOOLS, ...CATEGORIES.flatMap((category) => category.tools)]) expect(text).toContain(name)
})

test('every model, provider and effort, and where live facts come from', () => {
  const text = section('models')
  for (const model of MODELS) expect(text).toContain(model.id)
  for (const provider of AI_PROVIDERS) expect(text).toContain(provider.name)
  for (const level of EFFORT_LEVELS) expect(text).toContain(level)
  expect(text).toContain('list_models')
})

test('every shortcut', () => {
  for (const group of SHORTCUT_GROUPS) for (const item of group.items) expect(section('shortcuts')).toContain(`${item.keys.join(' + ')}: ${item.label}`)
})

test('every page of Settings', () => {
  const list = /SETTINGS_SECTIONS = \[([\s\S]*?)\] as const/.exec(source('src/app/pages/Settings.tsx'))![1]
  const labels = [...list.matchAll(/label: '([^']+)'/g)].map((match) => match[1])
  expect(labels.length).toBeGreaterThan(5)
  for (const label of labels) expect(section('settings')).toContain(`**${label}**`)
})

test('every error the model API code can show', () => {
  const texts = [...source('src/worker/ai.ts').matchAll(/new AiError\('\w+', (?:detail \? `[^`]*` : )?'([^']+)'/g)].map((match) => match[1])
  expect(texts.length).toBeGreaterThan(12)
  for (const text of new Set(texts)) expect(section('troubleshooting')).toContain(text)
  // Those of Claude often go on with advice, which the table gives in its own column.
  const claude = [...source('src/worker/claude.ts').matchAll(/new AiError\('\w+', '([^'.]+)/g)].map((match) => match[1])
  expect(claude.length).toBeGreaterThan(8)
  for (const text of claude) expect(section('troubleshooting')).toContain(text)
})

test('the skills name only tools and skills that exist', () => {
  const tools = new Set([...ALL_TOOLS.map((tool) => tool.function.name), 'open_tools', 'search_tools', 'tool_calls'])
  const prefixes = /\b(?:web|browser|computer_use|task|image|artifact|terminal|list|read|write|edit|search|open|run|spawn|wait|send|save|present|ask|todo|fetch|find|port|chat|code|diff|json|file|attach|generate|git|preview)_[a-z_]+\b/g
  const names = new Set(BUILT_IN.map((skill) => skill.name))
  for (const skill of BUILT_IN) {
    const text = [skill.content(), ...(skill.sections ?? []).map((entry) => entry.content())].join('\n')
    for (const [name] of text.matchAll(prefixes)) {
      if (!tools.has(name) && !['wait_seconds', 'run_in_background', 'list_only'].includes(name)) throw new Error(`${skill.name} names ${name}, which is not a tool`)
    }
    for (const match of text.matchAll(/\*\*([a-z]+(?:-[a-z]+)+)\*\* skill/g)) expect(names).toContain(match[1])
  }
})
