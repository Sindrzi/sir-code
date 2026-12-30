// Texts of a megabyte that are made to be slow to read. An imported chat can
// hold any of them, and the app reads its messages again and again.
import { describe, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { Markdown } from '../src/app/components/Markdown'
import { FileListing, headline, summarize } from '../src/app/components/ToolCallCard'
import { chatToMarkdown } from '../src/app/lib/exportChat'
import { readChatFile } from '../src/shared/chatFile'
import { compactMentions, expandLabels, parseMentions, tokensByLabel } from '../src/shared/mentions'
import { importChat } from '../src/worker/chatFiles'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import { attachmentsOf } from '../src/worker/mentionSources'
import { memoryD1 } from './d1'

const MEGABYTE = 1_000_000
const filled = (unit: string, before = '', after = '') => before + unit.repeat(Math.ceil((MEGABYTE - before.length - after.length) / unit.length)) + after

/** A quadratic reading of these takes minutes, so the bound can be wide enough for a busy machine. */
const LIMIT = 5_000
const within = <T,>(work: () => T): T => {
  const at = performance.now()
  const result = work()
  expect(performance.now() - at).toBeLessThan(LIMIT)
  return result
}

const MENTIONS: Record<string, string> = {
  'labels that never close': filled('@['),
  'labels with one address': filled('@[', '', 'x](file:a'),
  'labels with one address that cannot be read': filled('@[', '', `x](file:${'%zz'.repeat(100_000)})`),
  'escapes in labels': filled('@[\\]'),
  'dots after a name': filled('.', '@a', 'x'),
  'a mention after code': filled('`a` @'),
  'code that never closes': Array.from({ length: 1_400 }, (_, n) => '`'.repeat(n + 1)).join(' '),
  'one mark of code in each paragraph': filled('` ``\n\n'),
  'blank lines': filled('\n ', '@a.ts'),
  'fences': filled('```\n@a.ts\n```\n'),
}

describe('a megabyte of', () => {
  for (const [name, text] of Object.entries(MENTIONS)) {
    test(
      name,
      () => {
        within(() => parseMentions(text))
        const shown = within(() => compactMentions(text))
        within(() => expandLabels(shown, tokensByLabel(text)))
      },
      60_000,
    )
  }
})

const FILES: Record<string, string> = {
  'files that never end': filled('Attached file: a (1 B)\n```\n'),
  'files that end and go on': filled('Attached file: a (1 B)\n```\n\n```\n\n'),
  'copied files': filled('Added to the workspace: a (b '),
}
test('the files of a message are found in one pass', () => {
  for (const text of [...Object.values(FILES), ...Object.values(MENTIONS)]) within(() => attachmentsOf({ role: 'user', content: text }))
}, 60_000)

/** Answers as people get them, long but ordinary. */
const table = (rows: number, columns: number, cell: (row: number, column: number) => string) =>
  [Array.from({ length: columns }, (_, n) => `Column ${n}`), Array(columns).fill('---'), ...Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) => cell(row, column)))].map((cells) => `| ${cells.join(' | ')} |`).join('\n')
const styled = (row: number, column: number) => (column === 0 ? `\`item_${row}\`` : column === 1 ? `**Name ${row}**` : `Some words about it, number ${row}`)
const ORDINARY: Record<string, { text: string; tag: string; times: number }> = {
  'a table of 400 rows': { text: table(400, 3, styled), tag: 'tr', times: 401 },
  'a table of 900 rows': { text: table(900, 3, styled), tag: 'tr', times: 901 },
  '60 tables': { text: Array.from({ length: 60 }, (_, n) => `### Table ${n}\n\n${table(50, 6, (row, column) => `${row}.${column}`)}`).join('\n\n'), tag: 'table', times: 60 },
  'a table of 20 columns': { text: table(960, 20, (row, column) => String((row * column) % 90)), tag: 'tr', times: 961 },
  'a list of 800 items': { text: Array.from({ length: 800 }, (_, n) => `${n + 1}. **Step ${n}**: run \`command_${n}\` and read it`).join('\n'), tag: 'li', times: 800 },
  'an answer with JSON on one line': { text: `The **answer**:\n\n${JSON.stringify(Array.from({ length: 600 }, (_, n) => ({ id: n, name: `n${n}` })))}\n\nAnd **more**.`, tag: 'strong', times: 2 },
}
describe('an ordinary long answer keeps its format:', () => {
  for (const [name, { text, tag, times }] of Object.entries(ORDINARY)) {
    test(name, () => {
      expect(renderToStaticMarkup(<Markdown>{text}</Markdown>).split(`<${tag}>`).length - 1).toBe(times)
    })
  }
})

