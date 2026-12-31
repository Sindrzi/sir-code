// What commands do to the files of a chat's folder can be undone like the work
// of the file tools, and nobody else's work goes with it.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  appendFileSync, chmodSync, chownSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { createCheckpoints, recording, rename, rm, writeFile } from '../electron/checkpoints.mjs'
import { lastUndoable, UNKEPT } from '../src/app/lib/checkpoints'
import type { CheckpointList, CheckpointPlan, CheckpointResult } from '../src/shared/checkpoints'
import { extendCommand, startCommand, stopCommand } from '../src/worker/backgroundTasks'
import { runCall, type CallHost } from '../src/worker/callRunner'
import type { Env } from '../src/worker/env'
import { runTool } from '../src/worker/tools'
import { TEST_KEY } from './localKeyFixture'

type Watch = { end(): Promise<void> }
type Recorder = { command(how?: { cwd?: string }): Promise<Watch | null> }
type Checkpoints = {
  recorder(ids: { chat: string; message: string }, root: string): Recorder
  list(chat: string): Promise<CheckpointList>
  restore(chat: string, message: string, options?: { files?: unknown[]; dryRun?: boolean }): Promise<CheckpointPlan & CheckpointResult & { error?: string }>
  tidy(): Promise<void>
}

let dir: string
let root: string
let store: string
let kept: Checkpoints
let clock = 0
const logs: string[] = []

const at = (name: string) => path.join(root, name)
const put = (name: string, content: string | Buffer) => {
  mkdirSync(path.dirname(at(name)), { recursive: true })
  writeFileSync(at(name), content)
}
const read = (name: string) => readFileSync(at(name), 'utf8')
const here = (name: string) => existsSync(at(name))
const tree = (folder = root, found: Record<string, string> = {}): Record<string, string> => {
  for (const name of readdirSync(folder).sort()) {
    const file = path.join(folder, name)
    const key = path.relative(root, file).split(path.sep).join('/')
    if (key === '.sircode' || key === '.git') continue
    const info = lstatSync(file)
    if (info.isSymbolicLink()) found[key] = `-> ${readlinkSync(file)}`
    else if (info.isDirectory()) (found[`${key}/`] = ''), tree(file, found)
    else found[key] = `${info.mode & 0o111 ? 'x ' : ''}${readFileSync(file, 'latin1')}`
  }
  return found
}
const open = (limits: object = {}, more: object = {}) => {
  kept = createCheckpoints({ dir: store, log: (line: string) => logs.push(line), limits, now: () => Date.now() + clock, ...more })
}
const recorder = (message: string, { chat = 'chat', folder = root } = {}) => kept.recorder({ chat, message }, folder)
/** A command that runs from here until its `end`. */
const begin = async (message: string, how: { chat?: string; folder?: string; cwd?: string } = {}) => (await recorder(message, how).command(how))!
/** A whole command of a reply. */
const command = async (message: string, work: () => unknown, how = {}) => {
  const watch = await begin(message, how)
  await work()
  await watch.end()
}
const tool = (message: string, work: () => Promise<unknown>, how = {}) => recording(recorder(message, how), work) as Promise<unknown>
const undo = (message: string, chat = 'chat', files?: string[]) => kept.restore(chat, message, files ? { files } : {})
const plan = async (message: string, chat = 'chat') => Object.fromEntries((await kept.restore(chat, message, { dryRun: true })).items.map((item) => [item.name, [item.action, item.status, item.reason].filter(Boolean).join(' ')]))

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-command-undo-')))
  root = path.join(dir, 'repo')
  store = path.join(dir, 'home', '.sircode', 'checkpoints')
  mkdirSync(root)
  logs.length = 0
  clock = 0
  open()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('what a command did goes back', () => {
  test('created, changed, renamed and deleted files, and forward again', async () => {
    put('edit.txt', 'one\n')
    put('gone/deep.txt', 'keep me')
    put('empty.txt', '')
    put('run.sh', '#!/bin/sh\n')
    chmodSync(at('run.sh'), 0o755)
    put('plain.sh', 'echo\n')
    put('name.txt', 'moved')
    put('there.txt', 'x')
    symlinkSync('there.txt', at('link'))
    mkdirSync(at('hollow'))
    const before = tree()
    await command('m1', () => {
      put('edit.txt', 'two\n')
      for (const name of ['gone', 'empty.txt', 'run.sh', 'link', 'hollow']) rmSync(at(name), { recursive: true })
      chmodSync(at('plain.sh'), 0o755)
      renameSync(at('name.txt'), at('other.txt'))
      put('made/new.txt', 'new')
      symlinkSync('other.txt', at('made/link'))
    })
    const after = tree()
    expect(after).not.toEqual(before)
    const undone = await undo('m1')
    expect(undone.left).toEqual([])
    expect(tree()).toEqual(before)
    await undo(undone.undoId!)
    expect(tree()).toEqual(after)
  })

  test('a link is never followed out of the folder', async () => {
    const outside = path.join(dir, 'outside')
    mkdirSync(outside)
    writeFileSync(path.join(outside, 'a.txt'), 'theirs')
    put('src/a.txt', 'mine')
    symlinkSync(outside, at('way'))
    await command('m1', () => {
      writeFileSync(path.join(outside, 'a.txt'), 'changed')
      rmSync(at('way'))
      rmSync(at('src'), { recursive: true })
      symlinkSync(outside, at('src'))
    })
    const { left } = await undo('m1')
    expect(left).toEqual([])
    expect([lstatSync(at('src')).isDirectory(), read('src/a.txt')]).toEqual([true, 'mine'])
    expect(readlinkSync(at('way'))).toBe(outside)
    expect(readFileSync(path.join(outside, 'a.txt'), 'utf8')).toBe('changed')
  })

  test('a folder moved with what it had installed goes back whole', async () => {
    put('app/a.txt', 'a')
    put('app/node_modules/x/index.js', 'x')
    const before = tree()
    await command('m1', () => renameSync(at('app'), at('web')))
    expect((await undo('m1')).left).toEqual([])
    expect(tree()).toEqual(before)
  })

  test('a same-sized change right after the first look is seen', async () => {
    put('a.txt', 'aaaa')
    const { mtime, atime } = statSync(at('a.txt'))
    await command('m1', () => {
      put('a.txt', 'bbbb')
      utimesSync(at('a.txt'), atime, mtime)
    })
    // Its time says it is older than the command.
    expect(await plan('m1')).toEqual({ 'a.txt': 'write conflict unsure' })
    await undo('m1', 'chat', [at('a.txt')])
    expect(read('a.txt')).toBe('aaaa')
  })

  test('installed, built and git folders and the app’s own files are not part of it', async () => {
    put('.git/HEAD', 'a')
    await command('m1', () => {
      put('.git/HEAD', 'b')
      put('.git/index', 'b')
      put('node_modules/x/index.js', 'x')
      put('dist/a.js', 'x')
      put('.sircode/tasks/cmd-1.log', 'x')
      put('.sircode/outputs/x.txt', 'x')
    })
    expect((await kept.list('chat')).messages).toEqual([])
  })

  test('a command that changed nothing leaves nothing behind', async () => {
    put('a.txt', 'a')
    await command('m1', () => {})
    expect((await kept.list('chat')).messages).toEqual([])
    expect(existsSync(path.join(store, 'chat'))).toBe(false)
    await kept.tidy()
    expect(readdirSync(path.join(store, 'content')).flatMap((part) => readdirSync(path.join(store, 'content', part)))).toEqual([])
  })
})

