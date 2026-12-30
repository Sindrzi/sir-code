// What went, while a command ran, that nobody can bring back: files in folders
// that are not entered, and work that only git holds. What a command left may be
// the last copy of it. What tools make again and what git ignores is no loss.
//
// Before a command only the names in such a folder are noted. The system dates
// every change of a file (ctime) and nobody can set that date, so afterwards it
// tells what was written to.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { below, missing } from './fileStates.mjs'

/** Files git makes for a moment, or adds to by itself. */
const GIT_PASSING = /(?:^|\/)(?:[A-Z_]+_(?:HEAD|MSG|EDITMSG|MODE|RR)|AUTO_MERGE|config|gc\.(?:log|pid)|shallow|fsmonitor--daemon.*|[^/]+\.lock)$|^(?:logs|rebase-merge|rebase-apply|sequencer|rr-cache|branches|info\/refs|sharedindex)(?:\/|\.|$)/
/** What a dev server writes to and clears by itself. Without its state the database of the person is gone. */
const WRANGLER_PASSING = /^(?:tmp|state)\//
/** Not looked into: large, or somebody else's working copy. */
const GIT_APART = new Set(['objects', 'worktrees', 'modules', 'lfs', 'annex'])
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const SHA = /^[0-9a-f]{40,64}$/
const MAX_READ = 20 * 1024 * 1024
/** A folder read this shortly after it changed may have changed again under the same date. */
const GRAIN = 50
const MANY = 200

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const attempt = (act, otherwise = null) => {
  try {
    return act()
  } catch {
    return otherwise
  }
}

/** An object of git, which has its content for a name. */
const isObject = (inner) => /^objects\/(?!info\/)/.test(inner) && !/^(?:tmp_|maintenance)/.test(path.basename(inner))

/** Whether git's name for this content, of either kind, is one of those meant. */
const isBlob = (bytes, meant) => Boolean(bytes) && ['sha1', 'sha256'].some((kind) => meant(createHash(kind).update(`blob ${bytes.length}\0`).update(bytes).digest('hex')))

/** Work on the disk without a pause for each file is ten times quicker; others get their turn in between. */
function pacer(budget) {
  const end = Date.now() + budget
  let turn = Date.now()
  return async () => {
    if (Date.now() - turn > 8) {
      await new Promise((resolve) => setImmediate(resolve))
      turn = Date.now()
    }
    return Date.now() < end
  }
}

function git(repo, args, { env = {}, input = '' } = {}) {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...rest } = process.env
  return new Promise((resolve, reject) => {
    const { stdin } = execFile(
      'git',
      ['-c', 'core.fsmonitor=false', '--no-optional-locks', `--git-dir=${repo.dir}`, ...args],
      { cwd: repo.dir, windowsHide: true, timeout: 1_500, maxBuffer: 64 * 1024 * 1024, encoding: 'latin1', env: { ...rest, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', ...env } },
      (error, out) => (error ? reject(error) : resolve(out)),
    )
    // It may end before it read everything; that shows in its answer.
    stdin.on('error', () => {})
    stdin.end(input)
  })
}

/** The hashes of what git has under some names, in their order; null for one it does not have. */
async function hashesOf(repo, names) {
  const out = await git(repo, ['cat-file', '--batch'], { input: names.map((name) => `${name}\n`).join('') })
  const found = []
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf('\n', at)
    const size = out.slice(at, end).match(/^[0-9a-f]{40,64} \w+ (\d+)$/)?.[1]
    found.push(size ? sha(Buffer.from(out.slice(end + 1, end + 1 + Number(size)), 'latin1')) : null)
    at = end + 1 + (size ? Number(size) + 1 : 0)
  }
  return found
}