test('an ordinary long text keeps its format', () => {
  const part = `## Part\n\nSome **bold** text with \`code\`, a [link](https://example.com) and $x^2$.\n\n- one **a**\n- two\n\n| a | b |\n| - | - |\n| **1** | \`2\` |\n\n\`\`\`json\n${'[{"a_b": "*"}],'.repeat(1_000)}\n\`\`\`\n\n`
  const html = renderToStaticMarkup(<Markdown>{part.repeat(4)}</Markdown>)
  expect(html.match(/<strong>bold<\/strong>/g)).toHaveLength(4)
  expect(html.match(/<table>/g)).toHaveLength(4)
})

test('a chat of such texts is written as Markdown at once', () => {
  for (const text of [...Object.values(MENTIONS), filled('```'), filled('`'), filled('<!--'), filled('</details>')]) {
    const row = { id: 'a', conversationId: 'c', model: 'm', interrupted: false, createdAt: 1, content: text }
    const activity = [{ kind: 'thought' as const, text, startedAt: 1, ms: 1 }, { kind: 'tool' as const, startedAt: 1, ms: 1, tool: { id: 't', name: 'x', status: 'completed' as const, output: text } }]
    within(() => chatToMarkdown({ conversation: { id: 'c', title: 't', model: 'm', projectId: null, workdir: null, pinned: false, createdAt: 1, updatedAt: 1 }, messages: [{ ...row, role: 'user' }, { ...row, role: 'assistant', activity }] }))
  }
}, 60_000)

test('a file with such a text in every place is imported at once', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  for (const text of [...Object.values(MENTIONS), ...Object.values(FILES), filled('\u202e'), filled('='), filled(' ')]) {
    const source = JSON.stringify({
      format: 'sir-code-chat',
      version: 1,
      chat: { id: text, title: text, summary: text },
      messages: [{ role: 'user', id: text, content: text, pictures: [{ ref: text, name: text, dataUrl: `data:image/png;base64,${text}` }] }],
      helpers: [{ id: text, title: text, task: text, messages: [] }],
      marks: [{ kind: 'clear', text }],
    })
    const at = performance.now()
    await importChat({} as Env, db, 'me', readChatFile(source))
    expect(performance.now() - at).toBeLessThan(LIMIT)
  }
}, 120_000)

test('a message with very many small pictures is imported at once', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  const pictures = Array.from({ length: 20_000 }, () => ({ name: 'a.png', dataUrl: 'data:image/png;base64,AAAA' }))
  const source = JSON.stringify({ format: 'sir-code-chat', version: 1, chat: { title: 'a' }, messages: [{ role: 'assistant', id: 'r', content: 'a' }, { role: 'user', id: 'u', joined: 'r', content: 'a', pictures }] })
  const at = performance.now()
  await importChat({} as Env, db, 'me', readChatFile(source))
  expect(performance.now() - at).toBeLessThan(LIMIT)
}, 60_000)

test('the heading of a tool with a megabyte in every field is read at once', () => {
  for (const unit of ['\n', '\t', '\u202e', '\u200d', 'a ']) {
    const text = filled(unit)
    const input = Object.fromEntries(['command', 'path', 'query', 'url', 'title', 'message', 'task', 'text', 'to', 'from'].map((key) => [key, text]))
    for (const name of ['run_command', 'web_search', 'move_file', 'speak', 'my_tool', 'send_message']) {
      const tool = { id: 't', name, status: 'completed' as const, input }
      const at = performance.now()
      summarize(tool)
      headline(tool)
      expect(performance.now() - at).toBeLessThan(500)
    }
  }
}, 120_000)

test('a heading that leaves words out says so', () => {
  const tool = (command: string) => ({ id: 't', name: 'run_command', status: 'completed' as const, input: { command } })
  expect(summarize(tool(`echo a${' '.repeat(50_000)}; rm -rf b`))).toEndWith('…')
  expect(summarize(tool(`${' '.repeat(50_000)}ls`))).toBe('ls')
})

test('an endless listing shows its beginning and how much more there is', () => {
  const html = renderToStaticMarkup(<FileListing output={filled('# a\n')} />)
  expect(html.length).toBeLessThan(MEGABYTE)
  expect(html).toMatch(/… 24\d,\d{3} more/)
  expect(renderToStaticMarkup(<FileListing output={'Folder\nsrc/\na.ts'} />)).not.toContain('more')
})