describe('nobody else’s work goes with it', () => {
  test('a file changed after the command, by the person or another chat, is left alone', async () => {
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    put('c.txt', 'c0')
    await command('m1', () => (put('a.txt', 'a1'), put('b.txt', 'b1'), put('c.txt', 'c1')))
    put('a.txt', 'person')
    await tool('n1', () => writeFile(at('b.txt'), 'other chat'), { chat: 'other' })
    const { left } = await undo('m1')
    expect(left.map((item) => [item.name, item.reason]).sort()).toEqual([['a.txt', 'changed'], ['b.txt', 'changed']])
    expect([read('a.txt'), read('b.txt'), read('c.txt')]).toEqual(['person', 'other chat', 'c0'])
  })

  test('a tool’s change while a command runs belongs to the tool alone', async () => {
    put('tool.txt', 't0')
    put('both.txt', 'b0')
    put('old.txt', 'o0')
    put('drop/a.txt', 'd0')
    const running = await begin('m1')
    put('cmd.txt', 'command')
    put('both.txt', 'b1')
    await tool('m2', async () => {
      await writeFile(at('tool.txt'), 't1')
      await writeFile(at('both.txt'), 'b2')
      await rename(at('old.txt'), at('new.txt'))
      await rm(at('drop'), { recursive: true })
    })
    await running.end()
    expect(await plan('m2')).toEqual({ 'tool.txt': 'write ok', 'both.txt': 'write ok', 'old.txt': 'create ok', 'new.txt': 'delete ok', 'drop/a.txt': 'create ok' })
    await undo('m2')
    // What the command had left there before the tool came.
    expect([read('tool.txt'), read('both.txt'), read('old.txt'), read('drop/a.txt'), read('cmd.txt')]).toEqual(['t0', 'b1', 'o0', 'd0', 'command'])
    await undo('m1')
    expect([read('both.txt'), here('cmd.txt')]).toEqual(['b0', false])
  })

  test('a command that writes over a tool’s change: both steps are known', async () => {
    put('a.txt', 'a0')
    const running = await begin('m1')
    await tool('m1', () => writeFile(at('a.txt'), 'a1'))
    put('a.txt', 'a2')
    await running.end()
    const undone = await undo('m1')
    expect(undone.left).toEqual([])
    expect(read('a.txt')).toBe('a0')
    await undo(undone.undoId!)
    expect(read('a.txt')).toBe('a2')
  })

  test('two commands of one reply at the same time are one reply’s work', async () => {
    put('a.txt', 'a0')
    const [one, two] = await Promise.all([begin('m1'), begin('m1')])
    put('a.txt', 'a1')
    put('b.txt', 'b1')
    await Promise.all([one.end(), two.end()])
    expect(await plan('m1')).toEqual({ 'a.txt': 'write ok', 'b.txt': 'delete ok' })
    await undo('m1')
    expect(tree()).toEqual({ 'a.txt': 'a0' })
  })

  test('commands of two replies at the same time: what either may have done waits for the person', async () => {
    put('a.txt', 'a0')
    const first = await begin('m1')
    put('alone.txt', 'only the first ran')
    const second = await begin('n1', { chat: 'other' })
    put('a.txt', 'a1')
    await second.end()
    put('after.txt', 'only the first again')
    await first.end()
    expect(await plan('m1')).toEqual({ 'a.txt': 'write conflict shared', 'after.txt': 'delete ok', 'alone.txt': 'delete ok' })
    expect(await plan('n1', 'other')).toEqual({ 'a.txt': 'write conflict shared' })
    await undo('n1', 'other')
    expect(read('a.txt')).toBe('a1')
  })

  test('the same, when one chat works in a folder inside the other’s', async () => {
    put('sub/a.txt', 'a0')
    put('sub/b.txt', 'b0')
    const outer = await begin('m1')
    const inner = await begin('n1', { chat: 'other', folder: at('sub') })
    put('sub/a.txt', 'a1')
    await inner.end()
    await tool('n2', () => writeFile(at('sub/b.txt'), 'b1'), { chat: 'other', folder: at('sub') })
    await outer.end()
    expect(await plan('m1')).toEqual({ 'sub/a.txt': 'write conflict shared' })
    expect(await plan('n1', 'other')).toMatchObject({ 'a.txt': 'write conflict shared' })
  })

  test('a command beside one whose folder is not kept is in doubt too', async () => {
    open({ entries: 4 })
    for (const name of ['1', '2', '3', '4', '5']) put(`big/${name}`, name)
    put('sub/a.txt', 'a0')
    const wide = await begin('m1')
    const inner = await begin('n1', { chat: 'other', folder: at('sub') })
    put('sub/a.txt', 'a1')
    await inner.end()
    await wide.end()
    expect(await plan('n1', 'other')).toEqual({ 'a.txt': 'write conflict shared' })
  })

  test('what changes long after a command started may be the person’s', async () => {
    const server = await begin('m1')
    put('early.txt', 'x')
    expect(await plan('m1')).toEqual({ 'early.txt': 'delete ok' })
    clock = 10 * 60_000
    put('late.txt', 'written by hand')
    await server.end()
    expect(await plan('m1')).toEqual({ 'early.txt': 'delete ok', 'late.txt': 'delete conflict shared' })
    await undo('m1')
    expect(read('late.txt')).toBe('written by hand')
  })

  test('changes of a background command count from when it started, and not against a later reply', async () => {
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    const slow = await begin('m1')
    await tool('m2', () => writeFile(at('a.txt'), 'a1'))
    put('a.txt', 'a2 of the command')
    put('b.txt', 'b1')
    await slow.end()
    expect((await kept.list('chat')).messages.map((entry) => entry.messageId)).toEqual(['m1', 'm2'])
    // The command wrote there after m2: undoing m2 would take that away.
    expect(await plan('m2')).toEqual({ 'a.txt': 'write conflict mixed' })
    await undo('m2')
    expect([read('a.txt'), read('b.txt')]).toEqual(['a2 of the command', 'b1'])
    await undo('m1')
    expect([read('a.txt'), read('b.txt')]).toEqual(['a0', 'b0'])
  })

  test('an undo while a command still runs is not taken for the command’s work', async () => {
    put('a.txt', 'a0')
    const running = await begin('m1')
    put('a.txt', 'a1')
    expect((await undo('m1')).done.map((item) => item.name)).toEqual(['a.txt'])
    expect(read('a.txt')).toBe('a0')
    put('b.txt', 'later')
    await running.end()
    expect(await plan('m1')).toEqual({ 'b.txt': 'delete ok' })
  })
})

