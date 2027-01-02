// Keeps files as they were before the agent changed them, so a reply can be
// undone. Tools write through the functions exported here instead of node:fs;
// inside a tool call each of them notes the earlier content first.
//
//   ~/.sircode/checkpoints/content/<ab>/<sha256>           each content, once
//   ~/.sircode/checkpoints/content/<ab>/<sha256>.digests   of a content that is gone: a digest of each line
//   ~/.sircode/checkpoints/lines.key                       the random key these digests are made with
//   ~/.sircode/checkpoints/<chat>/<message>/changes.jsonl  what changed, in order
//
// A command writes past those functions, so its folder is looked at before and
// after it runs; see commandChanges.mjs.
//
// A change is two lines: the files before it, then after it. An undo is a
// change like any other, so it can be undone too. Undoing never removes
// anything that could not be brought back: such files are left alone.

import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, rmSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

import { diffLines } from '../src/shared/tools/edits.mjs'
import { createCommandChanges } from './commandChanges.mjs'
import { createSecretWords, isArchive } from './contents.mjs'
import { below, GENERATED, keyOf, missing, NONE, same, SCRATCH, stamp } from './fileStates.mjs'
import { isKeyFile } from './local-key.mjs'
import { holdsPrivateKey, isSecret } from './mention-rules.mjs'
import { shownPath } from './resolvePaths.mjs'

const MB = 1024 * 1024
const LIMITS = {
  /** A larger file is not kept. */
  file: 5 * MB,
  total: 500 * MB,
  age: 30 * 24 * 3600_000,
  /** A folder with more than this is not kept file by file. */
  entries: 5_000,
  tree: 100 * MB,
  hashed: 500 * MB,
  /** A command waits no longer than this for a look at its folder. */
  wait: 2_000,
  /** After a command ran this long, a change may as well be the person's. */
  alone: 60_000,
}
/** Beyond this a file is known by its size and time, not by its content. */
const MAX_HASHED = 100 * MB
const MAX_DIFF = 1 * MB
const TEMPLATE = /[\\/]\.(?:env|dev\.vars)(?:\.[\w-]+)*\.(?:example|sample|template|dist)$/i
const DIFF_ROWS = 600
const DIFF_CONTEXT = 3
/** When a command first and last wrote what a path holds since it left its target. */
const UNMADE = { begun: 0, made: 0 }
const PRUNE_EVERY = 3600_000

const isId = (value) => typeof value === 'string' && /^[\w-]{1,80}$/.test(value) && value !== 'content'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
/** The lines of a content without their outer spaces, each as a short digest made with `key`: whoever has the key too can try guesses. */
const linesOf = (bytes, key) => new Set(bytes.toString('latin1').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => createHmac('sha256', key).update(line, 'latin1').digest('base64url').slice(0, 12)))
/** The path with its links resolved; `follow` also resolves the file itself, as writing does. */
async function canonical(file, follow = false) {
  const full = path.resolve(file)
  if (follow) {
    const real = await fs.realpath(full).catch(() => null)
    if (real) return real
  }
  const rest = [path.basename(full)]
  for (let dir = path.dirname(full); ; dir = path.dirname(dir)) {
    const real = await fs.realpath(dir).catch(() => null)
    if (real) return path.join(real, ...rest)
    if (path.dirname(dir) === dir) return full
    rest.unshift(path.basename(dir))
  }
}

/** `size`: only that much from the start. */
const hashFile = (file, size) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file, size ? { end: size - 1 } : {})
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })

