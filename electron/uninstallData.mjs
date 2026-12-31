// What uninstalling may take along. The uninstaller asks, and starts the app
// with `--remove-data=chats,settings,keys,models` for what the person ticked.
// Everything here is named one by one: a folder that also holds the person's
// own files (the workspace, projects) is never removed.

import { readdir, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'

export const KINDS = ['chats', 'settings', 'keys', 'models']
const FLAG = '--remove-data='

/** The kinds an argument list asks for, or null for an ordinary start. */
export function removalAsked(args) {
  const given = args.find((arg) => arg.startsWith(FLAG))
  return given === undefined ? null : given.slice(FLAG.length).split(',').filter((kind) => KINDS.includes(kind))
}

const isChats = (name) => /^data(\.|$)/.test(name)
const isKeys = (name) => /^(search-apis|chatgpt)/.test(name)

/**
 * @param userData the app's data folder; `installData` what the installer wrote, when that is elsewhere; `home` the person's; `workspace` the default working folder
 * @param clearKeys empties the system's key manager of the app's entries
 * @returns what could not be removed
 */
export async function removeData({ kinds, userData, installData = userData, home, workspace, clearKeys }) {
  const failed = []
  const drop = (...parts) => rm(path.join(...parts), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => failed.push(path.join(...parts)))
  const inData = await readdir(userData).catch(() => [])
  const own = path.join(home, '.sircode')
  if (kinds.includes('chats')) {
    for (const name of inData.filter(isChats)) await drop(userData, name)
    await drop(own, 'checkpoints')
  }
  if (kinds.includes('keys')) {
    for (const name of inData.filter(isKeys)) await drop(userData, name)
    for (const name of await readdir(own).catch(() => [])) if (/^secrets(\.json|-key)/.test(name)) await drop(own, name)
    await clearKeys().catch(() => failed.push('key manager'))
  }
  if (kinds.includes('settings')) {
    // The rest of the folder: preferences, the browser's sign-ins, caches.
    for (const name of inData) if (!isChats(name) && !isKeys(name)) await drop(userData, name)
    for (const name of ['mcp.json', 'mcp-tools.json', 'own-tools.json', 'local-key']) await drop(own, name)
    if (installData !== userData) await drop(installData)
  }
  // Only when nothing is left in it.
  await rmdir(userData).catch(() => {})
  if (kinds.includes('models')) await drop(workspace, '.sircode', 'models')
  return failed
}
