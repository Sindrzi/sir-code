// Undo when something was moved that is too large to keep, when a folder was
// moved or linked elsewhere, and after random work on a small tree.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { createCheckpoints, mkdir, recording, rename, rm, writeFile } from '../electron/checkpoints.mjs'
import type { CheckpointList, CheckpointPlan, CheckpointResult } from '../src/shared/checkpoints'

type Options = { files?: unknown[]; dryRun?: boolean; root?: string | null }
type Checkpoints = {
  recorder(ids: { chat: string; message: string }, root: string): unknown
  list(chat: string): Promise<CheckpointList>
  restore(chat: string, message: string, options?: Options): Promise<CheckpointPlan & CheckpointResult & { error?: string }>
}

let dir: string
let root: string
let kept: Checkpoints
const at = (name: string) => path.join(root, name)
const put = (name: string, content: string) => {
  mkdirSync(path.dirname(at(name)), { recursive: true })
  writeFileSync(at(name), content)
}
const tree = (folder = root, found: Record<string, string> = {}, top = folder): Record<string, string> => {
  for (const name of readdirSync(folder).sort()) {
    const file = path.join(folder, name)
    const key = path.relative(top, file).split(path.sep).join('/')
    const info = lstatSync(file)
    if (info.isSymbolicLink()) found[key] = `-> ${readlinkSync(file)}`
    else if (info.isDirectory()) (found[`${key}/`] = ''), tree(file, found, top)
    else found[key] = readFileSync(file, 'utf8')
  }
  return found
}
const setUp = () => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-moves-')))
  root = path.join(dir, 'repo')
  mkdirSync(root)
  kept = createCheckpoints({ dir: path.join(dir, 'store'), limits: { file: 200, entries: 12 } })
}
const cleanUp = () => rmSync(dir, { recursive: true, force: true })
const reply = (message: string, work: () => Promise<unknown>) => recording(kept.recorder({ chat: 'chat', message }, root), work) as Promise<unknown>
const undo = (message: string, options: Options = {}) => kept.restore('chat', message, options)
const names = (rows: { name: string }[]) => rows.map((row) => row.name).sort()
/** Like move_file with overwrite. */
const moveOver = async (from: string, to: string) => {
  await rm(at(to), { recursive: true, force: true })
  await rename(at(from), at(to))
}
const BIG = 'B'.repeat(300)

/** Undo, put back and undo again, each exact. */
const roundTrip = async (work: () => Promise<unknown>) => {
  const before = tree()
  await reply('r', work)
  const changed = tree()
  const done = await undo('r')
  expect(done.left).toEqual([])
  expect(tree()).toEqual(before)
  expect((await kept.list('chat')).messages[0].undone).toBe(true)
  const back = await undo(done.undoId!)
  expect(back.left).toEqual([])
  expect(tree()).toEqual(changed)
  expect((await undo('r')).left).toEqual([])
  expect(tree()).toEqual(before)
}

