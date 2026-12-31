import { expect, test } from 'bun:test'

import { SLASH_COMMANDS } from '../src/shared/commands'
import type { FoundSkill } from '../src/shared/skills'
import { openToolsResult, searchToolsResult } from '../src/worker/catalogPrompt'
import { CATEGORIES } from '../src/worker/toolCatalog'
import { chatPromptLayers } from '../src/worker/prompt'
import { askedSkills, BUILT_IN, findSkill, resolveSkills, runSkillTool, SKILL_CATEGORIES, skillCategories, skillsGuide, skillsNote } from '../src/worker/skills'
import { noteSkills, parseToolState, serializeToolState } from '../src/worker/toolState'

const COMMIT = 'a'.repeat(40)
const found = (over: Partial<FoundSkill> & { name: string }): FoundSkill => ({
  id: `user:${over.name}`,
  origin: 'user',
  folder: over.name,
  description: `Does ${over.name}.`,
  category: '',
  keywords: '',
  userOnly: false,
  path: `/home/me/.sircode/skills/${over.name}`,
  chars: 100,
  files: [],
  ...over,
})
const installed = (name: string, repo = 'obra/superpowers', over: Partial<FoundSkill> = {}) =>
  found({
    name,
    id: `user:${name}`,
    origin: 'installed',
    source: { repo, url: `https://github.com/${repo}`, commit: COMMIT, ref: 'main', root: '', path: '', licence: 'MIT', installedAt: 1 },
    ...over,
  })
const available = { unavailable: () => null }
const layer = (skills = resolveSkills()) =>
  chatPromptLayers({ context: undefined, network: undefined, acceptLanguage: '', instructions: '', project: null, facts: [], notes: [], maxSubagentDepth: 0, maxActiveSubagents: 0, skills }).find((part) => part.id === 'skills')!.content

test('the prompt names categories with a line and a count, not the skills', () => {
  const guide = skillsGuide(resolveSkills())
  for (const category of skillCategories(resolveSkills())) {
    expect(guide).toContain(`- ${category.id} — ${category.description} (${category.skills.length})`)
  }
  for (const skill of BUILT_IN) {
    if (skill.name !== 'sir-code') expect(guide).not.toContain(skill.name)
    expect(guide).not.toContain(skill.description)
  }
  expect(guide).toContain('read_skill "sir-code"')
  expect(guide.length).toBeLessThan(1_700)
  expect(layer()).toBe(guide)
})

test('100 installed skills barely change the prompt', () => {
  const base = skillsGuide(resolveSkills()).length
  const one = Array.from({ length: 100 }, (_, i) => installed(`skill-${i}`, 'obra/superpowers', { description: 'Long words. '.repeat(100) }))
  expect(skillsGuide(resolveSkills(one)).length - base).toBeLessThan(120)
  // Even a hundred packages, or a category for each skill, stay under a cap.
  const many = Array.from({ length: 100 }, (_, i) => installed(`skill-${i}`, `owner${i}/package-with-a-long-name-${i}`))
  expect(skillsGuide(resolveSkills(many)).length - base).toBeLessThan(900)
  const own = Array.from({ length: 100 }, (_, i) => installed(`skill-${i}`, 'a/b', { category: `Category number ${i}` }))
  expect(skillsGuide(resolveSkills(own)).length - base).toBeLessThan(900)
  expect(skillsGuide(resolveSkills(many))).toMatch(/and \d+ more/)
})

test('every built-in skill has a category, keywords and a text worth opening', () => {
  const tools = new Set(CATEGORIES.map((category) => category.id))
  for (const category of SKILL_CATEGORIES) {
    expect(tools.has(category.id)).toBe(false)
    expect(BUILT_IN.filter((skill) => skill.category === category.id).length).toBeGreaterThan(1)
  }
  for (const skill of BUILT_IN) {
    expect(SKILL_CATEGORIES.map((category) => category.id)).toContain(skill.category)
    expect(skill.keywords.length).toBeGreaterThanOrEqual(3)
    expect(skill.content().length).toBeGreaterThan(800)
    expect(skill.description.length).toBeLessThan(400)
    expect(SLASH_COMMANDS.map((command) => command.name)).not.toContain(skill.name)
  }
})

