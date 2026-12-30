import { expect, test } from 'bun:test'
import { buildPalette, matchScore, type PaletteItem } from '../src/app/lib/searchIndex'

const item = (kind: PaletteItem['kind'], title: string): PaletteItem => ({ kind, id: title, title, href: `/${kind}/${title}` })

const base = {
  active: [item('chats', 'Running chat')],
  recent: [item('chats', 'Old chat'), item('artifacts', 'Report')],
  actions: [item('action', 'New chat')],
  sources: [item('plugins', 'Gmail'), item('plugins', 'Programming helper'), item('chats', 'Gmail filters'), item('models', 'GLM-5.3'), item('settings', 'Memory')],
}

test('with no query the palette shows Active, Recent and Actions', () => {
  expect(buildPalette({ ...base, query: '', tab: 'all' }).map((g) => g.label)).toEqual(['Active', 'Recent', 'Actions'])
  expect(buildPalette({ ...base, active: [], query: '', tab: 'all' }).map((g) => g.label)).toEqual(['Recent', 'Actions'])
})

test('a query groups matches by kind, best group first', () => {
  const groups = buildPalette({ ...base, query: 'gma', tab: 'all' })
  expect(groups[0]?.items[0]?.title).toBe('Gmail')
  expect(groups.map((g) => g.label)).toEqual(['Plugins', 'Chats'])
})

test('a tab keeps only its own kind', () => {
  const groups = buildPalette({ ...base, query: 'gma', tab: 'chats' })
  expect(groups.flatMap((g) => g.items).every((i) => i.kind === 'chats')).toBe(true)
})

test('a tab with no query lists everything of that kind', () => {
  const groups = buildPalette({ ...base, query: '', tab: 'models' })
  expect(groups.flatMap((g) => g.items).map((i) => i.title)).toEqual(['GLM-5.3'])
})

test('word starts beat matches inside a word, which beat scattered letters', () => {
  expect(matchScore('gm', 'Gmail')).toBeGreaterThan(matchScore('gm', 'Programming'))
  expect(matchScore('gm', 'Programming')).toBeGreaterThan(0)
  expect(matchScore('zzz', 'Gmail')).toBe(0)
  expect(matchScore('GMA', 'gmail')).toBe(matchScore('gma', 'Gmail'))
})

test('no matches gives no groups', () => {
  expect(buildPalette({ ...base, query: 'qqqq', tab: 'all' })).toEqual([])
})
