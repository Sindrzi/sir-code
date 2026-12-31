// The chats of a Sir Code that ran from its source folder, brought into the
// installed one; and a copy of the database before a new version touches it.
// The old files always stay where they were.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { cp, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const D1 = path.join('state', 'v3', 'd1')
const OBJECTS = path.join(D1, 'miniflare-D1DatabaseObject')
const NOTE = 'source-folder.json'
/** What the copy from the source folder kept in Electron's own data folder. */
const SETTINGS = ['search-apis.json', 'notifications.json', 'chatgpt-auth.json', 'preview-token', 'phone']

/** Counts the chats of a state folder; null when there is no database of ours or it is damaged. */
export function countChats(stateFolder) {
  const folder = path.join(stateFolder, OBJECTS)
  if (!existsSync(folder)) return null
  for (const name of readdirSync(folder)) {
    if (!name.endsWith('.sqlite') || name === 'metadata.sqlite') continue
    let database
    try {
      database = new DatabaseSync(path.join(folder, name))
      if (!database.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'conversations'`).get()) continue
      if (database.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') return null
      return database.prepare('SELECT COUNT(*) AS count FROM conversations').get().count
    } catch {
      return null
    } finally {
      database?.close()
    }
  }
  return null
}

/** A source folder leaves a note, so an installed app finds its chats later. */
export function noteSourceFolder(userData, folder) {
  try {
    writeFileSync(path.join(userData, NOTE), JSON.stringify({ folder }))
  } catch {
    /* the person can still choose the folder */
  }
}

export const sourceState = (folder) => path.join(folder, '.wrangler')

/** The first folder with chats, out of the notes and `others`. */
export function findSourceFolder({ userDatas, others = [] }) {
  const noted = userDatas.map((userData) => {
    try {
      return JSON.parse(readFileSync(path.join(userData, NOTE), 'utf8')).folder
    } catch {
      return null
    }
  })
  return [...noted, ...others].find((folder) => typeof folder === 'string' && folder && (countChats(sourceState(folder)) ?? 0) > 0) ?? null
}

/**
 * Copies the database of `from` to `to`, looks at the copy and only then puts
 * it in place. What was in `to` is kept beside it. Answers how many chats came.
 */
export async function bringChats({ from, to, now = Date.now }) {
  const draft = `${to}.coming`
  await rm(draft, { recursive: true, force: true })
  await mkdir(path.dirname(path.join(draft, D1)), { recursive: true })
  await cp(path.join(from, D1), path.join(draft, D1), { recursive: true })
  const chats = countChats(draft)
  if (chats === null) {
    await rm(draft, { recursive: true, force: true })
    throw new Error('The chats in that folder could not be read. Nothing was changed.')
  }
  const kept = existsSync(to) ? `${to}.before-${now()}` : null
  if (kept) await rename(to, kept)
  try {
    await rename(draft, to)
  } catch (error) {
    if (kept) await rename(kept, to)
    throw error
  }
  return { chats, kept }
}

/** Settings of the source copy that this app has none of yet. */
export async function bringSettings({ from, to }) {
  if (path.resolve(from) === path.resolve(to) || !existsSync(path.join(from, 'preview-token'))) return
  await mkdir(to, { recursive: true })
  for (const name of SETTINGS)
    if (existsSync(path.join(from, name)) && !existsSync(path.join(to, name))) await cp(path.join(from, name), path.join(to, name), { recursive: true }).catch(() => {})
}

/** Before a new version first opens the database: one copy, of the version before. */
export async function backupBefore({ stateFolder, version }) {
  const file = path.join(stateFolder, 'version.json')
  let last = null
  try {
    last = JSON.parse(readFileSync(file, 'utf8')).version
  } catch {
    /* the first start */
  }
  if (last === version) return null
  let backup = null
  if (last && existsSync(path.join(stateFolder, D1))) {
    backup = path.join(stateFolder, 'backup')
    const draft = `${backup}.new`
    await rm(draft, { recursive: true, force: true })
    await cp(path.join(stateFolder, D1), path.join(draft, D1), { recursive: true })
    await rm(backup, { recursive: true, force: true })
    await rename(draft, backup)
  }
  await mkdir(stateFolder, { recursive: true })
  writeFileSync(file, JSON.stringify({ version }))
  return backup
}