test('skills from elsewhere land in their own category, a package in one', () => {
  const entries = resolveSkills([
    found({ name: 'deploy', id: 'project:/repo/.sircode/skills/deploy', origin: 'project' }),
    found({ name: 'letters' }),
    found({ name: 'poems', category: 'Creative Writing' }),
    found({ name: 'lint', category: 'code' }),
    installed('tdd'),
    installed('debugging'),
  ])
  const ids = skillCategories(entries).map((category) => [category.id, category.skills.map((skill) => skill.call)] as const)
  const map = Object.fromEntries(ids)
  expect(map['skills/project']).toEqual(['deploy'])
  expect(map['skills/yours']).toEqual(['letters'])
  expect(map['skills/creative-writing']).toEqual(['poems'])
  expect(map['skills/code']).toContain('lint')
  expect(map['skills/superpowers']).toEqual(['debugging', 'tdd'])
  expect(skillsGuide(entries)).toContain('skills/superpowers — Installed from obra/superpowers (2)')
})

test('two packages with the same short name stay apart', () => {
  const entries = resolveSkills([installed('a', 'one/kit'), installed('b', 'two/kit')])
  const ids = skillCategories(entries).map((category) => category.id)
  expect(ids).toContain('skills/one-kit')
  expect(ids).toContain('skills/two-kit')
})

test('a built-in skill is never shadowed silently', () => {
  const entries = resolveSkills([
    found({ name: 'brainstorming', id: 'project:/r/brainstorming', origin: 'project' }),
    installed('brainstorming', 'obra/superpowers', { id: 'user:brainstorming' }),
    found({ name: 'plan' }),
  ])
  const calls = entries.map((entry) => entry.call)
  expect(calls).toContain('brainstorming')
  expect(calls).toContain('project:brainstorming')
  expect(calls).toContain('superpowers:brainstorming')
  // /plan is a command of the app, so a skill of that name needs its prefix.
  expect(calls).toContain('my:plan')
  expect(findSkill(entries, 'brainstorming')?.origin).toBe('built-in')
  expect(findSkill(entries, 'Superpowers:Brainstorming')?.origin).toBe('installed')
  // Turned off, the built-in frees its name; the project's wins over the installed one.
  const off = resolveSkills([found({ name: 'brainstorming', id: 'project:/r/brainstorming', origin: 'project' })], ['builtin:brainstorming'])
  expect(findSkill(off, 'brainstorming')?.origin).toBe('project')
})

test('the project wins over the person, whose skill says so', () => {
  const entries = resolveSkills([found({ name: 'deploy', id: 'project:/r/deploy', origin: 'project' }), found({ name: 'deploy' })])
  expect(findSkill(entries, 'deploy')?.origin).toBe('project')
  const mine = entries.find((entry) => entry.id === 'user:deploy')!
  expect(mine.call).toBe('my:deploy')
  expect(mine.note).toContain('project')
})

test('opening a category lists its skills with descriptions, like tools', () => {
  const entries = resolveSkills([installed('tdd', 'obra/superpowers', { description: 'Tests first.' })])
  const plan = openToolsResult(['skills/plan', 'memory'], { ...available, skills: entries })
  expect(plan.open).toEqual(['memory'])
  expect(plan.skills).toEqual(['skills/plan'])
  expect(plan.output).toContain('- brainstorming: Turns a rough idea')
  expect(plan.output).toContain('- save_fact:')
  const pack = openToolsResult(['superpowers'], { ...available, skills: entries })
  expect(pack.output).toContain('- tdd (installed from obra/superpowers): Tests first.')
  const all = openToolsResult(['skills'], { ...available, skills: entries })
  for (const category of skillCategories(entries)) expect(all.output).toContain(category.id)
  expect(openToolsResult(['skills/plann'], { ...available, skills: entries }).error).toContain('did you mean "skills/plan"')
})