describe('moves of what is too large to keep', () => {
  beforeEach(setUp)
  afterEach(cleanUp)

  test('a large file moved over a small one: both come back', async () => {
    put('new.zip', BIG)
    put('old.zip', 'mine')
    await roundTrip(() => moveOver('new.zip', 'old.zip'))
  })

  test('a generated folder moved over a file, and over a folder with files', async () => {
    put('node_modules/x', 'x')
    put('file', 'mine')
    await roundTrip(() => moveOver('node_modules', 'file'))
    cleanUp()
    setUp()
    put('node_modules/a', 'theirs')
    put('lib/a', 'mine')
    put('lib/deep/b', 'mine too')
    await roundTrip(() => moveOver('node_modules', 'lib'))
  })

  test('a folder over the limits moved over a file, then a file in it edited', async () => {
    for (let n = 0; n < 20; n++) put(`assets/${n}`, `${n}`)
    put('public', 'mine')
    await roundTrip(async () => {
      await moveOver('assets', 'public')
      await writeFile(at('public/3'), 'edited')
      await writeFile(at('public/new'), 'new')
    })
  })

  test('a generated folder edited first, moved twice, with a new one in its place', async () => {
    put('node_modules/x', 'x')
    put('node_modules/y', 'y')
    await roundTrip(async () => {
      await writeFile(at('node_modules/x'), 'edited')
      await rename(at('node_modules'), at('lib'))
      await rm(at('lib/y'))
      await rename(at('lib'), at('dist'))
      await mkdir(at('node_modules'))
      await writeFile(at('node_modules/x'), 'another')
    })
  })

  test('what the person changed in a moved folder keeps the folder where it is', async () => {
    put('node_modules/x', 'x')
    await reply('r', async () => {
      await rename(at('node_modules'), at('lib'))
      await writeFile(at('lib/x'), 'agent')
    })
    put('lib/x', 'person')
    const plan = await undo('r', { dryRun: true })
    expect(plan.items.map((item) => [item.name, item.status, item.reason])).toEqual([
      ['lib', 'conflict', 'changed'],
      ['lib/x', 'conflict', 'changed'],
      ['node_modules', 'conflict', 'changed'],
    ])
    expect((await undo('r')).done).toEqual([])
    expect(tree()).toEqual({ 'lib/': '', 'lib/x': 'person' })
    await undo('r', { files: plan.items.map((item) => item.path) })
    expect(tree()).toEqual({ 'node_modules/': '', 'node_modules/x': 'x' })
  })

  test('two large files in a row', async () => {
    put('a', BIG)
    put('b', `${BIG}b`)
    await roundTrip(async () => {
      await rename(at('b'), at('c'))
      await rename(at('a'), at('b'))
    })
  })

  test('what cannot go back whole is refused whole, and said', async () => {
    put('a', BIG)
    put('b', `${BIG}b`)
    // Swapped: neither has a free place to go to.
    await reply('r', async () => {
      await rename(at('a'), at('t'))
      await rename(at('b'), at('a'))
      await rename(at('t'), at('b'))
    })
    const changed = tree()
    const result = await undo('r')
    expect(result.done).toEqual([])
    expect(names(result.left)).toEqual(['a', 'b'])
    expect(tree()).toEqual(changed)
  })

  test('choosing one half of such a move does nothing', async () => {
    put('new.zip', BIG)
    put('old.zip', 'mine')
    await reply('r', () => moveOver('new.zip', 'old.zip'))
    const changed = tree()
    for (const half of ['new.zip', 'old.zip']) {
      const result = await undo('r', { files: [at(half)] })
      expect(result.done).toEqual([])
      expect(result.left).toMatchObject([{ name: half, reason: 'together' }])
      expect(tree()).toEqual(changed)
    }
  })

  test('two of the same large file: one place cannot serve both', async () => {
    put('a', BIG)
    put('b', BIG)
    await reply('r', async () => {
      await rm(at('a'))
      await rename(at('b'), at('c'))
    })
    const result = await undo('r')
    expect(result.done.length + result.left.length).toBe(3)
    expect(Object.values(tree())).toEqual([BIG])
    expect(result.left).toMatchObject([{ reason: 'too_big' }])
  })
})

