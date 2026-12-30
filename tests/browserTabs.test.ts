// The person's real browser: each chat goes on in the tab it used last.
import { expect, test } from 'bun:test'

// @ts-expect-error plain ESM module of the desktop service
import { runBrowserTool } from '../electron/browser-control.mjs'

type Tab = { id: number; active: boolean; title: string; url: string }
/** A browser with some tabs; like the extension, it takes the active one when a command names none. */
const browser = () => {
  const tabs: Tab[] = [{ id: 1, active: true, title: 'Mail', url: 'https://mail.test/' }]
  const front = (tab: Tab) => tabs.forEach((each) => (each.active = each === tab))
  const add = (url: string, active = true) => {
    const tab = { id: tabs.length ? Math.max(...tabs.map(({ id }) => id)) + 1 : 1, active: false, title: url, url }
    tabs.push(tab)
    if (active) front(tab)
    return tab
  }
  const sent: { name: string; tab: number | null }[] = []
  return {
    tabs,
    sent,
    front: (id: number) => front(tabs.find((tab) => tab.id === id)!),
    bridge: {
      status: () => ({ clients: [{}] }),
      command: async (name: string, params: Record<string, any>) => {
        if (name === 'tabs' && (params.action ?? 'list') === 'list') return { tabs: tabs.map((tab) => ({ ...tab })) }
        const fresh = (name === 'navigate' && params.new_tab) || params.action === 'open' ? add(params.url, params.active !== false) : undefined
        const tab = fresh ?? (Number.isInteger(params.tab_id) ? tabs.find(({ id }) => id === params.tab_id) : tabs.find(({ active }) => active))
        if (!tab) throw new Error('No tab with that id.')
        if (name === 'navigate') tab.url = params.url
        if (params.action === 'close') tabs.splice(tabs.indexOf(tab), 1)
        sent.push({ name, tab: tab.id })
        return { found: true, text: tab.url, tab: { ...tab }, ...(params.action ? { action: 'Done' } : {}) }
      },
    },
  }
}
let count = 0
const setup = () => {
  const one = browser()
  const n = ++count
  const run = (chat: string, name: string, input: object = {}): Promise<string> =>
    runBrowserTool(name, input, undefined, one.bridge, chat && `${chat}${n}`).then(({ output }: { output: string }) => output, (error: Error) => error.message)
  return { ...one, run }
}

test('a call without a tab goes on in the tab its chat used last', async () => {
  const { run, sent, front } = setup()
  await run('a', 'navigate', { url: 'https://a.test/', new_tab: true })
  await run('b', 'tabs', { action: 'open', url: 'https://b.test/' })
  expect(await run('a', 'text')).toBe('https://a.test/')
  expect(await run('b', 'text')).toBe('https://b.test/')
  front(1)
  await run('a', 'click', { ref: '@q1' })
  await run('b', 'screenshot')
  await run('a', 'navigate', { url: 'https://a.test/2' })
  expect(sent.map(({ tab }) => tab)).toEqual([2, 3, 2, 3, 2, 3, 2])
  expect(await run('a', 'text', { tab_id: 1 })).toBe('https://mail.test/')
  expect(await run('a', 'text')).toBe('https://mail.test/')
})

test('a chat that had no tab yet takes the active one', async () => {
  const { run } = setup()
  expect(await run('a', 'text')).toBe('https://mail.test/')
})

test('a tab the person closed is never replaced by the one they look at', async () => {
  const { run, tabs, sent, front } = setup()
  await run('a', 'navigate', { url: 'https://a.test/', new_tab: true })
  tabs.splice(1, 1)
  front(1)
  sent.length = 0
  // Said once; then only a new page helps.
  expect(await run('a', 'click', { ref: '@q1' })).toContain('The tab this chat used was closed.')
  expect(await run('a', 'click', { ref: '@q1' })).toContain('no tab any more')
  expect(await run('a', 'tabs', { action: 'close' })).toContain('no tab any more')
  expect(sent).toEqual([])
  await run('a', 'navigate', { url: 'https://a.test/2' })
  expect(tabs.map(({ url }) => url)).toEqual(['https://mail.test/', 'https://a.test/2'])
  expect(await run('a', 'text')).toBe('https://a.test/2')
})

test('also when the first call after it goes to a page', async () => {
  const { run, tabs, front } = setup()
  await run('a', 'tabs', { action: 'open', url: 'https://a.test/' })
  tabs.splice(1, 1)
  front(1)
  expect(await run('a', 'navigate', { url: 'https://a.test/2' })).toContain('The tab this chat used was closed.')
  await run('a', 'navigate', { url: 'https://a.test/2' })
  expect(tabs.map(({ url }) => url)).toEqual(['https://mail.test/', 'https://a.test/2'])
})

test('two chats never share a tab they remember', async () => {
  const { run, tabs } = setup()
  await run('a', 'navigate', { url: 'https://a.test/', new_tab: true })
  // The active tab is the one of the first chat.
  expect(await run('b', 'text')).toContain('another chat')
  expect(await run('b', 'tabs', { action: 'close' })).toContain('another chat')
  await run('b', 'navigate', { url: 'https://b.test/' })
  expect(tabs.map(({ url }) => url)).toEqual(['https://mail.test/', 'https://a.test/', 'https://b.test/'])
  expect(await run('a', 'text')).toBe('https://a.test/')
  // Named, it is the tab of the chat that used it last.
  expect(await run('b', 'text', { tab_id: 2 })).toBe('https://a.test/')
  expect(await run('b', 'text')).toBe('https://a.test/')
  expect(await run('a', 'text')).toContain('no tab any more')
})

test('looking at the list of tabs, and closing one, leaves none to go on in', async () => {
  const { run, front } = setup()
  await run('a', 'tabs', { action: 'open', url: 'https://a.test/' })
  await run('a', 'tabs', { action: 'close' })
  front(1)
  await run('a', 'tabs')
  expect(await run('b', 'text')).toBe('https://mail.test/')
  expect(await run('a', 'text')).toContain('no tab any more')
})

test('a call that names no chat remembers nothing', async () => {
  const { run } = setup()
  await run('', 'navigate', { url: 'https://x.test/', new_tab: true })
  expect(await run('', 'text')).toBe('https://x.test/')
  expect(await run('a', 'text')).toBe('https://x.test/')
})
