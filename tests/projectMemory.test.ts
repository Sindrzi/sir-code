import { afterAll, beforeEach, expect, test } from 'bun:test'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { createProjectMemory, findImports, stripComments } from '../electron/projectMemory.mjs'

const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-memory-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))

let n = 0
let home = ''
let repo = ''
const put = (file: string, content: string | Buffer) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}
beforeEach(() => {
  const dir = path.join(base, `t${n++}`)
  home = path.join(dir, 'home')
  repo = path.join(dir, 'work', 'repo')
  mkdirSync(path.join(repo, '.git'), { recursive: true })
  mkdirSync(home, { recursive: true })
})

type Entry = { path: string; scope: string; content: string; importedBy?: string; truncated?: boolean }
type Result = { files: Entry[]; blocked: { path: string; importedBy: string; reason: string }[]; truncated: boolean }
const load = (root: string | null, limits = {}, more = {}): Promise<Result> => createProjectMemory({ home, ...limits }).load(root, more)
const rel = (result: Result) => result.files.map((file) => path.relative(path.dirname(home), file.path).split(path.sep).join('/'))

test('finds the user file, then every folder down to the chat folder', async () => {
  put(path.join(home, '.sircode/SIR.md'), 'user')
  put(path.join(home, '.sircode/AGENTS.md'), 'user agents')
  put(path.join(repo, '../SIR.md'), 'parent')
  put(path.join(repo, 'SIR.md'), 'repo')
  put(path.join(repo, '.sircode/SIR.md'), 'repo dot')
  put(path.join(repo, 'agents.md'), 'repo agents')
  put(path.join(repo, 'SIR.local.md'), 'mine')
  put(path.join(repo, 'pkg/sir.md'), 'pkg')
  put(path.join(repo, 'other/SIR.md'), 'not on the way')
  const result = await load(path.join(repo, 'pkg'))
  expect(rel(result)).toEqual([
    'home/.sircode/SIR.md',
    'home/.sircode/AGENTS.md',
    'work/SIR.md',
    'work/repo/SIR.md',
    'work/repo/.sircode/SIR.md',
    'work/repo/agents.md',
    'work/repo/SIR.local.md',
    'work/repo/pkg/sir.md',
  ])
  expect(result.files.map((file) => file.scope)).toEqual(['user', 'user', 'project', 'project', 'project', 'project', 'local', 'project'])
  expect(result.truncated).toBe(false)
  expect(rel(await load(null))).toEqual(['home/.sircode/SIR.md', 'home/.sircode/AGENTS.md'])
})

test('a chat in the home folder does not load the user file twice', async () => {
  put(path.join(home, '.sircode/SIR.md'), 'user')
  expect(rel(await load(home))).toEqual(['home/.sircode/SIR.md'])
})

test('the same file under two names is loaded once', async () => {
  put(path.join(repo, 'SIR.md'), 'same')
  symlinkSync('SIR.md', path.join(repo, 'AGENTS.md'))
  linkSync(path.join(repo, 'SIR.md'), path.join(repo, 'SIR.local.md'))
  expect(rel(await load(repo))).toEqual(['work/repo/SIR.md'])
})

test('imports are their own entries, resolved from the file that names them', async () => {
  put(path.join(repo, 'SIR.md'), 'See @docs/a.md and "@docs/my file.md" is not quoted, @docs/my\\ file.md is. Also (@AGENTS.md).')
  put(path.join(repo, 'docs/a.md'), 'a @b.md')
  put(path.join(repo, 'docs/b.md'), 'b @a.md @../SIR.md @missing.md @someone')
  put(path.join(repo, 'docs/my file.md'), 'spaces')
  put(path.join(repo, 'AGENTS.md'), 'agents')
  const result = await load(repo)
  expect(rel(result)).toEqual(['work/repo/SIR.md', 'work/repo/docs/a.md', 'work/repo/docs/b.md', 'work/repo/docs/my file.md', 'work/repo/AGENTS.md'])
  expect(result.files[1]).toMatchObject({ scope: 'import', importedBy: path.join(repo, 'SIR.md') })
  expect(result.files[2].importedBy).toBe(path.join(repo, 'docs/a.md'))
  expect(result.blocked).toEqual([])
})