/** As a user whom permissions stop, which root is not. */
const asNobody = async (work: () => Promise<void>) => {
  const ids = process as unknown as { getuid(): number; seteuid(id: number): void }
  if (process.platform === 'win32') return
  if (ids.getuid() !== 0) return work()
  for (const folder of [dir, root]) chownSync(folder, 65534, 65534)
  ids.seteuid(65534)
  try {
    await work()
  } finally {
    ids.seteuid(0)
  }
}
/** Files older than the command, as nearly all are. */
const outside = (name: string, content: string) => {
  const file = path.join(dir, 'elsewhere', name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

describe('only what a command surely made is deleted', () => {
  for (const [name, to] of [['.git', 'git-backup'], ['node_modules', 'nm_old'], ['dist', 'release'], ['.git', 'old/kept/git']]) {
    test(`${name} renamed to ${to} goes back whole`, async () => {
      put(`${name}/HEAD`, 'history')
      put(`${name}/objects/ab`, 'object')
      await command('m1', () => {
        mkdirSync(path.dirname(at(to)), { recursive: true })
        renameSync(at(name), at(to))
      })
      // The next command knows it for what it is as well.
      await command('m2', () => put('a.txt', 'a'))
      expect(Object.keys(await plan('m1')).sort()).toEqual(['a.txt', name, to].sort())
      expect((await undo('m1')).left).toEqual([])
      expect([read(`${name}/HEAD`), read(`${name}/objects/ab`), here(to)]).toEqual(['history', 'object', false])
    })
  }

  test('a copy of a folder that is not entered, with and without the first one', async () => {
    put('.git/HEAD', 'history')
    await command('m1', () => cpSync(at('.git'), at('copy'), { recursive: true }))
    expect(await plan('m1')).toEqual({ 'copy/HEAD': 'delete ok' })
    // Once the first one changed, this is the only one.
    put('.git/HEAD', 'other')
    expect(await plan('m1')).toEqual({ 'copy/HEAD': 'delete conflict unsure' })
    put('.git/HEAD', 'history')
    await undo('m1')
    expect([here('copy'), read('.git/HEAD')]).toEqual([false, 'history'])
    await command('m2', () => {
      cpSync(at('.git'), at('copy'), { recursive: true })
      rmSync(at('.git'), { recursive: true })
    })
    expect(await plan('m2')).toEqual({ '.git': 'create unavailable folder_not_kept', 'copy/HEAD': 'delete conflict lost' })
    await undo('m2')
    expect(read('copy/HEAD')).toBe('history')
  })

  test('a folder that is not entered and leaves the chat’s folder, and a file taken out of one', async () => {
    put('.git/HEAD', 'history')
    put('dist/app.js', 'built')
    await command('m1', () => {
      renameSync(at('.git'), path.join(dir, 'away'))
      renameSync(at('dist/app.js'), at('app.js'))
    })
    expect(await plan('m1')).toEqual({ '.git': 'create unavailable folder_not_kept', 'app.js': 'delete conflict unsure' })
    await undo('m1')
    expect([readFileSync(path.join(dir, 'away/HEAD'), 'utf8'), read('app.js')]).toEqual(['history', 'built'])
  })

  test('files from elsewhere, moved or copied with their times', async () => {
    const [moved, copied, over] = ['moved', 'copied', 'over'].map((name) => outside(name, `${name} from elsewhere`))
    put('over.txt', 'mine')
    // They have to be older than the command, which is told in whole milliseconds.
    while (Date.now() <= Math.ceil(statSync(over).mtimeMs)) await Bun.sleep(1)
    await command('m1', () => {
      renameSync(moved, at('moved.txt'))
      cpSync(copied, at('copied.txt'), { preserveTimestamps: true })
      renameSync(over, at('over.txt'))
      put('new.txt', 'new')
    })
    expect(await plan('m1')).toEqual({ 'moved.txt': 'delete conflict unsure', 'copied.txt': 'delete conflict unsure', 'over.txt': 'write conflict unsure', 'new.txt': 'delete ok' })
    await undo('m1')
    expect([read('moved.txt'), read('over.txt'), here('new.txt')]).toEqual(['moved from elsewhere', 'over from elsewhere', false])
    await undo('m1', 'chat', [at('moved.txt')])
    expect(here('moved.txt')).toBe(false)
  })

  test('a folder that could not be read before is not taken for a new one', () =>
    asNobody(async () => {
      put('shut/a.txt', 'was here')
      put('shut/deep/b.txt', 'was here too')
      chmodSync(at('shut'), 0)
      await command('m1', () => {
        chmodSync(at('shut'), 0o755)
        cpSync(at('shut/a.txt'), at('copy.txt'))
      })
      const shown = await plan('m1')
      expect(Object.entries(shown).filter(([, what]) => what.endsWith(' ok'))).toEqual([])
      expect(shown['shut/a.txt']).toBe('create unavailable not_kept'.replace('create', 'write'))
      await undo('m1')
      expect([read('shut/a.txt'), read('shut/deep/b.txt'), read('copy.txt')]).toEqual(['was here', 'was here too', 'was here'])
    }))

  test('a folder that cannot be read after is not taken for a deleted one', () =>
    asNobody(async () => {
      put('shut/a.txt', 'a')
      await command('m1', () => chmodSync(at('shut'), 0))
      expect(Object.values(await plan('m1')).filter((what) => what.endsWith(' ok'))).toEqual([])
      chmodSync(at('shut'), 0o755)
      expect(await plan('m1')).toEqual({})
    }))

  test('of two equal files made at once, one in doubt puts the other in doubt', async () => {
    const moved = outside('moved', 'from elsewhere')
    await command('m1', () => {
      renameSync(moved, at('a.txt'))
      cpSync(at('a.txt'), at('b.txt'))
    })
    expect(await plan('m1')).toEqual({ 'a.txt': 'delete conflict unsure', 'b.txt': 'delete conflict unsure' })
  })

  test('a file in the place of a folder stays when its own place was taken since', async () => {
    put('a.txt', 'mine')
    put('build/p', 'p')
    mkdirSync(at('.git'))
    await command('m1', () => {
      rmSync(at('build'), { recursive: true })
      renameSync(at('a.txt'), at('build'))
    })
    put('a.txt', 'person')
    await undo('m1')
    expect([read('a.txt'), read('build')]).toEqual(['person', 'mine'])
  })

  test('a path that somebody blocked is refused before anything is touched', async () => {
    put('src/a.txt', 'mine')
    await command('m1', () => (renameSync(at('src/a.txt'), at('b.txt'))))
    rmSync(at('src'), { recursive: true })
    put('src', 'a file of the person')
    expect(await plan('m1')).toEqual({ 'src/a.txt': 'create unavailable in_the_way', 'b.txt': 'delete conflict unsure' })
    await undo('m1')
    expect([read('src'), read('b.txt')]).toEqual(['a file of the person', 'mine'])
  })

  test('a name that is not text', async () => {
    if (process.platform !== 'linux') return
    const bad = Buffer.concat([Buffer.from(`${root}/bad`), Buffer.from([0xff])])
    writeFileSync(bad, 'odd')
    await command('m1', () => renameSync(bad, at('good.txt')))
    expect((await plan('m1'))['good.txt']).toBe('delete conflict unsure')
    await undo('m1')
    expect(read('good.txt')).toBe('odd')
  })

  test('a copy whose first one the person changed since is the only one left', async () => {
    put('a.txt', 'a0')
    await command('m1', () => cpSync(at('a.txt'), at('b.txt')))
    expect(await plan('m1')).toEqual({ 'b.txt': 'delete ok' })
    put('a.txt', 'person')
    expect(await plan('m1')).toEqual({ 'b.txt': 'delete conflict unsure' })
  })

  test('a folder replaced by a link comes back in one undo', async () => {
    put('src/deep/a.txt', 'mine')
    outside('deep/a.txt', 'theirs')
    await command('m1', () => {
      rmSync(at('src'), { recursive: true })
      symlinkSync(path.join(dir, 'elsewhere'), at('src'))
    })
    const undone = await undo('m1')
    expect(undone.left).toEqual([])
    expect([lstatSync(at('src')).isDirectory(), read('src/deep/a.txt')]).toEqual([true, 'mine'])
    await undo(undone.undoId!)
    expect(read('src/deep/a.txt')).toBe('theirs')
  })

  test('a foreground command that runs long is no surer than one in the background', async () => {
    const long = await begin('m1')
    clock = 61_000
    put('late.txt', 'by hand')
    await long.end()
    expect(await plan('m1')).toEqual({ 'late.txt': 'delete conflict shared' })
  })

  test('what a look finds after the answer went out is not surely the command’s', async () => {
    let slow = false
    const holdsSecret = () => {
      for (const until = Date.now() + 100; slow && Date.now() < until; );
      return false
    }
    open({ wait: 300 }, { holdsSecret })
    const running = await begin('m1')
    for (let file = 0; file < 40; file++) put(`${file}.txt`, `${file}`)
    slow = true
    await running.end()
    slow = false
    expect([...new Set(Object.values(await plan('m1')))]).toEqual(['delete conflict shared'])
  })
})

describe('what went and cannot come back may be in what the command left', () => {
  const run = (script: string) => execFileSync('sh', ['-c', script], { cwd: root, stdio: 'pipe', env: { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' } }).toString()
  /** A repository with a commit, and files as old as they mostly are. */
  const repository = () => {
    put('a.txt', 'a0\n')
    put('b.txt', 'b0\n')
    put('.gitignore', 'build\nnode_modules\n.cache\n')
    run('git init -q -b main && git add -A && git commit -qm first')
  }
  const oks = (shown: Record<string, string>) => Object.entries(shown).filter(([, what]) => what.endsWith(' ok')).map(([name]) => name)
  const setup = () => {
    put('vendor/report', 'the only report')
    put('vendor/sub/n', 'the only n')
    put('.env', 'TOKEN=first')
    put('a.txt', 'a0')
  }

  for (const [name, script, left] of [
    ['a file copied out of a skipped folder, then changed there', 'cp vendor/report old; echo NEW > vendor/report', ['old']],
    ['and deleted there', 'cp vendor/sub/n n; rm vendor/sub/n', ['n']],
    ['with something in front of it', '(echo hdr; cat vendor/report) > new; rm vendor/report', ['new']],
    ['over a file that was there', 'cat vendor/report >> a.txt; rm vendor/report', ['a.txt']],
    ['with the folder built anew', 'cp vendor/report old; rm -rf vendor; mkdir vendor; echo x > vendor/x', ['old']],
    ['with the first one’s time put back', 'cp vendor/report old; touch -r vendor/report t; printf "the 0nly report" > vendor/report; touch -r t vendor/report; rm t', ['old']],
  ] as [string, string, string[]][]) {
    test(name, async () => {
      setup()
      await command('m1', () => run(script))
      const shown = await plan('m1')
      expect(oks(shown)).toEqual([])
      for (const file of left) expect(shown[file]).toEndWith('conflict lost')
      const after = tree()
      await undo('m1')
      expect(tree()).toEqual(after)
    })
  }

  test('a folder that git ignores can be made again: nothing waits for it', async () => {
    repository()
    put('build/a.js', 'x'.repeat(60))
    for (let file = 0; file < 5; file++) put(`src/${file}.js`, 'x'.repeat(60))
    await command('m1', () => run('for f in src/*.js; do echo more >> $f; done; cp build/a.js copy.js; echo anew > build/a.js'))
    await command('m1', () => run('rm -rf build'))
    expect(new Set(Object.entries(await plan('m1')).filter(([name]) => name !== 'build').map(([, what]) => what.split(' ')[1]))).toEqual(new Set(['ok']))
  })

  for (const [part, end] of [['.git', ''], ['.git/refs', ''], ['.git', '; chmod 0 .git']]) {
    test(`a repository nobody could read before the command: ${part}${end}`, async () => {
      if (process.platform === 'win32') return
      repository()
      run('echo work > a.txt; git stash -q; chown -R 65534 . 2>/dev/null || true')
      const trust = 'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="*"'
      await asNobody(async () => {
        chmodSync(at(part), 0)
        try {
          await command('m1', () => run(`${trust}; chmod 755 ${part}; git stash pop -q${end}`))
        } finally {
          chmodSync(at(part), 0o755)
        }
        expect(await plan('m1')).toEqual({ 'a.txt': 'write conflict lost' })
      })
    })
  }

  test('a file is no second copy of itself, seen through a link', async () => {
    put('f/c', 'the only c')
    await command('m1', () => run('mv f/c c'))
    put('f/c', 'of the person')
    await command('m2', () => run('rm -r f; ln -s . f'))
    expect((await plan('m1')).c).toBe('delete conflict unsure')
  })

  test('without a repository nothing is ignored, whatever .gitignore says', async () => {
    symlinkSync('nowhere', at('.git'))
    put('.gitignore', 'vendor/\n')
    put('vendor/n', 'the only n')
    await command('m1', () => run('cp vendor/n copy; echo anew > vendor/n'))
    expect((await plan('m1')).copy).toBe('delete conflict lost')
  })

  for (const [name, git, first, second, file] of [
    ['a stash that is applied, then dropped', true, 'git stash apply -q', 'git stash drop -q', 'new'],
    ['a stash that is shown, then dropped', true, 'git stash show -p > my.patch', 'git stash drop -q', 'my.patch'],
    ['a file in a skipped folder outside a repository', false, '(echo hdr; cat vendor/n) > n', 'rm vendor/n', 'n'],
    ['a large file', false, 'head -c 5 big.bin > top.txt', 'echo new > big.bin', 'top.txt'],
  ] as [string, boolean, string, string, string][]) {
    for (const who of ['the reply', 'the next reply', 'the person']) {
      test(`${name}, by ${who}`, async () => {
        open({ file: 1_000 })
        put('vendor/n', 'the only n')
        put('big.bin', 'x'.repeat(2_000))
        if (git) {
          repository()
          run('echo work > a.txt; echo new > new; git stash -q -- a.txt; git stash apply -q; git stash drop -q; git stash -qu')
        }
        await command('m1', () => run(first))
        expect((await plan('m1'))[file]).toBe('delete ok')
        if (who === 'the person') run(second)
        else await command(who === 'the reply' ? 'm1' : 'm2', () => run(second))
        expect((await plan('m1'))[file]).toBe('delete conflict lost')
        await undo('m1')
        expect(here(file)).toBe(true)
        // Known from then on.
        open({ file: 1_000 })
        expect((await plan('m1'))[file]).toBe('delete conflict lost')
      })
    }
  }

  test('what a command makes after something went does not wait', async () => {
    put('vendor/n', 'the only n')
    await command('m1', () => run('rm vendor/n'))
    await command('m1', () => run('echo x > x'))
    expect(await plan('m1')).toEqual({ x: 'delete ok' })
  })

  test('a look that failed between two commands: nobody knows what went', async () => {
    await command('m1', () => put('x', 'x'))
    open({ entries: 1 })
    await command('m1', () => put('y', 'y'))
    open()
    expect(await plan('m1')).toEqual({ x: 'delete conflict lost' })
  })

  test('git: what was staged and is kept as the file’s earlier content', async () => {
    repository()
    run('echo c2 > a.txt; git add a.txt')
    await command('m1', () => run('echo c3 > a.txt; git add a.txt; echo n > n'))
    expect(await plan('m1')).toEqual({ 'a.txt': 'write ok', n: 'delete ok' })
  })

  test('a copy of a part whose first one somebody changes later', async () => {
    setup()
    put('pub/mine', 'x')
    await command('m1', () => run('cp -r vendor/. pub/'))
    expect(await plan('m1')).toEqual({ 'pub/report': 'delete ok', 'pub/sub/n': 'delete ok' })
    put('vendor/report', 'built again')
    rmSync(at('vendor/sub/n'))
    expect(await plan('m1')).toEqual({ 'pub/report': 'delete conflict unsure', 'pub/sub/n': 'delete conflict unsure' })
  })

  test('a large file that was packed and removed, changed, added to or only moved', async () => {
    open({ file: 1_000 })
    put('big.bin', 'x'.repeat(2_000))
    await command('m1', () => run('tar czf big.tgz big.bin && rm big.bin'))
    expect(await plan('m1')).toEqual({ 'big.bin': 'create unavailable too_big', 'big.tgz': 'delete conflict archive' })
    put('big.bin', 'x'.repeat(2_000))
    await command('m2', () => run('echo more >> big.bin; echo new > new'))
    expect((await plan('m2')).new).toBe('delete ok')
    await command('m3', () => run('mv big.bin moved.bin; echo new > new3'))
    expect((await plan('m3')).new3).toBe('delete ok')
    await command('m4', () => run('head -c 100 moved.bin > part; echo less > moved.bin'))
    expect((await plan('m4')).part).toBe('delete conflict lost')
  })

  test('a large file whose part was taken, then deleted by a tool: a later change frees nothing', async () => {
    open({ file: 1_000 })
    put('big.bin', 'x'.repeat(2_000))
    await command('m1', () => run('head -c 100 big.bin > part'))
    await tool('m1', () => rm(at('big.bin')))
    await command('m1', () => run('echo more >> part; echo x > x'))
    expect(await plan('m1')).toEqual({ 'big.bin': 'create unavailable too_big', part: 'delete conflict lost', x: 'delete ok' })
  })

  test('a secret in another file never reaches the store, and that file stays', async () => {
    setup()
    put('keys/.env.local', 'export API_KEY="k3y-of-the-person"\nPORT=3000\nMODE=development\nURL=http://localhost:3000\n')
    await command('m1', () => run('(echo hdr; cat .env) > conf.txt; rm .env; echo "const k = \'k3y-of-the-person\'" > code.js; echo "development at http://localhost:3000" > plain.txt; tar cf - keys | gzip > keys.tgz'))
    const shown = await plan('m1')
    expect(shown).toMatchObject({ 'conf.txt': 'delete unavailable secret', 'code.js': 'delete unavailable secret', 'keys.tgz': 'delete unavailable secret', 'plain.txt': 'delete conflict lost' })
    await undo('m1')
    expect(read('conf.txt')).toBe('hdr\nTOKEN=first')
    const files = readdirSync(store, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    const kept = files.map((entry) => readFileSync(path.join(entry.parentPath, entry.name)))
    expect(kept.some((bytes) => /first|k3y-of/.test(bytes.toString('latin1')) || (bytes[0] === 0x1f && bytes[1] === 0x8b))).toBe(false)
  })

  test('the same for a file tool, before any command showed the secret', async () => {
    put('.env', 'API_KEY=k3y-of-the-person')
    put('conf.txt', 'k = k3y-of-the-person')
    await tool('m1', () => writeFile(at('conf.txt'), 'new'))
    expect(await plan('m1')).toEqual({ 'conf.txt': 'write unavailable secret' })
  })

  test('a file from outside over one that was there, then edited', async () => {
    const from = outside('o', 'from elsewhere\n')
    put('a.txt', 'a0\n')
    put('b.txt', 'b0\n')
    await command('m1', () => run(`mv ${from} a.txt; echo more >> a.txt; echo more >> b.txt; sed -i s/b0/b1/ b.txt`))
    expect(await plan('m1')).toEqual({ 'a.txt': 'write conflict unsure', 'b.txt': 'write ok' })
    await undo('m1')
    expect(read('a.txt')).toBe('from elsewhere\nmore\n')
  })

  test('an archive may be the only place of what is in it, a document is none', async () => {
    await command('m1', () => {
      put('all.gz', gzipSync('packed'))
      put('report.xlsx', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('[Content_Types].xml')]))
    })
    expect(await plan('m1')).toEqual({ 'all.gz': 'delete conflict archive', 'report.xlsx': 'delete ok' })
  })

  for (const [name, before, script] of [
    ['a stash that is taken out', 'echo work > a.txt; echo new > new.txt; git stash -qu', 'git stash pop -q'],
    ['one that is dropped', 'echo work > a.txt; git stash -q', 'git show stash@{0}:a.txt > copy.txt; git stash drop -q'],
    ['the older of two', 'echo work > a.txt; git stash -q; echo more > a.txt; git stash -q', 'git show stash@{1}:a.txt > copy.txt; git stash drop -q stash@{1}'],
    ['what was only staged', 'echo work > a.txt; git add a.txt; echo a0 > a.txt', 'git show :a.txt > copy.txt; git reset -q'],
    ['a branch nothing else holds', 'git checkout -qb side; echo work > a.txt; git commit -qam side; git checkout -q main; rm -r .git/logs', 'git show side:a.txt > copy.txt; git branch -qD side'],
    ['a hook', 'echo hook > .git/hooks/mine', 'cat .git/hooks/mine .git/hooks/mine > copy.txt; rm .git/hooks/mine'],
  ]) {
    test(`git: ${name}`, async () => {
      repository()
      run(before)
      await command('m1', () => run(script))
      const shown = await plan('m1')
      expect(Object.keys(shown).length).toBeGreaterThan(0)
      expect(Object.values(shown).filter((what) => !what.endsWith('conflict lost'))).toEqual([])
    })
  }

  test('git: the same in a working copy whose repository is elsewhere, and in a folder of one', async () => {
    repository()
    run('git worktree add -q ../side; mkdir sub; echo work > a.txt; echo new > sub/new; git stash -qu')
    const side = path.join(dir, 'side')
    const watch = await begin('m1', { folder: side })
    execFileSync('git', ['stash', 'pop', '-q'], { cwd: side, env: { ...process.env, HOME: dir } })
    await watch.end()
    expect(await plan('m1')).toEqual({ 'a.txt': 'write conflict lost', 'sub/new': 'delete conflict lost' })
    mkdirSync(at('sub'), { recursive: true })
    execFileSync('git', ['stash', '-qu'], { cwd: side, env: { ...process.env, HOME: dir, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' } })
    const inner = await begin('m2', { folder: at('sub') })
    run('git stash pop -q')
    await inner.end()
    expect(await plan('m2')).toEqual({ new: 'delete conflict lost' })
  })

  test('content from a folder that a later command removes', async () => {
    repository()
    put('a.txt', 'work\n')
    await command('m1', () => run('git checkout -q a.txt'))
    expect(await plan('m1')).toEqual({ 'a.txt': 'write ok' })
    await command('m2', () => run('rm -rf .git'))
    expect(await plan('m1')).toEqual({ 'a.txt': 'write conflict lost', '.git': 'create unavailable folder_not_kept' })
  })

  test('content of somebody else that a later command put into another file', async () => {
    put('a.txt', 'a0\n')
    await command('m1', () => run('echo a1 > a.txt; echo x > x.txt'))
    put('a.txt', 'by hand\n')
    await command('m2', () => run('(echo hdr; cat a.txt) > b.txt; echo a2 > a.txt'))
    expect(await plan('m2')).toEqual({ 'a.txt': 'write ok', 'b.txt': 'delete ok' })
    expect(await plan('m1')).toEqual({ 'a.txt': 'write conflict mixed', 'x.txt': 'delete ok', 'b.txt': 'delete conflict lost' })
  })

  test('a ticked copy that the person changed since goes, and the undo ends', async () => {
    put('f/c', 'the only c')
    await command('m1', () => run('mv f/c c'))
    put('c', 'of the person')
    expect((await plan('m1')).c).toBe('delete conflict changed')
    // In a process of its own: a decision that never ends would stop this one for good.
    const script = `import { createCheckpoints } from ${JSON.stringify(path.resolve('electron/checkpoints.mjs'))}
      const { done } = await createCheckpoints({ dir: ${JSON.stringify(store)} }).restore('chat', 'm1', { files: [${JSON.stringify(at('c'))}] })
      console.log(done.map(({ name }) => name).join())`
    expect(execFileSync(process.execPath, ['-e', script], { timeout: 10_000 }).toString().trim()).toBe('c')
    expect(here('c')).toBe(false)
  })

  test('a copy of a repository goes as a whole or stays as one', async () => {
    repository()
    run('echo work > a.txt; git stash -q')
    await command('m1', () => run('cp -r .git backup'))
    expect(new Set(Object.values(await plan('m1')))).toEqual(new Set(['delete ok']))
    run('git stash drop -q')
    await undo('m1')
    expect(run('git --git-dir=backup stash list -p')).toContain('+work')
    // -f: git keeps its objects read only, and only the administrator may write over those.
    run('rm -rf .git/logs; cp -rf backup/. .git/')
    await undo('m1')
    expect(here('backup')).toBe(false)
  })

  test('the same into a folder that was there', async () => {
    repository()
    run('echo work > a.txt; git stash -q; mkdir -p backup/objects')
    await command('m1', () => run('cp -r .git/. backup/'))
    expect(new Set(Object.values(await plan('m1')))).toEqual(new Set(['delete ok']))
    run('git stash drop -q')
    await undo('m1')
    expect(run('git --git-dir=backup stash list -p')).toContain('+work')
  })

  test('what is usual asks for nothing', async () => {
    repository()
    put('package.json', '{}')
    put('node_modules/dep/index.js', 'old')
    put('build/o', 'built 1 of it')
    put('node_modules/.package-lock.json', '{}')
    put('node_modules/.vite/results.json', '{}')
    run('git add -A; git commit -qm second; git checkout -qb side; echo side > a.txt; echo c > c.txt; tar czf p.tgz a.txt; git add -A; git commit -qm side; git checkout -q main; echo mine > b.txt; git add b.txt')
    const usual = [
      ['checkout', 'git checkout -q side'],
      ['install', 'rm -r node_modules/dep; mkdir node_modules/dep2; echo 1 > node_modules/dep2/i.js; echo "{ }" > node_modules/.package-lock.json; echo "{ }" > package.json; echo lock > package-lock.json'],
      ['test', 'mkdir -p __snapshots__ .cache; echo 1 > node_modules/.vite/results.json; echo snap > __snapshots__/a.snap; echo 2 > .cache/y'],
      ['build', 'mkdir -p gen; echo "export const g = 1" > gen/g.ts; rm -rf build; mkdir build; echo "built 2" > build/o; echo {} > tsconfig.tsbuildinfo'],
      ['generate', 'mkdir -p gen; for i in 1 2 3; do echo "export const n$i = $i" > gen/$i.ts; done'],
      ['commit', 'echo c1 > c.txt; git add -A; git commit -qm third; echo c2 > c.txt'],
      ['amend', 'echo c3 > c.txt; git commit -qa --amend -m third'],
      ['stash-and-back', 'echo c4 > c.txt; git stash -q; echo x > d.txt; git stash pop -q'],
      ['pack', 'echo e > e.txt; git gc -q'],
      ['rebase', 'git add -A; git commit -qm more; git rebase -q main; echo f > f.txt'],
    ]
    for (const [name, script] of usual) {
      await command(name, () => run(script))
      const files = Object.entries(await plan(name)).filter(([, what]) => /unsure|lost|archive/.test(what))
      expect([name, files]).toEqual([name, []])
    }
  })
})

describe('folders that are built', () => {
  test('in a git repository .gitignore decides, below the repository’s top too', async () => {
    mkdirSync(path.join(dir, '.git'))
    writeFileSync(path.join(dir, '.gitignore'), 'target/\n')
    put('sub/.gitignore', 'out\n')
    await command('m1', () => ['target/a', 'build/a', 'out/a', 'sub/out/a', '.gradle/a'].forEach((name) => put(name, 'x')))
    expect(Object.keys(await plan('m1')).sort()).toEqual(['build/a', 'out/a'])
  })

  test('elsewhere the usual names do, and none is deleted', async () => {
    put('build/a', 'built')
    await command('m1', () => (put('target/a', 'x'), renameSync(at('build'), at('kept'))))
    expect((await undo('m1')).left).toEqual([])
    expect([read('build/a'), read('target/a'), here('kept')]).toEqual(['built', 'x', false])
  })

  test('a folder that was entered before is entered again', async () => {
    mkdirSync(at('.git'))
    put('build/a', 'mine')
    await command('m1', () => (put('.gitignore', 'build\n'), put('build/a', 'changed')))
    await undo('m1')
    expect(read('build/a')).toBe('mine')
  })
})

describe('secrets', () => {
  test('a renamed folder with a secret goes back whole, without a copy', async () => {
    put('conf/.env', 'TOKEN=first')
    put('conf/a.txt', 'a')
    put('conf/deep/b.txt', 'b')
    const before = tree()
    await command('m1', () => renameSync(at('conf'), at('settings')))
    const undone = await undo('m1')
    expect(undone.left).toEqual([])
    expect(tree()).toEqual(before)
    await undo(undone.undoId!)
    expect(Object.keys(tree())).toEqual(['settings/', 'settings/.env', 'settings/a.txt', 'settings/deep/', 'settings/deep/b.txt'])
    expect(readdirSync(store, { recursive: true }).length).toBeGreaterThan(0)
  })

  test('when the secret cannot go back, the folder stays as it is', async () => {
    put('conf/.env', 'TOKEN=first')
    put('conf/a.txt', 'a')
    await command('m1', () => renameSync(at('conf'), at('settings')))
    put('settings/.env', 'TOKEN=changed')
    put('new.txt', 'x')
    const after = tree()
    expect((await undo('m1')).done).toEqual([])
    expect(tree()).toEqual(after)
  })

  test('a copy of a secret under another name is one too, and a template is none', async () => {
    put('.env', 'TOKEN=first')
    put('.env.example', 'TOKEN=')
    put('.env.local.example', 'TOKEN=')
    await command('m1', () => {
      cpSync(at('.env'), at('env.bak'))
      put('.env.example', 'TOKEN=\nMORE=')
      put('.env.local.example', 'TOKEN=\nMORE=')
    })
    expect(await plan('m1')).toEqual({ 'env.bak': 'delete unavailable secret', '.env.example': 'write ok', '.env.local.example': 'write ok' })
    await undo('m1')
    expect([read('.env.example'), read('env.bak')]).toEqual(['TOKEN=', 'TOKEN=first'])
    const files = readdirSync(store, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    expect(files.map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'latin1')).join('\n')).not.toContain('first')
  })

  test('a file with keys is never copied, and an undo leaves it alone', async () => {
    open({}, { holdsSecret: (bytes: Buffer) => bytes.includes('hunter2') })
    put('.env', 'TOKEN=first')
    put('notes.txt', 'the password is hunter2')
    put('pem.txt', '-----BEGIN RSA PRIVATE KEY-----')
    await command('m1', () => {
      put('.env', 'TOKEN=second')
      put('.env.local', 'TOKEN=third')
      rmSync(at('notes.txt'))
      rmSync(at('pem.txt'))
    })
    expect(await plan('m1')).toEqual({ '.env': 'write unavailable secret', '.env.local': 'delete unavailable secret', 'notes.txt': 'create unavailable secret', 'pem.txt': 'create unavailable secret' })
    await undo('m1')
    expect([read('.env'), read('.env.local')]).toEqual(['TOKEN=second', 'TOKEN=third'])
    const files = readdirSync(store, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    const text = files.map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'latin1')).join('\n')
    for (const word of ['first', 'second', 'third', 'hunter2', 'PRIVATE']) expect(text).not.toContain(word)
  })
})

describe('limits', () => {
  test('a folder over the limits is not kept, and that is said', async () => {
    open({ entries: 3 })
    for (const name of ['a', 'b', 'c', 'd']) put(name, name)
    await command('m1', () => put('a', 'changed'))
    const { messages } = await kept.list('chat')
    expect(messages).toMatchObject([{ messageId: 'm1', files: 0, undone: false, unkept: 'large' }])
    expect(lastUndoable(messages)).toBeNull()
    expect(await kept.restore('chat', 'm1', { dryRun: true })).toMatchObject({ items: [], unkept: 'large' })
    expect(UNKEPT.large).toBe('Changes made by commands were not kept: the folder is too large.')
    expect(existsSync(path.join(store, 'content'))).toBe(false)
  })

  test('a folder that grew over the limits while the command ran', async () => {
    open({ entries: 3 })
    put('a', 'a')
    await command('m1', () => ['b', 'c', 'd'].forEach((name) => put(name, name)))
    expect((await kept.list('chat')).messages).toMatchObject([{ files: 0, unkept: 'large' }])
    // An undo of an earlier reply says it as well: it goes back past this one.
    expect((await kept.restore('chat', 'm1', { dryRun: true })).unkept).toBe('large')
  })

  test('a slow look does not hold the command up, and the next one is kept', async () => {
    let slow = true
    const holdsSecret = () => {
      for (const until = Date.now() + 120; slow && Date.now() < until; );
      return false
    }
    open({ wait: 60 }, { holdsSecret })
    for (let file = 0; file < 40; file++) put(`${file}.txt`, `${file}`)
    const started = Date.now()
    const first = await begin('m1')
    // Sixteen files are under way at a time.
    expect(Date.now() - started).toBeLessThan(16 * 120 + 500)
    slow = false
    put('0.txt', 'changed')
    await first.end()
    expect((await kept.list('chat')).messages).toMatchObject([{ files: 0, unkept: 'slow' }])
    await command('m2', () => put('1.txt', 'changed'))
    expect(await plan('m2')).toEqual({ '1.txt': 'write ok' })
  })

  test('without room for the copies the command still runs', async () => {
    mkdirSync(path.dirname(store), { recursive: true })
    writeFileSync(store, 'not a folder')
    put('a.txt', 'a0')
    await command('m1', () => put('a.txt', 'a1'))
    expect(read('a.txt')).toBe('a1')
    expect(logs.join()).not.toContain('a0')
  })

  test('a store that breaks is told, whenever it does, and makes nothing look new', () =>
    asNobody(async () => {
      put('a.txt', 'a0')
      mkdirSync(path.join(store, 'content'), { recursive: true })
      chmodSync(path.join(store, 'content'), 0o500)
      await command('m1', () => put('b.txt', 'b0'))
      chmodSync(path.join(store, 'content'), 0o700)
      const running = await begin('m2')
      put('c.txt', 'c0')
      chmodSync(path.join(store, 'content'), 0o500)
      await running.end()
      expect((await kept.list('chat')).messages).toMatchObject([{ messageId: 'm1', files: 0, unkept: 'failed' }, { messageId: 'm2', files: 0, unkept: 'failed' }])
      expect([await plan('m1'), await plan('m2')]).toEqual([{}, {}])
      chmodSync(path.join(store, 'content'), 0o700)
      // Not even the journal can say it: known as long as the app is open, and written once it can be.
      const last = await begin('m3')
      put('a.txt', 'a1')
      chmodSync(store, 0o500)
      await last.end()
      expect((await kept.list('chat')).messages.map((entry) => [entry.messageId, entry.unkept])).toContainEqual(['m1', 'failed'])
      chmodSync(store, 0o700)
      chmodSync(path.join(store, 'chat'), 0o500)
      await command('m4', () => put('a.txt', 'a2'))
      expect((await kept.list('chat')).messages.at(-1)).toMatchObject({ messageId: 'm4', files: 0, unkept: 'failed' })
      chmodSync(path.join(store, 'chat'), 0o700)
      await kept.list('chat')
      open()
      expect((await kept.list('chat')).messages.at(-1)).toMatchObject({ messageId: 'm4', unkept: 'failed' })
    }))

  test('a journal whose first line failed still says what it is about', () =>
    asNobody(async () => {
      put('a.txt', 'a0')
      const reply = recorder('m1')
      mkdirSync(path.join(store, 'content'), { recursive: true })
      mkdirSync(path.join(store, 'chat', 'm1'), { recursive: true })
      chmodSync(path.join(store, 'chat', 'm1'), 0o500)
      await recording(reply, () => writeFile(at('a.txt'), 'a1'))
      chmodSync(path.join(store, 'chat', 'm1'), 0o700)
      await recording(reply, () => writeFile(at('a.txt'), 'a2'))
      const [first] = readFileSync(path.join(store, 'chat', 'm1', 'changes.jsonl'), 'utf8').trim().split('\n')
      expect(JSON.parse(first).about).toEqual({ kind: 'reply', root })
    }))

  test('kept notes go with their age', async () => {
    open({ entries: 1, age: 1_000 })
    put('a', 'a')
    put('b', 'b')
    await command('m1', () => {})
    await command('m2', () => {})
    clock = 5_000
    await kept.tidy()
    expect((await kept.list('chat')).messages.map((entry) => entry.messageId)).toEqual(['m2'])
  })
})

describe('through the service', () => {
  const env = { SIRCODE_LOCAL_KEY: TEST_KEY } as Env
  let service: { port: number; close(): Promise<void> }
  beforeEach(async () => {
    service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home') })
    env.SIRCODE_FILES_URL = `http://127.0.0.1:${service.port}`
  })
  afterEach(() => service.close())

  const ask = async <T>(route: string, body?: object) =>
    (await (await fetch(`${env.SIRCODE_FILES_URL}${route}`, { headers: { 'x-sircode-key': TEST_KEY }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })).json()) as T
  const list = async () => (await ask<CheckpointList>('/checkpoints/list', { chat: 'chat' })).messages
  const back = (message: string) => ask<CheckpointResult>('/checkpoints/restore', { chat: 'chat', message, root })
  const checkpoint = { chat: 'chat', message: 'm1' }
  const host = () => ({ target: { env }, folder: root, checkpoint, stopped: () => false, paused: () => false, detached: () => false, setDetachable: () => {} }) as unknown as CallHost
  const start = async (input: object, more = {}) => {
    const begun = await startCommand(env, input, root, { timeoutMs: 20_000, keep: false, allowOutside: false, checkpoint, ...more })
    if (!('id' in begun)) throw new Error('not started')
    return begun.id
  }
  const ended = (id: string) => ask<{ state: string }>(`/tasks/${id}?wait=10000`)

  test('a command, one that fails and a list', async () => {
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    const before = tree()
    for (const input of [
      { command: 'echo a1 > a.txt; rm b.txt; echo c > c.txt; exit 3' },
      { commands: ['echo a1 > a.txt', 'mv b.txt d.txt', 'exit 1', 'echo c > c.txt'], mode: 'continue' },
      { commands: ['echo a1 > a.txt', 'rm b.txt', 'echo c > c.txt'], mode: 'parallel' },
    ]) {
      await runCall(host(), 'run_command', input)
      expect(here('c.txt')).toBe(true)
      expect((await back('m1')).left).toEqual([])
      expect(tree()).toEqual(before)
    }
    await runTool(env, 'run_command', { command: 'rm a.txt' }, root, 'local', { checkpoint })
    await back('m1')
    expect(tree()).toEqual(before)
  })

  test('a command that is stopped, runs out of time or moves to the background', async () => {
    put('a.txt', 'a0')
    const stopped = await start({ command: 'echo a1 > a.txt; sleep 30' })
    while (read('a.txt') !== 'a1\n') await Bun.sleep(20)
    await stopCommand(env, stopped)
    expect((await ended(stopped)).state).toBe('killed')
    await back('m1')
    expect(read('a.txt')).toBe('a0')
    expect((await ended(await start({ command: 'echo a1 > a.txt; sleep 30' }, { timeoutMs: 1_000 }))).state).toBe('timeout')
    await back('m1')
    expect(read('a.txt')).toBe('a0')
    const moved = await start({ command: 'sleep 0.5; echo a1 > a.txt' })
    await extendCommand(env, moved, 20_000)
    await runTool(env, 'write_file', { path: 'later.txt', content: 'x' }, root, 'local', { checkpoint: { chat: 'chat', message: 'm2' } })
    await ended(moved)
    expect((await list()).filter((entry) => entry.kind === 'reply').map((entry) => entry.messageId)).toEqual(['m1', 'm2'])
    await back('m1')
    expect([read('a.txt'), here('later.txt')]).toEqual(['a0', false])
  })

  test('a command that only reads is not watched', async () => {
    put('a.txt', 'a0')
    await runCall(host(), 'run_command', { command: 'cat a.txt' })
    await runCall(host(), 'run_command', { commands: ['ls', 'cat a.txt'] })
    expect(existsSync(path.join(store, 'content'))).toBe(false)
    await runCall(host(), 'run_command', { commands: ['ls', 'true'] })
    expect(existsSync(path.join(store, 'content'))).toBe(true)
  })
})
