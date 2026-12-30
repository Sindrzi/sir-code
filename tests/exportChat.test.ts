import { describe, expect, test } from 'bun:test'

import type { ConversationPage } from '../src/app/lib/api'
import { chatFileName, freeName, isChatFileName, lookAt } from '../src/app/lib/chatFiles'
import { chatToMarkdown } from '../src/app/lib/exportChat'
import { browserPlatform, setPlatform } from '../src/app/lib/platform'
import { mentionToken } from '../src/shared/mentions'
import type { Conversation, Message } from '../src/shared/types'

const message = (role: Message['role'], content: string, over: Partial<Message> = {}): Message => ({ id: content, conversationId: 'c', role, content, model: null, interrupted: false, createdAt: 1, ...over })
const page = (...messages: Message[]): ConversationPage => ({ conversation: { id: 'c', title: 'Chat', model: 'm' } as Conversation, messages })

test('an exported chat reads as it does on screen', () => {
  const text = chatToMarkdown(
    page(
      message('user', `See ${mentionToken({ kind: 'file', ref: 'src/a b.ts', label: 'a b.ts' })} please`),
      message('assistant', ''),
      message('user', '# Background task finished\ntask id: t\nresult:\nall green', { kind: 'task' }),
      message('assistant', 'Fine'),
      message('user', 'Open @src/app/main.ts'),
      message('assistant', 'Add @fontsource/inter/400.css to it.'),
    ),
  )
  expect(text).toContain('See a b.ts please')
  // A reply the app does not show, because it stopped before its first word.
  expect(text).not.toContain('_(empty)_')
  expect(text).toContain('## Background task finished\n\nall green')
  expect(text).toContain('## Assistant\n\nFine')
  // A path the person typed stays whole, and a reply is kept as it was written.
  expect(text).toContain('Open @src/app/main.ts')
  expect(text).toContain('Add @fontsource/inter/400.css to it.')
})

test('the thinking and the tools of a reply stand in blocks that fold', () => {
  const text = chatToMarkdown(
    page(
      message('user', 'Go'),
      message('assistant', 'Done', {
        activity: [
          { kind: 'thought', text: 'First </details> look', startedAt: 1, ms: 1_500 },
          { kind: 'note', text: 'Reading the file', startedAt: 1, ms: 1 },
          { kind: 'tool', startedAt: 1, ms: 20, tool: { id: 't', name: 'run_command', title: 'List <b>files</b>', status: 'completed', input: { command: 'ls' }, output: 'a\n```\nb', attachments: [{ name: 'a.png', path: 'a.png', kind: 'image', bytes: 1, mediaType: 'image/png', url: '', downloadUrl: '' }] } },
          { kind: 'tool', startedAt: 1, ms: 20, tool: { id: 'e', name: 'attach_file', status: 'error', input: 'x', error: `no http://127.0.0.1:4319/preview/${'ab12'.repeat(8)}/x.png` } },
        ],
      }),
      message('assistant', '', { reasoning: ['An old thought'], tools: [{ id: 'o', name: 'read_file', status: 'declined' }], interrupted: true }),
    ),
  )
  expect(text).toContain('<details>\n<summary>Thinking</summary>\n\n```\nFirst </details> look\n```\n\n</details>')
  expect(text).toContain('_Reading the file_')
  expect(text).toContain('<summary>run_command · List &lt;b&gt;files&lt;/b&gt;</summary>')
  expect(text).toContain('{\n  "command": "ls"\n}')
  // The fence is longer than any in the text, so nothing gets out of it.
  expect(text).toContain('````\na\n```\nb\n````')
  expect(text).toContain('a.png')
  expect(text).toContain('<summary>attach_file · failed</summary>')
  expect(text).not.toContain('ab12ab12')
  expect(text).toContain('An old thought')
  expect(text).toContain('<summary>read_file · not allowed</summary>')
  // The blocks come before the answer, as in the app.
  expect(text.indexOf('run_command')).toBeLessThan(text.indexOf('Done'))
})

