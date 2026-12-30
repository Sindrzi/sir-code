import { expect, test } from 'bun:test'

import { META_TOOLS } from '../src/worker/catalogPrompt'
import { messageForModel } from '../src/worker/context'
import { contextBreakdown, measuredPrompt, type ContextInput } from '../src/worker/contextBreakdown'
import { fileParts, projectMemoryPrompt } from '../src/worker/projectMemory'
import { buildChatPrompt, chatPromptLayers, chatSituation, composePrompt, type ChatPromptInput } from '../src/worker/prompt'
import { activeTools, openCategories } from '../src/worker/toolState'
import { ALL_TOOLS } from '../src/worker/tools'
import type { Message } from '../src/shared/types'

const est = (text: string) => Math.ceil(text.length / 4)
const promptInput: ChatPromptInput = {
  context: undefined,
  network: undefined,
  acceptLanguage: '',
  instructions: 'Always answer briefly.',
  project: { name: 'Site', path: '/work/site', instructions: 'Use tabs.' },
  facts: [{ topic: 'name', value: 'Sam' }],
  notes: [{ title: 'Garden', description: 'What grows where', updatedAt: 1 }],
  maxSubagentDepth: 1,
  maxActiveSubagents: 3,
}
const message = (over: Partial<Message>): Message => ({
  id: 'm', conversationId: 'c', role: 'user', content: 'hello there', model: null, interrupted: false, createdAt: 10, ...over,
})
const empty = { open: [], tools: [], order: [] }
const input = (over: Partial<ContextInput> = {}): ContextInput => ({
  layers: chatPromptLayers(promptInput),
  tools: activeTools(empty, [], ALL_TOOLS, META_TOOLS),
  summary: '',
  summaryUpTo: 0,
  messages: [message({})],
  window: 200_000,
  compactTokens: 1_000_000,
  ...over,
})
const part = (result: ReturnType<typeof contextBreakdown>, id: string) => result.parts.find((entry) => entry.id === id)

test('the layers are exactly what buildChatPrompt sends', () => {
  expect(composePrompt(chatPromptLayers(promptInput))).toBe(`${buildChatPrompt(promptInput)}\n\n${chatSituation(promptInput)}`)
})

test('every token of the window belongs to one row', () => {
  const result = contextBreakdown(input({ summary: 'Earlier we chose blue.' }))
  const total = result.parts.reduce((sum, entry) => sum + entry.tokens, 0)
  expect(total).toBe(result.limit)
  const used = result.parts.filter((entry) => entry.id !== 'free' && entry.id !== 'buffer').reduce((sum, entry) => sum + entry.tokens, 0)
  expect(used).toBe(result.used)
})

test('layers land in their own rows', () => {
  const result = contextBreakdown(input())
  expect(result.parts.map((entry) => entry.id)).toEqual(['system', 'tools', 'memory', 'instructions', 'skills', 'messages', 'buffer', 'free'])
  expect(part(result, 'memory')!.items!.map((item) => item.label).sort()).toEqual(['Facts (1)', 'Notes index (1)'])
  expect(part(result, 'instructions')!.items!.map((item) => item.label).sort()).toEqual(['Project: Site', 'Your instructions'])
})

test('instruction files have a section of their own that adds up to what is sent', () => {
  const at = { root: '/work/site', project: '/work/shop', home: '/home/me', blocked: [], truncated: true }
  const memory = {
    ...at,
    files: [
      { path: '/home/me/.sircode/SIR.md', scope: 'user' as const, content: 'Answer in Polish.', chars: 17 },
      { path: '/work/shop/SIR.md', scope: 'project' as const, content: 'Shop rules '.repeat(50), chars: 550 },
      { path: '/work/site/SIR.md', scope: 'project' as const, content: 'x'.repeat(4_000), chars: 9_000, truncated: true },
      { path: '/work/site/docs/a.md', scope: 'import' as const, content: 'imported', chars: 8, importedBy: '/work/site/SIR.md' },
    ],
    joined: [{ path: '/work/site/lib/AGENTS.md', scope: 'project' as const, chars: 400, sent: 400 }],
  }
  const projectMemory = projectMemoryPrompt(memory)
  const layers = chatPromptLayers({ ...promptInput, projectMemory })
  const result = contextBreakdown(input({ layers, files: fileParts(memory) }))
  const files = part(result, 'files')!
  expect(files.label).toBe('Files')
  expect(files.tokens).toBe(est(projectMemory))
  expect(files.items!.reduce((sum, item) => sum + item.tokens, 0)).toBe(files.tokens)
  expect(files.items!.slice(0, 2)).toEqual([
    { label: 'SIR.md', path: '/work/site/SIR.md', tokens: expect.any(Number), editable: true, cut: true },
    { label: 'shop/SIR.md', path: '/work/shop/SIR.md', tokens: expect.any(Number), editable: true },
  ])
  expect(files.items!.find((item) => item.label === 'docs/a.md')).toEqual({ label: 'docs/a.md', path: '/work/site/docs/a.md', tokens: expect.any(Number) })
  expect(files.items!.map((item) => item.label)).toContain('~/.sircode/SIR.md')
  // Shown, but not in this sum: what later messages have of it is under Messages.
  expect(files.joined).toEqual([{ label: 'lib/AGENTS.md', path: '/work/site/lib/AGENTS.md', tokens: expect.any(Number), editable: true }])
  expect(result.used).toBe(contextBreakdown(input()).used + files.tokens)
  expect(part(result, 'instructions')!.items!.map((item) => item.label).sort()).toEqual(['Project: Site', 'Your instructions'])
})

