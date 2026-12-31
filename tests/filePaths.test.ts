// Paths in a chat: found in the text, looked up on the disk, shown and saved.
import { afterAll, expect, test } from 'bun:test'
import JSZip from 'jszip'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createPathFinder, isNetwork, readings } from '../electron/filePaths.mjs'
import { listView, officeView, readView, saveView } from '../electron/fileView.mjs'
import { editorCommand, fileMenu, readDesktopEntry, sortApps } from '../electron/openWith.mjs'
import { formatText, type Node } from '../src/app/lib/formatText'
import { runCommand } from '../src/app/lib/runFile'
import { fileKind } from '../src/shared/fileKinds'
import { likelyEnd, pathPieces, wholePath } from '../src/shared/pathText'

const dir = mkdtempSync(path.join(os.tmpdir(), 'paths-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const put = (name: string, text: string | Uint8Array = 'x') => {
  const at = path.join(dir, name)
  mkdirSync(path.dirname(at), { recursive: true })
  writeFileSync(at, text)
  return at
}

const links = (text: string) => {
  const found: string[] = []
  const walk = (node: Node) => {
    if (node.tagName === 'a') found.push(decodeURIComponent(String(node.properties?.href)))
    node.children?.forEach(walk)
  }
  formatText(text, { breaks: false, colours: true }, 100_000).children.forEach(walk)
  return found
}

test('paths are found however they are written', () => {
  expect(links('`C:\\Users\\Jan Kowalski\\zdjęcia\\lis.png`')).toEqual(['sircode-file:sure:code:C:\\Users\\Jan Kowalski\\zdjęcia\\lis.png'])
  expect(links('Zapisałem C:\\Users\\Jan\\.config\\zażółć.txt.')).toEqual(['sircode-file:sure:text:C:\\Users\\Jan\\.config\\zażółć.txt.'])
  expect(links('W /home/jan/a.txt i src/app/main.tsx:42 oraz main.tsx.')).toEqual(['sircode-file:maybe:text:/home/jan/a.txt i src/app/main.tsx:42 oraz main.tsx.'])
  expect(links('W src/app/main.tsx:42 oraz main.tsx.')).toEqual(['sircode-file:maybe:text:src/app/main.tsx:42', 'sircode-file:maybe:text:main.tsx'])
  expect(links('`~/Pictures/lis.png` `src\\app\\` `src/app` `.env`')).toEqual(['sircode-file:sure:code:~/Pictures/lis.png', 'sircode-file:maybe:code:src\\app\\', 'sircode-file:maybe:code:src/app', 'sircode-file:maybe:code:.env'])
  expect(links('[lis](C:/Moje pliki/lis (1).png)')).toEqual(['C:/Moje pliki/lis (1).png'])
  expect(links('[lis](C:\\Moje\\.pliki\\lis.png "Title")')).toEqual(['C:\\Moje\\.pliki\\lis.png'])
  expect(links('```\nC:\\a b\\c.txt\n```')).toEqual(['sircode-file:sure:text:C:\\a b\\c.txt'])
})

test('what is no path stays text, or is looked up first', () => {
  expect(links('and/or, he/she 1.5 e.g. x.y `npm run build` `a = b / c` `https://example.com/a.html` `git@github.com:a/b.git`')).toEqual(['sircode-file:maybe:code:a = b / c', 'sircode-file:maybe:code:git@github.com:a/b.git'])
  expect(links('See https://example.com/a/b.html')).toEqual(['https://example.com/a/b.html'])
  expect(links('```ts\nimport "src/app/main.tsx"\n```')).toEqual([])
  for (const text of ['http://x.y/a.txt', '#top', '//host/a.txt', '', '-rf /tmp/x', 'mailto:a@b.c']) expect([text, wholePath(text)]).toEqual([text, null])
})

test('formulas keep their backslashes', () => {
  const drawn = (text: string) => JSON.stringify(formatText(text, { breaks: false, colours: false }, 100_000).children)
  expect(drawn('$f:\\mathbb{R}\\,\\to x$')).toContain('mathbb')
  expect(drawn('$$\nf:\\mathbb{R}\\,\\to x\n$$')).not.toContain('\\\\\\\\,')
})

test('a long run is cut where the path most likely ends', () => {
  const end = (text: string) => text.slice(0, likelyEnd(text))
  expect(end('C:\\a\\b.txt is ready.')).toBe('C:\\a\\b.txt')
  expect(end('C:\\Jan Kowalski\\lis.png, zobacz')).toBe('C:\\Jan Kowalski\\lis.png')
  expect(end('C:\\Jan and then main.tsx')).toBe('C:\\Jan')
  expect(pathPieces('C:\\a\\b.txt i D:\\c.txt').filter((piece) => piece.path).map((piece) => piece.text)).toEqual(['C:\\a\\b.txt i', 'D:\\c.txt'])
})

test('a hostile text is cut in little time', () => {
  const started = performance.now()
  for (const text of ['a/'.repeat(50_000), 'C:\\'.repeat(30_000), '('.repeat(100_000), 'a.'.repeat(50_000), '/a/ '.repeat(20_000), 'a:1'.repeat(30_000), `C:\\${' a'.repeat(50_000)}`]) {
    pathPieces(text)
    likelyEnd(text)
    wholePath(text)
  }
  expect(performance.now() - started).toBeLessThan(2_000)
})

test('the disk says what a path names', async () => {
  const chat = path.join(dir, 'chat')
  const spaced = put('chat/Moje pliki/zażółć gęślą.txt')
  put('chat/src/app/main.tsx')
  put('chat/other/main.tsx')
  put('chat/src/only.ts')
  put('chat/node_modules/hidden.ts')
  put('work/notes.md')
  const finder = createPathFinder({ root: path.join(dir, 'work'), home: dir })
  const names = async (text: string) => (await finder.resolve(text, chat)).matches.map((match) => path.relative(dir, match.path)).sort()
  expect(await names('Moje pliki/zażółć gęślą.txt')).toEqual(['chat/Moje pliki/zażółć gęślą.txt'])
  expect(await names('src\\only.ts')).toEqual(['chat/src/only.ts'])
  expect(await names('only.ts')).toEqual(['chat/src/only.ts'])
  expect(await names('main.tsx')).toEqual(['chat/other/main.tsx', 'chat/src/app/main.tsx'])
  expect(await names('app/main.tsx')).toEqual(['chat/src/app/main.tsx'])
  expect(await names('hidden.ts')).toEqual([])
  expect(await names('notes.md')).toEqual(['work/notes.md'])
  expect(await names('~/work/notes.md')).toEqual(['work/notes.md'])
  expect(await names(`file://${encodeURI(spaced)}`)).toEqual(['chat/Moje pliki/zażółć gęślą.txt'])
  expect((await finder.resolve('src/only.ts:12:3', chat)).line).toBe(12)
  expect(await finder.find(`${spaced} jest gotowy.`, chat)).toEqual({ length: spaced.length, dir: false })
  expect(await finder.find(`${path.join(dir, 'work')} to folder`, chat)).toEqual({ length: path.join(dir, 'work').length, dir: true })
  expect(await finder.find('src/none.ts', chat)).toBeNull()
})

test('a path on another computer is never looked up by itself', async () => {
  for (const text of ['\\\\host\\share\\a.txt', '//host/share', 'file://host/a.txt']) {
    expect(isNetwork(text)).toBe(true)
    expect(await createPathFinder({ root: dir }).find(text, null)).toBeNull()
  }
  expect(isNetwork('file:///home/a.txt')).toBe(false)
  expect(readings('file:///C:/a%20b.txt')[0].text).toBe('C:/a b.txt')
})

test('a text is saved as it was, and never over a change', async () => {
  const file = put('edit.txt', '\uFEFFża\r\nb\r\n')
  const view = await readView(file)
  expect(view).toMatchObject({ text: 'ża\r\nb\r\n', bom: true, crlf: true })
  const saved = await saveView(file, { ...view, text: 'ża\nc\n' })
  expect(readFileSync(file, 'utf8')).toBe('\uFEFFża\r\nc\r\n')
  writeFileSync(file, 'agent')
  expect(await saveView(file, { ...view, version: saved.version, text: 'mine' })).toEqual({ conflict: true })
  expect(readFileSync(file, 'utf8')).toBe('agent')
  await saveView(file, { text: 'mine', force: true })
  expect(readFileSync(file, 'utf8')).toBe('mine')
})

test('other files are shown and locked, or shown as bytes', async () => {
  expect(await readView(put('old.txt', new Uint8Array([0xb9, 0x0a])))).toMatchObject({ text: 'ą\n', locked: expect.any(String) })
  expect(await readView(put('a.bin', new Uint8Array([0, 1, 65])))).toMatchObject({ binary: true, hex: expect.stringContaining('00 01 41') })
  const large = await readView(put('large.txt', 'ż'.repeat(2_600_000)))
  expect(large).toMatchObject({ truncated: true, locked: expect.any(String) })
  expect(large.text.endsWith('ż')).toBe(true)
  expect((await listView(dir)).parent).toBe(path.dirname(dir))
  expect((await listView('/')).parent).toBeNull()
})

test('a sheet and slides are drawn, with nothing of them as markup', async () => {
  const zip = new JSZip()
  zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="A&amp;B" sheetId="1" r:id="r1"/></sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>')
  zip.file('xl/sharedStrings.xml', '<sst><si><t>&lt;script&gt;x</t></si></sst>')
  zip.file('xl/styles.xml', '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>')
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"/><c r="C1" s="1"><v>45292</v></c></row></sheetData></worksheet>')
  const { html } = await officeView(put('a.xlsx', await zip.generateAsync({ type: 'uint8array' })))
  expect(html).toContain('<h2>A&amp;B</h2>')
  expect(html).toContain('<td>&lt;script&gt;x</td><td></td><td>2024-01-01</td>')
  const deck = new JSZip()
  deck.file('ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>Two</a:t></a:r></a:p></p:sld>')
  deck.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>O</a:t></a:r><a:r><a:t>ne</a:t></a:r></a:p></p:sld>')
  const shown = (await officeView(put('a.pptx', await deck.generateAsync({ type: 'uint8array' })))).html
  expect(shown.indexOf('<p>One</p>')).toBeGreaterThan(0)
  expect(shown.indexOf('<p>Two</p>')).toBeGreaterThan(shown.indexOf('<p>One</p>'))
  await expect(officeView(put('bad.docx', 'no'))).rejects.toThrow('damaged')
})

test('a Word file is drawn', async () => {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Zażółć &lt;b&gt;</w:t></w:r></w:p></w:body></w:document>')
  expect((await officeView(put('a.docx', await zip.generateAsync({ type: 'uint8array' })))).html).toBe('<p><strong>Zażółć &lt;b&gt;</strong></p>')
})

test('the menu names the program that fits, and never runs a script', () => {
  const done: unknown[] = []
  const act = new Proxy({}, { get: (_, name) => (...args: unknown[]) => done.push([name, ...args]) }) as never
  const labels = (file: string, more = {}) => fileMenu({ path: file, platform: 'win32', ...more }, act).map((item: { label?: string }) => item.label)
  expect(labels('C:\\a.html')).toEqual(['Show in side panel', 'Open in browser', 'Open in…', undefined, 'Show in File Explorer', 'Copy path'])
  expect(labels('C:\\a.mp4')[1]).toBe('Open in media player')
  expect(labels('C:\\a.exe')).toEqual(['Show in side panel', 'Open in…', undefined, 'Show in File Explorer', 'Copy path'])
  expect(labels('C:\\a', { dir: true })).toEqual(['Show in side panel', 'Open in File Explorer', 'Open in code editor', undefined, 'Copy path'])
  for (const file of ['a.js', 'a.bat', 'a.ps1', 'a.py', 'a.sh', 'a.cmd']) {
    done.length = 0
    fileMenu({ path: file, platform: 'win32' }, act).find((item: { label?: string }) => item.label === 'Open in code editor').click()
    expect(done).toEqual([['editor', file, undefined]])
  }
  for (const file of ['a.exe', 'a.vbs', 'a.lnk', 'a.hta', 'a.msi', 'a.jar', 'a.scr', 'a.docm', 'a.wsf']) expect(['other', 'text']).toContain(fileKind(file))
})

test('the editor that is there is used', () => {
  const env = { LOCALAPPDATA: 'C:\\L', PATH: '/usr/bin' }
  expect(editorCommand('C:\\a.js', 3, { platform: 'win32', env, exists: (file: string) => file.endsWith('Code.exe') })).toEqual(['C:\\L\\Programs\\Microsoft VS Code\\Code.exe', ['--goto', 'C:\\a.js:3']])
  expect(editorCommand('C:\\a.js', undefined, { platform: 'win32', env, exists: () => false })).toEqual(['notepad.exe', ['C:\\a.js']])
  expect(editorCommand('/a.js', undefined, { platform: 'linux', env, exists: () => false })).toBeNull()
  const entry = readDesktopEntry('[Desktop Entry]\nType=Application\nName=Gimp\nExec=gimp %U\nMimeType=image/png;image/jpeg;\n[Desktop Action x]\nName=Other')
  expect(entry).toEqual({ name: 'Gimp', types: ['image/png', 'image/jpeg'] })
  expect(readDesktopEntry('[Desktop Entry]\nType=Application\nName=T\nExec=t\n')).toBeNull()
  expect(sortApps([{ name: 'x', types: [] }, entry], 'image', false).fitting).toEqual([entry])
})

test('a file runs by its name, whatever is in it', () => {
  expect(runCommand('/a/it\'s $(x).py', '/bin/bash', false)).toBe("python3 -u 'it'\\''s $(x).py'")
  expect(runCommand('C:\\a\\b c.py', 'cmd.exe', true)).toBe('python -u "b c.py"')
  expect(runCommand('C:\\a\\b.ps1', 'powershell.exe', true)).toBe("powershell -ExecutionPolicy Bypass -File 'b.ps1'")
  expect(runCommand('/a/-e.js', 'bash', false)).toBe("node './-e.js'")
  expect(runCommand('/a/b.txt', 'bash', false)).toBeNull()
  expect(runCommand('/a/b.bat', 'bash', false)).toBeNull()
})