test('a file gets the name of its chat, and no two in a folder the same', () => {
  expect(chatFileName('A/B: "c"')).toBe('A-B- -c-.sircode-chat.json')
  expect(chatFileName('..')).toBe('chat.sircode-chat.json')
  const taken = new Set<string>()
  expect([freeName('a.md', taken), freeName('A.md', taken), freeName('a.sircode-chat.json', taken), freeName('a.sircode-chat.json', taken)]).toEqual(['a.md', 'A (2).md', 'a.sircode-chat.json', 'a (2).sircode-chat.json'])
})

describe('files to import', () => {
  const file = (name: string, text: string) => new File([text], name)
  const good = JSON.stringify({ format: 'sir-code-chat', version: 1, exportedAt: 5, chat: { id: 'c-1', title: 'Trip', updatedAt: 7 }, messages: [{ role: 'user', content: 'a', createdAt: 1 }, { role: 'assistant', content: '', createdAt: 2 }] })

  test('are looked at one by one, and a bad one says why', async () => {
    const asked: string[] = []
    const known = async (id: string) => Boolean(asked.push(id))
    expect(await lookAt(file('trip.json', good), known)).toEqual({ title: 'Trip', at: 7, messages: 2, here: true })
    expect(asked).toEqual(['c-1'])
    expect(await lookAt(file('x.md', '# T\n\n_Model: m · exported 1/1/2026_\n\nHi'), known)).toEqual({ problem: expect.stringContaining('Markdown') })
    expect(await lookAt({ name: 'big', size: 200 * 1024 * 1024 + 1 } as File, known)).toEqual({ problem: 'This file is over 200 MB, the most a chat file can be.' })
    expect(await lookAt({ name: 'gone', size: 5, text: () => Promise.reject(new Error('NotFound')) } as unknown as File, known)).toEqual({ problem: 'This file could not be read. Is it still there?' })
    // Whether it is here is only a hint: without an answer the file is as good.
    expect(await lookAt(file('trip.json', good), () => Promise.reject(new Error('offline')))).toMatchObject({ title: 'Trip', here: false })
  })

  test('a phone says what it cannot send', async () => {
    setPlatform({ ...browserPlatform(), phone: true })
    expect(await lookAt({ name: 'big', size: 26 * 1024 * 1024 } as File, async () => false)).toEqual({ problem: 'This file is over 25 MB, the most a phone can send. Import it on your computer.' })
    setPlatform(browserPlatform())
  })

  test('dropped files are chats when they are named like one', () => {
    expect(['a.sircode-chat.json', 'a.sircode-chat (1).json', 'A.SIRCODE-CHAT.JSON'].every(isChatFileName)).toBe(true)
    expect(['a.json', 'a.sircode-chat.json.exe', 'sircode-chat'].some(isChatFileName)).toBe(false)
  })
})

test('a thought cannot swallow what follows it', () => {
  for (const thought of ['```js\nopen', '<!-- open', '<script>', '~~~~\n```']) {
    const text = chatToMarkdown(page(message('assistant', 'Done', { activity: [{ kind: 'thought', text: thought, startedAt: 1, ms: 1 }] })))
    const [, fence] = /<summary>Thinking<\/summary>\n\n(`{3,})\n/.exec(text)!
    expect(text).toContain(`${fence}\n${thought}\n${fence}\n\n</details>`)
    expect(thought).not.toContain(fence!)
  }
})

test('every line of a mark is quoted', () => {
  const text = chatToMarkdown({ ...page(message('user', 'Go')), marks: [{ id: 'm', kind: 'compact', text: 'One\n# Two\r\nThree', createdAt: 1 }] })
  expect(text).toContain('> One\n> # Two\n> Three\n')
})

// A function call takes only so many values: about 120,000 in the app's window, some more here.
test('very many lines, tools and fences are written too', () => {
  const many = 400_000
  const tool = { id: 't', name: 'x', status: 'completed' as const, output: 'a' }
  const marks = [{ id: 'm', kind: 'clear' as const, text: 'a\n'.repeat(many), createdAt: 1 }]
  expect(chatToMarkdown({ ...page(message('assistant', 'Done', { tools: Array(many).fill(tool) })), marks }).length).toBeGreaterThan(many * 60)
  expect(chatToMarkdown(page(message('assistant', 'Done', { tools: [{ ...tool, output: '```\n'.repeat(many) }] })))).toContain('````')
}, 30_000)

