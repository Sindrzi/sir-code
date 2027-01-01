import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { safeName } from '../electron/mention-rules.mjs'
import { createIndex, insideRoot } from '../electron/mentions.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { fuzzyScore, ignoreRules, isIgnored, isSecret } from '../electron/mention-rules.mjs'
import { activeMention, compactMentions, expandLabels, fullOffset, mentionToken, plainMentions, shownOffset, uniqueLabel } from '../src/shared/mentions'
import { attachmentsOf } from '../src/worker/mentionSources'
import { imageParts, mentionNote, parseMentions } from '../src/worker/mentions'
import { TEST_KEY } from './localKeyFixture'

const short = (text: string) => parseMentions(text).map(({ kind, ref, label }) => [kind, ref, label])

// ---- parsing ----

test('plain paths, folders and Polish names', () => {
  expect(short('Look at @src/app/main.ts, and (@docs/) please')).toEqual([
    ['file', 'src/app/main.ts', 'main.ts'],
    ['folder', 'docs/', 'docs'],
  ])
  expect(short('zobacz @notatki/zażółć.md.')).toEqual([['file', 'notatki/zażółć.md', 'zażółć.md']])
})

test('Windows paths become forward slashes', () => {
  expect(short('@src\\app\\main.ts and @C:\\Users\\Ala\\plan.md')).toEqual([
    ['file', 'src/app/main.ts', 'main.ts'],
    ['file', 'C:/Users/Ala/plan.md', 'plan.md'],
  ])
})

test('addresses, handles, packages and code are not mentions', () => {
  expect(short('mail ala@example.com or ala@src/main.ts')).toEqual([])
  expect(short('ask @anna about @types/node, @ 5 and @gmail.com')).toEqual([])
  expect(short('run `@src/a.ts` or\n```ts\nimport "@src/b.ts"\n@src/c.ts\n@[x](chat:abc)\n```\n')).toEqual([])
  expect(short('```\nopen fence @src/a.ts')).toEqual([])
})

test('tokens with spaces, brackets and parentheses survive a round trip', () => {
  const items = [
    { kind: 'chat' as const, ref: 'a1b2-c3', label: 'Plan [v2] (final) \\ zażółć' },
    { kind: 'file' as const, ref: 'my docs/a (1).txt', label: 'a (1).txt' },
    { kind: 'folder' as const, ref: 'my docs/', label: 'my docs' },
    { kind: 'file' as const, ref: 'Makefile', label: 'Makefile' },
    { kind: 'file' as const, ref: '100%/x.ts', label: 'x.ts' },
    { kind: 'attachment' as const, ref: 'C:/Moje pliki/.sircode/attachments/image.png', label: 'image.png' },
  ]
  for (const item of items) {
    const [found, ...rest] = short(`see ${mentionToken(item)} now`)
    expect(rest).toEqual([])
    expect(found).toEqual([item.kind, item.ref, item.label])
  }
  expect(mentionToken({ kind: 'file', ref: 'src/a.ts', label: 'a.ts' })).toBe('@src/a.ts')
  expect(short('@[x](evil:abc) @[x](chat:a b)')).toEqual([])
})

test('offsets cover exactly the token', () => {
  const text = 'fix @[image.png](attachment:local-1) here'
  const [found] = parseMentions(text)
  expect(text.slice(found.start, found.end)).toBe('@[image.png](attachment:local-1)')
})

// ---- what the composer shows ----

test('the composer shows labels and restores the full token', () => {
  const token = mentionToken({ kind: 'chat', ref: 'abc', label: 'Plan [v2]' })
  const full = `before ${token} after @src/a.ts`
  const shown = compactMentions(full)
  expect(shown).toBe('before @[Plan \\[v2\\]] after @src/a.ts')
  const known = new Map([['Plan [v2]', token]])
  expect(expandLabels(shown, known)).toBe(full)
  // Moved, repeated, and followed by an ordinary bracket.
  expect(expandLabels('@[Plan \\[v2\\]](see) x', known)).toBe(`${token}(see) x`)
  expect(expandLabels('@[Unknown] `@[Plan \\[v2\\]]`', known)).toBe('@[Unknown] `@[Plan \\[v2\\]]`')
  expect(plainMentions(`Compare ${token} please`)).toBe('Compare Plan [v2] please')
})

