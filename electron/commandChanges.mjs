// What commands do to a chat's folder. A command writes past the functions of
// checkpoints.mjs, so the folder is looked at before and after it runs.
//
// While a command runs, what its folder held at the last look is kept here.
// The next look, when a command starts or ends or an undo is asked for,
// credits the difference to the commands that ran meanwhile. A tool or an
// undo that writes in between says so, and what it wrote is not theirs.
//
// An undo deletes what a command made, so "made" has to be proven: the path was
// absent at the last look, and the file is younger than that look. What was not
// seen is unknown, not absent; that is marked `unsure`. And when something went
// that nobody can bring back (see losses.mjs), all that commands made until then
// may hold the last copy of it. The journal says so, also when no file changed;
// what follows from it is worked out at the undo (`fold` in checkpoints.mjs).
// An undo leaves all of that alone unless the person decides.

import * as fs from 'node:fs/promises'
import path from 'node:path'

import { below, GENERATED, isMadeAgain, keyOf, MADE_AGAIN, missing, NONE, same, SCRATCH } from './fileStates.mjs'
import { createLosses } from './losses.mjs'
import { ignoreRules, isIgnored } from './mention-rules.mjs'

/** Also names people give to folders of their own, so in a git repository only when git ignores them. */
const APART_IF_IGNORED = new Set(['target', 'build', 'out', 'coverage', 'vendor'])
/** Folders a look does not enter: made again by a program, or git's own. They are known as a whole. */
const APART = new Set(['.git', ...GENERATED, ...[...MADE_AGAIN].filter((name) => !APART_IF_IGNORED.has(name))])
/** A file changed this shortly before it was read may change again and keep its times. */
const CLOCK_GRAIN = 2_000
/** Files are dated by a clock that runs up to a tick behind; after this, a new file is younger than the look. */
const TICK = 20

/** There is something here or above that no look could read. */
const UNSEEN = { k: 'other', why: 'unseen' }
/** A name that is not text comes with this letter, and leads nowhere. */
const BROKEN = '\ufffd'

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const isSpecial = (state) => state.k === 'other' && state.why === 'special'
/** Content that a look knows to be there, but not what it is. */
const isOpaque = (state) => state.k === 'tree' || (state.k === 'other' && !isSpecial(state))

/** Does `act` for each of a list, some at a time. */
async function eachOf(list, some, act) {
  for (let at = 0; at < list.length; at += some) await Promise.all(list.slice(at, at + some).map(act))
}

/** What a look found at a path; unknown when something above it could not be entered. */
function heldAt(found, file) {
  const entry = found.get(keyOf(file))
  if (entry) return entry[1]
  for (let at = path.dirname(file); ; at = path.dirname(at)) {
    const above = found.get(keyOf(at))
    if (above) return isOpaque(above[1]) ? UNSEEN : NONE
    if (path.dirname(at) === at) return NONE
  }
}

/** What differs between two looks, as [path, before, after]. */
function differences(old, next, before = old) {
  const places = (side) => new Map([...side.values()].filter(([, state]) => state.k === 'tree').map(([file, state]) => [state.id, keyOf(file)]))
  const [from, to] = [places(old), places(next)]
  const moved = ({ id }) => from.has(id) && to.has(id) && from.get(id) !== to.get(id)
  const found = []
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const [file] = next.get(key) ?? old.get(key)
    const [b, a] = [heldAt(before, file), heldAt(next, file)]
    if (same(b, a) || (b.k === 'other' && a.k === 'other') || (isSpecial(b) && a.k === 'none') || (b.k === 'none' && isSpecial(a))) continue
    // A folder that is not entered counts when it moved or went, not when it was made or made anew.
    if (a.k === 'tree' && ['none', 'tree', 'other'].includes(b.k) && !moved(a) && !(b.k === 'tree' && moved(b))) continue
    found.push([file, b, a])
  }
  return found
}

/**
 * `look`, `whole`, `holding`, `journalOf`, `inTurn` and `tell` are those of the
 * checkpoints this belongs to; `copied` names the contents known to be stored.
 */