describe('folders that lead elsewhere now', () => {
  beforeEach(setUp)
  afterEach(cleanUp)
  const linkAway = () => {
    renameSync(at('sub'), path.join(dir, 'elsewhere'))
    symlinkSync(path.join(dir, 'elsewhere'), at('sub'))
  }

  test('nothing is deleted, emptied or moved out through a link', async () => {
    put('big', BIG)
    put('sub/keep', 'k')
    await reply('r', async () => {
      await writeFile(at('sub/new'), 'new')
      await mkdir(at('sub/folder'))
      await rename(at('big'), at('sub/big'))
    })
    linkAway()
    const elsewhere = tree(path.join(dir, 'elsewhere'))
    const result = await undo('r')
    expect(result.done).toEqual([])
    expect(result.left).toContainEqual(expect.objectContaining({ name: 'sub/new', status: 'unavailable', reason: 'redirected' }))
    expect(tree(path.join(dir, 'elsewhere'))).toEqual(elsewhere)
    // Not by choosing them either.
    expect((await undo('r', { files: [at('sub/new'), at('sub/folder'), at('sub/big'), at('big')] })).done).toEqual([])
    expect(tree(path.join(dir, 'elsewhere'))).toEqual(elsewhere)
  })
})

describe('the folder of the chat', () => {
  beforeEach(setUp)
  afterEach(cleanUp)
  const work = () =>
    reply('r', async () => {
      await rm(at('sub/old'))
      await writeFile(at('a'), 'agent')
    })
  beforeEach(() => {
    put('sub/old', 'old')
    put('a', 'mine')
  })

  test('a renamed folder is not made again', async () => {
    await work()
    const renamed = path.join(dir, 'repo2')
    renameSync(root, renamed)
    for (const present of [root, renamed, null]) {
      const plan = await undo('r', { dryRun: true, root: present })
      expect(plan.former).toEqual({ path: root, gone: true })
      expect(plan.items.every((item) => item.status === 'unavailable' && item.reason === 'root_gone')).toBe(true)
      const result = await undo('r', { root: present, files: plan.items.map(({ path, now }) => ({ path, now })) })
      expect(result.done).toEqual([])
      expect(result.left).toHaveLength(2)
      expect(existsSync(root)).toBe(false)
    }
  })

  test('files of a former folder are marked, and go back only when ticked', async () => {
    await work()
    const present = path.join(dir, 'other')
    mkdirSync(present)
    const plan = await undo('r', { dryRun: true, root: present })
    expect(plan.former).toEqual({ path: root, gone: false })
    const row = plan.items.find((item) => item.path === at('a'))!
    expect(row).toMatchObject({ name: at('a'), outside: true, status: 'conflict', reason: 'outside' })
    const changed = tree()
    const untouched = await undo('r', { root: present })
    expect(untouched.done).toEqual([])
    expect(untouched.left).toHaveLength(2)
    expect(tree()).toEqual(changed)
    const done = await undo('r', { root: present, files: [{ path: row.path, now: row.now }] })
    expect(names(done.done)).toEqual([at('a')])
    expect(tree().a).toBe('mine')
    // A large file is moved, and both ends of it are asked about together.
    put('big', BIG)
    await reply('s', () => rename(at('big'), at('moved')))
    const large = await undo('s', { dryRun: true, root: present })
    expect(large.items.map((item) => item.reason)).toEqual(['outside', 'outside'])
    expect((await undo('s', { root: present, files: large.items.map((item) => item.path) })).left).toEqual([])
    expect(tree().big).toBe(BIG)
    rmSync(at('big'))
    // Put back names what was just undone, so it needs no second look.
    const back = await undo(done.undoId!, { root: present, files: done.done.map(({ path, now }) => ({ path, now })) })
    expect(back.left).toEqual([])
    expect(tree()).toEqual(changed)
  })

  test('a chat that works on the whole computer has nothing outside', async () => {
    await work()
    const plan = await undo('r', { dryRun: true, root: null })
    expect(plan.former).toBeUndefined()
    expect(plan.items.map((item) => [item.name, item.status])).toEqual([['a', 'ok'], ['sub/old', 'ok']])
  })
})