test('pasted pictures get free names', () => {
  expect(uniqueLabel('image.png', new Set())).toBe('image.png')
  expect(uniqueLabel('image.png', new Set(['image.png', 'image-2.png']))).toBe('image-3.png')
  expect(uniqueLabel('Plan', new Set(['Plan']))).toBe('Plan-2')
})

test('the query under the caret', () => {
  const at = (text: string) => activeMention(text, text.length)
  expect(at('@')).toEqual({ start: 0, query: '' })
  expect(at('see @src/ma')).toEqual({ start: 4, query: 'src/ma' })
  expect(at('see @plan podr')).toEqual({ start: 4, query: 'plan podr' })
  expect(at('ala@ex')).toBeNull()
  expect(at('meet @ 5')).toBeNull()
  expect(at('see @src/a.ts ')).toBeNull()
  expect(at('see @src/a.ts and')).toBeNull()
  expect(at('see @[Plan]')).toBeNull()
  expect(at('@foo\nbar')).toBeNull()
  expect(at('`code @src')).toBeNull()
})

// ---- ranking ----

test('names beat paths, prefixes beat middles, accents do not matter', () => {
  const rank = (query: string, paths: string[]) =>
    paths
      .map((p) => ({ p, s: fuzzyScore(query, p.split('/').pop()!, p) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.p)
  expect(rank('main', ['main/readme.md', 'src/domain.ts', 'src/main.ts', 'other.ts'])).toEqual(['src/main.ts', 'src/domain.ts', 'main/readme.md'])
  expect(rank('src/ma', ['src/main.ts', 'lib/main.ts'])).toEqual(['src/main.ts'])
  expect(rank('mts', ['src/main.ts', 'x.md'])).toEqual(['src/main.ts'])
  expect(fuzzyScore('zolw', 'Żółw i zając')).toBeGreaterThan(0)
  expect(fuzzyScore('plan xyz', 'Plan podróży')).toBe(0)
  expect(fuzzyScore('', 'anything')).toBeGreaterThan(0)
})

// ---- safety ----

test('secret files are recognised however they are written', () => {
  for (const name of ['.env', 'a/.env.local', '.ENV', '.env.', '.env::$DATA', 'keys/server.pem', 'id_rsa', '.ssh/config', '.dev.vars', 'x\\.env', 'cert.PFX', '.npmrc']) {
    expect([name, isSecret(name)]).toEqual([name, true])
  }
  for (const name of ['env.ts', 'src/environment.md', 'id_rsa.pub', 'monkey.ts', 'C:/x/y.ts']) expect([name, isSecret(name)]).toEqual([name, false])
})

test('paths stay inside the folder, on both systems', () => {
  expect(insideRoot('/w/p', 'src/a.ts', path.posix)).toBe('/w/p/src/a.ts')
  expect(insideRoot('/w/p', '/w/p/src/a.ts', path.posix)).toBe('/w/p/src/a.ts')
  for (const bad of ['../x', 'src/../../x', '/etc/passwd', '/w/pp/x', 'a\0b']) expect(insideRoot('/w/p', bad, path.posix)).toBeNull()
  expect(insideRoot('C:\\w\\p', 'src/a.ts', path.win32)).toBe('C:\\w\\p\\src\\a.ts')
  expect(insideRoot('C:\\w\\p', 'c:/W/P/src/a.ts', path.win32)).not.toBeNull()
  for (const bad of ['..\\x', 'D:\\x', 'C:\\w\\x', '\\\\host\\share\\x', '//host/share/x']) expect(insideRoot('C:\\w\\p', bad, path.win32)).toBeNull()
})

test('upload names are safe on Windows', () => {
  expect(safeName('../../a:b?.png')).toBe('a_b_.png')
  expect(safeName('C:\\x\\zażółć plik.txt')).toBe('zażółć plik.txt')
  expect(safeName('CON.txt')).toBe('_CON.txt')
  expect(safeName('...')).toBe('file')
  expect(safeName('a'.repeat(300) + '.png').length).toBeLessThanOrEqual(120)
})

test('.gitignore rules', () => {
  const rules = [...ignoreRules('# c\n*.log\n!keep.log\n/only-top\ntmp/\ndocs/**/draft.md\n', ''), ...ignoreRules('local.*', 'pkg')]
  const ignored = (p: string, dir = false) => isIgnored(rules, p, dir)
  expect(ignored('a/b.log')).toBe(true)
  expect(ignored('a/keep.log')).toBe(false)
  expect(ignored('only-top')).toBe(true)
  expect(ignored('a/only-top')).toBe(false)
  expect(ignored('a/tmp', true)).toBe(true)
  expect(ignored('a/tmp', false)).toBe(false)
  expect(ignored('docs/draft.md')).toBe(true)
  expect(ignored('docs/a/b/draft.md')).toBe(true)
  expect(ignored('pkg/x/local.json')).toBe(true)
  expect(ignored('local.json')).toBe(false)
})

// ---- the desktop service ----

const root = mkdtempSync(path.join(tmpdir(), 'sircode-mentions-'))
const outside = mkdtempSync(path.join(tmpdir(), 'sircode-outside-'))
let service: { port: number; close: () => Promise<void> }
const put = (name: string, text: string | Uint8Array = 'x') => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
  writeFileSync(path.join(root, name), text)
}
const ask = async (body: unknown) =>
  (await fetch(`http://127.0.0.1:${service.port}/mentions`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body: JSON.stringify(body) })).json() as Promise<any>