export function createLosses({ budget }) {
  /** By folder: the names in each folder inside it, read again only when its date changed. */
  const listed = new Map()
  /** Small files of git, by path. */
  const readings = new Map()
  let held = 0
  /** By repository: what commands staged. It is their own work, so nobody misses it. */
  const stagedByCommands = new Map()

  /** The names in a folder that is not entered. `whole` is false when there was no time for all of it. */
  async function inside(folder, id) {
    const at = Date.now()
    const old = listed.get(id)
    const dirs = new Map()
    const inTime = pacer(budget)
    let whole = true
    for (const queue = ['']; queue.length; ) {
      const inner = queue.pop()
      if (!(await inTime())) {
        whole = false
        break
      }
      const place = path.join(folder, inner)
      const date = attempt(() => lstatSync(place).ctimeMs)
      let entry = old?.get(inner)
      if (!entry || entry.date !== date || entry.read - date < GRAIN) {
        const read = Date.now()
        const children = attempt(() => readdirSync(place, { withFileTypes: true }))
        entry = { date, read, files: children?.filter((child) => child.isFile()).map((child) => child.name) ?? null, dirs: children?.filter((child) => child.isDirectory()).map((child) => child.name) ?? [] }
      }
      dirs.set(inner, entry)
      for (const name of entry.dirs) queue.push(inner ? `${inner}/${name}` : name)
    }
    if (listed.size > 500) listed.clear()
    listed.set(id, whole || !old ? dirs : new Map([...old, ...dirs]))
    return { at, isGit: path.basename(folder) === '.git', isWrangler: path.basename(folder) === '.wrangler', dirs, whole }
  }

  /** Goes through a folder again, null when it is gone. `lose` is called when content went, `keep` is told of each file that is as it was. */
  async function compare(before, folder, inTime, lose, keep) {
    let packed = false
    let objects = false
    const isRunning = before.isWrangler && folder && (!before.dirs.has('state') || attempt(() => lstatSync(path.join(folder, 'state')).isDirectory()))
    const gone = (inner) => {
      if (isRunning && WRANGLER_PASSING.test(inner)) return
      if (!before.isGit) lose()
      else if (isObject(inner)) objects = true
    }
    if (!before.whole && !before.isGit) lose()
    for (const [inner, entry] of before.dirs) {
      if (!(await inTime())) return lose()
      const place = folder && path.join(folder, inner)
      const date = place ? attempt(() => lstatSync(place).ctimeMs) : null
      if (!entry.files) {
        // Nobody could read it before.
        if (date === null || date > before.at) lose()
        continue
      }
      const names = date === null ? new Set() : date > before.at ? new Set(attempt(() => readdirSync(place), [])) : null
      if (names && before.isGit && inner === 'objects/pack') packed = [...names].some((name) => name.endsWith('.pack') && !entry.files.includes(name))
      for (const name of entry.files) {
        const file = inner ? `${inner}/${name}` : name
        const info = names && !names.has(name) ? null : attempt(() => lstatSync(path.join(place, name)))
        // Git dates an object anew when it is asked to store it again, but never writes to it.
        const isSame = before.isGit && info && !(info.mode & 0o222) && isObject(file)
        if (!info || (info.ctimeMs > before.at && !isSame)) gone(file)
        else keep(path.join(place, name), info.size)
      }
    }
    // Objects that git packed are in the new pack.
    if (objects && !packed) lose()
  }

  // --- Git ----------------------------------------------------------------

  /** The repository a `.git` stands for; a working copy of its own has its index elsewhere. */
  function repoAt(place, own) {
    const tree = path.dirname(place)
    let dir = place
    if (attempt(() => lstatSync(place).isFile())) {
      const to = attempt(() => readFileSync(place, 'utf8').match(/^gitdir: (.+)$/m)?.[1].trim())
      if (!to) return null
      dir = path.resolve(path.dirname(place), to)
      own = false
    }
    const common = attempt(() => path.resolve(dir, readFileSync(path.join(dir, 'commondir'), 'utf8').trim()), dir)
    return { dir, common, own, tree }
  }

  function readSmall(file) {
    const info = lstatSync(file)
    if (!info.isFile()) return null
    if (info.size > MAX_READ) return { h: `size-${info.size}-${info.mtimeMs}`, bytes: null }
    const print = [info.size, info.mtimeMs, info.ctimeMs, info.ino].join()
    const known = readings.get(file)
    if (known?.print === print && known.read - info.ctimeMs > GRAIN) return known
    const read = Date.now()
    const bytes = readFileSync(file)
    const entry = { print, read, bytes, h: sha(bytes), s: bytes.length }
    held += bytes.length
    if (readings.size > 5_000 || held > 4 * MAX_READ) {
      readings.clear()
      held = bytes.length
    }
    readings.set(file, entry)
    return entry
  }

  /** What a repository holds besides its objects. */
  function lookAtRepo(repo) {
    const files = new Map()
    let unread = false
    const reading = (act) => {
      try {
        return act()
      } catch (error) {
        unread ||= !missing(error)
        return null
      }
    }
    const read = (base, inner) => {
      const entry = reading(() => readSmall(path.join(base, inner)))
      if (entry) files.set(inner, entry)
    }
    const walk = (base, inner) => {
      for (const child of reading(() => readdirSync(path.join(base, inner), { withFileTypes: true })) ?? []) {
        const name = inner ? `${inner}/${child.name}` : child.name
        if (child.isFile()) read(base, name)
        else if (child.isDirectory() && !(GIT_APART.has(name))) walk(base, name)
      }
    }
    if (repo.own) walk(repo.dir, '')
    else {
      for (const name of ['packed-refs', 'refs/stash', 'logs/refs/stash']) read(repo.common, name)
      for (const name of ['HEAD', 'index']) read(repo.dir, name)
      walk(repo.common, 'refs')
    }
    const text = (name) => files.get(name)?.bytes?.toString('latin1') ?? ''
    const refs = new Map()
    for (const line of text('packed-refs').split('\n')) {
      const [id, name] = line.split(' ')
      if (name && SHA.test(id)) refs.set(name, id)
    }
    for (const name of files.keys()) if (name.startsWith('refs/') && SHA.test(text(name).trim())) refs.set(name, text(name).trim())
    const head = text('HEAD').trim()
    const stash = new Set(text('logs/refs/stash').split('\n').map((line) => line.split(' ')[1]).filter(Boolean))
    if (refs.has('refs/stash')) stash.add(refs.get('refs/stash'))
    // What a remote has is there still.
    const tips = new Set([...refs].filter(([name]) => !/^refs\/(?:remotes|prefetch|stash)/.test(name)).map(([, id]) => id))
    if (SHA.test(head)) tips.add(head)
    return { ...repo, files, unread, stash, tips, isRepo: SHA.test(head) || head.startsWith('ref: '), headId: SHA.test(head) ? head : (refs.get(head.slice(5)) ?? null) }
  }

  /**
   * Whether content that somebody else had only staged is nowhere any more.
   * `isMissed` judges a path, `kept` gives the hashes of what an undo has.
   */
  async function lostStaged(before, after, { isMissed, kept, byCommand }) {
    const [old, now] = [before.files.get('index'), after.files.get('index')]
    if (old?.h === now?.h) return false
    if (old && !old.bytes) return true
    const staged = new Map()
    if (old) {
      const own = stagedByCommands.get(before.dir)
      const folder = mkdtempSync(path.join(tmpdir(), 'sircode-index-'))
      try {
        const file = path.join(folder, 'index')
        writeFileSync(file, old.bytes, { mode: 0o600 })
        const raw = await git(after, ['diff-index', '--cached', '--raw', '--no-abbrev', '-z', before.headId ?? EMPTY_TREE], { env: { GIT_INDEX_FILE: file } })
        for (const [, mode, id, name] of raw.matchAll(/:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\0([^\0]*)\0/g)) {
          if (mode !== '160000' && !/^0+$/.test(id) && !own?.has(id)) staged.set(id, path.join(before.tree, Buffer.from(name, 'latin1').toString()))
        }
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }
    const there = now ? [...(await git(after, ['ls-files', '-s', '-z'])).matchAll(/(?:^|\0)\d+ ([0-9a-f]+) /g)].map(([, id]) => id) : []
    if (byCommand) stagedByCommands.set(before.dir, new Set(there.filter((id) => !staged.has(id))))
    for (const id of there) staged.delete(id)
    if (!staged.size) return false
    const reached = await git(after, ['rev-list', '--objects', '--no-object-names', '--all', '--reflog', 'HEAD', ...(before.headId ? ['--not', before.headId] : [])])
    for (const id of reached.split('\n')) staged.delete(id)
    for (const [id, file] of staged) if (!(await isMissed(file, before.tree))) staged.delete(id)
    if (!staged.size) return false
    const known = await kept()
    return (await hashesOf(after, [...staged.keys()])).some((h) => !known.has(h))
  }

  /** `lose` as in `compare`; `how` as in `lostStaged`. */
  async function compareRepo(before, place, lose, how) {
    const after = lookAtRepo(place ? { ...before, dir: place, common: before.common === before.dir ? place : before.common } : before)
    // What nobody could read before is unknown.
    if (before.unread && !after.unread) return lose()
    const went = [...before.files].filter(([name, { h }]) => after.files.get(name)?.h !== h).map(([name]) => name)
    if (!went.length && before.files.size === after.files.size) return
    if (went.some((name) => !GIT_PASSING.test(name) && !/^(?:HEAD|index|packed-refs|refs\/.*)$/.test(name))) return lose()
    if ((went.length && !before.isRepo) || [...before.stash].some((id) => !after.stash.has(id))) return lose()
    try {
      const gone = [...before.tips].filter((id) => !after.tips.has(id))
      if (gone.length && (await git(after, ['rev-list', '--max-count=1', ...gone, '--not', '--all', '--reflog', 'HEAD'])).trim()) return lose()
      if (await lostStaged(before, after, how)) lose()
    } catch {
      // Without an answer nobody knows.
      lose()
    }
  }

  /** The nearest `.git` of a folder or one above it. */
  function placeAbove(folder) {
    for (let at = folder; ; at = path.dirname(at)) {
      const place = path.join(at, '.git')
      if (attempt(() => lstatSync(place))) return place
      if (path.dirname(at) === at) return null
    }
  }

  /** The repositories in and around a folder. `places` are every `.git` a look found. */
  function reposOf(top, places) {
    const found = places.slice(0, 20).map((place) => repoAt(place, true))
    const around = places.some((place) => path.dirname(place) === top) ? null : placeAbove(path.dirname(top))
    if (around) found.push(repoAt(around, false))
    return found.filter(Boolean).map(lookAtRepo)
  }

  /**
   * Says whether git has some content, for the repository of `file`: in the last
   * commit, or in what was committed or stashed after `from`.
   */
  function inGit(from) {
    const lists = new Map()
    return async (file, bytes) => {
      const place = placeAbove(path.dirname(file))
      const repo = place && repoAt(place, false)
      if (!repo) return false
      if (!lists.has(place)) {
        const since = `--since=${Math.floor(from / 1000) - 60}`
        const asked = [['ls-tree', '-r', 'HEAD'], ['rev-list', '--objects', '--no-object-names', '--all', '--reflog', since]]
        lists.set(place, Promise.all(asked.map((args) => git(repo, args).catch(() => ''))).then((out) => new Set(out.join('\n').match(/\b[0-9a-f]{40,64}\b/g))))
      }
      const known = await lists.get(place)
      return known.size > 0 && isBlob(bytes ?? attempt(() => (lstatSync(file).size > MAX_READ ? null : readFileSync(file))), (id) => known.has(id))
    }
  }

  /** Whether the last commit had what a file held then. */
  async function wasCommitted(repos, file, { h }) {
    const repo = repos.filter((one) => one.headId && below(one.tree, file)).sort((a, b) => b.tree.length - a.tree.length)[0]
    if (!repo || /\n/.test(file)) return false
    const [had] = await hashesOf(repo, [`${repo.headId}:${path.relative(repo.tree, file).split(path.sep).join('/')}`]).catch(() => [])
    return had === h
  }

  /**
   * What went since a look. `units` are the folders that were not entered, as
   * { inside, place, now }, `now` being where each is, null when it is gone.
   * `lost`: whatever was made until now may hold it. `there` are the files that
   * are as they were, by size. `how` as in `lostStaged`.
   */
  async function since(units, repos, how) {
    const found = { lost: false, there: new Map() }
    const lose = () => void (found.lost = true)
    const keep = (file, size) => {
      const files = found.there.get(size)
      if (!files) found.there.set(size, [file])
      else if (files.length <= MANY) files.push(file)
    }
    const inTime = pacer(budget)
    const seen = new Set()
    for (const { inside: before, place, now } of units) {
      await compare(before, now, inTime, lose, keep)
      const repo = repos.find((one) => one.own && one.dir === place)
      if (!repo) continue
      seen.add(repo)
      if (now) await compareRepo(repo, now, lose, how)
      else lose()
    }
    for (const repo of repos) if (!seen.has(repo)) await compareRepo(repo, null, lose, how)
    return found
  }

  return { inside, reposOf, since, inGit, wasCommitted, MANY }
}
