// @path in a reply: where one is, what is drawn for it, and the runs behind its play button.
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'

import { closeUserTerminal, onTerminalOutput, startUserRun, stopUserRun, terminalSnapshot, writeUserTerminal } from '../electron/agent-service.mjs'
import { Markdown } from '../src/app/components/Markdown'
import { commandOf, plainOutput, serverIn } from '../src/app/lib/fileRuns'
import { formatText, type Node } from '../src/app/lib/formatText'
import { runCommand } from '../src/app/lib/runFile'
import { cleanSpeech } from '../src/app/lib/voiceText'
import { embeddedFiles, embedPieces } from '../src/shared/pathText'

const dir = mkdtempSync(path.join(os.tmpdir(), 'embeds-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('an @path is found however it is written', () => {
  for (const [text, files] of [
    ['@C:\\Users\\Jan Kowalski\\zdjęcia\\lis rudy.png', ['C:\\Users\\Jan Kowalski\\zdjęcia\\lis rudy.png']],
    ['Oto wynik: @wykres.png, a tu film @"mój film.mp4".', ['wykres.png', 'mój film.mp4']],
    ['- @src/server.js', ['src/server.js']],
    ['1. @Moje pliki/gęś.mp3', ['Moje pliki/gęś.mp3']],
    ['**@start.bat**', ['start.bat']],
    ['`@start.bat`', ['start.bat']],
    ['@`a b.html` i @<c d.html> i @[strona](C:/x y/e.html)', ['a b.html', 'c d.html', 'C:/x y/e.html']],
    ['@[strona](file:docs/e.html)', ['docs/e.html']],
    ['@/home/jan/a.png @/home/jan/b.png', ['/home/jan/a.png', '/home/jan/b.png']],
    ['@~/Pictures/my cat.jpg jest gotowy.', ['~/Pictures/my cat.jpg']],
    ['Uruchom @start.bat i zobacz main.ts.', ['start.bat']],
    ['@package.json', ['package.json']],
  ] as [string, string[]][])
    expect([text, embeddedFiles(text)]).toEqual([text, files])
})

test('other uses of @ are none', () => {
  for (const text of ['jan@example.com', 'npm i @types/node @scope/pkg', '@media (max-width: 1px)', 'https://medium.com/@jan/a.html', 'Wpisz `@start.bat` w odpowiedzi', '```\n@a.png\n```', '@[Czat](chat:12)', '@', '@ a.png', '@jan'])
    expect([text, embeddedFiles(text)]).toEqual([text, []])
  expect(embedPieces('a @b.png c').map((piece) => piece.text).join('')).toBe('a @b.png c')
})

const hrefs = (text: string) => {
  const found: string[] = []
  const walk = (node: Node) => {
    if (node.tagName === 'a') found.push(decodeURIComponent(String(node.properties?.href)))
    node.children?.forEach(walk)
  }
  formatText(text, { breaks: false, colours: false }, 100_000).children.forEach(walk)
  return found
}

test('Markdown leaves the path as it was written', () => {
  expect(hrefs("@C:\\a\\.b\\_x_ (1)'s.png")).toEqual(["sircode-file:embed:C:\\a\\.b\\_x_ (1)'s.png:@C:\\a\\.b\\_x_ (1)'s.png"])
  // Where nothing is there, or a person wrote it, the words stay as they were.
  const drawn = (source: 'user' | 'assistant') => renderToStaticMarkup(<Markdown quoteSource={source}>{'See @my_file_a.png now'}</Markdown>)
  for (const source of ['user', 'assistant'] as const) expect(drawn(source)).toContain('See @my_file_a.png now')
})

test('a text full of @ is cut in little time', () => {
  const started = performance.now()
  for (const text of ['@'.repeat(100_000), ' @a'.repeat(40_000), '@"'.repeat(50_000), '@['.repeat(50_000), ' @/a b'.repeat(20_000), `@${'.a '.repeat(30_000)}`]) embeddedFiles(text)
  expect(performance.now() - started).toBeLessThan(3_000)
})

test('the name of a file is spoken, not its path', () => {
  expect(cleanSpeech('Gotowe: @C:\\Users\\Jan\\wykres.png')).toBe('Gotowe: wykres.png')
})

test('what the play button runs', () => {
  expect(commandOf('/a/server.js', { command: 'npm run dev', cwd: '/a', label: '', kind: 'node' })).toEqual({ command: 'npm run dev', cwd: '/a' })
  expect(commandOf('/a/x y.py', null)).toEqual({ command: "python3 -u 'x y.py'", cwd: '/a' })
  for (const none of ['/a/b.css', '/a/b.json', '/a/b.html', '/a/b.pdf']) expect(commandOf(none, null)).toBeNull()
  expect(runCommand('C:\\a\\my start.bat', 'cmd', true)).toBe('cmd /c "my start.bat"')
  expect(runCommand('C:\\a\\my app.exe', 'cmd', true)).toBe('"my app.exe"')
  expect(runCommand('/a/app.exe', 'sh', false)).toBeNull()
})

test('the output is read as a person would', () => {
  expect(plainOutput('\u001b[32mok\u001b[0m\r\n10%\r50%\rdone\n')).toBe('ok\ndone\n')
  expect(serverIn('  Local: \u001b[36mhttp://0.0.0.0:3000/\u001b[39m\n')).toBe('http://localhost:3000/')
  expect(serverIn('see https://example.com')).toBeNull()
})

const run = (command: string) => {
  const { id } = startUserRun({ cwd: dir, command })
  const ended = new Promise<{ code: number | null }>((resolve) => {
    const off = onTerminalOutput((from: string, _text: string, end: { code: number | null } | null) => {
      if (from !== id || !end) return
      off()
      resolve(end)
    })
  })
  return { id, ended }
}
const until = async (ready: () => boolean) => {
  for (let n = 0; n < 200 && !ready(); n++) await new Promise((resolve) => setTimeout(resolve, 20))
  expect(ready()).toBe(true)
}

test('a run ends with its own code and hears an answer', async () => {
  writeFileSync(path.join(dir, 'ask.sh'), 'read name\necho "hello $name"\nexit 3\n')
  const { id, ended } = run('sh ask.sh')
  writeUserTerminal(id, 'Ada')
  expect((await ended).code).toBe(3)
  await until(() => terminalSnapshot(id).output.includes('hello Ada'))
  closeUserTerminal(id)
})

test.skipIf(process.platform === 'win32')('stopping also ends what the run started', async () => {
  writeFileSync(path.join(dir, 'deep.sh'), 'sleep 60 &\necho "child $!"\nwait\n')
  const { id, ended } = run('sh deep.sh')
  await until(() => /child \d+/.test(terminalSnapshot(id).output))
  const child = Number(/child (\d+)/.exec(terminalSnapshot(id).output)![1])
  expect(stopUserRun(id)).toBe(true)
  await ended
  await until(() => {
    try {
      process.kill(child, 0)
      // A process nobody has collected yet is still named.
      return /State:\s+Z/.test(require('node:fs').readFileSync(`/proc/${child}/status`, 'utf8'))
    } catch {
      return true
    }
  })
  closeUserTerminal(id)
})