describe('random work', () => {
  const NAMES = ['a', 'b', 'd/a', 'd/b', 'd/e/c', 'g/a', 'g', 'node_modules/x', 'node_modules', 'd']

  /** One small tree, one or two replies, maybe the person after them; then undo and put back. */
  async function sequence(seed: number, big: boolean, person: boolean): Promise<string[]> {
    let state = seed * 7919
    const random = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    const pick = <T,>(list: T[]) => list[Math.floor(random() * list.length)]
    let count = 0
    const value = (who: string) => who + ++count + (big && random() < 0.3 ? '#'.repeat(300) : '')
    setUp()
    try {
      for (const name of ['a', 'b', 'd/a', 'd/e/c', 'g/a', 'node_modules/x']) if (random() < 0.7) put(name, value('P'))
      const before = tree()
      const steps: string[] = []
      const agent = (message: string) =>
        reply(message, async () => {
          for (let n = 0; n < 1 + random() * 3; n++) {
            const [name, to, what] = [pick(NAMES), pick(NAMES), pick(['write', 'write', 'rm', 'move', 'mkdir'])]
            steps.push(`${message} ${what} ${name}${what === 'move' ? ` > ${to}` : ''}`)
            try {
              if (what === 'write') {
                await mkdir(path.dirname(at(name)), { recursive: true })
                await writeFile(at(name), value('A'))
              } else if (what === 'rm') await rm(at(name), { recursive: true, force: true })
              else if (what === 'mkdir') await mkdir(at(name), { recursive: true })
              else if (name !== to && !to.startsWith(`${name}/`) && !name.startsWith(`${to}/`) && existsSync(at(name))) {
                await rm(at(to), { recursive: true, force: true })
                await mkdir(path.dirname(at(to)), { recursive: true })
                await rename(at(name), at(to))
              }
            } catch {
              // A file where a folder should be; the agent goes on.
            }
          }
        })
      await agent('r1')
      if (random() < 0.6) await agent('r2')
      const mine = new Set<string>()
      if (person) {
        for (let n = 0; n < 1 + random() * 2; n++) {
          const name = pick(NAMES.filter((entry) => !['g', 'd', 'node_modules'].includes(entry)))
          const text = value('H')
          try {
            put(name, text)
            mine.add(text)
            steps.push(`person ${name}`)
          } catch {
            // Same.
          }
        }
      }
      const changed = tree()
      const wrong: string[] = []
      const bad = (what: string, now: unknown) => wrong.push(`${what}, seed ${seed}${big ? ' big' : ''}${person ? ' person' : ''}: ${steps.join('; ')}\n  before ${JSON.stringify(before)}\n  changed ${JSON.stringify(changed)}\n  now ${JSON.stringify(now)}`)
      const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other)
      const holds = (now: Record<string, string>, text: string) => Object.values(now).includes(text)

      const done = await undo('r1')
      const undone = tree()
      if (!person && !done.error && !done.left.length && !same(undone, before)) bad('said undone and was not', undone)
      for (const text of Object.values(changed)) if (mine.has(text) && !holds(undone, text)) bad(`lost ${text} of the person`, undone)
      if (done.undoId) {
        const back = await undo(done.undoId)
        const now = tree()
        if (back.left.length) bad(`put back left ${JSON.stringify(back.left)}`, now)
        if (!same(now, changed)) bad('put back is not what it was', now)
      }
      if (readdirSync(root, { recursive: true }).some((name) => String(name).includes('.sircode-'))) bad('a draft stayed', tree())
      return wrong
    } finally {
      cleanUp()
    }
  }

  test('undo says what it does, and put back returns exactly what was there', async () => {
    // Set SEEDS for a longer run. The named ones once went wrong.
    const last = Number(process.env.SEEDS) || 60
    const seeds = [...Array.from({ length: last }, (_, n) => n + 1), 315, 447, 577, 579]
    const wrong: string[] = []
    for (const seed of seeds) for (const big of [false, true]) for (const person of [false, true]) wrong.push(...(await sequence(seed, big, person)))
    expect(wrong.length ? `${wrong.length} wrong, first ones:\n${wrong.slice(0, 4).join('\n')}` : '').toBe('')
  }, 600_000)
})
