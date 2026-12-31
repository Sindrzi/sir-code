import { expect, test } from 'bun:test'

// @ts-expect-error plain ESM module of the desktop app
import { createWindowGate, pageMenu } from '../electron/pageMenu.mjs'

const done: unknown[][] = []
const page = new Proxy({ url: () => 'https://a.test/', canGoBack: () => false, canGoForward: () => false } as Record<string, unknown>, { get: (own, name: string) => own[name] ?? ((...args: unknown[]) => done.push([name, ...args])) })
type Item = { label?: string; type?: string; click?: () => void }
const labels = (params: object) => (pageMenu(params, page) as Item[]).flatMap((item) => (item.label ? [item.label] : []))

test('a link offers a new tab, and a plain spot only the page', () => {
  const items = pageMenu({ linkURL: 'https://b.test/x' }, page) as Item[]
  items.find((item) => item.label === 'Open link in new tab')!.click!()
  expect(done.at(-1)).toEqual(['openTab', 'https://b.test/x', false])
  expect(labels({})).toEqual(['Back', 'Forward', 'Reload', 'Copy page address', 'Open page in your browser', 'Inspect'])
})

test('a script link is never opened, only copied', () => {
  expect(labels({ linkURL: 'javascript:alert(1)' }).filter((label) => label.includes('link'))).toEqual(['Copy link address'])
})

test('text, fields and images have their own actions', () => {
  expect(labels({ selectionText: ' fox ' })).toContain('Search for “fox”')
  expect(labels({ isEditable: true, editFlags: {} })).toContain('Paste')
  expect(labels({ mediaType: 'image', srcURL: 'https://b.test/i.png' })).toContain('Save image…')
})

test('new windows become tabs, in an agent’s page stay there, and cannot flood', () => {
  let time = 0
  const gate = createWindowGate(() => time)
  expect([gate('https://a.test', false), gate('https://a.test', true), gate('file:///etc/passwd', false), gate('mailto:a@b.test', false)]).toEqual(['tab', 'here', 'no', 'system'])
  for (let i = 0; i < 3; i++) gate('https://a.test', false)
  expect(gate('https://a.test', false)).toBe('no')
  time = 20_000
  expect(gate('https://a.test', false)).toBe('tab')
})