test('imports go five levels deep and no further', async () => {
  put(path.join(repo, 'SIR.md'), '@1.md')
  for (let i = 1; i <= 7; i++) put(path.join(repo, `${i}.md`), `@${i + 1}.md`)
  expect(rel(await load(repo))).toHaveLength(6)
})

test('findImports skips code, e-mail addresses and trailing punctuation', () => {
  const text = [
    'Read @a.md, then @b.md.',
    'mail me@example.com `@no.md` and ``x ` @no2.md`` ok',
    '```ts',
    '@no3.md',
    '```',
    '~~~~',
    '~~~',
    '@no4.md',
    '~~~~',
    '- list',
    '  ```',
    '  @no5.md',
    '  ```',
    '- @~/c.md @"with space.md" @C:\\docs\\d.md',
  ].join('\n')
  expect(findImports(text).map((names: string[]) => names.at(-1))).toEqual(['a.md', 'b.md', '~/c.md', 'with space.md', 'C:\\docs\\d.md'])
})

test('block comments are stripped, with their imports; code and inline ones stay', async () => {
  expect(stripComments('a\n<!-- one\ntwo -->\nb <!-- in --> c\n```\n<!-- code -->\n```\n<!-- x --> tail')).toBe('a\nb <!-- in --> c\n```\n<!-- code -->\n```\n tail')
  put(path.join(repo, 'SIR.md'), '<!-- @secret-note.md -->\nhello')
  put(path.join(repo, 'secret-note.md'), 'x')
  const result = await load(repo)
  expect(result.files.map((file) => file.content)).toEqual(['hello'])
})

test('an import leaving the project is blocked, also through a symlink', async () => {
  const outside = put(path.join(repo, '../outside.md'), 'outside')
  put(path.join(home, 'h.md'), 'home')
  symlinkSync(outside, path.join(repo, 'link.md'))
  const sir = put(path.join(repo, 'SIR.md'), `@../outside.md @link.md @${outside} @~/h.md`)
  const result = await load(repo)
  expect(rel(result)).toEqual(['work/repo/SIR.md'])
  expect(result.blocked).toEqual([
    { path: outside, importedBy: sir, reason: 'outside' },
    { path: path.join(home, 'h.md'), importedBy: sir, reason: 'outside' },
  ])
})

test('a memory file that is itself a link out of the project is blocked', async () => {
  const outside = put(path.join(repo, '../outside.md'), 'outside')
  symlinkSync(outside, path.join(repo, 'SIR.md'))
  const result = await load(repo)
  expect(result.files).toEqual([])
  expect(result.blocked).toEqual([{ path: outside, importedBy: path.join(repo, 'SIR.md'), reason: 'outside' }])
})

test('a subfolder chat may import from its repository, never from a repository around home', async () => {
  put(path.join(repo, 'shared.md'), 'shared')
  put(path.join(repo, 'pkg/SIR.md'), '@../shared.md')
  expect(rel(await load(path.join(repo, 'pkg')))).toEqual(['work/repo/pkg/SIR.md', 'work/repo/shared.md'])
  mkdirSync(path.join(home, '.git'))
  put(path.join(home, 'private.md'), 'private')
  put(path.join(home, 'proj/SIR.md'), '@../private.md')
  const result = await load(path.join(home, 'proj'))
  expect(rel(result)).toEqual(['home/proj/SIR.md'])
  expect(result.blocked).toHaveLength(1)
})

test('the user file may import from anywhere in home, not outside it', async () => {
  put(path.join(home, '.sircode/SIR.md'), '@~/notes/x.md @../y.md @/etc/hostname')
  put(path.join(home, 'notes/x.md'), 'x')
  put(path.join(home, 'y.md'), 'y')
  const result = await load(null)
  expect(rel(result)).toEqual(['home/.sircode/SIR.md', 'home/notes/x.md', 'home/y.md'])
  expect(result.blocked.every((item) => item.reason === 'outside')).toBe(true)
})

