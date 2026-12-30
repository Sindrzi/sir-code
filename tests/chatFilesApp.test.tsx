// The rows of the import list, and the chat list while chats are being marked.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'

import { ConversationRow, MarkedChats } from '../src/app/components/ConversationRow'
import { ImportRow, type ImportEntry } from '../src/app/components/ImportChats'
import { AssistantMessage } from '../src/app/components/Message'
import { LetterIcons, SiteIcon } from '../src/app/components/SiteIcon'
import { sortDropped } from '../src/app/lib/chatFiles'

const row = (entry: Partial<ImportEntry>) => renderToStaticMarkup(<ImportRow entry={{ id: 1, name: 'file.json', size: 2048, look: null, chosen: false, ...entry }} onToggle={() => {}} />)
const inApp = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  )

test('a good file shows its title, date, messages and size, and is ticked', () => {
  const html = row({ look: { title: '<img src=x onerror=alert(1)>', at: Date.parse('2025-03-01T10:00:00Z'), messages: 1_200, here: true }, chosen: true })
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  expect(html).not.toContain('<img')
  expect(html).toContain('1 Mar 2025 · 1,200 messages · 2.0 KB')
  expect(html).toContain('Already here')
  expect(html).toContain('checked=""')
})

test('a bad file shows its name and why, and cannot be ticked', () => {
  const html = row({ look: { problem: 'This is not a Sir Code chat.' } })
  expect(html).toContain('file.json')
  expect(html).toContain('This is not a Sir Code chat.')
  expect(html).toContain('disabled=""')
})

test('while chats are marked, a row is a checkbox and not a link', () => {
  const chat = { id: 'c1', title: 'Trip', model: 'm', projectId: null, workdir: null, pinned: false, createdAt: 1, updatedAt: 1 }
  const list = <ConversationRow conversation={chat} state={null} />
  expect(inApp(list)).toContain('href="/c/c1"')
  const html = inApp(<MarkedChats.Provider value={{ has: (id) => id === 'c1', toggle: () => {} }}>{list}</MarkedChats.Provider>)
  expect(html).toMatch(/type="checkbox"[^>]*checked=""/)
  expect(html).not.toContain('href=')
})

test('what an imported reply attached shows without any address', () => {
  const item = (name: string, url: string) => ({ name, path: '', kind: 'image' as const, bytes: 10, mediaType: 'image/png', url, downloadUrl: '' })
  const html = inApp(
    <AssistantMessage content="Hi" activity={[{ kind: 'tool', startedAt: 1, ms: 1, tool: { id: 't', name: 'attach_file', status: 'completed', attachments: [item('kept.png', 'kept:abc'), item('gone.png', 'missing:1')] } }]} />,
  )
  expect(html).toContain('Not in the imported file')
  expect(html).toContain('kept.png')
  expect(html).not.toContain('src="kept:')
  expect(html).not.toContain('src="missing:')
})

test('a site named by an imported chat gets a letter, and nobody is asked for its icon', () => {
  const icon = <SiteIcon host="secret.example.com" />
  expect(renderToStaticMarkup(icon)).toContain('<img')
  const html = renderToStaticMarkup(<LetterIcons.Provider value>{icon}</LetterIcons.Provider>)
  expect(html).not.toContain('<img')
  expect(html).toContain('>S<')
})

test('of dropped files, chats go to the import and the others to the message', async () => {
  const chat = '{"format":"sir-code-chat","version":1}'
  const files = [
    new File([chat], 'renamed.txt', { type: 'text/plain' }),
    new File(['damaged'], 'a.sircode-chat (1).json'),
    new File(['\uFEFF {\n  "format": "sir-code-chat",'], 'pretty.json'),
    new File([`See ${chat}`], 'notes.txt'),
    new File(['{"a":1}'], 'data.json'),
    new File([], 'empty'),
  ]
  const { chats, others } = await sortDropped(files)
  expect(chats.map((file) => file.name)).toEqual(['renamed.txt', 'a.sircode-chat (1).json', 'pretty.json'])
  expect(others.map((file) => file.name)).toEqual(['notes.txt', 'data.json', 'empty'])
})