beforeAll(async () => {
  put('src/main.ts', 'export const a = 1\n')
  put('src/ignored.gen.ts')
  put('.gitignore', '*.gen.ts\n')
  put('node_modules/main/index.js')
  put('dist/main.js')
  put('.env', 'SECRET=1')
  put('key.txt', '-----BEGIN RSA PRIVATE KEY-----\nabc')
  put('pic.png', new Uint8Array([137, 80, 78, 71, 0, 1]))
  put('.sircode/artifacts/report.html', '<h1>Hi</h1>')
  writeFileSync(path.join(outside, 'secret.txt'), 'no')
  symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'))
  service = await startAgentService({ key: TEST_KEY, root, port: 0 })
})
afterAll(async () => {
  await service.close()
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

test('search lists files and artifacts, without ignored or secret ones', async () => {
  const all = await ask({ action: 'search', q: '', limit: 50 })
  const names = all.files.map((f: any) => f.path)
  expect(names).toContain('src/')
  expect(names).toContain('src/main.ts')
  for (const hidden of ['.env', 'src/ignored.gen.ts', 'dist/', 'dist/main.js', 'node_modules/', 'link.txt', '.sircode/']) expect(names).not.toContain(hidden)
  expect(all.artifacts).toMatchObject([{ id: 'report.html', title: 'Report', where: 'workspace' }])
  expect((await ask({ action: 'search', q: 'main', limit: 8 })).files.map((f: any) => f.path)).toEqual(['src/main.ts'])
  expect((await ask({ action: 'search', root: outside, q: '' })).error).toBeString()
})

test('a folder ~ in the project is offered and listed as ./~', async () => {
  put('~/tilde.md', 'mine')
  service = (await service.close(), await startAgentService({ key: TEST_KEY, root, port: 0 }))
  const read = (at: string) => ask({ action: 'read', kind: 'file', path: at, content: true })
  expect((await ask({ action: 'search', q: 'tilde' })).files).toEqual([{ path: './~/tilde.md', dir: false }])
  expect((await read('./')).listing).toContain('./~/')
  expect(await read('./~/tilde.md')).toMatchObject({ content: 'mine' })
  expect((await read('./~/')).listing).toEqual(['tilde.md'])
  // Without the dot it is the home folder, as for the tools.
  expect((await read('~/tilde.md')).error).toContain("outside this chat's folder")
  rmSync(path.join(root, '~'), { recursive: true })
})

test('an index stops at its entry limit', async () => {
  const index = createIndex({ maxEntries: 2 })
  const found = await index.entries(root)
  expect(found.entries.length).toBe(2)
  expect(found.truncated).toBe(true)
})

test('reading a mention respects the folder and never opens secrets', async () => {
  const read = (at: string, more = {}) => ask({ action: 'read', kind: 'file', path: at, content: true, ...more })
  expect(await read('src/main.ts')).toMatchObject({ type: 'text', content: 'export const a = 1\n', truncated: false })
  expect(await read('src/')).toMatchObject({ type: 'folder', listing: ['main.ts'] })
  expect(await read('pic.png', { image: true })).toMatchObject({ type: 'image', dataUrl: expect.stringMatching(/^data:image\/png;base64,/) })
  for (const bad of ['.env', '../x', 'link.txt', path.join(outside, 'secret.txt'), 'key.txt', 'nope.ts']) {
    const result = await read(bad)
    expect([bad, typeof result.error, result.content]).toEqual([bad, 'string', undefined])
  }
  expect(await ask({ action: 'read', kind: 'attachment', path: path.join(root, 'src/main.ts') })).toHaveProperty('error')
  expect(await ask({ action: 'read', kind: 'artifact', path: 'report.html', content: true })).toMatchObject({ type: 'text', content: '<h1>Hi</h1>' })
  expect(await ask({ action: 'read', kind: 'artifact', path: '../../src' })).toHaveProperty('error')
})

test('uploads get unique names inside .sircode/attachments', async () => {
  const send = async (name: string, body: string) =>
    (await fetch(`http://127.0.0.1:${service.port}/mentions/upload?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body })).json() as Promise<any>
  const first = await send('../notes ą.txt', 'one')
  const second = await send('notes ą.txt', 'two')
  expect(first.path).toEndWith('/.sircode/attachments/notes ą.txt')
  expect(second.path).toEndWith('/.sircode/attachments/notes ą-2.txt')
  expect(await ask({ action: 'read', kind: 'attachment', path: second.path, content: true })).toMatchObject({ type: 'text', content: 'two' })
  expect((await send('.env', 'A=1')).error).toBeString()
  expect((await fetch(`http://127.0.0.1:${service.port}/mentions/upload?name=a`, { method: 'POST', body: 'x' })).status).toBe(403)
})

test('an upload keeps the date of the file and says what it is', async () => {
  const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const at = new Date('2026-01-02T03:04:00').getTime()
  const send = async (modified: string) =>
    (await fetch(`http://127.0.0.1:${service.port}/mentions/upload?name=dot.png&modified=${modified}`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body: picture })).json() as Promise<any>
  const saved = await send(String(at))
  const known = { width: 1, height: 1, modified: '2026-01-02 03:04' }
  expect(saved.facts).toEqual(known)
  expect(await ask({ action: 'read', kind: 'attachment', path: saved.path })).toMatchObject({ type: 'image', facts: known })
  // A date that cannot be is not taken over.
  for (const odd of ['', 'x', String(Date.now() + 1e9)]) expect((await send(odd)).facts.modified.slice(0, 4)).toBe(String(new Date().getFullYear()))
})

// ---- what the model gets ----

test('earlier attachments are read back from messages', () => {
  const user = attachmentsOf({
    role: 'user',
    content: 'hi @[clip.mp4](attachment:/w/.sircode/attachments/clip.mp4)\n\nAttached file: a (1).txt (12 B)\n```\nline\n```\nmore\n```\n\nAdded to the workspace: attachments/big.zip (3 MB)\nRead it with the file tools (list_files, read_file, grep).',
  })
  expect(user).toEqual([
    { name: 'clip.mp4', ref: '/w/.sircode/attachments/clip.mp4' },
    { name: 'a (1).txt', n: 0, inline: 'line\n```\nmore' },
    { name: 'big.zip', n: 1, path: 'attachments/big.zip' },
  ])
  const file = { name: 'r.pdf', path: 'out/r.pdf', kind: 'pdf', bytes: 1, mediaType: 'application/pdf', url: 'u', downloadUrl: 'd' }
  expect(attachmentsOf({ role: 'assistant', content: 'x', steps: JSON.stringify([{ kind: 'tool', tool: { attachments: [file, file] } }]) })).toEqual([{ name: 'r.pdf', n: 0, path: 'out/r.pdf' }])
})

test('the note tells the model why each thing is there', () => {
  const at = { start: 0, end: 0 }
  const note = mentionNote([
    { type: 'chat', mention: { kind: 'chat', ref: 'abc', label: 'Plan', ...at }, title: 'Plan podróży' },
    { type: 'missing', mention: { kind: 'chat', ref: 'gone', label: 'Old', ...at }, reason: 'it was deleted' },
    { type: 'text', mention: { kind: 'file', ref: 'src/a.ts', label: 'a.ts', ...at }, path: 'src/a.ts', content: 'const a = 1', truncated: false },
    { type: 'folder', mention: { kind: 'folder', ref: 'src/', label: 'src', ...at }, path: 'src', listing: ['a.ts', 'b/'], truncated: false },
    { type: 'image', mention: { kind: 'attachment', ref: 'x', label: 'image.png', ...at }, path: '/w/image.png', shown: false },
  ])
  expect(note).toContain('on purpose')
  expect(note).toContain('read_chat')
  expect(note).toContain('"id": "abc"')
  expect(note).toContain('Plan podróży')
  expect(note).toContain('it was deleted')
  expect(note).toContain('const a = 1')
  expect(note).toContain('b/')
  expect(note).toContain('/w/image.png')
  expect(mentionNote([])).toBe('')
})

test('file text in the note is limited', () => {
  const mention = { kind: 'file' as const, ref: 'a', label: 'a', start: 0, end: 0 }
  const long = mentionNote([{ type: 'text', mention, path: 'a.txt', content: 'line\n'.repeat(5000), truncated: false }])
  expect(long.match(/^line$/gm)!.length).toBe(2000)
  expect(long).toContain('read_file')
  expect(mentionNote([{ type: 'text', mention, path: 'a.txt', content: 'x'.repeat(200_000), truncated: false }]).length).toBeLessThan(51_000)
  const many = mentionNote(Array.from({ length: 5 }, () => ({ type: 'text' as const, mention, path: 'a.txt', content: 'x'.repeat(40_000), truncated: false })), { maxChars: 60_000 })
  expect(many.length).toBeLessThan(62_000)
})

test('every picture is introduced by its name', () => {
  expect(imageParts([{ name: 'image.png', dataUrl: 'data:image/png;base64,AA' }])).toEqual([
    { type: 'text', text: '[image.png]' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } },
  ])
})

test('a place in the shown message is found in the whole one, and never inside a mention', () => {
  const text = 'a @[b.png](attachment:/x/b.png) c @[Plan](chat:abc) d'
  const shown = compactMentions(text)
  expect(shown).toBe('a @[b.png] c @[Plan] d')
  for (const word of ['a ', ' c', ' d']) {
    expect(fullOffset(text, shown.indexOf(word) + 1)).toBe(text.indexOf(word) + 1)
    expect(shownOffset(text, text.indexOf(word) + 1)).toBe(shown.indexOf(word) + 1)
  }
  expect(fullOffset(text, 2)).toBe(2)
  expect(fullOffset(text, 5)).toBe(text.indexOf(' c'))
  expect(fullOffset(text, 10)).toBe(text.indexOf(' c'))
  expect(shownOffset(text, text.indexOf(' c'))).toBe(10)
  expect(fullOffset(text, shown.length)).toBe(text.length)
})

test('an attached file is kept byte for byte', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sircode-upload-'))
  const service = await startAgentService({ key: TEST_KEY, root, home: path.join(root, 'home'), port: 0 })
  try {
    // Every byte, so also those that no text can hold, over more than one chunk.
    const bytes = Uint8Array.from({ length: 200_000 }, (_, index) => (index * 7 + (index >> 8)) & 255)
    const response = await fetch(`http://127.0.0.1:${service.port}/mentions/upload?name=picture.png`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body: bytes })
    const saved = (await response.json()) as { path: string; bytes: number }
    expect(saved.bytes).toBe(bytes.length)
    expect(readFileSync(saved.path).equals(bytes)).toBe(true)
  } finally {
    await service.close()
    rmSync(root, { recursive: true, force: true })
  }
})