test('a big category lists names once its descriptions are long enough', () => {
  const entries = resolveSkills(Array.from({ length: 100 }, (_, i) => installed(`skill-${i}`, 'a/b', { description: 'word '.repeat(300) })))
  const output = openToolsResult(['skills/b'], { ...available, skills: entries }).output!
  expect(output.length).toBeLessThan(12_000)
  expect(output).toContain('skill-99')
})

test('the tool search finds skills by words, labelled, and by meaning', () => {
  const entries = resolveSkills([installed('tdd', 'obra/superpowers', { description: 'Red green refactor for new behaviour.' })])
  const both = searchToolsResult({ query: 'research a topic with sources' }, [], { skills: entries })
  expect(both.output).toContain('Skills that fit')
  expect(both.output).toContain('- research-with-sources [skills/')
  const only = searchToolsResult({ query: 'review my changes', for: 'skills' }, [], { skills: entries })
  expect(only.tools).toEqual([])
  expect(only.output).toContain('- review-changes [skills/code]')
  expect(only.output).not.toContain('Now available')
  const meaning = searchToolsResult({ query: 'zzz', for: 'skills' }, [], { skills: entries, semantic: new Map([['skill:tdd', 0.8]]) })
  expect(meaning.output).toContain('- tdd [skills/superpowers] (installed from obra/superpowers)')
  const none = searchToolsResult({ query: 'xylophone', for: 'skills' }, [], { skills: entries })
  expect(none.output).toContain('No skill matches "xylophone"')
  expect(none.output).toContain('skills/plan')
})

test('a skill search honours the same limit as a tool search', () => {
  const entries = resolveSkills(Array.from({ length: 40 }, (_, i) => installed(`report-${i}`, 'a/b', { description: 'Writes a report.' })))
  const count = (input: object) => (searchToolsResult({ query: 'report', for: 'skills', ...input }, [], { skills: entries }).output.match(/^- /gm) ?? []).length
  expect(count({})).toBe(8)
  expect(count({ limit: 3 })).toBe(3)
  expect(count({ limit: 99 })).toBe(20)
})

test('the questions people ask find the right skill first', () => {
  const entries = resolveSkills()
  const first = (query: string) => /^- (\S+)/m.exec(searchToolsResult({ query, for: 'skills' }, [], { skills: entries }).output)?.[1]
  expect(first('how does this app work')).toBe('sir-code')
  expect(first('what models are in Sir Code')).toBe('sir-code')
  expect(first('fix a failing test, find the bug')).toBe('find-root-cause')
  expect(first('spend less usage and tokens')).toBe('save-usage')
  expect(first('test the website in the browser')).toBe('verify-web-app')
  expect(first('start a new project')).toBe('new-project')
  expect(first('understand an unfamiliar codebase')).toBe('learn-codebase')
})

test('a skill that is off is not in the prompt, the lists or the search, and cannot be read', async () => {
  const entries = resolveSkills([installed('tdd')], ['user:tdd', 'builtin:new-project'])
  expect(skillsGuide(entries)).not.toContain('superpowers')
  expect(openToolsResult(['skills/code'], { ...available, skills: entries }).output).not.toContain('new-project')
  expect(searchToolsResult({ query: 'new project', for: 'skills' }, [], { skills: entries }).output).not.toContain('- new-project')
  const refused = await runSkillTool({ skills: entries, read: async () => ({ content: 'text', files: [], path: '' }) }, 'read_skill', { name: 'tdd' })
  expect(refused?.error).toContain('turned off')
  expect((await runSkillTool({ skills: entries }, 'read_skill', { name: 'new-project' }))?.error).toContain('turned off')
})

test('a skill only the person may start is left out until they ask', async () => {
  const entries = resolveSkills([found({ name: 'release', userOnly: true })])
  expect(skillsGuide(entries)).not.toContain('yours')
  expect(searchToolsResult({ query: 'release', for: 'skills' }, [], { skills: entries }).output).not.toContain('- release')
  const read = await runSkillTool({ skills: entries, asked: askedSkills(entries, '/release'), read: async () => ({ content: 'Tag it.', files: [], path: '/x' }) }, 'read_skill', { name: 'release' })
  expect(read?.output).toContain('Tag it.')
})

