// Random commands, moves and edits by a person, then an undo nobody ticked
// anything in: content that was there before the reply, or that somebody else
// wrote, is still on the disk. UNDO_SEEDS runs more of them than the suite does.
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, chownSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

// @ts-expect-error plain ESM module of the desktop service
import { createCheckpoints, recording, writeFile } from '../electron/checkpoints.mjs'

const SEEDS = Number(process.env.UNDO_SEEDS) || 40
const FIRST = Number(process.env.UNDO_FIRST) || 1
const ids = process as unknown as { getuid?(): number; seteuid(id: number): void }
const isRoot = ids.getuid?.() === 0
const NOBODY = 65534

/** The same numbers for the same seed. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** Opens the folders a round has closed, inside others too; returns what closes them again. */
const reopen = (folder: string): (() => void) => {
  const closed: [string, number][] = []
  const visit = (at: string) => {
    const mode = lstatSync(at).mode & 0o7777
    if ((mode & 0o700) !== 0o700) {
      chmodSync(at, mode | 0o700)
      closed.push([at, mode])
    }
    for (const entry of readdirSync(at, { withFileTypes: true })) if (entry.isDirectory()) visit(path.join(at, entry.name))
  }
  visit(folder)
  return () => closed.reverse().forEach(([at, mode]) => chmodSync(at, mode))
}

