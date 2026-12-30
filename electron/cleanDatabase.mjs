// Takes text that was deleted from the server's database off the disk too.
// SQLite only marks its place as free, and the write-ahead log keeps older
// copies; the Worker itself may not do either of the two steps here. It runs in
// a thread of its own, because a large file takes seconds.

import path from 'node:path'
import { Worker } from 'node:worker_threads'

const FOLDER = path.join('state', 'v3', 'd1', 'miniflare-D1DatabaseObject')

/** Runs in the thread, from its text: a packed app has no file there to start. */
async function work(load) {
  const { readdirSync } = load('node:fs')
  const { join } = load('node:path')
  const { DatabaseSync } = load('node:sqlite')
  const { parentPort, workerData: folder } = load('node:worker_threads')
  const cleanOne = async (file) => {
    // Short, because whoever writes right now goes first.
    const database = new DatabaseSync(file, { timeout: 250 })
    try {
      if (!database.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'ai_connections'`).get()) return null
      database.exec('VACUUM')
      // Someone who reads right now holds the log for a moment.
      for (let attempt = 0; attempt < 8; attempt++) {
        if (!database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy) return true
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return false
    } finally {
      database.close()
    }
  }
  const done = []
  try {
    for (const name of readdirSync(folder)) if (name.endsWith('.sqlite') && name !== 'metadata.sqlite') done.push(await cleanOne(join(folder, name)))
  } catch {
    done.push(false)
  }
  parentPort.postMessage(done.includes(true) && !done.includes(false))
}

/** True when the database that holds the connections was written anew and its log emptied; otherwise it can be tried again later. */
export const cleanDatabase = (stateFolder) =>
  new Promise((resolve) => {
    const thread = new Worker(`(${work})(require)`, { eval: true, workerData: path.join(stateFolder, FOLDER) })
    thread.once('message', resolve)
    thread.once('error', () => resolve(false))
    thread.once('exit', () => resolve(false))
  })
