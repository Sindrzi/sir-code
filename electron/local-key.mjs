// The key that tells Sir Code's own parts from every other program on this
// computer. The window, the app server and the file service read the same file,
// so whichever starts first makes it and the rest agree.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const KEY_HEADER = 'x-sircode-key'
const KEY = /^[0-9a-f]{64}$/

export const isKey = (value) => typeof value === 'string' && KEY.test(value)

/** Whether a path is a local key file, the person's secrets, the MCP servers' settings with their keys, or which own tools were allowed. No tool of the agent may open or change them. */
export const isKeyFile = (file) => /[\\/]\.sircode[\\/]+(local-key|mcp(-tools)?\.json(\.[0-9a-f]+)?|(secrets(\.json|-key)|own-tools\.json)([.: ][^\\/]*)?)$/i.test(String(file))

/** Compared in constant time; without a real key on both sides nothing matches. */
export const sameKey = (given, key) => isKey(given) && isKey(key) && timingSafeEqual(Buffer.from(given), Buffer.from(key))

/** This computer's key, made on the first start. */
export async function ensureLocalKey(home = os.homedir()) {
  const folder = path.join(home, '.sircode')
  const file = path.join(folder, 'local-key')
  const saved = async () => {
    const text = await readFile(file, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    return text?.trim() ?? null
  }
  const found = await saved()
  if (isKey(found)) {
    await chmod(file, 0o600).catch(() => {})
    return found
  }
  await mkdir(folder, { recursive: true })
  const draft = path.join(folder, `local-key.${randomBytes(8).toString('hex')}`)
  const key = randomBytes(32).toString('hex')
  await writeFile(draft, `${key}\n`, { mode: 0o600, flag: 'wx' })
  try {
    if (found !== null) {
      // Someone emptied or cut the file: put a whole one in its place.
      await rename(draft, file)
      return key
    }
    // A link appears whole and never replaces the key another start just made.
    await link(draft, file)
    return key
  } catch (error) {
    const other = await saved()
    if (error.code === 'EEXIST' && isKey(other)) return other
    throw error
  } finally {
    await rm(draft, { force: true })
  }
}
