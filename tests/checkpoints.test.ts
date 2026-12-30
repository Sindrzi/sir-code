// Undoing what the agent did to files. The person's own work must survive
// every case here.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash, createHmac } from 'node:crypto'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { cp, createCheckpoints, mkdir, recording, rename, rm, rmdir, writeFile } from '../electron/checkpoints.mjs'
import type { CheckpointFile, CheckpointList, CheckpointPlan, CheckpointResult } from '../src/shared/checkpoints'

type Limits = { file?: number; total?: number; age?: number; entries?: number; tree?: number }
type Checkpoints = {
  recorder(ids: { chat: string; message: string }, root: string): unknown
  list(chat: string): Promise<CheckpointList>
  restore(chat: string, message: string, options?: { files?: unknown[]; dryRun?: boolean }): Promise<CheckpointPlan & CheckpointResult & { error?: string }>
  forget(chat: string): Promise<void>
  tidy(): Promise<void>
}

let dir: string
let root: string
let store: string
let kept: Checkpoints
const logs: string[] = []

const at = (name: string) => path.join(root, name)
const put = (name: string, content: string | Buffer) => {
  mkdirSync(path.dirname(at(name)), { recursive: true })
  writeFileSync(at(name), content)
}
const read = (name: string) => readFileSync(at(name), 'utf8')
const here = (name: string) => existsSync(at(name))
const open = (limits: Limits = {}, now?: () => number, holdsSecret = (_: Buffer) => false) => {
  kept = createCheckpoints({ dir: store, log: (line: string) => logs.push(line), limits, holdsSecret, ...(now ? { now } : {}) })
}
/** What one reply does with its tools. */
const reply = (message: string, work: () => Promise<unknown>, chat = 'chat') => recording(kept.recorder({ chat, message }, root), work) as Promise<unknown>
const undo = (message: string, files?: unknown[], chat = 'chat') => kept.restore(chat, message, files ? { files } : {})
const plan = async (message: string, chat = 'chat') => {
  const { items } = await kept.restore(chat, message, { dryRun: true })
  return Object.fromEntries(items.map((item) => [item.name, item]))
}
const short = (item: CheckpointFile | undefined) => item && [item.action, item.status, item.reason].filter(Boolean).join(' ')
/** Every file under the folder with its content, to compare whole trees. */
const tree = (folder = root, found: Record<string, string> = {}): Record<string, string> => {
  for (const name of readdirSync(folder).sort()) {
    const file = path.join(folder, name)
    const key = path.relative(root, file).split(path.sep).join('/')
    if (lstatSync(file).isSymbolicLink()) found[key] = `-> ${readlinkSync(file)}`
    else if (statSync(file).isDirectory()) (found[`${key}/`] = ''), tree(file, found)
    else found[key] = readFileSync(file, 'latin1')
  }
  return found
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-undo-')))
  root = path.join(dir, 'repo')
  store = path.join(dir, 'home', '.sircode', 'checkpoints')
  mkdirSync(root)
  logs.length = 0
  open()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('undo and put back', () => {
  test('creates, edits, deletes and moves go back, and forward again', async () => {
    put('edit.txt', 'one\n')
    put('gone.txt', 'keep me\n')
    put('old/name.txt', 'moved\n')
    put('tree/a/b.txt', 'b')
    mkdirSync(at('tree/empty'))
    const before = tree()
    await reply('m1', async () => {
      await writeFile(at('edit.txt'), 'two\n')
      await writeFile(at('edit.txt'), 'three\n', 'utf8')
      await rm(at('gone.txt'), { force: true })
      await mkdir(at('new/deep'), { recursive: true })
      await writeFile(at('new/deep/file.txt'), 'new')
      await rename(at('old/name.txt'), at('new/name.txt'))
      await rm(at('tree'), { recursive: true, force: true })
    })
    const after = tree()
    expect((await kept.list('chat')).messages).toMatchObject([{ messageId: 'm1', kind: 'reply', files: 6, undone: false }])
    const shown = await plan('m1')
    expect(Object.fromEntries(Object.entries(shown).map(([name, item]) => [name, short(item)]))).toEqual({
      'edit.txt': 'write ok',
      'gone.txt': 'create ok',
      'new/deep/file.txt': 'delete ok',
      'new/name.txt': 'delete ok',
      'old/name.txt': 'create ok',
      'tree/a/b.txt': 'create ok',
      'tree/empty': 'create ok',
    })
    expect(tree()).toEqual(after)

    const undone = await undo('m1')
    expect(undone.left).toEqual([])
    expect(tree()).toEqual(before)
    expect((await kept.list('chat')).messages).toMatchObject([
      { messageId: 'm1', undone: true, undoId: undone.undoId },
      { messageId: undone.undoId, kind: 'undo', undone: false },
    ])
    expect((await undo('m1')).undoId).toBeNull()

    const back = await undo(undone.undoId!)
    expect(tree()).toEqual(after)
    expect((await kept.list('chat')).messages[0]).toMatchObject({ messageId: 'm1', undone: false })
    // The restore of a restore can be undone as well.
    await undo(back.undoId!)
    expect(tree()).toEqual(before)
    await undo((await kept.list('chat')).messages.at(-1)!.messageId)
    expect(tree()).toEqual(after)
  })

  test('undoing a reply also undoes the replies after it, and says which files are theirs', async () => {
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    await reply('m1', () => writeFile(at('a.txt'), 'a1'))
    await reply('m2', async () => {
      await writeFile(at('a.txt'), 'a2')
      await writeFile(at('b.txt'), 'b2')
    })
    expect((await plan('m1'))['a.txt'].later).toBeUndefined()
    expect((await plan('m1'))['b.txt'].later).toBe(true)
    await undo('m2')
    expect([read('a.txt'), read('b.txt')]).toEqual(['a1', 'b0'])
    await undo('m1')
    expect([read('a.txt'), read('b.txt')]).toEqual(['a0', 'b0'])
  })

  test('only the chosen files go back', async () => {
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    await reply('m1', async () => {
      await writeFile(at('a.txt'), 'a1')
      await writeFile(at('b.txt'), 'b1')
      await mkdir(at('c'), { recursive: true })
      await writeFile(at('c/c.txt'), 'c1')
    })
    await undo('m1', [at('a.txt')])
    expect([read('a.txt'), read('b.txt'), read('c/c.txt')]).toEqual(['a0', 'b1', 'c1'])
    await undo('m1', [at('c/c.txt')])
    expect(here('c')).toBe(false)
    expect(read('b.txt')).toBe('b1')
    // A path that is not part of the reply is never touched.
    put('mine.txt', 'mine')
    expect(await undo('m1', [at('mine.txt'), path.join(dir, 'x')])).toMatchObject({ undoId: null, done: [] })
    expect(read('mine.txt')).toBe('mine')
  })

  test('binary files and their permissions come back byte for byte', async () => {
    const bytes = Buffer.from([0, 255, 1, 254, 13, 10, 0])
    put('pic.bin', bytes)
    put('run.sh', '#!/bin/sh\n')
    chmodSync(at('run.sh'), 0o755)
    await reply('m1', async () => {
      await writeFile(at('pic.bin'), new Uint8Array([9, 0, 9]))
      await rm(at('run.sh'))
    })
    const { items } = await kept.restore('chat', 'm1', { dryRun: true, files: [at('pic.bin')] })
    expect(items[0].diff).toEqual({ hidden: 'binary' })
    await undo('m1')
    expect(readFileSync(at('pic.bin')).equals(bytes)).toBe(true)
    if (process.platform !== 'win32') expect(statSync(at('run.sh')).mode & 0o777).toBe(0o755)
  })

  test('a file replaced by a folder, and a folder by a file', async () => {
    put('x', 'file')
    put('y/in.txt', 'in')
    const before = tree()
    await reply('m1', async () => {
      await rm(at('x'))
      await mkdir(at('x'), { recursive: true })
      await writeFile(at('x/new.txt'), 'n')
      await rm(at('y'), { recursive: true })
      await writeFile(at('y'), 'now a file')
    })
    const after = tree()
    const { undoId, left } = await undo('m1')
    expect(left).toEqual([])
    expect(tree()).toEqual(before)
    await undo(undoId!)
    expect(tree()).toEqual(after)
  })

  test('a file moved over another one: both come back', async () => {
    put('a.txt', 'a')
    put('b.txt', 'b')
    await reply('m1', async () => {
      await rm(at('b.txt'), { recursive: true, force: true })
      await rename(at('a.txt'), at('b.txt'))
    })
    await undo('m1')
    expect([read('a.txt'), read('b.txt')]).toEqual(['a', 'b'])
  })

  test('a tool that fails halfway leaves a record of what it did', async () => {
    put('a.txt', 'a')
    await reply('m1', async () => {
      await writeFile(at('a.txt'), 'b')
      await expect(writeFile(at('no/such/folder.txt'), 'x')).rejects.toThrow()
      await expect(rename(at('missing'), at('z'))).rejects.toThrow()
    })
    expect(Object.keys(await plan('m1'))).toEqual(['a.txt'])
    await undo('m1')
    expect(read('a.txt')).toBe('a')
  })

  test('copies and empty folders', async () => {
    put('from/a.txt', 'a')
    mkdirSync(at('hollow'))
    const before = tree()
    await reply('m1', async () => {
      await cp(at('from'), at('to'), { recursive: true })
      await rmdir(at('hollow'))
      await mkdir(at('made'), { recursive: true })
    })
    expect(short((await plan('m1')).made)).toBe('delete ok')
    await undo('m1')
    expect(tree()).toEqual(before)
  })
})

test('a file in a folder ~ is listed as ./~', async () => {
  await reply('m1', async () => (await mkdir(at('~')), await writeFile(at('~/a.txt'), 'x')))
  const { items } = await kept.restore('chat', 'm1', { dryRun: true })
  expect(items.map((item) => item.name).filter((name) => name.includes('~'))).toContain('./~/a.txt')
  expect(items.filter((item) => item.name.startsWith('~'))).toEqual([])
})

describe("the person's own work", () => {
  test('a file changed after the agent is a conflict, left alone unless chosen', async () => {
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    await reply('m1', async () => {
      await writeFile(at('a.txt'), 'a1')
      await writeFile(at('b.txt'), 'b1')
      await writeFile(at('new.txt'), 'n1')
    })
    put('a.txt', 'mine')
    put('new.txt', 'mine too')
    const shown = await plan('m1')
    expect(short(shown['a.txt'])).toBe('write conflict changed')
    expect(short(shown['new.txt'])).toBe('delete conflict changed')
    const result = await undo('m1')
    expect(result.done.map((file) => file.name)).toEqual(['b.txt'])
    expect(result.left.map((file) => file.name).sort()).toEqual(['a.txt', 'new.txt'])
    expect([read('a.txt'), read('b.txt'), read('new.txt')]).toEqual(['mine', 'b0', 'mine too'])

    // Chosen, it goes back, and what the person had is a click away.
    const forced = await undo('m1', [at('a.txt'), at('new.txt')])
    expect(read('a.txt')).toBe('a0')
    expect(here('new.txt')).toBe(false)
    await undo(forced.undoId!)
    expect([read('a.txt'), read('new.txt')]).toEqual(['mine', 'mine too'])
  })

  test('work the person did between two changes of the agent is a conflict too', async () => {
    put('a.txt', 'a0')
    await reply('m1', async () => {
      await writeFile(at('a.txt'), 'a1')
      put('a.txt', 'a1 and mine')
      await writeFile(at('a.txt'), 'a2 and mine')
    })
    expect(short((await plan('m1'))['a.txt'])).toBe('write conflict mixed')
    await reply('m2', () => writeFile(at('a.txt'), 'a3 and mine'))
    // The last reply alone changed nothing of theirs.
    expect(short((await plan('m2'))['a.txt'])).toBe('write ok')
    await undo('m2')
    expect(read('a.txt')).toBe('a2 and mine')
  })

  test('a file changed after the list was shown is left alone', async () => {
    put('a.txt', 'a0')
    await reply('m1', () => writeFile(at('a.txt'), 'a1'))
    const seen = (await plan('m1'))['a.txt']
    put('a.txt', 'just now')
    const result = await undo('m1', [{ path: seen.path, now: seen.now }])
    expect(result).toMatchObject({ undoId: null, done: [], left: [{ name: 'a.txt' }] })
    expect(result.left[0].error).toContain('changed again')
    expect(read('a.txt')).toBe('just now')
  })

  test('a deleted file the person wrote anew is not overwritten', async () => {
    put('a.txt', 'a0')
    await reply('m1', () => rm(at('a.txt')))
    put('a.txt', 'written again')
    expect(short((await plan('m1'))['a.txt'])).toBe('write conflict changed')
    await undo('m1')
    expect(read('a.txt')).toBe('written again')
  })

  test('a folder the agent made keeps what the person put in it', async () => {
    await reply('m1', async () => {
      await mkdir(at('made/in'), { recursive: true })
      await writeFile(at('made/in/a.txt'), 'a')
      await mkdir(at('bare'), { recursive: true })
    })
    put('made/mine.txt', 'mine')
    put('bare/mine.txt', 'mine')
    expect(short((await plan('m1')).bare)).toBe('delete unavailable not_empty')
    expect((await undo('m1')).done.map((file) => file.name)).toEqual(['made/in/a.txt'])
    expect(tree()).toEqual({ 'bare/': '', 'bare/mine.txt': 'mine', 'made/': '', 'made/mine.txt': 'mine' })
  })

  test('putting back does not take the work of a later reply with it', async () => {
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    await reply('m1', async () => {
      await writeFile(at('a.txt'), 'a1')
      await writeFile(at('b.txt'), 'b1')
    })
    const { undoId } = await undo('m1')
    await reply('m2', async () => {
      await writeFile(at('b.txt'), 'b2')
      await writeFile(at('c.txt'), 'c2')
    })
    const shown = await plan(undoId!)
    expect(Object.keys(shown).sort()).toEqual(['a.txt', 'b.txt'])
    expect(short(shown['b.txt'])).toBe('write conflict mixed')
    await undo(undoId!)
    expect([read('a.txt'), read('b.txt'), read('c.txt')]).toEqual(['a1', 'b2', 'c2'])
  })

  test('two chats on one file: neither undo takes the other one away', async () => {
    put('a.txt', 'a0')
    await reply('m1', () => writeFile(at('a.txt'), 'by one'), 'one')
    await reply('m2', () => writeFile(at('a.txt'), 'by two'), 'two')
    expect(short((await plan('m1', 'one'))['a.txt'])).toBe('write conflict changed')
    await undo('m1', undefined, 'one')
    expect(read('a.txt')).toBe('by two')
    await undo('m2', undefined, 'two')
    expect(read('a.txt')).toBe('by one')
    await undo('m1', undefined, 'one')
    expect(read('a.txt')).toBe('a0')
    expect(await undo('m1', undefined, 'two')).toMatchObject({ error: expect.stringContaining('no longer kept') })
  })

  test('changes at the same time, by the reply and its helpers, are kept in order', async () => {
    put('a.txt', 'start')
    await Promise.all(
      Array.from({ length: 20 }, (_, n) => reply('m1', async () => {
        await writeFile(at('a.txt'), `turn ${n}`)
        await writeFile(at(`f${n}.txt`), String(n))
      })),
    )
    expect((await plan('m1'))['a.txt'].status).toBe('ok')
    await undo('m1')
    expect(tree()).toEqual({ 'a.txt': 'start' })
  })

  test('a crash in the middle of a write asks instead of guessing', async () => {
    put('a.txt', 'a0')
    await reply('m1', () => writeFile(at('a.txt'), 'a1'))
    const journal = path.join(store, 'chat', 'm1', 'changes.jsonl')
    const lines = readFileSync(journal, 'utf8').trimEnd().split('\n')
    writeFileSync(journal, `${lines.slice(0, -1).join('\n')}\n${lines.at(-1)!.slice(0, 20)}`)
    expect(short((await plan('m1'))['a.txt'])).toBe('write conflict interrupted')
    await undo('m1')
    expect(read('a.txt')).toBe('a1')
    await undo('m1', [at('a.txt')])
    expect(read('a.txt')).toBe('a0')
  })

  test('damaged kept content is not written', async () => {
    put('a.txt', 'a0')
    await reply('m1', () => writeFile(at('a.txt'), 'a1'))
    for (const part of readdirSync(path.join(store, 'content'))) {
      for (const name of readdirSync(path.join(store, 'content', part))) writeFileSync(path.join(store, 'content', part, name), 'xx')
    }
    expect((await undo('m1')).left[0].error).toContain('no longer kept')
    expect(read('a.txt')).toBe('a1')
    expect(readdirSync(root)).toEqual(['a.txt'])
  })

  test('without room for a checkpoint of now nothing is undone', async () => {
    put('a.txt', 'a0')
    await reply('m1', () => writeFile(at('a.txt'), 'a1'))
    renameSync(path.join(store, 'chat'), path.join(store, 'chat-kept'))
    writeFileSync(path.join(store, 'chat'), 'in the way')
    expect((await undo('m1')).error).toBeDefined()
    expect(read('a.txt')).toBe('a1')
  })
})

describe('links, places and secrets', () => {
  test('a link is put back as a link, and writing through one restores the real file', async () => {
    put('real.txt', 'r0')
    symlinkSync('real.txt', at('link.txt'))
    symlinkSync('real.txt', at('other.txt'))
    const before = tree()
    await reply('m1', async () => {
      await writeFile(at('link.txt'), 'r1')
      await rm(at('other.txt'))
    })
    expect(Object.keys(await plan('m1')).sort()).toEqual(['other.txt', 'real.txt'])
    await undo('m1')
    expect(tree()).toEqual(before)
  })

  test('a folder that became a link to elsewhere is not written through', async () => {
    put('sub/a.txt', 'a0')
    put('sub/deep/b.txt', 'b0')
    await reply('m1', () => rm(at('sub'), { recursive: true }))
    const elsewhere = path.join(dir, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, at('sub'))
    const result = await undo('m1', [at('sub/a.txt'), at('sub/deep/b.txt')])
    expect(result.done).toEqual([])
    expect(readdirSync(elsewhere)).toEqual([])
  })

  test('a file outside the folder is shown by its whole path, and undone when chosen', async () => {
    const file = path.join(dir, 'outside.txt')
    writeFileSync(file, 'o0')
    await reply('m1', () => writeFile(path.join(root, '..', 'outside.txt'), 'o1'))
    const [item] = Object.values(await plan('m1'))
    expect(item).toMatchObject({ name: file.split(path.sep).join('/'), outside: true, status: 'conflict', reason: 'outside' })
    // The person says so first: the chat has no say over files elsewhere.
    await undo('m1')
    expect(readFileSync(file, 'utf8')).toBe('o1')
    await undo('m1', [file])
    expect(readFileSync(file, 'utf8')).toBe('o0')
  })

  test('the change is shown line by line, but not for files with keys', async () => {
    put('a.txt', 'one\ntwo\nthree\n')
    put('.env', 'KEY=first')
    await reply('m1', async () => {
      await writeFile(at('a.txt'), 'one\n2\nthree\n')
      await writeFile(at('.env'), 'KEY=second')
    })
    const { items } = await kept.restore('chat', 'm1', { dryRun: true, files: [at('a.txt'), at('.env')] })
    expect(items.map((item) => item.diff)).toEqual([
      { hidden: 'secret' },
      { added: 1, removed: 1, rows: [{ type: 'eq', line: 'one' }, { type: 'del', line: '2' }, { type: 'add', line: 'two' }, { type: 'eq', line: 'three' }, { type: 'eq', line: '' }] },
    ])
    if (process.platform !== 'win32') expect(statSync(path.join(store, 'chat', 'm1', 'changes.jsonl')).mode & 0o077).toBe(0)
  })

  test("the app's own working files and the store itself are not listed", async () => {
    await reply('m1', async () => {
      await mkdir(at('.sircode/outputs'), { recursive: true })
      await writeFile(at('.sircode/outputs/x.txt'), 'x')
    })
    expect((await kept.list('chat')).messages).toEqual([])
    put('.sircode/local-key', 'k'.repeat(64))
    put('.sircode/SIR.md', 'rules')
    await reply('m1', () => rm(at('.sircode'), { recursive: true }))
    expect(Object.keys(await plan('m1'))).not.toContain('.sircode/local-key')
    await undo('m1')
    expect(read('.sircode/SIR.md')).toBe('rules')
  })

  test('names that are not ids reach nothing', async () => {
    expect(kept.recorder({ chat: '../x', message: 'm' }, root)).toBeNull()
    expect(kept.recorder({ chat: 'content', message: 'm' }, root)).toBeNull()
    expect((await undo('../m1')).error).toBeDefined()
    expect((await kept.list('../..')).messages).toEqual([])
  })
})

describe('limits', () => {
  test('a file over the limit is not kept, and that is said', async () => {
    open({ file: 10 })
    put('big.txt', 'x'.repeat(20))
    put('grown.txt', 'small')
    await reply('m1', async () => {
      await writeFile(at('big.txt'), 'cut')
      await writeFile(at('grown.txt'), 'y'.repeat(20))
      await writeFile(at('made.txt'), 'z'.repeat(20))
    })
    const shown = await plan('m1')
    expect(short(shown['big.txt'])).toBe('write unavailable too_big')
    // Going back would lose content that cannot be kept, so it is left alone.
    expect(short(shown['grown.txt'])).toBe('write unavailable cannot_keep')
    expect(short(shown['made.txt'])).toBe('delete unavailable cannot_keep')
    const after = tree()
    expect((await undo('m1', Object.values(shown).map((item) => item.path))).undoId).toBeNull()
    expect(tree()).toEqual(after)
  })

  test('a large file or folder that was only moved goes back', async () => {
    open({ file: 10, entries: 3 })
    put('big.txt', 'x'.repeat(20))
    for (let n = 0; n < 6; n++) put(`many/${n}.txt`, String(n))
    put('app/node_modules/p/index.js', 'p')
    put('app/a.js', 'a')
    const before = tree()
    await reply('m1', async () => {
      await mkdir(at('to'), { recursive: true })
      for (const name of ['big.txt', 'many', 'app']) await rename(at(name), at(`to/${name}`))
    })
    const after = tree()
    const { undoId, left } = await undo('m1')
    expect(left).toEqual([])
    expect(tree()).toEqual(before)
    await undo(undoId!)
    expect(tree()).toEqual(after)
    // Half of a move would destroy the only copy.
    await undo('m1', [at('to/big.txt')])
    expect(read('to/big.txt')).toBe('x'.repeat(20))
  })

  test('a deleted folder comes back without what can be installed again', async () => {
    put('app/a.js', 'a')
    put('app/node_modules/p/index.js', 'p')
    await reply('m1', () => rm(at('app'), { recursive: true }))
    expect(short((await plan('m1'))['app/node_modules'])).toBe('create unavailable folder_not_kept')
    await undo('m1')
    expect(tree()).toEqual({ 'app/': '', 'app/a.js': 'a' })
  })

  test('content is stored once, and the oldest goes first', async () => {
    let clock = 1_000
    open({ total: 250 }, () => (clock += 10))
    const files = () => readdirSync(path.join(store, 'content')).flatMap((part) => readdirSync(path.join(store, 'content', part))).filter((name) => !name.endsWith('.digests'))
    put('a.txt', 'a'.repeat(100))
    put('copy.txt', 'a'.repeat(100))
    await reply('m1', async () => {
      await writeFile(at('a.txt'), 'b'.repeat(100))
      await writeFile(at('copy.txt'), '1')
    })
    // The one that both had, and what was written; that goes with the next clean-up.
    expect(files()).toHaveLength(3)
    await reply('m2', () => writeFile(at('a.txt'), 'c'.repeat(100)))
    await reply('m3', () => writeFile(at('a.txt'), 'd'.repeat(100)))
    await kept.tidy()
    expect((await kept.list('chat')).messages.map((entry) => entry.messageId)).toEqual(['m2', 'm3'])
    expect(files()).toHaveLength(2)
    expect((await undo('m1')).error).toContain('no longer kept')
    await undo('m2')
    expect(read('a.txt')).toBe('b'.repeat(100))
  })

  test('of what a tool left, a clean-up keeps which lines it had, not the lines', async () => {
    put('a.txt', 'before')
    await reply('m1', () => writeFile(at('a.txt'), 'first line\n  second line\n'))
    const kinds = () => readdirSync(store, { recursive: true }).map(String).filter((name) => /[0-9a-f]{64}/.test(name))
    await kept.tidy()
    await kept.tidy()
    const names = kinds()
    expect(names.map((name) => name.endsWith('.digests')).sort()).toEqual([false, true])
    const texts = names.map((name) => readFileSync(path.join(store, name), 'utf8')).join()
    expect(texts).toContain('before')
    expect(texts).not.toContain('line')
    await kept.forget('chat')
    expect(kinds()).toEqual([])
  })

  /** The notes of the store, by the name of their file. */
  const notes = () => readdirSync(path.join(store, 'content'), { recursive: true }).map(String).filter((name) => name.includes('.')).map((name) => readFileSync(path.join(store, 'content', name), 'utf8'))

  test('what is a secret by the time of the clean-up leaves no note', async () => {
    put('.env', 'KEY=the-value-of-the-key-file\n')
    const isKnown = { value: false }
    open({}, undefined, (bytes) => isKnown.value && bytes.includes('PIN=123456'))
    await reply('m1', async () => {
      await writeFile(at('later.txt'), 'PIN=123456\n')
      await writeFile(at('plain.txt'), 'plain\n')
      await writeFile(at('copied.txt'), 'x\nKEY=the-value-of-the-key-file\n')
      // The same content under the name of a key file.
      await writeFile(at('a.txt'), 'told=1\n')
      await rename(at('a.txt'), at('.env.local'))
    })
    // Saved under Secrets after the write.
    isKnown.value = true
    await kept.tidy()
    expect(notes()).toHaveLength(1)
  })

  test('a guess at a line cannot be tried on the notes alone', async () => {
    await reply('m1', () => writeFile(at('a.txt'), 'PIN=123456\n'))
    await kept.tidy()
    const [note] = notes()
    for (const kind of ['hex', 'base64url'] as const) expect(note).not.toContain(createHash('sha256').update('PIN=123456').digest(kind).slice(0, 12))
    const key = path.join(store, 'lines.key')
    expect(statSync(key).mode & 0o777).toBe(0o600)
    expect(note).toBe(createHmac('sha256', readFileSync(key)).update('PIN=123456').digest('base64url').slice(0, 12))
    // Made once for this store, and no other has it.
    const first = readFileSync(key)
    open()
    await reply('m2', () => writeFile(at('b.txt'), 'b\n'))
    await kept.tidy()
    expect(readFileSync(key)).toEqual(first)
    store = path.join(dir, 'other')
    open()
    await reply('m1', () => writeFile(at('a.txt'), 'c\n'))
    await kept.tidy()
    expect(readFileSync(path.join(store, 'lines.key'))).not.toEqual(first)
  })

  for (const what of ['the notes', 'their key']) {
    test(`a clean-up that cannot write ${what} still frees what it can`, async () => {
      for (const name of ['a', 'b']) await reply(name, () => writeFile(at(`${name}.txt`), `${name} left\n`))
      const files = () => readdirSync(path.join(store, 'content'), { recursive: true }).map(String).filter((name) => /[0-9a-f]{64}/.test(name))
      const before = files()
      expect(before).toHaveLength(2)
      // Asked just before a note is written: a folder now stands in the way.
      open({}, undefined, (bytes) => {
        const hash = createHash('sha256').update(bytes).digest('hex')
        mkdirSync(what === 'their key' ? path.join(store, 'lines.key/x') : path.join(store, 'content', hash.slice(0, 2), `${hash}.digests/x`), { recursive: true })
        return false
      })
      await kept.tidy()
      if (what === 'the notes') expect(logs.join()).toContain('lines were not noted')
      expect(before.filter((name) => existsSync(path.join(store, 'content', name)))).toEqual([])
    })
  }

  test('after 30 days a checkpoint goes', async () => {
    let clock = 1_000
    open({}, () => clock)
    put('a.txt', 'a')
    await reply('old', () => writeFile(at('a.txt'), 'b'))
    clock += 31 * 24 * 3600_000
    await reply('new', () => writeFile(at('a.txt'), 'c'))
    await kept.tidy()
    expect((await kept.list('chat')).messages.map((entry) => entry.messageId)).toEqual(['new'])
  })

  test('a deleted chat takes its earlier files with it', async () => {
    put('a.txt', 'secret of one')
    put('b.txt', 'b')
    await reply('m1', () => writeFile(at('a.txt'), 'x'), 'one')
    await reply('m2', () => writeFile(at('b.txt'), 'x'), 'two')
    await kept.forget('one')
    expect(Object.keys(await plan('m2', 'two'))).toEqual(['b.txt'])
    expect((await kept.list('one')).messages).toEqual([])
    expect(readdirSync(store, { recursive: true }).filter((name) => /[0-9a-f]{64}$/.test(String(name)))).toHaveLength(1)
  })

  test('a store that cannot be written does not stop the tool', async () => {
    mkdirSync(path.dirname(store), { recursive: true })
    writeFileSync(store, 'not a folder')
    await reply('m1', () => writeFile(at('a.txt'), 'a'))
    expect(read('a.txt')).toBe('a')
    expect(logs.join()).toContain('checkpoint not kept')
  })
})