async function round(seed: number) {
  const next = random(seed)
  const pick = <T,>(list: T[]): T => list[Math.floor(next() * list.length)]
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-random-undo-')))
  const root = path.join(dir, 'repo')
  const away = path.join(dir, 'away')
  const store = path.join(dir, 'store')
  const steps: string[] = []
  let words = 0
  const word = (who: string) => `<${who}${++words}>`
  const put = (file: string, content: string) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  /** Everything on the disk but the store, whatever the permissions say. */
  const walk = (folder: string, found: string[] = []): string[] => {
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name)
      if (file === store) continue
      found.push(file)
      if (lstatSync(file).isDirectory()) walk(file, found)
    }
    return found
  }
  const asRoot = <T,>(work: () => T): T => {
    // The administrator reads a closed folder as it is; anyone else opens it for the look.
    if (isRoot) ids.seteuid(0)
    const close = isRoot ? () => {} : reopen(dir)
    try {
      return work()
    } finally {
      close()
      if (isRoot) ids.seteuid(NOBODY)
    }
  }
  const spawnGit = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'latin1', env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' } })
  const git = (cwd: string, ...args: string[]) => spawnGit(cwd, ...args).stdout ?? ''
  const wordsIn = (text: string) => text.match(/<\w+>/g) ?? []
  /** What a file says, also when it is packed. */
  const said = (file: string) => {
    const bytes = readFileSync(file)
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes.toString('utf8')
    try {
      return gunzipSync(bytes).toString('utf8')
    } catch {
      // Something was put behind it; what is packed counts as gone.
      return bytes.toString('utf8')
    }
  }
  /** What git gives back when asked: commits, the stash (a merge, so -m) and what is staged. */
  const inGit = (place: string) => {
    if (!isReal || !existsSync(path.join(place, 'objects'))) return []
    const at = ['--git-dir', place]
    const all = spawnGit(dir, ...at, 'log', '--all', '--reflog', '-m', '-p', '--text')
    if (all.status === 0) return wordsIn(all.stdout + git(dir, ...at, 'diff', '--cached', '--text'))
    // Something in it is damaged: what the rest leads to is there still.
    const small = walk(place).filter((file) => !path.relative(place, file).startsWith('objects') && lstatSync(file).isFile())
    const tips = new Set(small.flatMap((file) => readFileSync(file, 'latin1').match(/\b[0-9a-f]{40}\b/g) ?? []))
    const staged = [...git(dir, ...at, 'ls-files', '-s').matchAll(/^\d+ ([0-9a-f]{40})/gm)].map(([, id]) => id)
    return [...tips, ...staged].flatMap((id) => {
      if (git(dir, ...at, 'cat-file', '-t', id).trim() !== 'commit') return wordsIn(git(dir, ...at, 'cat-file', '-p', id))
      const commits = git(dir, ...at, 'rev-list', id).split('\n').filter(Boolean)
      return [...new Set([id, ...commits])].flatMap((commit) => [...git(dir, ...at, 'ls-tree', '-r', commit).matchAll(/blob ([0-9a-f]{40})/g)].flatMap(([, blob]) => wordsIn(git(dir, ...at, 'cat-file', '-p', blob))))
    })
  }
  /** What tools make again and what git ignores, so nobody misses it. */
  const isIgnored = (file: string) => path.relative(root, file).split(path.sep).slice(0, -1).some((name) => ['node_modules', 'dist', 'build'].includes(name))
  const contents = (all = true) => asRoot(() => new Set(walk(dir).filter((file) => all || !isIgnored(file)).flatMap((file) => (lstatSync(file).isFile() ? wordsIn(said(file)) : lstatSync(file).isDirectory() && existsSync(path.join(file, 'HEAD')) ? inGit(file) : []))))
  /** Texts that stood in such a folder at some time: a copy of one is no more missed than the first. */
  const madeAgain = new Set<string>()
  const noteMadeAgain = () => asRoot(() => {
    for (const file of walk(root)) if (isIgnored(file) && lstatSync(file).isFile()) for (const one of wordsIn(said(file))) madeAgain.add(one)
  })
  /** Half of the seeds have a repository that git can use, a quarter have none. */
  const isReal = next() < 0.5
  const hasGit = isReal || next() < 0.5
  const inRepo = (kind: 'file' | 'dir') => asRoot(() => walk(root).filter((file) => !(isReal && file.includes('.git/'))).filter((file) => (kind === 'dir' ? lstatSync(file).isDirectory() : lstatSync(file).isFile())))
  const names = ['a', 'b', 'c', 'd/a', 'd/e/b', 'f/c', '.env', 'x.pem', 'dist', 'build', 'vendor', 'old', 'git-backup']
  // Without its HEAD or config git cannot read a repository, though nothing in it is lost.
  const SKIPPED = ['.git', 'node_modules', 'f/node_modules', 'dist', 'build', ...(hasGit ? [] : ['vendor', 'vendor', 'vendor'])]
  const inSkipped = () => asRoot(() => pick(walk(pick(SKIPPED.map((name) => path.join(root, name)).filter((folder) => existsSync(folder) && lstatSync(folder).isDirectory()))).filter((file) => lstatSync(file).isFile() && !(isReal && /\.git\/(?:HEAD|config)$/.test(file)))))
  /** What no undo can bring back: too large, a secret, or in a folder that is not entered. */
  const unkept = () => pick([path.join(root, 'd/large'), path.join(root, 'd/.env'), inSkipped()])
  const spoil = (file: string) => (next() < 0.5 ? rmSync(file) : writeFileSync(file, word('agent')))
  /** What was taken from a place that still has it, until a later command or the person destroys that. */
  const taken: (() => void)[] = []
  const spoilNowOrLater = (file: string) => {
    if (next() < 0.5) spoil(file)
    else taken.push(() => spoil(file))
  }
  const place = () => path.join(root, pick(names))
  /** Files that may hold a last copy; an edit that keeps it goes there more often. */
  const holders: string[] = []
  const holding = (file: string) => (holders.push(file), file)

  const acts: Record<string, () => void> = {
    write: () => put(place(), word('agent')),
    edit: () => writeFileSync(pick(inRepo('file')), word('agent')),
    'edit and keep': () => {
      const known = holders.filter((one) => existsSync(one) && lstatSync(one).isFile())
      const file = pick(known.length && next() < 0.7 ? known : inRepo('file'))
      const content = readFileSync(file)
      writeFileSync(file, next() < 0.5 ? Buffer.concat([content, Buffer.from(word('agent'))]) : Buffer.concat([Buffer.from(word('agent')), content]))
    },
    remove: () => rmSync(pick(inRepo('file'))),
    'remove a folder': () => rmSync(pick(inRepo('dir')), { recursive: true }),
    move: () => renameSync(pick(inRepo('file')), place()),
    'move a folder': () => renameSync(pick(inRepo('dir')), place()),
    'move a skipped folder': () => renameSync(path.join(root, pick(['.git', 'node_modules', 'dist', 'build', 'vendor'])), pick([place(), path.join(away, `out${words++}`)])),
    'copy a skipped folder': () => {
      // With git, vendor is a folder like any other: what a command moves into it from outside,
      // rewrites and copies on, all in one go, nobody can tell from its own work.
      const from = path.join(root, pick(['.git', 'node_modules', 'dist', ...(hasGit ? [] : ['vendor'])]))
      const to = path.join(root, `copy${words++}`)
      cpSync(from, to, { recursive: true })
      if (next() < 0.5) rmSync(from, { recursive: true })
    },
    copy: () => cpSync(pick(inRepo('file')), place(), { preserveTimestamps: next() < 0.5 }),
    'copy out of a skipped folder': () => {
      const from = inSkipped()
      cpSync(from, holding(place()))
      spoilNowOrLater(from)
    },
    'change in a skipped folder': () => spoil(inSkipped()),
    'pack and remove': () => {
      const from = pick([unkept(), pick(inRepo('file'))])
      writeFileSync(path.join(root, `${words++}.gz`), gzipSync(readFileSync(from)))
      spoilNowOrLater(from)
    },
    'put into another and remove': () => {
      const from = unkept()
      const content = readFileSync(from)
      if (next() < 0.5) put(holding(place()), `${word('agent')}${content}`)
      else appendFileSync(holding(pick(inRepo('file'))), content)
      spoilNowOrLater(from)
    },
    'destroy what was taken': () => pick(taken)(),
    'move in over a file and edit': () => {
      const to = pick(inRepo('file'))
      renameSync(path.join(away, pick(readdirSync(away))), to)
      appendFileSync(to, word('agent'))
    },
    'stash pop': () => {
      if (!isReal || !git(root, 'stash', 'list')) throw new Error()
      git(root, 'stash', 'pop')
      holding(path.join(root, 'stashed')), holding(path.join(root, 'a'))
    },
    'stash apply': () => {
      if (!isReal || !git(root, 'stash', 'list')) throw new Error()
      git(root, 'stash', 'apply')
      holding(path.join(root, 'stashed')), holding(path.join(root, 'a'))
      taken.push(() => void git(root, 'stash', 'drop'))
    },
    'stash show': () => {
      if (!isReal || !git(root, 'stash', 'list')) throw new Error()
      put(holding(place()), git(root, 'stash', 'show', '-p'))
      taken.push(() => void git(root, 'stash', 'drop'))
    },
    'stash drop': () => {
      if (!isReal || !git(root, 'stash', 'list')) throw new Error()
      git(root, 'stash', 'drop')
    },
    'git changes': () => {
      if (!isReal) throw new Error()
      git(root, ...pick([['stash', '-u'], ['stash', 'drop'], ['add', '-A'], ['commit', '-am', 'x'], ['reset', '--hard'], ['checkout', '-f', 'side'], ['checkout', '.']]))
    },
    'move in': () => renameSync(path.join(away, pick(readdirSync(away))), place()),
    shut: () => chmodSync(pick(inRepo('dir')), 0),
    open: () => chmodSync(pick(inRepo('dir')), 0o755),
    'link for a folder': () => {
      const folder = pick(inRepo('dir'))
      rmSync(folder, { recursive: true })
      // In a copied repository git would follow a circle of links for ever.
      const isInCopy = isReal && folder.split(path.sep).some((_, at, parts) => existsSync(path.join(parts.slice(0, at + 1).join(path.sep) || path.sep, 'objects')))
      symlinkSync(pick(isInCopy ? ['nowhere'] : [away, root, 'nowhere']), folder)
    },
    'break the store': () => existsSync(path.join(store, 'content')) && chmodSync(path.join(store, 'content'), 0o500),
    'mend the store': () => existsSync(path.join(store, 'content')) && chmodSync(path.join(store, 'content'), 0o700),
  }
  // What a last copy comes from, and an edit that keeps it, more often.
  const pool = [...Object.keys(acts), ...['stash pop', 'stash pop', 'stash show', 'put into another and remove', 'destroy what was taken', 'edit and keep', 'edit and keep', 'edit and keep']]
  const act = (name: string) => {
    noteMadeAgain()
    try {
      acts[name]()
      steps.push(name)
    } catch (error) {
      steps.push(`${name}: ${(error as { code?: string }).code ?? 'nothing there'}`)
    }
  }
  const person = () => {
    try {
      const file = pick([place, () => pick(inRepo('file')), inSkipped])()
      const mine = word('person')
      put(file, mine)
      steps.push(`person writes ${path.relative(root, file)}`)
      return isIgnored(file) ? [] : [mine]
    } catch {
      return []
    }
  }

  for (const name of ['a', 'b', 'd/a', 'd/e/b', 'f/c', 'd/.env', ...(hasGit && !isReal ? ['.git/HEAD', '.git/objects/x'] : []), 'node_modules/m/i', 'f/node_modules/n', 'dist/o', 'build/p', 'vendor/q', 'vendor/r']) put(path.join(root, name), word('old'))
  put(path.join(root, 'd/large'), word('old').padEnd(3_000, '.'))
  if (next() < 0.5) put(path.join(root, '.gitignore'), 'build/\n')
  if (isReal) {
    git(root, 'init', '-q', '-b', 'main')
    git(root, 'add', 'a', 'b', 'd/a')
    git(root, 'commit', '-qm', 'first')
    git(root, 'checkout', '-qb', 'side')
    put(path.join(root, 'b'), word('old'))
    git(root, 'commit', '-qam', 'side')
    git(root, 'checkout', '-q', 'main')
    put(path.join(root, 'a'), word('old'))
    put(path.join(root, 'stashed'), word('old'))
    git(root, 'add', 'stashed')
    git(root, 'stash')
    if (next() < 0.5) {
      put(path.join(root, 'a'), word('old'))
      git(root, 'add', 'a')
      put(path.join(root, 'a'), word('old'))
    }
  }
  for (const name of ['one', 'two/x', 'three']) put(path.join(away, name), word('old'))
  if (isRoot) {
    chownSync(dir, NOBODY, NOBODY)
    for (const file of walk(dir)) chownSync(file, NOBODY, NOBODY)
    ids.seteuid(NOBODY)
  }
  try {
    const kept = createCheckpoints({ dir: store, limits: { file: 2_000 } })
    const before = new Map<string, Set<string>>()
    const theirs: string[] = []
    const replies = ['m1', 'm2', 'm3'].slice(0, 1 + Math.floor(next() * 3))
    for (const message of replies) {
      before.set(message, contents(false))
      const recorder = kept.recorder({ chat: 'chat', message }, root)
      for (let commands = 1 + Math.floor(next() * 3); commands; commands--) {
        steps.push(message)
        const watch = await recorder.command()
        if (taken.length && next() < 0.3) act('destroy what was taken')
        for (let count = 1 + Math.floor(next() * 3); count; count--) act(pick(pool))
        if (next() < 0.15) await recording(recorder, () => writeFile(path.join(root, 'tool'), word('agent'))).catch(() => {})
        if (next() < 0.15) await kept.list('chat')
        if (next() < 0.4) act(pick(pool))
        await watch.end()
        // A command of the person's own, or an edit; nobody is quicker than the clock of the disk.
        await new Promise((resolve) => setTimeout(resolve, 20))
        if (next() < 0.2) steps.push('by hand:'), act(pick(['destroy what was taken', 'stash drop', 'stash apply', 'change in a skipped folder', 'remove', 'edit', 'git changes']))
        if (next() < 0.3) theirs.push(...person())
      }
    }
    if (next() < 0.5) act('mend the store')
    let undoOf: string = pick(replies)
    const here = contents()
    noteMadeAgain()
    const precious = [...here].filter((one) => !madeAgain.has(one)).filter((one) => before.get(undoOf)!.has(one) || theirs.includes(one))
    const lost = () => {
      const now = contents()
      return precious.filter((one) => !now.has(one))
    }
    const undone = await kept.restore('chat', undoOf)
    const missing = lost()
    if (missing.length) {
      // Part of a file was put into another one, then a person changed the first
      // place. That place is left alone and stays on the list; a tick returns it.
      const { items = [] } = await kept.restore('chat', undoOf, { dryRun: true })
      const files = items.filter((item: { status: string; reason?: string }) => item.status === 'conflict' && item.reason === 'changed')
      if (files.length) await kept.restore('chat', undoOf, { files })
      const now = contents()
      expect({ seed, steps, undoOf, lost: missing.filter((one) => !now.has(one)) }).toEqual({ seed, steps, undoOf, lost: [] })
      return undone.done?.length ?? 0
    }
    if (undone.undoId) {
      undoOf = undone.undoId
      await kept.restore('chat', undoOf)
      expect({ seed, steps, undoOf, lost: lost() }).toEqual({ seed, steps, undoOf, lost: [] })
    }
    return undone.done?.length ?? 0
  } finally {
    if (isRoot) ids.seteuid(0)
    // A closed folder cannot be emptied, and only the administrator may do it as it is.
    else reopen(dir)
    rmSync(dir, { recursive: true, force: true })
  }
}

test(`${SEEDS} random undos lose nothing that was there before or that somebody else wrote`, async () => {
  if (process.platform === 'win32') return
  let done = 0
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) done += await round(seed)
  // An undo that did nothing would lose nothing either.
  expect(done).toBeGreaterThan(SEEDS / 3)
}, 600_000)