/** Windows refuses to replace a file while a scanner or an editor holds it; mostly that passes. */
async function patiently(act) {
  for (let wait = 40; ; wait *= 2) {
    try {
      return await act()
    } catch (error) {
      const busy = error.code === 'EBUSY' || (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code))
      if (!busy || wait > 700) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
}

const reasonOf = (error) =>
  error.changed
    ? 'It changed while undoing, so it was left alone.'
    : ['EBUSY', 'EPERM', 'EACCES'].includes(error.code)
      ? 'Another program has it open, or it is read-only.'
      : error.code === 'ENOTEMPTY'
        ? 'The folder is not empty.'
        : error.code === 'ENOSPC'
        ? 'The disk is full.'
        : (error.message ?? 'It could not be changed.')

const changedMeanwhile = () => Object.assign(new Error('changed'), { changed: true })

// Changes to the same path wait for each other, in the order they came, so
// what is noted as "after" is what this change left and not the next one.
const turns = new Set()
async function inTurn(paths, work) {
  const keys = paths.map(keyOf)
  const earlier = [...turns].filter((turn) => turn.keys.some((a) => keys.some((b) => a === b || below(a, b) || below(b, a))))
  let finish
  const turn = { keys, done: new Promise((resolve) => (finish = resolve)) }
  turns.add(turn)
  await Promise.all(earlier.map((other) => other.done))
  try {
    return await work()
  } finally {
    turns.delete(turn)
    finish()
  }
}

// ---------------------------------------------------------------------------
// The functions tools write with. Outside a tool call they are plain node:fs.

const current = new AsyncLocalStorage()

/** Runs a tool so that what it changes is kept; `recorder` may be null. */
export const recording = (recorder, work) => (recorder ? current.run(recorder, work) : work())

/** Notes what a command changes from now until its `end`; null when nobody keeps it. */
export const commandWatch = async (how) => (await current.getStore()?.command(how)) ?? null

const unkept = new AsyncLocalStorage()
/** Notes what `work` changes, but keeps no copy of what the files held. */
export const withoutContent = (work) => unkept.run(true, work)

async function change(paths, act, after) {
  const recorder = current.getStore()
  if (!recorder) return act()
  return inTurn(paths, () => recorder.around(paths, act, after))
}

/** Notes a change that another program makes to a file from now until the function it gives is called. */
export async function changing(file) {
  const target = await canonical(file)
  let over
  const until = new Promise((resolve) => (over = resolve))
  return new Promise((ready, fail) => {
    const noted = change([target], () => {
      ready(() => (over(), noted))
      return until
    })
    noted.catch(fail)
  })
}

export async function writeFile(file, data, options) {
  if (!current.getStore()) return fs.writeFile(file, data, options)
  const target = await canonical(file, true)
  const bytes = Buffer.isBuffer(data) ? data : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(String(data), typeof options === 'string' ? options : options?.encoding)
  return change([target], () => fs.writeFile(file, data, options), (before) => [[target, { k: 'file', h: sha(bytes), s: bytes.length, ...(before[0][1].m ? { m: before[0][1].m } : {}) }]])
}

export async function mkdir(folder, options) {
  if (!current.getStore()) return fs.mkdir(folder, options)
  const made = []
  for (let dir = await canonical(folder, true); !(await fs.lstat(dir).catch(() => null)); dir = path.dirname(dir)) made.unshift(dir)
  if (!made.length) return fs.mkdir(folder, options)
  // Just made, so all that will be in it is known, whatever its name.
  return change(made, () => fs.mkdir(folder, options), () => made.map((file) => [file, { k: 'dir' }]))
}

export async function rm(target, options) {
  return current.getStore() ? change([await canonical(target)], () => fs.rm(target, options)) : fs.rm(target, options)
}

export async function rmdir(target) {
  return current.getStore() ? change([await canonical(target)], () => fs.rmdir(target)) : fs.rmdir(target)
}

export async function rename(from, to) {
  if (!current.getStore()) return fs.rename(from, to)
  const [source, target] = [await canonical(from), await canonical(to)]
  return change([source, target], () => fs.rename(from, to), (before) => {
    const moved = before.filter(([file]) => file === source || below(source, file))
    return [...moved.map(([file]) => [file, NONE]), ...moved.map(([file, state]) => [target + file.slice(source.length), state])]
  })
}

/** `rename` onto something that is there. That is put aside first and only deleted once the move has worked; answers where it is when it could not be deleted. */
export async function replace(from, to) {
  const aside = `${to}.old-${randomBytes(6).toString('hex')}`
  const act = async () => {
    await fs.rename(to, aside)
    try {
      await fs.rename(from, to)
    } catch (error) {
      await patiently(() => fs.rename(aside, to)).catch(() => {
        throw Object.assign(error, { aside })
      })
      throw error
    }
    return fs.rm(aside, { recursive: true, force: true }).then(() => null, () => aside)
  }
  if (!current.getStore()) return act()
  const [source, target] = [await canonical(from), await canonical(to)]
  return change([source, target], act, (before) => {
    const of = (top) => before.filter(([file]) => file === top || below(top, file))
    const moved = of(source).map(([file, state]) => [target + file.slice(source.length), state])
    const now = new Set(moved.map(([file]) => file))
    return [...of(source).map(([file]) => [file, NONE]), ...of(target).filter(([file]) => !now.has(file)).map(([file]) => [file, NONE]), ...moved]
  })
}

/** Writes what arrives in chunks. The file is only there, or replaced, once all of it has come; answers its size. */
export async function saveStream(file, chunks) {
  const target = await canonical(file, true)
  // A rename would replace even a file that nobody may write to.
  await fs.access(target, fs.constants.W_OK).catch((error) => {
    if (!missing(error)) throw error
  })
  const draft = `${target}.${randomBytes(6).toString('hex')}.part`
  try {
    await pipeline(chunks, createWriteStream(draft, { flags: 'wx' }))
    const known = await fs.stat(target).catch(() => null)
    if (known) await fs.chmod(draft, known.mode & 0o777).catch(() => {})
    await change([target], () => patiently(() => fs.rename(draft, target)))
    return (await fs.stat(target)).size
  } finally {
    await fs.rm(draft, { force: true }).catch(() => {})
  }
}

export async function cp(from, to, options) {
  return current.getStore() ? change([await canonical(to)], () => fs.cp(from, to, options)) : fs.cp(from, to, options)
}

// ---------------------------------------------------------------------------

/** `holdsSecret` says whether bytes hold a value the person keeps under Secrets; those are not copied. */
export function createCheckpoints({ dir, log = () => {}, limits = {}, now = Date.now, holdsSecret = () => false }) {
  const limit = { ...LIMITS, ...limits }
  const contents = path.join(dir, 'content')
  const blob = (hash) => path.join(contents, hash.slice(0, 2), hash)
  /** What is left of a content that no undo brings back: enough to tell whether a line somebody wrote is still there. */
  const noteOf = (hash) => `${blob(hash)}.digests`
  const keyFile = path.join(dir, 'lines.key')
  const journal = (chat, message) => path.join(dir, chat, message, 'changes.jsonl')
  const ours = (file) => keyOf(file) === keyOf(dir) || below(keyOf(dir), keyOf(file)) || isKeyFile(file)

  let lastAt = 0
  /** Later than every change before it, also when the clock stands still. */
  const tick = () => (lastAt = Math.max(now(), lastAt + 1))

  // --- Contents -----------------------------------------------------------

  /** Contents that a clean-up running right now must not take. */
  let guarded = null
  const held = new Map()
  /** Contents known to be stored, until the next clean-up. */
  const copied = new Set()
  let written = 0

  async function store(bytes, hash) {
    const file = blob(hash)
    const known = await fs.stat(file).catch(() => null)
    if (known?.size === bytes.length) return copied.add(hash)
    await place(file, bytes)
    written += bytes.length
    copied.add(hash)
  }

  async function place(file, bytes) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const draft = `${file}.${randomBytes(6).toString('hex')}`
    try {
      await fs.writeFile(draft, bytes, { flag: 'wx', mode: 0o600 })
      await patiently(() => fs.rename(draft, file))
    } finally {
      await fs.rm(draft, { force: true }).catch(() => {})
    }
  }

  async function load(hash) {
    const bytes = await fs.readFile(blob(hash)).catch(() => null)
    return bytes && sha(bytes) === hash ? bytes : null
  }

  const isLineKey = (bytes) => bytes?.length === 32
  let lineKey = null
  /** What the digests of the lines are made with, null without one. `make` writes it when the store has none yet. */
  async function lineKeyOf(make = false) {
    if (lineKey) return lineKey
    const read = () => fs.readFile(keyFile).catch((error) => (missing(error) ? null : undefined))
    let bytes = await read()
    if (make && bytes !== undefined && !isLineKey(bytes)) {
      await place(keyFile, randomBytes(32))
      // Another service may have written its own just now: what stands there counts.
      bytes = await read()
    }
    return isLineKey(bytes) ? (lineKey = bytes) : null
  }

  // --- Looking at the disk ------------------------------------------------

  /** By name. The template that says which keys a project wants holds none; its content is still judged. */
  const isSecretName = (file) => isSecret(file) && !(TEMPLATE.test(file) && !isSecret(path.dirname(file)))
  /** Contents of files that hold secrets: a copy under another name is one too. */
  const secretContents = new Set()
  /** What secret files say, kept in memory only: a file that holds some of it is one too. */
  const words = createSecretWords()
  const holdsKeys = (file, bytes) => isSecretName(file) || holdsSecret(bytes) || words.isIn(bytes) || (bytes.includes('PRIVATE KEY-----') && holdsPrivateKey(bytes.toString('latin1')))

  /** What a path holds now. With `hold`, content of an allowed size is stored too, but never a secret. `strict` throws when it cannot be stored. */
  async function look(file, hold, strict = false) {
    let info
    try {
      info = await fs.lstat(file)
    } catch (error) {
      return missing(error) ? NONE : { k: 'other', why: 'unreadable' }
    }
    try {
      if (info.isSymbolicLink()) return { k: 'link', to: await fs.readlink(file) }
      if (info.isDirectory()) return { k: 'dir' }
      if (!info.isFile()) return { k: 'other', why: 'special' }
      const m = info.mode & 0o777
      if (info.size > MAX_HASHED) return { k: 'file', h: `size-${info.size}-${Math.round(info.mtimeMs)}`, s: info.size, m }
      if (info.size > limit.file) return { k: 'file', h: await hashFile(file), s: info.size, m }
      const bytes = await fs.readFile(file)
      const h = sha(bytes)
      const secret = holdsKeys(file, bytes)
      // An empty line is nobody's secret.
      if (secret && bytes.length > 2) secretContents.add(h)
      if (isSecretName(file)) words.learn(bytes)
      if ((hold && unkept.getStore()) || secret || secretContents.has(h)) return { k: 'file', h, s: bytes.length, m, secret: true }
      if (hold && bytes.length <= limit.file) {
        hold(h)
        await store(bytes, h).catch((error) => {
          throw Object.assign(error, { unstored: true })
        })
      }
      return { k: 'file', h, s: bytes.length, m, ...(isArchive(bytes) ? { packed: 1 } : {}) }
    } catch (error) {
      if (error.unstored && strict) throw error
      return missing(error) && !error.unstored ? NONE : { k: 'other', why: 'unreadable' }
    }
  }
  look.isSecretName = isSecretName
  look.secretsKnown = () => words.count()

  /** Whether a file still begins with all that it held before. */
  async function startsWith(file, { h, s }) {
    if (h.startsWith('size-') || (await fs.stat(file)).size < s) return false
    return (await hashFile(file, s)) === h
  }

  /** The files next to a reply's work that hold secrets, so that a copy of one is known before a command showed them. */
  async function learnSecrets(root) {
    const names = await fs.readdir(root).catch(() => [])
    await Promise.all(names.map((name) => path.join(root, name)).filter(isSecretName).slice(0, 50).map((file) => look(file)))
  }

  /** A folder that is only known as a whole: a move can be undone, a deletion cannot. */
  async function whole(folder) {
    const info = await fs.lstat(folder, { bigint: true })
    // The time too: a disk gives the number of a deleted folder to the next one.
    return { k: 'tree', id: `${info.dev}-${info.ino}-${info.birthtimeNs}` }
  }

  /** A path and, for a folder, everything in it. A folder in `units` stays a whole under any name. */
  async function scan(top, hold, units) {
    const first = await look(top, hold)
    if (first.k !== 'dir') return [[top, first]]
    const unit = async (folder) => {
      const state = await whole(folder)
      return GENERATED.has(path.basename(folder)) || units.has(state.id) || commands.keptWhole(folder, state.id) ? state : null
    }
    const self = await unit(top)
    if (self) return [[top, self]]
    const found = [[top, first]]
    const files = []
    let bytes = 0
    let all = 0
    for (const queue = [top]; queue.length; ) {
      const folder = queue.shift()
      for (const child of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
        const file = path.join(folder, child.name)
        if (ours(file)) continue
        if (child.isDirectory()) {
          const heavy = await unit(file)
          found.push([file, heavy ?? { k: 'dir' }])
          if (!heavy) queue.push(file)
        } else {
          const size = (await fs.lstat(file).catch(() => null))?.size ?? 0
          if (size <= limit.file) bytes += size
          if (size <= MAX_HASHED) all += size
          files.push(file)
        }
        if (found.length + files.length > limit.entries || bytes > limit.tree || all > limit.hashed) return [[top, await whole(top)]]
      }
    }
    for (let at = 0; at < files.length; at += 16) {
      found.push(...(await Promise.all(files.slice(at, at + 16).map(async (file) => [file, await look(file, hold)]))))
    }
    return found
  }

  // --- The journal --------------------------------------------------------

  const appending = new Map()
  /** Journals whose last line may be cut off. */
  const torn = new Set()
  /** One line at a time per journal; two helpers may write in one message. */
  function append(file, lines) {
    const next = (appending.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      try {
        await fs.appendFile(file, (torn.has(file) ? '\n' : '') + (await lines()).map((line) => `${JSON.stringify(line)}\n`).join(''), { mode: 0o600 })
        torn.delete(file)
      } catch (error) {
        torn.add(file)
        throw error
      }
    })
    appending.set(file, next)
    void next.catch(() => {}).finally(() => appending.get(file) === next && appending.delete(file))
    return next
  }

  /** Notes both sides of one change. `about` opens the journal when it is new. */
  function journalOf(chat, message, about) {
    const file = journal(chat, message)
    let opened = false
    const opening = async (from) => {
      const known = opened || /^\{"about":.*\}$/m.test(await fs.readFile(file, 'utf8').catch(() => ''))
      return known ? [] : [{ about: from ? { ...about, at: from } : about }]
    }
    /** The first line that gets there says what the journal is about; one that failed is written again. */
    const write = (lines, from) => append(file, async () => [...(await opening(from)), ...lines]).then(() => void (opened = true))
    return {
      async begin(states) {
        const n = randomBytes(6).toString('hex')
        await write([{ n, at: tick(), b: states }])
        return n
      },
      end: (n, states) => write([{ n, a: states }]),
      /** A change of a command that started at `from`, seen when it was done already. */
      async both(before, after, from) {
        const n = randomBytes(6).toString('hex')
        await write([{ n, at: tick(), b: before, command: 1 }, { n, a: after }], from)
      },
      /** What the reply's commands changed is not known, and why. */
      unkept: (why, from) => write([{ unkept: why, at: tick() }], from),
      /** Something went that cannot be brought back: what commands made until now may hold the last copy. */
      lost: (from) => write([{ lost: true, at: tick() }], from),
    }
  }

  const holding = () => {
    const mine = []
    return {
      hold: (hash) => {
        mine.push(hash)
        guarded?.add(hash)
        held.set(hash, (held.get(hash) ?? 0) + 1)
      },
      release: () => {
        for (const hash of mine) held.get(hash) === 1 ? held.delete(hash) : held.set(hash, held.get(hash) - 1)
      },
    }
  }

  /** The folders each chat knows only as a whole, by id. */
  const unitsOf = new Map()
  async function knownUnits(chat) {
    if (!unitsOf.has(chat)) {
      const units = new Set()
      for (const { changes } of await readChat(chat)) for (const { before, after } of changes) noteUnits(units, [...before, ...(after ?? [])])
      if (!unitsOf.has(chat)) unitsOf.set(chat, units)
    }
    return unitsOf.get(chat)
  }
  const statesOf = async (chat) => (await readChat(chat)).flatMap(({ changes }) => changes).flatMap(({ before, after }) => [...before, ...(after ?? [])].map(([, state]) => state))
  const noteUnits = (units, states) => {
    for (const [, state] of states) if (state?.k === 'tree') units.add(state.id)
  }

  /** The recorder of one reply's tools, or null when the call names no reply. */
  function recorder(ids, root) {
    if (!isId(ids?.chat) || !isId(ids?.message)) return null
    let book = null
    let learned = null
    return {
      command: (how) => commands.watch(ids, root, how),
      async around(paths, act, after) {
        const { hold, release } = holding()
        let before
        let n
        let units = new Set()
        try {
          await tidyWhenDue()
          book ??= journalOf(ids.chat, ids.message, { kind: 'reply', root: await fs.realpath(root).catch(() => root) })
          await (learned ??= learnSecrets(root))
          units = await knownUnits(ids.chat)
          before = (await Promise.all(paths.map((file) => (ours(file) ? [] : scan(file, hold, units))))).flat()
          noteUnits(units, before)
          // What the app makes for itself is not the person's to undo.
          if (before.every(([file, state]) => state.k === 'none' && SCRATCH.test(file))) before = []
          await commands.settle(before, true)
          if (before.length) n = await book.begin(before)
        } catch (error) {
          // The tool still runs: a full disk or a lost folder of ours is not
          // its fault. Undo then sees a gap and asks instead of guessing.
          log(`checkpoint not kept: ${error?.message ?? error}`)
        } finally {
          release()
        }
        const note = async (states, isWhole = false) => {
          if (!n && commands.idle()) return
          try {
            const list = await states()
            if (n) await book.end(n, list)
            // Kept too, to tell later what somebody else added to it.
            if (n && isWhole) for (const [file, state] of list) if (state.h && !copied.has(state.h)) await look(file, () => {})
            await commands.follow(list)
          } catch (error) {
            log(`checkpoint not finished: ${error?.message ?? error}`)
          }
        }
        const rescan = async () => (await Promise.all(paths.map((file) => scan(file, undefined, units)))).flat()
        try {
          const result = await act()
          await (after && before?.length ? note(() => after(before), true) : note(rescan))
          return result
        } catch (error) {
          await note(rescan)
          throw error
        }
      },
    }
  }

  async function readJournal(chat, message) {
    const text = await fs.readFile(journal(chat, message), 'utf8').catch(() => '')
    const record = { id: message, about: { kind: 'reply', root: '' }, changes: [], losses: [] }
    const open = new Map()
    for (const line of text.split('\n')) {
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        // A line cut off by a crash; its change counts as unfinished.
        continue
      }
      if (entry.about) record.about = entry.about
      else if (entry.unkept) {
        Object.assign(record, { unkept: record.unkept ?? entry.unkept, noted: entry.at })
        // Nobody knows what went then.
        record.losses.push({ lost: true, at: entry.at })
      } else if (entry.lost) record.losses.push(entry)
      else if (entry.b) {
        const item = { at: entry.at, before: entry.b, after: null, record, command: Boolean(entry.command) }
        open.set(entry.n, item)
        record.changes.push(item)
      } else if (entry.a && open.has(entry.n)) open.get(entry.n).after = entry.a
    }
    if (!record.changes.length && !record.unkept && !record.losses.length) return null
    // A command counts from its start, though its changes are only seen at its end.
    record.start = record.about.at ?? record.changes[0]?.at ?? record.noted ?? record.losses[0].at
    record.end = Math.max(record.changes.at(-1)?.at ?? 0, record.noted ?? 0, record.losses.at(-1)?.at ?? 0)
    return record
  }

  /** Replies whose journal could not even say that a command's changes are missing. Known until the app closes, or it can be written. */
  const untold = new Map()
  /** Notes that what a command changed is not known. */
  async function tell(watch, why) {
    try {
      await watch.book.unkept(why, watch.at)
      untold.get(watch.chat)?.delete(watch.message)
    } catch (error) {
      log(`command changes not kept: ${error?.code ?? error?.message}`)
      untold.set(watch.chat, (untold.get(watch.chat) ?? new Map()).set(watch.message, { why, watch }))
    }
  }
  const tellAgain = (chat) => Promise.all([...(untold.get(chat)?.values() ?? [])].map(({ why, watch }) => tell(watch, why)))

  /** The records of a chat, oldest first. */
  async function readChat(chat) {
    const names = (await fs.readdir(path.join(dir, chat)).catch(() => [])).filter(isId)
    const records = (await Promise.all(names.map((name) => readJournal(chat, name)))).filter(Boolean)
    for (const [message, { why, watch }] of untold.get(chat) ?? []) {
      const record = records.find((other) => other.id === message)
      if (record) record.unkept ??= why
      else records.push({ id: message, about: watch.about, changes: [], losses: [], unkept: why, noted: watch.at, start: watch.at, end: watch.at })
    }
    for (const { changes } of records) for (const { before, after } of changes) for (const [, state] of [...before, ...(after ?? [])]) if (state?.secret && state.s > 2) secretContents.add(state.h)
    return records.sort((a, b) => a.start - b.start)
  }

  /**
   * Every path that a record or a later one changed: what it held before, what
   * the last change left there, and whether somebody else's work is in between.
   * Putting an undo back is only about the undo: replies after it keep theirs.
   *
   * A folder known only as a whole takes what is changed inside it along when
   * it moves, so those entries belong to the folder and not to a path.
   *
   * When content goes that nobody can bring back, all that a command wrote until
   * then may hold it, and is in doubt (`doubt`) through every later change, until
   * the path is back at its target or holds what git has. When doubtful content
   * leaves its path, that is such a loss again; so is somebody else's, once a line
   * they wrote is gone from it. `asked` collects the contents all this depends on;
   * `safe` are those that git has, `lines` says what is in them.
   */
  function fold(records, from, { safe = new Set(), lines = new Map() } = {}, asked = new Set()) {
    const undo = from.about.kind === 'undo'
    const later = new Set(undo ? [from] : records.slice(records.indexOf(from)))
    const entries = new Map()
    /** Where each whole folder is; `last` also remembers those that are gone. */
    const where = new Map()
    const last = new Map()
    /** Content in doubt, by hash: also when an undo or a move brings it back. */
    const doubted = new Map()
    const doubt = (entry, why) => {
      entry.doubt ||= why
      if (!entry.last?.h) return
      doubted.set(entry.last.h, entry.doubt)
      asked.add(entry.last.h)
    }
    /** Something went that stood there from `since` on. */
    const lose = (since) => {
      for (const entry of entries.values()) if (entry.made > since) doubt(entry, 'lost')
    }
    /** The lines somebody else wrote, null when nobody can tell; `known` is what stood there before. */
    const linesBy = (theirs, known) => {
      for (const state of [theirs, known]) if (state?.h) asked.add(state.h)
      const before = lines.get(known?.h)
      return lines.has(theirs.h) ? [...lines.get(theirs.h)].filter((line) => !before?.has(line)) : null
    }
    const unitAround = (file, leaving) => {
      let found = null
      for (const [id, at] of where) if (!leaving.has(id) && below(keyOf(at), keyOf(file)) && !(found && found.at.length > at.length)) found = { id, at }
      return found
    }
    const locate = (id, at) => {
      const old = where.get(id)
      if (old && old !== at) for (const [inner, place] of where) if (below(keyOf(old), keyOf(place))) (where.set(inner, at + place.slice(old.length)), last.set(inner, at + place.slice(old.length)))
      where.set(id, at)
      last.set(id, at)
    }
    const events = records.flatMap((record) => [...record.changes, ...record.losses]).sort((a, b) => a.at - b.at)
    for (const { at, before, after, record, command, lost } of events) {
      if (lost) {
        lose(0)
        continue
      }
      const sides = new Map()
      const put = (list, side) => {
        for (const [file, state] of list) {
          const entry = sides.get(keyOf(file)) ?? { file, b: NONE, a: after ? NONE : null }
          // One file under two spellings, where the system ignores case.
          if (!entry[side] || entry[side].k === 'none') entry[side] = state
          sides.set(keyOf(file), entry)
        }
      }
      put(before, 'b')
      if (after) put(after, 'a')
      for (const [key, { file, b }] of sides) {
        if (b.k !== 'tree') continue
        // Seen as a whole for the first time: what changed in it before is its own.
        const outer = entries.get(key)
        if (!last.has(b.id) && (!outer || outer.last?.k === 'dir')) {
          for (const [inner, entry] of [...entries]) {
            // What is gone may have been in an earlier folder of this name.
            if (entry.unit || !below(key, inner) || (outer && entry.last?.k === 'none')) continue
            entries.delete(inner)
            entries.set(`${b.id}:${inner.slice(key.length)}`, { ...entry, unit: b.id, rest: entry.file.slice(file.length) })
          }
        }
        locate(b.id, file)
      }
      let since = Infinity
      const arriving = new Set([...sides.values()].map(({ a }) => a?.h))
      // Where a whole folder leaves, what this change puts there is not in it.
      const leaving = new Set([...sides.values()].filter(({ b, a }) => b.k === 'tree' && a && !same(a, b)).map(({ b }) => b.id))
      for (const [key, { file, b, a }] of sides) {
        const unit = unitAround(file, leaving)
        const name = unit ? `${unit.id}:${key.slice(unit.at.length)}` : key
        let entry = entries.get(name)
        if (!entry) {
          // A folder an undo needed on its way is nobody's change.
          if (!later.has(record) || (!undo && a?.way)) continue
          entries.set(name, (entry = { file, target: b, last: b, mixed: null, doubt: null, ...UNMADE, theirs: [], own: false, records: new Set(), ...(unit ? { unit: unit.id, rest: file.slice(unit.at.length) } : {}) }))
        }
        const { doubt: was, at: stood = 0, last: known } = entry
        if (b.k === 'file' && b.s && !same(b, known) && !same(b, entry.target) && !safe.has(b.h)) entry.theirs.push({ h: b.h, wrote: linesBy(b, known), stood })
        // Also by an earlier reply, whose command or helper came here later: that work is not undone here.
        if (!same(b, entry.last) || !later.has(record)) entry.mixed ||= 'mixed'
        if (a?.shared) entry.mixed = 'shared'
        Object.assign(entry, { last: a, at })
        // Nothing of what was in doubt stands there any more, or it is safe.
        if (a && (!(a.s || a.k === 'link') || safe.has(a.h))) Object.assign(entry, { ...UNMADE, doubt: null })
        else {
          if (command) Object.assign(entry, { made: at, begun: entry.begun || at })
          const why = a?.unsure === 1 ? 'unsure' : (a?.unsure ?? doubted.get(a?.h))
          if (why || entry.doubt) doubt(entry, why)
        }
        entry.records.add(record)
        if (record === from) entry.own = true
        if (same(a, entry.target)) Object.assign(entry, { ...UNMADE, mixed: null, doubt: null })
        // Also when this change seems to lose it: before the lines are known, every one does.
        entry.byHand ||= entry.theirs.length > 0
        if (entry.byHand && a?.h) asked.add(a.h)
        entry.theirs = entry.theirs.filter((one) => {
          if (a?.h === one.h || one.wrote?.every((line) => lines.get(a?.h)?.has(line))) return true
          since = Math.min(since, one.stood)
          return false
        })
        // Of what is in doubt nobody knows the lines: an edit is taken to keep it, unless it came as a whole.
        const goes = was && !known?.from && (known?.unsure || (!entry.doubt && !arriving.has(b.h)))
        if (goes && b.k === 'file' && b.s && a?.h !== b.h && !same(b, entry.target) && !safe.has(b.h)) since = Math.min(since, stood)
      }
      lose(since)
      if (!after) continue
      const arrived = new Set()
      for (const { file, a } of sides.values()) if (a?.k === 'tree') (locate(a.id, file), arrived.add(a.id))
      for (const { file, b } of sides.values()) {
        if (b.k !== 'tree' || arrived.has(b.id)) continue
        for (const [id, at] of where) if (id === b.id || below(keyOf(file), keyOf(at))) where.delete(id)
      }
    }
    for (const entry of entries.values()) {
      // What is an exact copy of a file is judged by that one; see isStranded.
      if (entry.last?.from || (entry.mixed && entry.doubt === 'lost')) entry.doubt = null
      if (entry.unit) entry.file = last.get(entry.unit) + entry.rest
      entry.key = keyOf(entry.file)
    }
    return [...entries.values()]
  }

  // --- Commands -----------------------------------------------------------

  const commands = createCommandChanges({ limit, now, tick, log, ours, look, whole, holding, copied, fits: (state) => fits(state), startsWith, maxHashed: MAX_HASHED, journalOf, inTurn, tell, knownUnits, statesOf, ended: () => void tidyWhenDue() })

  // --- What an undo would do ----------------------------------------------

  const fits = (state) => state.k !== 'file' || state.s <= limit.file

  /** What an item's path holds, in the terms the item is known by. */
  async function lookAt(item, hold) {
    const state = await look(item.file, hold)
    const units = state.k === 'dir' ? [item.now, item.last, item.target].filter((other) => other?.k === 'tree') : []
    if (!units.length) return state
    const unit = await whole(item.file).catch(() => null)
    return units.some((other) => same(other, unit)) ? unit : state
  }

  const isRedirected = async (item) => keyOf(await canonical(item.file)) !== item.key
  const isFolder = (folder) => fs.stat(folder).then((info) => info.isDirectory(), () => false)

  /** `fold`, knowing which of the contents it asks for git has, and their lines. */
  async function settled(records, from) {
    const asked = new Set()
    const entries = fold(records, from, {}, asked)
    if (!asked.size) return entries
    const isInGit = commands.inGit(from.start)
    const safe = new Set()
    const lines = new Map()
    // Without one there are no notes, and the contents are only compared with each other.
    const known = await lineKeyOf()
    const key = known ?? randomBytes(32)
    const root = path.join(records.at(-1).about.root || from.about.root, 'x')
    for (const h of asked) {
      const file = entries.find((entry) => entry.last?.h === h)?.file
      const bytes = (await load(h)) ?? (file && (await look(file)).h === h ? await fs.readFile(file).catch(() => null) : null)
      if (!bytes) {
        const noted = await fs.readFile(noteOf(h), 'utf8').catch(() => null)
        // The clean-up made its key and this note since: the lines read before were not compared with that key.
        if (noted !== null && !known && (await lineKeyOf())) return settled(records, from)
        if (noted !== null) lines.set(h, new Set(noted.split('\n')))
        continue
      }
      if (await isInGit(file ?? root, bytes)) safe.add(h)
      lines.set(h, linesOf(bytes, key))
    }
    return fold(records, from, { safe, lines })
  }

  /** Items that differ from what they should be, with what they hold now. */
  async function plan(records, from, present, hold) {
    const entries = await settled(records, from)
    const changed = entries.filter((entry) => !same(entry.target, entry.last))
    const roots = [...new Set(records.map((record) => record.about.root).filter(Boolean))].sort((a, b) => b.length - a.length)
    const gone = new Set()
    for (const root of roots) if (!(await isFolder(root)) && !entries.some((entry) => entry.key === keyOf(root))) gone.add(root)
    const items = []
    for (let at = 0; at < changed.length; at += 16) {
      items.push(
        ...(await Promise.all(
          changed.slice(at, at + 16).map(async (entry) => {
            const home = roots.find((root) => below(keyOf(root), entry.key))
            return {
              ...entry,
              home: home ?? path.dirname(entry.file),
              now: await lookAt(entry, hold),
              gone: Boolean(home && gone.has(home)),
              redirected: await isRedirected(entry),
              outside: present ? keyOf(present) !== entry.key && !below(keyOf(present), entry.key) : false,
            }
          }),
        )),
      )
    }
    // Doubtful content that left its path since, by somebody's hand, is a loss as in `fold`.
    const since = Math.min(...items.filter(({ doubt, last, now: state }) => doubt && last && !same(state, last) && (last.unsure || state.k !== 'file')).map(({ at }) => at))
    for (const item of items) item.outlived = item.made > since
    // Under a folder that came here as a whole is its content, not what this item left.
    const units = items.filter((item) => !item.unit && item.now.k === 'tree')
    for (const item of items) {
      if (item.unit) continue
      item.under = units.find((unit) => below(unit.key, item.key))
      if (item.under) item.now = NONE
    }
    // Something else where a folder was: what was in the folder is gone, whatever a link there leads to.
    const links = items.filter((item) => item.target.k === 'dir' && ['file', 'link'].includes(item.now.k) && !item.redirected)
    for (const item of items) {
      item.cover = links.find((link) => below(link.key, item.key))
      if (item.cover) Object.assign(item, { now: NONE, redirected: false })
    }
    const left = items.filter((item) => !same(item.now, item.target))
    for (const item of left) item.blocked = !item.cover && !item.under && !item.unit && item.now.k === 'none' && (await isBlocked(item, left))
    tieSecrets(left)
    return left
  }

  /** Whether something that is not part of the undo stands where a folder on the way was. */
  async function isBlocked(item, items) {
    for (let at = path.dirname(item.file); ; at = path.dirname(at)) {
      const state = await look(at)
      if (state.k === 'dir' || items.some((other) => other.key === keyOf(at))) return false
      if (state.k !== 'none') return true
      if (path.dirname(at) === at) return false
    }
  }

  /**
   * A secret has no copy, so it goes back only by moving. A folder that moved
   * with one in it goes back whole or not at all, or it would be split.
   */
  function tieSecrets(items) {
    const nameOf = (item, state) => `${path.basename(item.key)}:${stamp(state)}`
    const arrived = new Map()
    for (const item of items) if (item.target.k === 'none' && item.last && !['dir', 'none', 'other'].includes(item.last.k)) arrived.set(nameOf(item, item.last), [...(arrived.get(nameOf(item, item.last)) ?? []), item])
    for (const item of items) {
      if (!item.target.secret || item.last?.k !== 'none') continue
      const above = items.filter((other) => other.target.k === 'dir' && other.last?.k !== 'dir' && below(other.key, item.key))
      const home = above.sort((a, b) => a.key.length - b.key.length)[0]
      if (!home) continue
      const inside = items.filter((other) => other !== item && (other === home || below(home.key, other.key)))
      const moved = inside.filter((other) => arrived.has(nameOf(other, other.target)))
      if (!moved.length) continue
      const members = [...inside.filter((other) => other.target.k === 'dir'), ...moved, ...moved.flatMap((other) => arrived.get(nameOf(other, other.target)))]
      for (const member of new Set(members)) (member.tied ??= []).push(item)
    }
  }

  /** Finds for each large thing where it is now; one place serves one item. */
  function findSources(items, usable) {
    const used = new Set()
    for (const item of items) {
      if (!item.lost) continue
      const fit = items.filter((other) => other !== item && !used.has(other) && !other.unit && !other.under && same(other.now, item.target) && !same(other.target, item.target) && !below(other.key, item.key) && !below(item.key, other.key))
      item.source = item.unit || item.under ? undefined : (fit.find(usable) ?? fit[0])
      if (item.source) used.add(item.source)
    }
    // In a circle no one can go first.
    for (const item of items) {
      let next = item.source
      for (let step = 0; next && next !== item && step < items.length; step++) next = next.source
      if (next) item.circle = true
    }
    for (const item of items) if (item.circle) item.source = undefined
  }

  /** Whether this path holds what was at another one before, and after the undo no other would hold it. */
  async function isStranded(items, item, going) {
    const { h } = item.now
    if (h === item.target.h) return false
    const origins = items.filter((other) => other !== item && other.target.h === h)
    if (origins.some(going)) return false
    const from = item.last.from
    if (!from) return origins.length > 0
    // Through a link it may be this very file.
    const real = keyOf(await fs.realpath(from).catch(() => from))
    return items.some((other) => [real, keyOf(from)].includes(other.key) && going(other)) || (await look(from)).h !== h
  }

  /**
   * A copy of a repository is of use only as a whole: it goes when all of it
   * is in one other place, or stays. Answers with the items in each, by item.
   */
  async function copiedRepos(items) {
    const groups = new Map()
    for (const head of items) {
      if (path.basename(head.file) !== 'HEAD' || head.target.k !== 'none' || head.now.k !== 'file') continue
      const top = path.dirname(head.file)
      if (!(await isFolder(path.join(top, 'objects'))) || !(await isFolder(path.join(top, 'refs')))) continue
      const members = items.filter((item) => below(keyOf(top), item.key))
      const files = members.filter((item) => item.now.k === 'file')
      const places = new Set(files.filter((item) => item.last?.from && ['HEAD', 'config', 'index'].includes(path.relative(top, item.file))).map((item) => path.dirname(item.last.from)))
      let isWhole = false
      for (const place of places) isWhole ||= (await Promise.all(files.map(async (item) => (await look(path.join(place, path.relative(top, item.file)))).h === item.now.h))).every(Boolean)
      for (const item of members) {
        groups.set(item, files)
        if (!isWhole && item.status === 'ok') Object.assign(item, { status: 'conflict', reason: 'unsure' })
      }
    }
    return groups
  }

  /** Decides for each item whether it can go back, among the items that take part. */
  async function decide(items, start, going = (item) => item.status === 'ok') {
    const isInGit = commands.inGit(start)
    for (const item of items) {
      const { target, now: state, last } = item
      const halved = item.pair && !items.includes(item.pair)
      Object.assign(item, { status: 'ok', reason: undefined, source: undefined, circle: false, lost: false, folder: (target.k === 'dir' || state.k === 'dir') && target.k !== 'file' && state.k !== 'file' })
      const stop = (status, reason) => Object.assign(item, { status, reason })
      item.lost = target.k === 'tree' || (target.k === 'file' && (target.secret || !(await fs.stat(blob(target.h)).catch(() => null))))
      if (item.gone) stop('unavailable', 'root_gone')
      else if (item.redirected) stop('unavailable', 'redirected')
      else if (item.blocked || (item.cover && !items.includes(item.cover))) stop('unavailable', 'in_the_way')
      else if (item.tied?.some((other) => !items.includes(other))) stop('unavailable', 'with_secret')
      else if (halved || (item.under && !items.includes(item.under))) stop('unavailable', 'together')
      else if (target.k === 'other') stop('unavailable', 'not_kept')
      else if (state.k === 'other') stop('unavailable', 'unreadable')
      else if (!last) stop('conflict', 'interrupted')
      else if (!same(state, last)) stop('conflict', 'changed')
      else if (item.doubt) stop('conflict', item.doubt)
      else if (item.mixed) stop('conflict', item.mixed)
      else if (item.outside) stop('conflict', 'outside')
    }
    findSources(items, going)
    for (const item of items) {
      if (item.source) Object.assign(item, { pair: item.source }), (item.source.pair ??= item)
      else if (item.lost && item.status !== 'unavailable') Object.assign(item, { status: 'unavailable', reason: item.target.k === 'tree' ? 'folder_not_kept' : item.target.secret ? 'secret' : fits(item.target) ? 'expired' : 'too_big' })
    }
    // What comes back for no one may have been copied or packed before it went, also by an earlier command.
    let wentAt = 0
    for (const item of items) if (item.lost && !item.source && item.at > wentAt && (item.target.k === 'tree' || item.now.k === 'none') && (await commands.isMissed(item.file, item.home, item.target.k === 'tree' ? 'folder' : 'gone'))) wentAt = item.at
    for (const item of items) if (item.status === 'ok' && ((item.begun && item.begun <= wentAt) || item.outlived) && item.now.k === 'file' && !item.last.from && !(await isInGit(item.file))) Object.assign(item, { status: 'conflict', reason: 'lost' })
    const repos = await copiedRepos(items)
    // Each refusal may take others with it, so until nothing changes. Inner
    // folders first: whether one goes decides for the one around it.
    const inner = [...items].sort((a, b) => b.key.length - a.key.length)
    for (let again = true; again; ) {
      again = false
      const stop = (item, status, reason) => {
        // A ticked one still goes, so it comes by here again.
        if (item.status === status && item.reason === reason) return
        Object.assign(item, { status, reason })
        again = true
      }
      /** What takes each large thing back, as long as that is possible. */
      const takers = new Map(items.filter((item) => item.source && item.status !== 'unavailable').map((item) => [item.source, item]))
      for (const item of inner) {
        if (item.status === 'unavailable') continue
        const { target, now: state, source, under } = item
        // Both ends of a move go, or neither; so does what the moved folder covers.
        const other = [source, takers.get(item), under].find((one) => one && !going(one) && (going(item) || one.status === 'unavailable'))
        const tie = item.tied?.find((one) => !going(one) && (going(item) || one.status === 'unavailable'))
        if (other) stop(item, other.status, other.reason)
        else if (tie) stop(item, tie.status, 'with_secret')
        else if (going(item) && repos.get(item)?.some((one) => !going(one))) stop(item, 'conflict', 'unsure')
        else if (item.cover && !going(item.cover) && (going(item) || item.cover.status === 'unavailable')) stop(item, item.cover.status, item.cover.reason)
        // It holds what was at another path, and that path is not getting it back.
        else if (state.k === 'file' && going(item) && item.last && !takers.has(item) && (await isStranded(items, item, going)) && !(await isInGit(item.file))) stop(item, 'conflict', 'unsure')
        // Somebody's work inside would move along.
        else if (state.k === 'tree' && going(item) && items.some((other) => other.unit === state.id && other.status === 'conflict' && !going(other))) stop(item, 'conflict', 'changed')
        // Nothing is removed that could not be put back again.
        else if ((state.k === 'tree' || !fits(state) || state.secret) && !takers.has(item)) stop(item, 'unavailable', state.secret ? 'secret' : 'cannot_keep')
        else if (under && !takers.has(under)) stop(item, 'unavailable', 'cannot_keep')
        else if (state.k === 'dir' && target.k !== 'dir') {
          const names = await fs.readdir(item.file).catch(() => [])
          const free = new Set(items.filter((other) => going(other) && other.target.k === 'none' && other.unit === item.unit).map((other) => other.key))
          if (names.some((name) => !free.has(keyOf(path.join(item.file, name))))) stop(item, 'unavailable', 'not_empty')
        }
      }
    }
    return items
  }

  /** A folder that needs no row of its own, unless its content is what is missing. */
  const underneath = (items, folder) => folder.target.k !== 'tree' && items.some((item) => !item.folder && below(folder.key, item.key))

  const actionOf = ({ target, now: state }) => (target.k === 'none' ? 'delete' : state.k === 'none' ? 'create' : 'write')

  /** `root` is the folder names are shown from. */
  function describe(item, root) {
    const inside = !item.outside && Boolean(root) && below(keyOf(root), item.key)
    return {
      path: item.file,
      name: shownPath((inside ? path.relative(root, item.file) : item.file).split(path.sep).join('/')),
      ...(inside ? {} : { outside: true }),
      ...(item.folder ? { folder: true } : {}),
      ...(item.own ? {} : { later: true }),
      action: actionOf(item),
      status: item.status,
      ...(item.reason ? { reason: item.reason } : {}),
      now: stamp(item.now),
    }
  }

  /** The change an undo makes to one file, as rows; or why it is not shown. */
  async function preview(item) {
    if (item.folder || item.now.k === 'tree' || item.target.k === 'tree') return { hidden: 'folder' }
    if (item.now.k === 'link' || item.target.k === 'link') return { hidden: 'link' }
    if (isSecretName(item.file) || item.now.secret || item.target.secret) return { hidden: 'secret' }
    const read = async (state, bytes) => (state.k === 'none' ? Buffer.alloc(0) : state.k === 'file' && state.s <= MAX_DIFF ? await bytes() : null)
    const [from, to] = await Promise.all([read(item.now, () => fs.readFile(item.file).catch(() => null)), read(item.target, () => load(item.target.h))])
    if (!from || !to) return { hidden: 'large' }
    if (from.subarray(0, 8000).includes(0) || to.subarray(0, 8000).includes(0)) return { hidden: 'binary' }
    const [old, next] = [from.toString('utf8'), to.toString('utf8')]
    if (holdsPrivateKey(old) || holdsPrivateKey(next) || holdsSecret(from) || holdsSecret(to)) return { hidden: 'secret' }
    const lines = (text) => (text ? text.split('\n') : [])
    const all = diffLines(lines(old), lines(next))
    if (!all) return { hidden: 'different' }
    const near = new Uint8Array(all.length)
    let added = 0
    let removed = 0
    all.forEach(({ type }, at) => {
      if (type === 'eq') return
      type === 'add' ? added++ : removed++
      near.fill(1, Math.max(0, at - DIFF_CONTEXT), at + DIFF_CONTEXT + 1)
    })
    const rows = []
    all.forEach(({ type, line }, at) => {
      if (near[at]) rows.push({ type, line: line.replace(/\r$/, '').slice(0, 500) })
      else if (rows.length && rows.at(-1).type !== 'gap') rows.push({ type: 'gap', line: '' })
    })
    if (rows.at(-1)?.type === 'gap') rows.pop()
    return { added, removed, rows: rows.slice(0, DIFF_ROWS), ...(rows.length > DIFF_ROWS ? { cut: rows.length - DIFF_ROWS } : {}) }
  }

  // --- Undoing ------------------------------------------------------------

  const expect = async (item) => {
    if (await isRedirected(item)) throw changedMeanwhile()
    if (!same(await lookAt(item), item.now)) throw changedMeanwhile()
  }

  /** Takes a file away under another name first, so what goes is exactly what was checked. */
  async function remove(item) {
    await expect(item)
    const aside = path.join(path.dirname(item.file), `.sircode-${randomBytes(6).toString('hex')}.tmp`)
    await patiently(() => fs.rename(item.file, aside))
    if (!same(await look(aside), item.now)) {
      await patiently(() => fs.rename(aside, item.file))
      throw changedMeanwhile()
    }
    await patiently(() => fs.rm(aside, { force: true }))
  }

  async function removeFolder(item) {
    await expect(item)
    await fs.rmdir(item.file)
  }

  /** A folder on the way may have become a link to somewhere else: nothing is made there. */
  async function makeFolder(item, folder) {
    if (await isRedirected(item)) throw changedMeanwhile()
    await fs.mkdir(folder, { recursive: true })
    if (await isRedirected(item)) throw changedMeanwhile()
  }

  /** Puts content in place in one step: the file is the old one or the new one, never half. */
  async function put(item, free, target = item.target) {
    const folder = path.dirname(item.file)
    await makeFolder(item, folder)
    const link = target.k === 'link'
    const bytes = link ? null : await load(target.h)
    if (!link && !bytes) throw new Error('Its earlier content is no longer kept.')
    const draft = path.join(folder, `.sircode-${randomBytes(6).toString('hex')}.tmp`)
    const mode = target.m ?? item.now.m
    try {
      if (link) await fs.symlink(target.to, draft)
      else await fs.writeFile(draft, bytes, { flag: 'wx' })
      if (mode && !link) await fs.chmod(draft, mode)
      if (free) {
        // A link never replaces a file somebody made meanwhile; not every disk has links.
        const linked = !link && await fs.link(draft, item.file).then(() => true, (error) => {
          if (error.code === 'EEXIST') throw changedMeanwhile()
          return false
        })
        if (linked) return
        if ((await look(item.file)).k !== 'none') throw changedMeanwhile()
      } else await expect(item)
      await patiently(() => fs.rename(draft, item.file))
    } finally {
      await fs.rm(draft, { force: true }).catch(() => {})
    }
  }

  /** The large things that go back by a move, each once its place is free. */
  async function moveBack(items, step, failed, cleared) {
    const fail = (item, reason) => {
      failed.set(item, failed.get(item) ?? reason)
      const blocked = items.find((other) => other.source === item)
      if (blocked && !failed.has(blocked)) fail(blocked, reason)
      for (const other of items) if (other.under === item && !failed.has(other)) failed.set(other, reason)
    }
    const waiting = new Set(items.filter((item) => item.source))
    while (waiting.size) {
      const item = [...waiting].find((one) => ![...waiting].some((other) => other.source === one))
      waiting.delete(item)
      const { source } = item
      if (!failed.has(item) && !failed.has(source)) {
        await step([item], async () => {
          await expect(source)
          await makeFolder(item, path.dirname(item.file))
          if ((await look(item.file)).k !== 'none') throw changedMeanwhile()
          await patiently(() => fs.rename(source.file, item.file))
        })
      }
      const reason = failed.get(item) ?? failed.get(source)
      if (!reason) continue
      fail(item, reason)
      fail(source, reason)
      // What made room for it comes back.
      if (cleared.has(item)) await (item.now.k === 'dir' ? makeFolder(item, item.file) : put(item, true, item.now)).catch((error) => log(`undo: ${error?.code ?? error?.message}`))
    }
  }

  /** Does what was decided, and says for whom it did not work and why. */
  async function apply(items) {
    const failed = new Map()
    const step = async (list, act) => {
      for (const item of list) {
        if (failed.has(item)) continue
        await act(item).catch((error) => {
          failed.set(item, reasonOf(error))
          log(`undo: ${error?.code ?? error?.message}`)
        })
      }
    }
    const deepFirst = (a, b) => b.key.length - a.key.length
    const sources = new Set(items.map((item) => item.source).filter(Boolean))
    const cleared = new Set()
    const clear = (act) => async (item) => {
      await act(item)
      cleared.add(item)
    }
    const folders = items.filter((item) => item.now.k === 'dir' && item.target.k !== 'dir').sort(deepFirst)
    const inTheWay = (item) => items.some((other) => (other.source || (other.now.k === 'dir' && ['file', 'link'].includes(other.target.k))) && (other === item || below(other.key, item.key)))
    // What has to make room for something of another kind goes first; the rest
    // goes last, when what it may hold is back in its own place.
    const going = items.filter((item) => !sources.has(item) && !['none', 'dir'].includes(item.now.k) && (item.source || ['none', 'dir'].includes(item.target.k)))
    const isFirst = (item) => item.target.k === 'dir' || inTheWay(item)
    const unlessOnly = (act) => async (item) => {
      const origins = items.filter((other) => other !== item && item.now.h && other.target.h === item.now.h)
      if (origins.length && origins.every((other) => failed.has(other))) throw new Error('What it holds could not go back to where it was.')
      await act(item)
    }
    await step(going.filter(isFirst), clear(remove))
    await step(folders.filter(inTheWay), clear(removeFolder))
    await moveBack(items, step, failed, cleared)
    const rest = items.filter((item) => !item.source).sort((a, b) => Number(a.now.k !== 'none') - Number(b.now.k !== 'none'))
    await step(rest.filter((item) => item.target.k === 'dir').sort((a, b) => -deepFirst(a, b)), (item) => makeFolder(item, item.file))
    await step(rest.filter((item) => item.target.k === 'file' || item.target.k === 'link'), unlessOnly((item) => put(item, item.now.k === 'none' || cleared.has(item) || sources.has(item))))
    await step(going.filter((item) => !isFirst(item)), unlessOnly(remove))
    await step(folders.filter((item) => !inTheWay(item)), removeFolder)
    return failed
  }

  /** What each item holds after `apply`, from the disk. Null: not what the undo left, so it is not taken for it. */
  async function outcomes(items, failed) {
    const arrived = items.filter((item) => item.source && !failed.has(item))
    const states = []
    for (const item of items) {
      const state = await lookAt(item)
      const { target } = item
      if (!failed.has(item)) {
        // A folder that moved back over this path brought its own content.
        if (same(state, target) || (target.k === 'none' && arrived.some((folder) => below(folder.key, item.key)))) {
          states.push([item.file, item.way ? { ...target, way: 1 } : target])
          continue
        }
        failed.set(item, reasonOf(changedMeanwhile()))
        states.push([item.file, null])
      } else states.push([item.file, same(state, item.now) || state.k === 'none' ? state : null])
    }
    return states
  }

  /** The folders that have to be made on the way to the chosen files. */
  async function waysTo(items) {
    const known = new Set(items.map((item) => item.key))
    const ways = []
    for (const item of items) {
      if (item.target.k === 'none') continue
      for (let file = path.dirname(item.file); !known.has(keyOf(file)) && (await look(file)).k === 'none'; file = path.dirname(file)) {
        known.add(keyOf(file))
        ways.push({ file, key: keyOf(file), unit: item.unit, target: { k: 'dir' }, now: NONE, last: NONE, folder: true, way: true, status: 'ok' })
      }
    }
    return ways
  }

  /** Which items the person means. Without a list, everything that is safe. */
  function choose(items, files) {
    if (!files) return { chosen: items.filter((item) => item.status === 'ok'), stale: [] }
    const wanted = new Map()
    for (const file of files) {
      const key = keyOf(String(typeof file === 'string' ? file : file?.path))
      wanted.set(key, [...(wanted.get(key) ?? []), (typeof file === 'string' ? null : file?.now) ?? null])
    }
    const named = items.filter((item) => wanted.has(item.key))
    const direct = named.filter((item) => wanted.get(item.key).some((now) => now === null || now === stamp(item.now)))
    // Two items may have one path: one of them named exactly is no reason to miss the other.
    const stale = named.filter((item) => !direct.some((other) => other.key === item.key))
    // A folder follows the files in it, unless somebody else changed it.
    const folders = items.filter((item) => item.folder && (item.status !== 'conflict' || item.reason === 'outside') && !named.includes(item) && direct.some((other) => below(item.key, other.key)))
    return { chosen: [...direct, ...folders], stale }
  }

  /**
   * `root` is the folder the chat works in now, null when that is the whole
   * computer. Left out, it is the one the reply worked in.
   */
  async function restore(chat, message, { files, dryRun, root } = {}) {
    if (!isId(chat) || !isId(message)) return { error: 'There is nothing kept for that message.' }
    if (files !== undefined && !Array.isArray(files)) return { error: 'files must be a list.' }
    await commands.settleChat(chat)
    await commands.catchUpChat(chat)
    const start = await readChat(chat)
    const from = start.find((record) => record.id === message)
    if (!from) return { error: 'The earlier files of this reply are no longer kept.' }
    return inTurn(fold(start, from).map((entry) => entry.file), async () => {
      // Read again: a change that was still running may have ended meanwhile.
      const records = await readChat(chat)
      const record = records.find((entry) => entry.id === message)
      if (!record) return { error: 'The earlier files of this reply are no longer kept.' }
      const { hold, release } = holding()
      try {
        const worked = record.about.root
        const present = root === undefined ? worked : root === null ? null : await fs.realpath(root).catch(() => path.resolve(root))
        const items = await decide(await plan(records, record, present, dryRun ? undefined : hold), record.start)
        const base = present ?? worked
        const shown = (list) => list.filter((item) => !item.folder || !underneath(items, item)).map((item) => describe(item, base)).sort((a, b) => a.name.localeCompare(b.name))
        const { chosen, stale } = choose(items, files)
        // Undoing goes back past the later replies, so theirs counts too.
        const lost = (record.about.kind === 'undo' ? [record] : records.slice(records.indexOf(record))).find((other) => other.unkept)?.unkept
        if (dryRun) {
          const list = files ? items.filter((item) => chosen.includes(item) || stale.includes(item)) : items
          const answer = shown(list)
          if (files) for (const row of answer) row.diff = await preview(items.find((item) => item.file === row.path && stamp(item.now) === row.now))
          const gone = Boolean(worked) && !(await isFolder(worked))
          return { messageId: message, items: answer, ...(worked && (gone || (present && keyOf(present) !== keyOf(worked))) ? { former: { path: worked, gone } } : {}), ...(lost ? { unkept: lost } : {}) }
        }
        // Leaving some out can change what is possible for the others.
        const goes = (item) => (files ? item.status !== 'unavailable' : item.status === 'ok')
        await decide(chosen, record.start, goes)
        const picked = chosen.filter(goes)
        const result = { messageId: message, undoId: null, done: [], left: [] }
        const left = (item, reason) => result.left.push({ ...describe(item, base), ...(reason ? { error: reason } : {}) })
        for (const item of stale) left(item, 'It changed again after this list was made, so it was left alone.')
        for (const item of chosen) if (!goes(item) && !(item.folder && item.target.k === 'none' && item.reason === 'not_empty')) left(item)
        if (!files) for (const item of items) if (item.status !== 'ok' && !chosen.includes(item) && !(item.folder && underneath(items, item))) left(item)
        if (!picked.length) return result
        const going = [...picked, ...(await waysTo(picked))]
        const undoId = `undo-${tick().toString(36)}-${randomBytes(4).toString('hex')}`
        const book = journalOf(chat, undoId, { kind: 'undo', of: message, root: worked })
        // What changed inside a moved folder goes first, while the folder is
        // where the item says; then the rest, moves included.
        const parts = [going.filter((item) => item.unit), going.filter((item) => !item.unit)].filter((part) => part.length)
        // The checkpoint of now comes before the first change; without it nothing is touched.
        const notes = []
        for (const part of parts) notes.push(await book.begin(part.map((item) => [item.file, item.now])))
        const failed = new Map()
        for (const [at, part] of parts.entries()) {
          await commands.settle(part.map((item) => [item.file, item.now]))
          const wrong = await apply(part)
          const states = await outcomes(part, wrong)
          await book.end(notes[at], states)
          await commands.follow(states)
          for (const [item, reason] of wrong) failed.set(item, reason)
        }
        for (const item of picked) {
          if (failed.has(item)) left(item, failed.get(item))
          else if (!item.folder || !underneath(items, item)) result.done.push({ ...describe(item, base), now: stamp(item.target) })
        }
        if (failed.size < going.length) result.undoId = undoId
        return result
      } finally {
        release()
      }
    })
  }

  /** The replies of a chat that changed files, oldest first, and whether that still stands. */
  async function list(chat) {
    if (!isId(chat)) return { messages: [] }
    await commands.within(commands.settleChat(chat))
    await tellAgain(chat)
    const records = await readChat(chat)
    const messages = []
    for (const record of records) {
      const paths = fold(records, record).filter((entry) => entry.own)
      const net = fold([record], record).filter((entry) => !same(entry.target, entry.last))
      const files = net.filter((entry) => entry.target.k !== 'dir' && entry.last?.k !== 'dir').length
      if (!net.length && !record.unkept) continue
      const undone = paths.length > 0 && paths.every((entry) => same(entry.last, entry.target))
      const last = undone ? records.filter((other) => other.about.kind === 'undo' && paths.some((entry) => entry.records.has(other))).at(-1) : null
      messages.push({
        messageId: record.id,
        kind: record.about.kind === 'undo' ? 'undo' : 'reply',
        at: record.start,
        files: files || net.length,
        undone,
        ...(last ? { undoId: last.id } : {}),
        ...(record.unkept ? { unkept: record.unkept } : {}),
      })
    }
    return { messages }
  }

  // --- Limits -------------------------------------------------------------

  let tidied = 0
  let kept = 0
  let tidying = null

  /** Drops what is too old, then the oldest until the rest fits, then unused contents; of what a change left, only digests of its lines stay, and none of a secret. */
  function tidy() {
    tidying ??= (async () => {
      guarded = new Set(held.keys())
      copied.clear()
      written = 0
      tidied = now()
      try {
        const blobs = []
        for (const part of await fs.readdir(contents).catch(() => [])) {
          for (const name of await fs.readdir(path.join(contents, part)).catch(() => [])) blobs.push(name)
        }
        const records = []
        for (const chat of (await fs.readdir(dir).catch(() => [])).filter(isId)) {
          for (const record of await readChat(chat)) records.push({ chat, id: record.id, at: record.end, changes: record.changes })
        }
        records.sort((a, b) => b.at - a.at)
        const used = new Set()
        /** What changes left, with the paths it stood at. */
        const left = new Map()
        let total = 0
        let full = false
        for (const [at, record] of records.entries()) {
          const sizes = new Map()
          for (const { before } of record.changes) for (const [, state] of before) if (state.k === 'file' && fits(state) && !used.has(state.h)) sizes.set(state.h, state.s)
          const extra = [...sizes.values()].reduce((sum, size) => sum + size, 0)
          // The newest may be in use right now, so it stays whatever its size.
          if (at > 0 && (full || total + extra > limit.total || now() - record.at > limit.age)) {
            full ||= total + extra > limit.total
            await fs.rm(path.join(dir, record.chat, record.id), { recursive: true, force: true })
            await fs.rmdir(path.join(dir, record.chat)).catch(() => {})
            continue
          }
          total += extra
          for (const hash of sizes.keys()) used.add(hash)
          for (const { after } of record.changes) for (const [file, state] of after ?? []) if (state?.k === 'file' && fits(state) && !state.secret) left.set(state.h, [...(left.get(state.h) ?? []), file])
        }
        const noted = new Set()
        try {
          for (const [hash, files] of left) {
            if (used.has(hash) || secretContents.has(hash)) continue
            let size = (await fs.stat(noteOf(hash)).catch(() => null))?.size
            const bytes = size === undefined && (await load(hash))
            // Asked again: it may have come under Secrets since it was written.
            if (bytes && files.some((file) => holdsKeys(file, bytes))) continue
            const key = bytes && (await lineKeyOf(true))
            const note = key && Buffer.from([...linesOf(bytes, key)].join('\n'))
            size ??= note ? note.length : Infinity
            // They never push an earlier content out, nor fill the last room, or every change would tidy.
            if (total + size > limit.total * 0.9) continue
            if (note) await place(noteOf(hash), note)
            total += size
            noted.add(path.basename(noteOf(hash)))
          }
        } catch (error) {
          // A full disk above all: what follows makes room.
          log(`checkpoints: lines were not noted: ${error?.code ?? error?.name}`)
        }
        kept = total
        for (const name of blobs) {
          const hash = name.slice(0, 64)
          // In one step with the check, so content taken into use now is safe.
          if (!guarded.has(hash) && (!used.has(hash) || name !== hash) && !noted.has(name)) rmSync(path.join(contents, hash.slice(0, 2), name), { force: true })
        }
      } catch (error) {
        log(`checkpoints were not tidied: ${error?.message ?? error}`)
      } finally {
        guarded = null
        tidying = null
      }
    })()
    return tidying
  }

  async function tidyWhenDue() {
    if (now() - tidied > PRUNE_EVERY || kept + written > limit.total) await tidy()
  }

  /** A deleted chat takes its earlier files with it. */
  async function forget(chat) {
    if (!isId(chat)) return
    unitsOf.delete(chat)
    untold.delete(chat)
    await fs.rm(path.join(dir, chat), { recursive: true, force: true })
    await tidy()
  }

  return { recorder, list, restore, forget, tidy }
}

/** The routes of the file service under /checkpoints. */
export function createCheckpointRoutes(checkpoints, respond) {
  return async (req, res, address) => {
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 4_000_000) return respond(res, 413, { error: 'Too large.' })
    }
    let body
    try {
      body = JSON.parse(raw) ?? {}
    } catch {
      return respond(res, 400, { error: 'Invalid JSON.' })
    }
    const action = req.method === 'POST' ? address.pathname.slice('/checkpoints/'.length) : ''
    try {
      if (action === 'list') return respond(res, 200, await checkpoints.list(body.chat))
      if (action === 'restore') return respond(res, 200, await checkpoints.restore(body.chat, body.message, { files: body.files, dryRun: body.dryRun === true, ...(body.root === null || (typeof body.root === 'string' && body.root.trim()) ? { root: body.root } : {}) }))
      if (action === 'forget') return respond(res, 200, { ok: true, ...(await checkpoints.forget(body.chat)) })
    } catch (error) {
      return respond(res, 200, { error: reasonOf(error) })
    }
    return respond(res, 404, { error: 'Not found.' })
  }
}