test('secrets and binary files are refused', async () => {
  put(path.join(repo, '.env'), 'KEY=1')
  put(path.join(repo, '.env.local'), 'KEY=1')
  put(path.join(repo, 'id_rsa'), 'x')
  put(path.join(repo, 'server.pem'), 'x')
  put(path.join(repo, 'plain.txt'), '-----BEGIN OPENSSH PRIVATE KEY-----\nabc')
  put(path.join(repo, 'pic.png'), Buffer.from([1, 2, 0, 3]))
  put(path.join(repo, '.env.example'), 'KEY=')
  symlinkSync('.env', path.join(repo, 'innocent.md'))
  put(path.join(repo, 'SIR.md'), '@.env @.env.local @id_rsa @server.pem @plain.txt @pic.png @innocent.md @.env.example')
  const result = await load(repo)
  expect(rel(result)).toEqual(['work/repo/SIR.md', 'work/repo/.env.example'])
  expect(result.blocked.map((item) => [path.basename(item.path), item.reason])).toEqual([
    ['.env', 'secret'],
    ['.env.local', 'secret'],
    ['id_rsa', 'secret'],
    ['server.pem', 'secret'],
    ['plain.txt', 'secret'],
    ['pic.png', 'binary'],
  ])
})

test('long files are cut, and the closest instructions keep their room', async () => {
  put(path.join(repo, 'SIR.md'), 'r'.repeat(90))
  put(path.join(repo, 'a/SIR.md'), 'a'.repeat(90))
  put(path.join(repo, 'a/b/SIR.md'), `@big.md ${'b'.repeat(150)}`)
  put(path.join(repo, 'a/b/big.md'), 'i'.repeat(90))
  const result = await load(path.join(repo, 'a/b'), { fileLimit: 100, totalLimit: 210 })
  expect(result.truncated).toBe(true)
  const lengths = result.files.map((file) => [path.basename(file.path), file.content.replace(/\n*\[Cut[\s\S]*$/, '').length])
  expect(lengths).toEqual([
    ['SIR.md', 20],
    ['SIR.md', 90],
    ['SIR.md', 100],
    ['big.md', 0],
  ])
  expect(result.files[2].content).toContain('[Cut')
})

test('CRLF, BOM and UTF-16 files read as plain text', async () => {
  put(path.join(repo, 'SIR.md'), '\ufeffone\r\ntwo')
  put(path.join(repo, 'AGENTS.md'), Buffer.from('\ufeffthree', 'utf16le'))
  expect((await load(repo)).files.map((file) => file.content)).toEqual(['one\ntwo', 'three'])
})

test('nested files appear once per reply, never those already loaded', async () => {
  put(path.join(repo, 'SIR.md'), 'top @lib/AGENTS.md')
  put(path.join(repo, 'src/AGENTS.md'), 'src rules')
  put(path.join(repo, 'src/ui/SIR.md'), 'ui rules @more.md')
  put(path.join(repo, 'src/ui/more.md'), 'more')
  put(path.join(repo, 'lib/AGENTS.md'), 'lib')
  put(path.join(repo, 'node_modules/x/AGENTS.md'), 'package')
  const memory = createProjectMemory({ home })
  const at = (file: string) => path.join(repo, file)
  const first = await memory.nested(repo, [at('src/ui/App.tsx')], 'reply-1')
  expect(first.files.map((file: Entry) => file.content)).toEqual(['src rules', 'ui rules @more.md', 'more'])
  expect((await memory.nested(repo, [at('src/ui/B.tsx')], 'reply-1')).files).toEqual([])
  expect((await memory.nested(repo, [at('src/ui/B.tsx')], 'reply-2')).files).toHaveLength(3)
  expect((await memory.nested(repo, [at('README.md'), at('lib/a.ts'), at('node_modules/x/i.js'), path.join(home, 'x')], 'reply-3')).files).toEqual([])
  // Reading the file itself is seeing it.
  expect((await memory.nested(repo, [at('src/AGENTS.md')], 'reply-4')).files).toEqual([])
  expect((await memory.nested(repo, [at('src/a.ts')], 'reply-4')).files).toEqual([])
})

test("the person's keys and settings are never imported, whoever asks", async () => {
  const wanted = ['.sircode/local-key', '.sircode/mcp.json', '.sircode/mcp-tools.json', '.sircode/checkpoints/ab', '.bashrc', '.config/app/search-apis.json', '.config/app/phone/devices.json', 'AppData/Roaming/app/keys.json', 'Library/Application Support/app/keys.json', '.dev.vars']
  for (const name of wanted) put(path.join(home, name), 'hidden words')
  put(path.join(home, '.sircode/notes.md'), 'my notes')
  put(path.join(home, '.config/style.md'), 'my style')
  put(path.join(home, 'plain.json'), 'plain')
  put(path.join(home, '.sircode/SIR.md'), [...wanted, '.sircode/notes.md', '.config/style.md', 'plain.json'].map((name) => `@~/${name.replaceAll(' ', '\\ ')}`).join('\n'))
  const result = await load(null)
  expect(rel(result)).toEqual(['home/.sircode/SIR.md', 'home/.sircode/notes.md', 'home/.config/style.md', 'home/plain.json'])
  expect(result.blocked.map((item) => [path.relative(home, item.path), item.reason])).toEqual(wanted.map((name) => [name, 'secret']))
  // Also not under another name, and not by the project around them.
  put(path.join(home, 'SIR.md'), '@link.md @.sircode/mcp.json')
  symlinkSync(path.join(home, '.sircode/local-key'), path.join(home, 'link.md'))
  expect((await load(home)).files.some((file) => file.content.includes('hidden'))).toBe(false)
})

test('the editor opens no imported file, but a memory file that is also imported', async () => {
  const memory = createProjectMemory({ home })
  const note = put(path.join(repo, 'docs/a.md'), 'note')
  const agents = put(path.join(repo, 'AGENTS.md'), 'agents')
  const outer = put(path.join(home, 'code.sh'), 'echo')
  put(path.join(repo, 'SIR.md'), '@docs/a.md @AGENTS.md')
  put(path.join(home, '.sircode/SIR.md'), '@~/code.sh')
  for (const file of [note, outer]) {
    await expect(memory.read(repo, file)).rejects.toThrow('own editor')
    await expect(memory.save(repo, file, 'x', await Bun.file(file).text())).rejects.toThrow('own editor')
  }
  expect(await Bun.file(outer).text()).toBe('echo')
  await memory.save(repo, agents, 'new', 'agents')
  // The page offers the editor by the scope.
  expect((await load(repo)).files.map((file) => [path.basename(file.path), file.scope])).toEqual([
    ['SIR.md', 'user'],
    ['code.sh', 'import'],
    ['SIR.md', 'project'],
    ['a.md', 'import'],
    ['AGENTS.md', 'project'],
  ])
})

test('the editor reads and writes only memory files', async () => {
  const memory = createProjectMemory({ home })
  put(path.join(repo, 'SIR.md'), '<!-- kept -->\r\nold')
  expect(await memory.read(repo, path.join(repo, 'SIR.md'))).toMatchObject({ content: '<!-- kept -->\nold' })
  await memory.save(repo, path.join(repo, 'SIR.md'), '<!-- kept -->\nnew', '<!-- kept -->\nold')
  expect(await Bun.file(path.join(repo, 'SIR.md')).text()).toBe('<!-- kept -->\r\nnew')
  await expect(memory.save(repo, path.join(repo, 'SIR.md'), 'x', 'stale')).rejects.toThrow('changed')
  await expect(memory.save(repo, path.join(repo, 'SIR.md'), 'x', null)).rejects.toThrow('already')
  await memory.save(repo, path.join(home, '.sircode', 'SIR.md'), 'user', null)
  await memory.save(null, path.join(home, '.sircode', 'SIR.md'), 'user 2', 'user')
  await memory.save(repo, path.join(repo, 'SIR.local.md'), 'me', null)
  for (const bad of [path.join(repo, 'src/index.ts'), path.join(home, 'SIR.md'), path.join(repo, '../SIR.md')]) {
    await expect(memory.save(repo, bad, 'x', null)).rejects.toThrow()
    await expect(memory.read(repo, bad)).rejects.toThrow()
  }
  await expect(memory.save(null, path.join(repo, 'AGENTS.md'), 'x', null)).rejects.toThrow()
})

test('SIR.MD and AGENTS.MD in capitals are found', async () => {
  put(path.join(repo, 'SIR.MD'), 'loud')
  put(path.join(repo, 'AGENTS.MD'), 'agents')
  expect(rel(await load(repo))).toEqual(['work/repo/SIR.MD', 'work/repo/AGENTS.MD'])
})

test("the project's files count in a chat with another folder, whose own come last", async () => {
  const other = path.join(repo, '../other')
  put(path.join(home, '.sircode/SIR.md'), 'user')
  put(path.join(repo, '../SIR.md'), 'above both')
  put(path.join(repo, 'SIR.md'), 'project @docs/a.md @../other/note.md @../private.md')
  put(path.join(repo, 'docs/a.md'), 'a')
  put(path.join(repo, '../private.md'), 'private')
  put(path.join(other, 'AGENTS.md'), 'other @note.md')
  put(path.join(other, 'note.md'), 'note')
  const result = await load(other, {}, { project: repo })
  expect(rel(result)).toEqual(['home/.sircode/SIR.md', 'work/SIR.md', 'work/repo/SIR.md', 'work/repo/docs/a.md', 'work/other/AGENTS.md', 'work/other/note.md'])
  // Each may import from its own folder only; what was loaded after all is not called blocked.
  expect(result.blocked.map((item) => path.basename(item.path))).toEqual(['private.md'])
  // The closest keep their room when it runs out.
  const tight = await load(other, { totalLimit: 30 }, { project: repo })
  expect(tight.files.find((file) => file.path.endsWith('AGENTS.md'))?.truncated).toBeUndefined()
  // Without a folder of its own there is only the project's.
  expect(rel(await load(null, {}, { project: repo }))).toEqual(['home/.sircode/SIR.md', 'work/SIR.md', 'work/repo/SIR.md', 'work/repo/docs/a.md'])
})

test('a chat folder inside its project, the same as it, or around it loads every file once', async () => {
  put(path.join(repo, '../SIR.md'), 'above @notes/n.md')
  put(path.join(repo, '../notes/n.md'), 'n')
  put(path.join(repo, 'SIR.md'), 'project')
  put(path.join(repo, 'pkg/AGENTS.md'), 'pkg')
  expect(rel(await load(path.join(repo, 'pkg'), {}, { project: repo }))).toEqual(['work/SIR.md', 'work/repo/SIR.md', 'work/repo/pkg/AGENTS.md'])
  expect(rel(await load(repo, {}, { project: repo }))).toEqual(['work/SIR.md', 'work/repo/SIR.md'])
  // The chat's folder wins, also over a project inside it, and imports as before.
  expect(rel(await load(path.dirname(repo), {}, { project: repo }))).toEqual(['work/repo/SIR.md', 'work/SIR.md', 'work/notes/n.md'])
})

test('a reply remembers what it was started with and which subfolder files joined it', async () => {
  const outer = path.dirname(repo)
  put(path.join(outer, 'SIR.md'), 'outer')
  put(path.join(repo, 'SIR.md'), 'project')
  put(path.join(outer, 'lib/AGENTS.md'), 'lib rules @more.md')
  put(path.join(outer, 'lib/more.md'), 'more')
  const memory = createProjectMemory({ home })
  await memory.load(outer, { project: repo, reply: 'r1' })
  // The project's file is in the prompt already.
  expect((await memory.nested(outer, [path.join(repo, 'a.ts')], 'r1')).files).toEqual([])
  expect((await memory.nested(outer, [path.join(outer, 'lib/a.ts')], 'r1')).files).toHaveLength(2)
  const { joined } = await memory.load(outer, { project: repo, lastReply: 'r1' })
  expect(joined).toEqual([
    { path: path.join(outer, 'lib/AGENTS.md'), scope: 'project', chars: 18, sent: 18 },
    { path: path.join(outer, 'lib/more.md'), scope: 'import', chars: 4, sent: 4, importedBy: path.join(outer, 'lib/AGENTS.md') },
  ])
  expect((await memory.load(outer, { lastReply: 'other' })).joined).toBeUndefined()
})

test('the editor opens the files of the project and of subfolders, and still nothing else', async () => {
  const memory = createProjectMemory({ home })
  const other = path.join(repo, '../other')
  const project = put(path.join(repo, 'SIR.md'), 'project')
  const sub = put(path.join(repo, 'src/.sircode/SIR.md'), 'sub')
  const foreign = put(path.join(repo, 'node_modules/x/AGENTS.md'), 'package')
  const plain = put(path.join(repo, 'src/a.md'), 'a')
  put(path.join(base, 'outside.md'), 'outside')
  mkdirSync(path.join(repo, 'evil'))
  symlinkSync(path.join(base, 'outside.md'), path.join(repo, 'evil/SIR.md'))
  mkdirSync(other)
  expect(await memory.read(other, project, repo)).toMatchObject({ content: 'project' })
  expect(await memory.read(repo, sub)).toMatchObject({ content: 'sub' })
  await memory.save(other, sub, 'sub 2', 'sub', repo)
  expect(await Bun.file(sub).text()).toBe('sub 2')
  await expect(memory.read(other, project)).rejects.toThrow('Only SIR.md')
  for (const bad of [foreign, plain, path.join(repo, 'evil/SIR.md')]) {
    await expect(memory.read(repo, bad)).rejects.toThrow()
    await expect(memory.save(repo, bad, 'x', await Bun.file(bad).text())).rejects.toThrow()
  }
})

/** A tiny case-insensitive Windows disk. */
function windowsDisk(files: Record<string, string>) {
  const w = path.win32
  const nodes = new Map<string, { name: string; text?: string; ino: bigint }>()
  const touched: string[] = []
  let ino = 1n
  const add = (file: string, text?: string) => {
    if (!nodes.has(file.toLowerCase())) nodes.set(file.toLowerCase(), { name: file, text, ino: ino++ })
    const up = w.dirname(file)
    if (up !== file) add(up)
  }
  for (const [file, text] of Object.entries(files)) add(w.normalize(file), text)
  const get = (file: string) => {
    touched.push(file)
    const node = nodes.get(w.normalize(file).toLowerCase())
    if (!node) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return node
  }
  return {
    touched,
    fs: {
      readdir: async (dir: string) => [...nodes.values()].filter((node) => node.name !== get(dir).name && w.dirname(node.name).toLowerCase() === get(dir).name.toLowerCase()).map((node) => w.basename(node.name)),
      realpath: async (file: string) => get(file).name,
      stat: async (file: string) => {
        const node = get(file)
        return { file: node.text !== undefined, folder: node.text === undefined, size: node.text?.length ?? 0, id: `1:${node.ino}` }
      },
      read: async (file: string) => Buffer.from(get(file).text!),
    },
  }
}

test('Windows paths: drives, backslashes and case', async () => {
  const disk = windowsDisk({
    'C:\\Users\\Me\\.sircode\\SIR.md': 'user @~/Notes/n.md @D:\\else.md',
    'C:\\Users\\Me\\Notes\\n.md': 'note',
    'D:\\else.md': 'else',
    'D:\\Work\\App\\.git\\HEAD': 'x',
    'D:\\Work\\App\\sir.md': '@docs\\guide.md @D:\\work\\app\\DOCS\\Other.md @docs/guide.md @C:\\Users\\Me\\Notes\\n.md @\\\\evil\\share\\x.md @//evil/share/y.md @.env::$DATA',
    'D:\\Work\\App\\.env': 'KEY=1',
    'D:\\Work\\App\\docs\\guide.md': 'guide',
    'D:\\Work\\App\\docs\\other.md': 'other',
    'D:\\Work\\App\\src\\Agents.md': 'src',
  })
  const memory = createProjectMemory({ fs: disk.fs, path: path.win32, home: 'C:\\Users\\Me' })
  const result: Result = await memory.load('d:\\work\\app')
  expect(result.files.map((file) => file.path.toLowerCase())).toEqual([
    'c:\\users\\me\\.sircode\\sir.md',
    'c:\\users\\me\\notes\\n.md',
    'd:\\work\\app\\sir.md',
    'd:\\work\\app\\docs\\guide.md',
    'd:\\work\\app\\docs\\other.md',
  ])
  expect(result.blocked.map((item) => item.path)).toEqual(['D:\\else.md', '\\\\evil\\share\\x.md', '\\\\evil\\share\\y.md'])
  // Merely looking at a network share sends the person's Windows login there.
  expect(disk.touched.some((file) => file.includes('evil'))).toBe(false)
  const nested: Result = await memory.nested('D:\\Work\\App', ['d:\\work\\app\\SRC\\a.ts'], 'r')
  expect(nested.files.map((file) => file.content)).toEqual(['src'])
})