export function createCommandChanges({ limit, now, tick, log, ours, look, whole, holding, copied, fits, startsWith, maxHashed, journalOf, inTurn, tell, knownUnits, ended, statesOf }) {
  /** By path: `state` is every file at the last look, null when it is not known; `at` is when that was. */
  const folders = new Map()
  const watches = new Set()
  /** Folders no command runs in now, as they were last seen: what went since then counts too. */
  const past = new Map()
  /** Looks that a command did not wait for; they make the next one quick. */
  const warming = new Map()
  /** What files held when they were read, while their size and times stand. */
  const remembered = new Map()
  /** Folders that were not entered, by id: they stay whole under any name. */
  const units = new Set()
  const losses = createLosses({ budget: limit.wait / 3 })

  const failed = (error) => log(`command changes not kept: ${error?.code ?? error?.message ?? error}`)

  /** Waits for `work`, but not for longer than a command may be held up; says whether it was in time. */
  async function within(work) {
    let timer
    const late = new Promise((resolve) => (timer = setTimeout(() => resolve(false), limit.wait)))
    return Promise.race([work.then(() => true), late]).finally(() => clearTimeout(timer))
  }

  // --- A look -------------------------------------------------------------

  /** What a file holds, read again only when it was touched. Throws when its content cannot be stored. */
  async function glance(file, info, hold) {
    const key = keyOf(file)
    const print = [info.size, info.mtimeMs, info.ctimeMs, info.ino, info.mode, look.secretsKnown()].join()
    const known = remembered.get(key)
    if (known?.print === print) {
      if (known.state.secret || !fits(known.state)) return known.state
      hold(known.state.h)
      if (copied.has(known.state.h)) return known.state
    }
    const at = Date.now()
    const state = { ...(await look(file, hold, true)), i: info.ino }
    if (remembered.size > 100_000) remembered.clear()
    if (state.k === 'file' && at - info.ctimeMs > CLOCK_GRAIN) remembered.set(key, { print, state })
    else remembered.delete(key)
    return state
  }

  /** What git ignores in the repository around `top`, read as far as it is asked for; null outside of one. */
  async function ignoring(top) {
    let repo = top
    // A link to nowhere is no repository.
    while (!(await fs.stat(path.join(repo, '.git')).catch(() => null))) {
      if (path.dirname(repo) === repo) return null
      repo = path.dirname(repo)
    }
    const read = new Map()
    const inside = (file) => path.relative(repo, file).split(path.sep).join('/')
    const rulesOf = (folder) => {
      if (!read.has(folder)) {
        const above = folder === repo ? Promise.resolve([]) : rulesOf(path.dirname(folder))
        read.set(folder, Promise.all([above, fs.readFile(path.join(folder, '.gitignore'), 'utf8').catch(() => '')]).then(([rules, text]) => [...rules, ...ignoreRules(text, inside(folder))]))
      }
      return read.get(folder)
    }
    return async (file, isFolder = true) => {
      for (let at = file; at !== repo && below(repo, at); at = path.dirname(at)) if (isIgnored(await rulesOf(path.dirname(at)), inside(at), isFolder || at !== file)) return true
      return false
    }
  }

  /**
   * Whether anybody misses what a path of `top` held: not the app's own, nor what
   * tools make again. What git ignores is missed only when it is a file by itself
   * that is `gone`: not one in an ignored folder or that was `changed`, nor a `folder`.
   */
  async function isMissed(file, top, what = 'changed') {
    if (ours(file) || SCRATCH.test(file) || (await isMadeAgain(top, file, what === 'folder'))) return false
    const ignores = await ignoring(path.dirname(file))
    return !(await (what === 'gone' ? ignores?.(path.dirname(file)) : ignores?.(file, what === 'folder')))
  }
  const withNames = async (top, folder, unit) => ((await isMissed(folder, top, 'folder')) ? { ...unit, inside: await losses.inside(folder, unit.id) } : unit)

  /**
   * Every path in a folder, by key, with the content of files kept. Null when
   * that is over the limits. `prior` is an earlier look: a folder that was
   * entered then is entered again. Throws when contents cannot be stored.
   */
  async function survey(top, hold, prior = null) {
    const found = new Map()
    const add = (file, state) => found.set(keyOf(file), [file, state])
    const info = await fs.lstat(top).catch((error) => {
      if (missing(error)) return null
      throw error
    })
    if (!info?.isDirectory()) {
      if (info) add(top, await look(top))
      return found
    }
    let ignored
    const apart = async (folder, name, state) => {
      if (prior?.get(keyOf(folder))?.[1].k === 'dir') return false
      if (APART.has(name) || units.has(state.id)) return true
      if (!APART_IF_IGNORED.has(name)) return false
      const ignores = await (ignored ??= ignoring(top))
      return ignores ? ignores(folder) : true
    }
    add(top, { k: 'dir' })
    const files = []
    const apartFrom = []
    const full = () => found.size + files.length > limit.entries
    for (let level = [top]; level.length && !full(); ) {
      const next = []
      await eachOf(level, 64, async (folder) => {
        if (full()) return
        const children = await fs.readdir(folder, { withFileTypes: true }).catch((error) => {
          if (!missing(error)) add(folder, UNSEEN)
          return []
        })
        for (const child of children) {
          const file = path.join(folder, child.name)
          if (ours(file)) continue
          if (!child.isDirectory()) {
            files.push(file)
            continue
          }
          if (SCRATCH.test(file)) {
            if (child.name === '.sircode') next.push(file)
            continue
          }
          const unit = await whole(file).catch((error) => (missing(error) && !child.name.includes(BROKEN) ? null : UNSEEN))
          if (!unit) continue
          if (unit.k === 'tree' && !(await apart(file, child.name, unit))) {
            add(file, { k: 'dir' })
            next.push(file)
            continue
          }
          if (unit.k === 'tree') units.add(unit.id)
          if (unit.k === 'tree') apartFrom.push([file, unit])
          add(file, unit)
        }
      })
      level = next
    }
    if (full()) return null
    let bytes = 0
    let all = 0
    const infos = []
    await eachOf(files, 64, async (file) => {
      const info = await fs.lstat(file).catch((error) => {
        if (!missing(error) || path.basename(file).includes(BROKEN)) add(file, UNSEEN)
      })
      if (!info) return
      infos.push([file, info])
      if (info.isFile() && info.size <= limit.file) bytes += info.size
      if (info.isFile() && info.size <= maxHashed) all += info.size
    })
    if (bytes > limit.tree || all > limit.hashed) return null
    const read = async ([file, info]) => {
      const state = await glance(file, info, hold)
      if (state.k !== 'none') add(file, state)
    }
    // Secrets first, so that a copy of one under another name is known for what it is.
    const [secret, plain] = [true, false].map((side) => infos.filter(([file]) => look.isSecretName(file) === side))
    // Fewer at once than above: here whole files are in memory.
    for (const list of [secret, plain]) await eachOf(list, 16, read)
    for (const [file, unit] of apartFrom) add(file, await withNames(top, file, unit))
    found.repos = losses.reposOf(top, [...apartFrom, ...files.map((file) => [file])].map(([file]) => file).filter((file) => path.basename(file) === '.git'))
    return found
  }

  /** Whether looks at `top` see this path; `found` is what one of them saw. */
  function sees(top, found, file) {
    if (keyOf(file) === keyOf(top)) return true
    if (!below(keyOf(top), keyOf(file)) || ours(file) || SCRATCH.test(file)) return false
    for (let at = path.dirname(file); at.length > top.length; at = path.dirname(at)) {
      const above = found.get(keyOf(at))?.[1].k
      if (above === 'tree' || (!above && APART.has(path.basename(at)))) return false
    }
    return true
  }

  // --- Whose work it is ---------------------------------------------------

  /** The commands that started from this folder, by their reply. */
  function membersOf(folder) {
    const members = new Map()
    for (const watch of watches) if (watch.folder === folder) members.set(watch.who, [...(members.get(watch.who) ?? []), watch])
    return members
  }

  /**
   * What went since the last look that nobody can bring back, as losses.mjs says it.
   * `next` is the new look, or null when only the changes are known. `byCommand`:
   * commands ran since.
   */
  async function lostSince(folder, changes, next, byCommand) {
    const held = [...folder.state.values()]
    const repos = folder.state.repos ?? []
    const places = next && new Map([...next.values()].filter(([, state]) => state.k === 'tree').map(([file, state]) => [state.id, file]))
    const units = []
    for (const [file, state] of held) {
      if (state.k !== 'tree' || !state.inside) continue
      const now = places ? (places.get(state.id) ?? null) : same(await whole(file).catch(() => null), state) ? file : null
      units.push({ inside: state.inside, place: file, now })
    }
    const isKept = (state) => state?.k === 'file' && fits(state) && !state.secret
    const kept = async () => new Set([...held.map(([, state]) => state), ...(await Promise.all([...folder.last.keys()].map(statesOf))).flat()].filter(isKept).map(({ h }) => h))
    const found = await losses.since(units, repos, { isMissed, kept, byCommand })
    const changed = new Map(changes.map(([file, , a]) => [keyOf(file), a]))
    // A folder nobody could read may have been opened, emptied and shut again.
    for (const [file, state] of held) {
      if (found.lost || !isOpaque(state) || state.k === 'tree') continue
      const info = await fs.lstat(file).catch(() => null)
      const now = next ? heldAt(next, file) : (changed.get(keyOf(file)) ?? state)
      found.lost = !info || info.ctimeMs > folder.at || now.k !== 'other'
    }
    const there = new Set([...held.filter(([file]) => !changed.has(keyOf(file))).map(([, state]) => state.h), ...changes.map(([, , a]) => a.h)])
    for (const [file, b, a] of changes) {
      if (found.lost || b.k !== 'file' || isKept(b) || there.has(b.h) || !(await isMissed(file, folder.top, a.k === 'none' ? 'gone' : 'changed'))) continue
      // What was only added to is still in there.
      found.lost = !(a.k === 'file' && (await startsWith(file, b).catch(() => false))) && !(await losses.wasCommitted(repos, file, b))
    }
    return found
  }

  /**
   * Marks for each change where its content comes from: `from`, a path that
   * held it, or `unsure` when it may be the only copy of something: older than
   * the command (1), like too many others to tell (`lost`), or an `archive`.
   */
  async function originsOf(folder, changes, there) {
    const gone = new Set(changes.map(([file]) => file))
    const known = new Map()
    for (const [file, state] of folder.state.values()) {
      const content = state.h ?? state.to
      if (content && (!known.has(content) || gone.has(known.get(content)))) known.set(content, file)
    }
    const marks = new Map()
    /** Not a word about where it is from, or why it may be the only one. */
    async function judge([file, b, a]) {
      const made = b.k === 'none'
      const info = await fs.lstat(file).catch(() => null)
      const old = !info || info.mtimeMs <= folder.at || (info.birthtimeMs > 0 && info.birthtimeMs <= folder.at && (made || !b.i || b.i !== info.ino))
      if (old) return { unsure: 1 }
      if (a.k === 'link' || !a.s) return null
      const alike = there.get(a.s) ?? []
      if (alike.length > losses.MANY) return { unsure: 'lost' }
      for (const other of alike) if ((await look(other)).h === a.h) return { from: other }
      return a.packed ? { unsure: 'archive' } : null
    }
    await eachOf(changes, 64, async (change) => {
      const [file, b, a] = change
      if (!['file', 'link'].includes(a.k)) return
      const from = known.get(a.h ?? a.to)
      // The same content as before, as after a chmod, comes from nowhere.
      if (from) return from === file || (b.h && b.h === a.h) ? undefined : marks.set(file, { from })
      const mark = await judge(change)
      if (mark) marks.set(file, mark)
    })
    // A copy of something doubtful may be the one that stays.
    const doubtful = new Map(changes.filter(([file]) => marks.get(file)?.unsure).map(([file, , a]) => [a.h ?? a.to, marks.get(file)]))
    for (const [file, , a] of changes) if (doubtful.has(a.h ?? a.to)) marks.set(file, doubtful.get(a.h ?? a.to))
    return marks
  }

  /** Notes in each chat that worked in a folder that what its commands made may be the last copy of something. */
  async function noteLoss(folder) {
    for (const watch of folder.last.values()) await watch.book.lost(watch.at).catch((error) => (failed(error), tell(watch, 'failed')))
  }

  /** Notes changes for the replies whose commands ran in the folder since the last look, and what went. */
  async function credit(folder, changes, next) {
    const { lost, there } = await lostSince(folder, changes, next, true)
    const marks = await originsOf(folder, changes, there)
    if (changes.length) await noteChanges(folder, changes, marks)
    if (lost) await noteLoss(folder)
  }

  async function noteChanges(folder, changes, marks) {
    for (const [who, own] of membersOf(folder)) {
      const long = own.some((watch) => watch.over || now() - watch.since > limit.alone)
      const others = [...folder.company].filter((watch) => watch.who !== who)
      // Two replies' commands at once: nobody can tell whose this is, so an undo asks.
      const shared = (file) => long || others.some((watch) => watch.tops.some((top) => keyOf(top) === keyOf(file) || below(keyOf(top), keyOf(file))))
      const plain = ({ inside, i, packed, ...state }) => state
      const after = changes.map(([file, , a]) => [file, { ...plain(a), ...(shared(file) ? { shared: 1 } : {}), ...marks.get(file) }])
      await own[0].book.both(changes.map(([file, b]) => [file, plain(b)]), after, own[0].at).catch((error) => (failed(error), tell(own[0], 'failed')))
    }
  }

  /** Takes what a path holds as known, so the next look does not credit it. */
  function know(folder, file, state) {
    if (state.k === 'none') folder.state.delete(keyOf(file))
    else folder.state.set(keyOf(file), [file, state])
    if (state.k === 'file' && !state.secret && fits(state)) folder.keep.hold(state.h)
  }

  /** The folder's state is not known any more: its commands' changes cannot be told. */
  async function lose(folder, why) {
    folder.state = null
    folder.keep.release()
    for (const own of membersOf(folder).values()) await tell(own[0], why)
  }

  /** A new look at `top` settles every watched folder it covers a part of. */
  async function advance(top, next) {
    for (const folder of [...folders.values()]) {
      if (!folder.state) continue
      if (folder.top === top) {
        await credit(folder, differences(folder.state, next), next)
        Object.assign(folder, { state: next, at: Date.now(), company: new Set(watches) })
      } else if (below(keyOf(top), keyOf(folder.top)) || below(keyOf(folder.top), keyOf(top))) {
        const both = (side) => new Map([...side].filter(([, [file]]) => sees(top, next, file) && sees(folder.top, folder.state, file)))
        const [old, now] = [both(folder.state), both(next)]
        const changes = differences(old, now, folder.state)
        await credit(folder, changes, null)
        for (const [file, , state] of changes) know(folder, file, state)
      }
    }
  }

  /** A tool's note of a file does not say which file on the disk it is. */
  const numbered = async (file, state) => (state.k === 'file' && !state.i ? { ...state, i: (await fs.lstat(file).catch(() => null))?.ino } : state)

  /**
   * Before a tool or an undo writes: what is not as at the last look is a
   * command's work. `deep` says the list holds all that is in its folders.
   */
  async function settle(states, deep = false) {
    for (const folder of folders.values()) {
      if (!folder.state) continue
      const found = new Map(states.filter(([file, state]) => state.k !== 'tree' && sees(folder.top, folder.state, file) && folder.state.get(keyOf(file))?.[1].k !== 'tree').map((entry) => [keyOf(entry[0]), entry]))
      const [open, shut] = ['dir', 'tree'].map((kind) => states.filter(([, state]) => deep && state.k === kind).map(([file]) => keyOf(file)))
      const inside = (key) => open.some((top) => below(top, key)) && !shut.some((top) => top === key || below(top, key))
      const old = new Map([...folder.state].filter(([key, [, state]]) => state.k !== 'tree' && (found.has(key) || (open.length && inside(key)))))
      const changes = differences(old, found, folder.state)
      if (!changes.length) continue
      await credit(folder, changes, null)
      for (const [file, , state] of changes) know(folder, file, await numbered(file, state))
    }
  }

  /** After a tool or an undo wrote: what it left there is known, and its content kept for the next change. */
  async function follow(states) {
    for (const folder of folders.values()) {
      for (const [file, left] of states) {
        if (!folder.state) break
        if (!sees(folder.top, folder.state, file)) continue
        const state = left ?? (await look(file))
        const unit = ['dir', 'tree'].includes(state.k) ? await whole(file).catch(() => null) : null
        if (unit && (APART.has(path.basename(file)) || units.has(unit.id))) know(folder, file, unit.k === 'tree' ? await withNames(folder.top, file, unit) : unit)
        else if (state.k === 'tree') {
          const inner = await survey(file, folder.keep.hold).catch((error) => (failed(error), undefined))
          if (inner) for (const [each, held] of inner.values()) know(folder, each, held)
          else await lose(folder, inner === null ? 'large' : 'failed')
        } else if (state.k === 'file') {
          const seen = await look(file, folder.keep.hold)
          know(folder, file, await numbered(file, same(seen, state) ? seen : state))
        } else {
          if (state.k === 'none' && folder.state.has(keyOf(file))) for (const key of [...folder.state.keys()]) if (below(keyOf(file), key)) folder.state.delete(key)
          know(folder, file, state)
        }
      }
    }
  }

  // --- From the start of a command to its end -----------------------------

  function leave(watch) {
    const { folder } = watch
    watches.delete(watch)
    folder.company.delete(watch)
    if (membersOf(folder).size) return
    const key = keyOf(folder.top)
    folders.delete(key)
    folder.keep.release()
    past.delete(key)
    if (folder.state) past.set(key, folder)
    if (past.size > 20) past.delete(past.keys().next().value)
    ended()
  }

  /** Looks at a watched folder again; `leaving` is a command that ended. */
  const review = (folder, leaving) =>
    inTurn([folder.top], async () => {
      if (folder.state) {
        const keep = holding()
        const next = await survey(folder.top, keep.hold, folder.state).catch((error) => (failed(error), undefined))
        if (next) {
          await advance(folder.top, next)
          folder.keep.release()
          folder.keep = keep
        } else {
          keep.release()
          await lose(folder, next === null ? 'large' : 'failed')
        }
      }
      if (leaving) leave(leaving)
      // What the commands that go on make from here is younger than this look.
      if (folder.state && membersOf(folder).size) await pause(TICK)
    })

  /** What this chat's running commands did so far is noted. */
  const settleChat = (chat) => Promise.all([...folders.values()].filter((folder) => [...watches].some((watch) => watch.folder === folder && watch.chat === chat)).map((folder) => review(folder)))

  /** Notes what went from a folder while no command ran in it: the person, or another program. */
  async function catchUp(folder, next) {
    if (folder.state && next && (await lostSince(folder, differences(folder.state, next), next, false)).lost) await noteLoss(folder)
  }

  /** The same before an undo, for the folders this chat worked in. */
  const catchUpChat = (chat) =>
    Promise.all(
      [...past.values()].filter((folder) => folder.last.has(chat)).map((folder) =>
        inTurn([folder.top], async () => {
          if (past.get(keyOf(folder.top)) !== folder) return
          const keep = holding()
          const next = await survey(folder.top, keep.hold, folder.state).catch((error) => (failed(error), null))
          keep.release()
          await catchUp(folder, next)
          if (next) Object.assign(folder, { state: next, at: Date.now() })
        }),
      ),
    )

  /** The first look for a command. Never throws, and never holds the command up for long. */
  async function watch(ids, root, { cwd = root } = {}) {
    const real = (folder) => fs.realpath(folder).catch(() => path.resolve(folder))
    const top = await real(root)
    const key = keyOf(top)
    const about = { kind: 'reply', root: top }
    const watch = { who: `${ids.chat}/${ids.message}`, chat: ids.chat, message: ids.message, about, book: journalOf(ids.chat, ids.message, about), tops: [top, await real(cwd)], at: tick(), since: now(), over: false, folder: null }
    const join = (folder) => {
      folders.set(key, folder)
      past.delete(key)
      folder.last.set(ids.chat, watch)
      watch.folder = folder
      watches.add(watch)
      for (const other of folders.values()) other.company.add(watch)
    }
    const folderNow = () => folders.get(key) ?? { top, state: null, at: 0, company: new Set(), keep: holding(), last: new Map(past.get(key)?.last) }
    let late = false
    let why = 'slow'
    let timer
    const expired = new Promise((resolve) => (timer = setTimeout(() => resolve((late = true)), limit.wait)))
    const first = inTurn([top], async () => {
      if (late) return
      const keep = holding()
      const looking = (async () => {
        await warming.get(key)
        // A folder that an earlier command moved is still not entered.
        for (const id of await knownUnits(ids.chat)) units.add(id)
        return survey(top, keep.hold, folders.get(key)?.state)
      })()
      let error = null
      const next = await Promise.race([looking, expired.then(() => undefined)]).catch((reason) => (failed(reason), (error = reason), null))
      if (late) {
        const warm = looking.catch(() => {}).then(() => (keep.release(), warming.get(key) === warm && warming.delete(key)))
        warming.set(key, warm)
        return
      }
      clearTimeout(timer)
      const folder = folderNow()
      if (next) {
        if (past.has(key)) await catchUp(past.get(key), next)
        await advance(top, next)
        folder.keep.release()
        Object.assign(folder, { state: next, keep, at: Date.now(), company: new Set(watches) })
      } else {
        why = error ? 'failed' : 'large'
        keep.release()
        if (folder.state) await lose(folder, why)
      }
      join(folder)
    }).catch(failed)
    await Promise.race([first, expired])
    clearTimeout(timer)
    if (!watch.folder) join(folderNow())
    if (watch.folder.state) await pause(TICK)
    else await tell(watch, why)
    let end = null
    watch.end = () =>
      (end ??= within(review(watch.folder, watch).catch(failed)).then((inTime) => {
        // The answer is out, so from here on somebody else may be at work.
        if (!inTime) watch.over = true
      }))
    return watch
  }

  return { watch, settle, follow, settleChat, catchUpChat, isMissed, inGit: losses.inGit, within, keptWhole: (folder, id) => units.has(id) && !APART.has(path.basename(folder)) && !APART_IF_IGNORED.has(path.basename(folder)), idle: () => !folders.size }
}
