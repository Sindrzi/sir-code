// Files of the app that are written whole: into a draft beside them, which then
// takes their place. A draft that a stop left behind may have a key in it.

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function writeWhole(file, text) {
  await mkdir(path.dirname(file), { recursive: true })
  const draft = `${file}.${randomUUID()}`
  try {
    await writeFile(draft, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await rename(draft, file)
  } finally {
    await rm(draft, { force: true })
  }
}

/** Deletes what an earlier run left behind. Only for the start of the app, before the file is written. */
export async function dropDrafts(file) {
  const start = `${path.basename(file)}.`
  for (const name of await readdir(path.dirname(file)).catch(() => []))
    if (name.startsWith(start) && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(name.slice(start.length))) await rm(path.join(path.dirname(file), name), { force: true })
}
