// Each chat has a folder of its own for attachments and made pictures; no chat
// meets those of another one by searching, and it goes when the chat is deleted.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import { attachPaths } from '../electron/attachments.mjs'
import { createPathFinder } from '../electron/filePaths.mjs'
import { SCRATCH } from '../electron/fileStates.mjs'
import { chatOfFile, chatPlace, isOthers } from '../src/shared/chatPlace'
import { toolImageParts } from '../src/worker/mentions'
import { workdirLayer } from '../src/worker/prompt'
import { TEST_KEY } from './localKeyFixture'

const HAT = '11111111-1111-4111-8111-111111111111'
const GAME = '22222222-2222-4222-8222-222222222222'
const COPY = '33333333-3333-4333-8333-333333333333'
const dir = mkdtempSync(path.join(tmpdir(), 'chat-places-'))
const root = path.join(dir, 'workspace')
const project = path.join(dir, 'project')
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
let service: any

beforeAll(async () => {
  mkdirSync(root)
  mkdirSync(path.join(project, 'src'), { recursive: true })
  writeFileSync(path.join(project, 'src/game.lua'), 'print("hat")')
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home') })
  await ask('/workspace', { folder: project })
})
afterAll(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

const ask = async (at: string, body: unknown): Promise<any> =>
  (await fetch(`http://127.0.0.1:${service.port}${at}`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const upload = async (chat: string, name: string, body: string, folder = ''): Promise<any> =>
  (await fetch(`http://127.0.0.1:${service.port}/mentions/upload?${new URLSearchParams({ name, chat, root: folder })}`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body })).json()
const tool = (chat: string, name: string, input: unknown, more = {}) => ask('/tool', { name, input, chat, ...more })
const make = (chat: string, at: string, more = {}) => ask('/binary', { action: 'write', path: at, dataUrl: PNG, chat, ...more })

test('files with one name stay apart, in a project too', async () => {
  const hat = await upload(HAT, 'image.png', 'hat')
  const game = await upload(GAME, 'image.png', 'game', project)
  expect(hat.path).toBe(path.join(root, 'chats', HAT, 'attachments/image.png'))
  expect(game.path).toBe(path.join(root, 'chats', GAME, 'attachments/image.png'))
  expect([readFileSync(hat.path, 'utf8'), readFileSync(game.path, 'utf8')]).toEqual(['hat', 'game'])
  // Nothing appears in the project.
  expect(existsSync(path.join(project, '.sircode/attachments'))).toBe(false)
})

test('a search finds what belongs to its own chat only', async () => {
  await upload(HAT, 'only-hat.txt', 'needle of the hat')
  await upload(GAME, 'only-game.txt', 'needle of the game')
  mkdirSync(path.join(root, '.sircode/images'), { recursive: true })
  writeFileSync(path.join(root, '.sircode/images/old.txt'), 'needle of nobody')
  for (const [name, input] of [['find_files', { pattern: '**/*' }], ['list_files', { depth: 5 }], ['grep', { query: 'needle' }]] as const) {
    const { output, error } = await tool(GAME, name, input)
    expect([name, error]).toEqual([name, undefined])
    expect(output).toContain('only-game.txt')
    expect(output).not.toContain('only-hat.txt')
    expect(output).not.toContain('old.txt')
  }
  // What the person points to is read.
  expect((await tool(GAME, 'read_file', { path: `chats/${HAT}/attachments/only-hat.txt` })).output).toContain('needle of the hat')
})

test('a chat in a project reaches its own folder without a question, and no other', async () => {
  const at = `chats/${GAME}/images/fox.png`
  const made = await make(GAME, at, { root: project })
  expect(made.error).toBeUndefined()
  expect(made.path).toBe(path.join(root, at))
  expect(existsSync(path.join(root, at))).toBe(true)
  expect((await tool(GAME, 'image_info', { path: at }, { root: project })).error).toBeUndefined()
  expect((await tool(GAME, 'read_file', { path: `chats/${HAT}/attachments/only-hat.txt` }, { root: project })).outside).toBeString()
  expect((await tool(GAME, 'read_file', { path: `chats/${GAME}/../../secret.txt` }, { root: project })).outside).toBeString()
  // A link in it does not open the rest of the computer.
  writeFileSync(path.join(dir, 'private.txt'), 'private')
  symlinkSync(path.join(dir, 'private.txt'), path.join(root, 'chats', GAME, 'link.txt'))
  expect((await tool(GAME, 'read_file', { path: `chats/${GAME}/link.txt` }, { root: project })).output).toBeUndefined()
})

test('two crops made at once do not share a name', async () => {
  const results = await Promise.all([1, 2, 3].map(() => tool(GAME, 'image_crop', { path: `chats/${GAME}/images/fox.png`, x: 0, y: 0, width: 1, height: 1 })))
  const names = results.map(({ output }) => new RegExp(`chats/${GAME}/analysis/[\\w.-]+`).exec(output)?.[0])
  expect(names).not.toContain(undefined)
  expect(new Set(names).size).toBe(3)
})

test('@ offers and opens files of the other open folders', async () => {
  const { files } = await ask('/mentions', { action: 'search', root: '', q: 'game.lua', limit: 8 })
  expect(files).toEqual([{ path: `${project}/src/game.lua`, dir: false }])
  const typed = await ask('/mentions', { action: 'search', root: '', q: `${project}/src/ga`, limit: 8 })
  expect(typed.files).toContainEqual({ path: `${project}/src/game.lua`, dir: false })
  const read = (more = {}) => ask('/mentions', { action: 'read', kind: 'file', path: `${project}/src/game.lua`, content: true, ...more })
  expect((await read({ everywhere: true })).content).toBe('print("hat")')
  expect((await read()).error).toBeString()
  expect((await ask('/mentions', { action: 'read', kind: 'file', path: path.join(dir, 'private.txt'), content: true, everywhere: true })).error).toBeString()
  // Attachments are offered by the chat they are from, not as files.
  expect((await ask('/mentions', { action: 'search', root: '', q: 'only-hat', limit: 8 })).files).toEqual([])
  expect((await ask('/mentions', { action: 'read', kind: 'attachment', path: path.join(root, 'chats', HAT, 'attachments/only-hat.txt'), content: true })).content).toBe('needle of the hat')
})

test('a bare name in a chat is its own file', async () => {
  const { resolve } = createPathFinder({ root, home: dir })
  const of = async (chat: string) => (await resolve('image.png', project, chat)).matches.map((match: { path: string }) => match.path)
  expect(await of(HAT)).toEqual([path.join(root, 'chats', HAT, 'attachments/image.png')])
  expect(await of(GAME)).toEqual([path.join(root, 'chats', GAME, 'attachments/image.png')])
})

test('picked files are copied into the chat', async () => {
  const picked = path.join(dir, 'model.rbxm')
  writeFileSync(picked, Buffer.from([0, 1, 2, 0]))
  expect(await attachPaths({ root, paths: [picked], chat: HAT })).toMatchObject([{ path: `chats/${HAT}/attachments/model.rbxm` }])
})

test('a copied chat has its own files, and a deleted one leaves nothing', async () => {
  expect(await ask('/chats/copy', { from: HAT, to: COPY })).toEqual({ copied: true })
  const outside = path.join(dir, 'outside')
  mkdirSync(outside)
  writeFileSync(path.join(outside, 'keep.txt'), 'keep')
  const linked = '44444444-4444-4444-8444-444444444444'
  symlinkSync(outside, path.join(root, 'chats', linked))
  await ask('/chats/forget', { chats: [HAT, linked, '..', `../${GAME}`, '', null] })
  expect(existsSync(path.join(root, 'chats', HAT))).toBe(false)
  expect(readFileSync(path.join(root, 'chats', COPY, 'attachments/only-hat.txt'), 'utf8')).toBe('needle of the hat')
  expect(existsSync(path.join(outside, 'keep.txt'))).toBe(true)
  expect(existsSync(path.join(root, 'chats', GAME, 'attachments/image.png'))).toBe(true)
  expect(existsSync(path.join(project, 'src/game.lua'))).toBe(true)
})

test('whose a file is', () => {
  expect(chatPlace('../x')).toBeNull()
  expect(chatOfFile(`C:\\work\\chats\\${HAT}\\images\\a.png`)).toBe(HAT)
  expect(chatOfFile('/p/.sircode/images/a.png')).toBe('')
  expect(chatOfFile('/p/chats/readme.md')).toBeNull()
  expect([isOthers(`chats/${HAT}/a`, HAT), isOthers(`chats/${HAT}/a`, GAME), isOthers('src/a.ts', GAME)]).toEqual([false, true, false])
  expect(SCRATCH.test(`/w/chats/${HAT}/analysis/crop.png`)).toBe(true)
  expect(SCRATCH.test(`/w/chats/${HAT}/images/fox.png`)).toBe(false)
})

test('the model is told whose pictures are whose', () => {
  const parts = toolImageParts([{ name: 'a.png', dataUrl: 'data:a', from: 'generate_image' }, { name: 'b.png', dataUrl: 'data:b', from: 'image_crop' }])
  expect(parts.map((part) => (part.type === 'text' ? part.text : part.image_url.url)).slice(1)).toEqual([
    '[Picture 1 of 2: a.png, from your generate_image call]', 'data:a', '[Picture 2 of 2: b.png, from your image_crop call]', 'data:b',
  ])
  for (const folder of [null, { path: '/p', source: 'project' as const }]) expect(workdirLayer(folder, HAT).content).toContain(`chats/${HAT}/`)
  expect(workdirLayer(null).content).not.toContain('chats/')
})
