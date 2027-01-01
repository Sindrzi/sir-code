// The worker of the page with the whole agent of a guest in it. Here is only
// what a web view has to give for that (src/worker/phone/engine.ts does the
// rest): a database in the page's own storage, and how its copy is made.

import sqlite3InitModule, { type Database, type SAHPoolUtil } from '@sqlite.org/sqlite-wasm'

import type { ToEngine } from '../../src/shared/phoneEngine'
import { fromBase64, toBase64 } from '../../src/worker/phone/base64'
import { BLOCK, keepCopy, type Blocks, type CopyKeeper } from '../../src/worker/phone/copy'
import { runEngine, type Opened } from '../../src/worker/phone/engine'
import { storageOver } from '../../src/worker/phone/storage'
import type { Tell } from '../../src/worker/phone/web'

const FOLDER = 'guest'
const NAME = '/guest.db'
/** An engine that was ended holds the files for a moment longer. */
const PATIENCE = 8_000
const RESTORED_AT_ONCE = 8 * BLOCK

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

class PhoneProblem extends Error {
  override name = 'PhoneProblem'
}

/** Runs the work when the running code has come to its end, sooner than a timer would. */
const later = (() => {
  const { port1, port2 } = new MessageChannel()
  const works: (() => void)[] = []
  port1.onmessage = () => works.shift()?.()
  return (work: () => void) => {
    works.push(work)
    port2.postMessage(0)
  }
})()

const keeperOver = (tell: Tell): CopyKeeper => ({
  start: async () => {
    const { size, head } = await tell<{ size: number; head: string }>('copyStart')
    return { size, head: fromBase64(head) }
  },
  sums: async () => fromBase64((await tell<{ sums: string }>('copySums')).sums),
  put: (blocks, { fresh, size }) => tell('copyPut', { blocks: blocks.map(({ at, data }) => [at, toBase64(data)]), fresh, ...(size === undefined ? {} : { size }) }),
})

type Sqlite = Awaited<ReturnType<typeof sqlite3InitModule>>
let sqlite: Promise<Sqlite> | undefined
let pool: SAHPoolUtil | undefined
let database: Database | undefined
let stopCopy = () => {}

/** The files of the page's own storage, all held by this worker alone. */
async function files(sqlite3: Sqlite): Promise<SAHPoolUtil> {
  for (const until = Date.now() + PATIENCE; ; await wait(100)) {
    try {
      // The last one is not in the package's types: without it a second try gives the first one's error.
      return await sqlite3.installOpfsSAHPoolVfs({ name: 'sircode', directory: `/${FOLDER}`, ...{ forceReinitIfPreviouslyFailed: true } })
    } catch (error) {
      if (Date.now() > until) throw error
    }
  }
}

type Call = '$xWrite' | '$xRead' | '$xFileSize'
/** The database's own file below SQLite: what is written to it, and how to read it whole. */
function fileOf({ capi, wasm }: Sqlite, db: Database, wrote: (at: number, length: number) => void): Blocks {
  const stack = wasm.pstack.pointer
  const place = wasm.pstack.allocPtr()
  capi.sqlite3_file_control(db.pointer!, 'main', capi.SQLITE_FCNTL_FILE_POINTER, place)
  const file = wasm.peekPtr(place)
  wasm.pstack.restore(stack)
  // The package's types have these names without the `$`.
  const calls = new capi.sqlite3_io_methods((new capi.sqlite3_file(file) as unknown as { $pMethods: number }).$pMethods) as unknown as Record<Call, number>
  const call = (name: Call) => wasm.functionEntry(calls[name]) as (...args: (number | bigint)[]) => number
  const write = call('$xWrite')
  const read = call('$xRead')
  const fileSize = call('$xFileSize')
  // The journal is written through the same calls.
  calls.$xWrite = wasm.installFunction('i(ppij)', (to: number, from: number, length: number, at: bigint) => {
    if (to === file) wrote(Number(at), length)
    return write(to, from, length, at)
  })
  const buffer = wasm.alloc(BLOCK)
  const size = () => {
    const before = wasm.pstack.pointer
    try {
      const answer = wasm.pstack.alloc(8)
      if (fileSize(file, answer)) throw new Error('The size of the database could not be read.')
      return Number(wasm.peek(answer, 'i64'))
    } finally {
      wasm.pstack.restore(before)
    }
  }
  return {
    size,
    read(block) {
      const length = Math.min(BLOCK, size() - block * BLOCK)
      if (length <= 0) return new Uint8Array()
      if (read(file, buffer, length, BigInt(block * BLOCK))) throw new Error('The database could not be read.')
      return wasm.heap8u().slice(buffer, buffer + length)
    },
  }
}

async function open(tell: Tell, failed: (error: unknown) => void): Promise<Opened> {
  const sqlite3 = await (sqlite ??= sqlite3InitModule())
  pool = await files(sqlite3)
  const keeper = keeperOver(tell)
  const had = await keeper.start()
  if (had.size && !pool.getFileNames().includes(NAME)) {
    let at = 0
    try {
      // The name is given to the file when all of it is there.
      await pool.importDb(NAME, async () => {
        if (at >= had.size) return undefined
        const part = fromBase64((await tell<{ data: string }>('copyRead', { at, length: Math.min(RESTORED_AT_ONCE, had.size - at) })).data)
        if (!part.length) throw new Error('The copy ended too early.')
        at += part.length
        return part
      })
    } catch (error) {
      // An empty start here would end with an empty copy too.
      console.error(error)
      throw new PhoneProblem('Your chats are safe on this phone, but they could not be opened. Free some space and try again.')
    }
  }
  const db = (database = new pool.OpfsSAHPoolDb(NAME))
  db.exec('PRAGMA foreign_keys = ON')
  let copied: ReturnType<typeof keepCopy> | undefined
  const blocks = fileOf(sqlite3, db, (at, length) => copied?.wrote(at, length))
  const storage = storageOver(db, { later, failed })
  const copy = (copied = keepCopy({ blocks, keeper, settle: storage.settle, had }))
  stopCopy = copy.stop
  return { storage, copy: copy.run }
}

async function clear(tell: Tell): Promise<void> {
  stopCopy()
  await tell('copyClear')
  database?.close()
  if (pool) await pool.removeVfs()
  else {
    const root = await navigator.storage.getDirectory()
    await root.removeEntry(FOLDER, { recursive: true }).catch((error: DOMException) => {
      if (error.name !== 'NotFoundError') throw error
    })
  }
}

const hear = runEngine({ post: (message) => postMessage(message), open, clear })
addEventListener('message', ({ data }: MessageEvent<ToEngine>) => hear(data))