test('a missing folder or a silent desktop app is said in the section, also without files', () => {
  const none = { files: [], blocked: [], truncated: false, root: null, project: null }
  const problem = (more: object) => part(contextBreakdown(input({ files: fileParts({ ...none, ...more }) })), 'files')
  expect(problem({})).toBeUndefined()
  expect(problem({ missing: ['/work/gone'] })).toMatchObject({ tokens: 0, problems: [expect.stringContaining('/work/gone')] })
  expect(problem({ offline: true })!.problems![0]).toContain('desktop app')
  // The folder that is closed is named, whichever it is.
  const closed = problem({ notOpen: ['/work/shop'], root: '/work/new', project: '/work/shop' })!.problems!
  expect(closed).toEqual([expect.stringContaining('/work/shop is not open in the desktop app, so its files are not used')])
  // Before the first message nothing is lost yet: sending it opens the folder.
  expect(problem({ notOpen: ['/work/new'], root: '/work/new', draft: '/work/new' })!.problems).toEqual(['/work/new is not open yet. Its files are read when you send the first message.'])
})

test('catalog tools are apart from the built-in ones, biggest first', () => {
  const state = openCategories(empty, ['browser'])
  const result = contextBreakdown(input({ tools: activeTools(state, [], ALL_TOOLS, META_TOOLS) }))
  const base = contextBreakdown(input())
  expect(part(base, 'catalog')).toBeUndefined()
  expect(part(base, 'mcp')).toBeUndefined()
  expect(part(result, 'tools')!.tokens).toBe(part(base, 'tools')!.tokens)
  const items = part(result, 'catalog')!.items!
  expect(items.map((item) => item.label)).toContain('web_click')
  expect(items.map((item) => item.tokens)).toEqual(items.map((item) => item.tokens).sort((a, b) => b - a))
  expect(items.reduce((sum, item) => sum + item.tokens, 0)).toBe(part(result, 'catalog')!.tokens)
})

test('messages follow the chat route: summary floor, asides and old work left out', () => {
  const work = { reasoning: ['x'.repeat(700)] }
  const messages = [
    message({ id: 'old', createdAt: 1, content: 'z'.repeat(4_000) }),
    message({ id: 'aside', createdAt: 11, content: 'z'.repeat(4_000), aside: true }),
    ...Array.from({ length: 8 }, (_, i) => message({ id: `r${i}`, role: 'assistant', createdAt: 20 + i, content: 'answer', ...work })),
  ]
  const result = contextBreakdown(input({ messages, summary: 'Short.', summaryUpTo: 5 }))
  const full = est(messageForModel(messages[2])) + 4
  const plain = est('answer') + 4
  expect(part(result, 'messages')!.tokens).toBe(full * 6 + plain * 2)
  expect(part(result, 'messages')!.items!.map((item) => item.label).sort()).toEqual(['Replies', 'Thinking and tool work'])
  expect(part(result, 'summary')!.tokens).toBeGreaterThan(est('Short.'))
})

test('the chosen size is the whole request, tools included', () => {
  const result = contextBreakdown(input({ compactTokens: 64_000 }))
  expect(result.compactAt).toBe(64_000)
  // The setting is what ends the room, not the model: no buffer to show.
  expect(result.limit).toBe(result.compactAt)
  expect(result.window).toBe(200_000)
  expect(part(result, 'buffer')).toBeUndefined()
})

test('a small model window sets the limit and keeps a buffer', () => {
  const result = contextBreakdown(input({ window: 32_000, compactTokens: 64_000 }))
  expect(result.limit).toBe(32_000)
  expect(result.compactAt).toBe(32_000 - 2_560)
})

test('an unknown window falls back to the setting', () => {
  const result = contextBreakdown(input({ window: 0, compactTokens: 8_000 }))
  expect(result.window).toBe(0)
  expect(result.limit).toBe(result.compactAt)
})

test('a full chat has no free row below zero', () => {
  const result = contextBreakdown(input({ window: 16_000, messages: [message({ content: 'x'.repeat(80_000) })] }))
  expect(result.used).toBeGreaterThan(result.limit)
  expect(part(result, 'free')!.tokens).toBe(0)
})

test('only a single-request reply measures the prompt', () => {
  const reply = message({ role: 'assistant', usage: { prompt: 5_000, completion: 10 } })
  expect(measuredPrompt([reply], false)).toBe(5_000)
  // Usage is summed over every request a reply made, so tools make it no measure.
  expect(measuredPrompt([{ ...reply, tools: [{ id: 't', name: 'grep', status: 'done' } as never] }], false)).toBeUndefined()
  expect(measuredPrompt([reply], true)).toBeUndefined()
  expect(measuredPrompt([{ ...reply, aside: true }], false)).toBeUndefined()
  expect(measuredPrompt([message({})], false)).toBeUndefined()
})

test('the clock is not in the system prompt, so a provider can reuse the cached prefix', () => {
  const at = (now: string): ChatPromptInput => ({ ...promptInput, context: { now, timezone: 'UTC' } })
  const [early, late] = [at('2026-12-22T08:00:01Z'), at('2026-12-22T09:30:45Z')]
  expect(buildChatPrompt(early)).toBe(buildChatPrompt(late))
  expect(chatSituation(late)).toContain('09:30:45')
})