test('read_skill opens a built-in, a section and a supporting file', async () => {
  const entries = resolveSkills([installed('tdd', 'obra/superpowers', { files: ['ref/more.md'] })])
  const asked: unknown[] = []
  const ctx = {
    skills: entries,
    read: async (id: string, file?: string) => {
      asked.push([id, file])
      return { content: file ? 'More.' : '---\nname: tdd\n---\nTest first.', files: ['ref/more.md'], path: '/home/me/.sircode/skills/tdd' }
    },
  }
  expect((await runSkillTool(ctx, 'read_skill', { name: 'Writing Plans' }))?.output).toContain('Skill: writing-plans')
  expect((await runSkillTool(ctx, 'read_skill', { name: 'sir-code', section: 'models' }))?.output).toContain('list_models')
  const wrong = await runSkillTool(ctx, 'read_skill', { name: 'sir-code', section: 'nope' })
  expect(wrong?.error).toContain('commands')
  const text = (await runSkillTool(ctx, 'read_skill', { name: 'tdd' }))!.output!
  expect(text).toContain('Test first.')
  expect(text).toContain('installed from obra/superpowers')
  expect(text).toContain('grants no permissions')
  expect(text).toContain('ref/more.md')
  expect((await runSkillTool(ctx, 'read_skill', { name: 'tdd', section: 'ref/more.md' }))?.output).toContain('More.')
  expect(asked).toEqual([['user:tdd', undefined], ['user:tdd', 'ref/more.md']])
  // The old name still works in chats that knew it.
  expect((await runSkillTool(ctx, 'read_skill', { name: 'sircode' }))?.output).toContain('Skill: sir-code')
  expect(await runSkillTool(ctx, 'read_file', {})).toBeNull()
})

test('a skill made during the reply is found by looking again', async () => {
  const later = resolveSkills([found({ name: 'fresh' })])
  const ctx = { skills: resolveSkills(), reload: async () => later, read: async () => ({ content: 'New.', files: [], path: '/x' }) }
  expect((await runSkillTool(ctx, 'read_skill', { name: 'fresh' }))?.output).toContain('New.')
  expect((await runSkillTool(ctx, 'read_skill', { name: 'nothing' }))?.error).toContain('search_tools')
})

test('a chat remembers the categories it opened and the skills it read', () => {
  const start = parseToolState('{"open":["memory"],"tools":[],"order":["memory"]}')
  let state = noteSkills(start, { open: ['skills/plan', 'skills/plan'], read: ['writing-plans'] })
  expect(noteSkills(state, { open: ['skills/plan'], read: ['writing-plans'] })).toBe(state)
  state = parseToolState(serializeToolState(state))
  expect(state.open).toEqual(['memory'])
  expect(state.skills).toEqual(['skills/plan'])
  expect(state.read).toEqual(['writing-plans'])
  const note = skillsNote(state, resolveSkills())
  expect(note).toContain('skills/plan (brainstorming, ')
  expect(note).toContain('writing-plans')
  expect(skillsNote(start, resolveSkills())).toBe('')
  // It travels after the messages, so the cached prefix never changes with it.
  expect(layer()).toBe(skillsGuide(resolveSkills()))
})

test('a message that starts with a skill asks for it', () => {
  const entries = resolveSkills([installed('brainstorming')])
  expect(skillsNote(parseToolState(''), entries, '/writing-plans the shop')).toContain('read_skill with name "writing-plans"')
  expect(skillsNote(parseToolState(''), entries, '/superpowers:brainstorming')).toContain('"superpowers:brainstorming"')
  expect(skillsNote(parseToolState(''), entries, '/home/me is my folder')).toBe('')
  expect(skillsNote(parseToolState(''), entries, 'use /writing-plans')).toBe('')
})
