// Where a tool's paths lead, links followed, so a permission rule for a folder
// is not fooled by a link inside it that points somewhere else.

import { lstatSync, realpathSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

/** The real path of a file that may not exist yet: its nearest folder's, plus the rest. */
async function realOf(target) {
  const rest = []
  for (let at = target; ; at = path.dirname(at)) {
    const found = await realpath(at).catch((error) => {
      if (error?.code !== 'ENOENT') throw error
      return null
    })
    // A link to nothing: writing through it makes a file wherever it points.
    if (!found && (await lstat(at).catch(() => null))) return null
    if (found) return path.join(found, ...rest)
    if (path.dirname(at) === at) return null
    rest.unshift(path.basename(at))
  }
}

/** No system takes a longer path. */
const LONGEST = process.platform === 'win32' ? 32_767 : 4_096

/** The same at once. Throws when a folder on the way cannot be read. */
export function realPlace(target) {
  // A longer one is nowhere, so the search starts at the last folder that may be.
  const start = target.length > LONGEST ? path.dirname(target.slice(0, LONGEST)) : target
  const rest = start === target ? [] : [target.slice(start.length)]
  for (let at = start; ; at = path.dirname(at)) {
    try {
      return path.join(realpathSync.native(at), ...rest)
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(error?.code)) throw error
      // A link to nothing. Below a file there is not even that.
      if (error.code === 'ENOENT' && lstatSync(at, { throwIfNoEntry: false })) return null
    }
    if (path.dirname(at) === at) return null
    rest.unshift(path.basename(at))
  }
}

/**
 * A path as it is written for a tool, seen from the chat's folder. `~` and
 * `~/a` are in the person's home folder; a file named `~` is `./~`.
 */
export function fullPath(root, raw, home) {
  if (/^~(?=[\\/]|$)/.test(raw)) return path.join(path.resolve(home), raw.slice(1))
  // Windows tools often send a leading slash for a workspace path ("/src/a.ts");
  // that keeps resolving inside the folder. A drive path or a UNC share is
  // absolute as written.
  return path.resolve(root, process.platform === 'win32' && /^\/(?!\/)/.test(raw) ? raw.slice(1) : raw)
}

/** What a tool says to `~/a` when the chat's folder has a `~` of its own, as git and commands print it; else null. */
export const whichHome = (root, raw, home) =>
  /^~(?=[\\/]|$)/.test(raw) && lstatSync(path.join(root, '~'), { throwIfNoEntry: false })
    ? `This chat's folder has an entry named "~", so "${raw}" could mean two places. Nothing was done. Use "./${raw}" for the one in this folder, or "${fullPath(root, raw, home)}" for the one in the home folder.`
    : null

/** A path in the chat's folder as it is shown: a folder really named `~` gets the dot that fullPath reads. */
export const shownPath = (relative) => (/^~(?:[\\/]|$)/.test(relative) ? `./${relative}` : relative)

/** Each path as the file tools resolve it, and where it really is. */
export async function resolvePaths(root, paths, home) {
  if (!Array.isArray(paths) || paths.length > 200) throw new Error('Too many paths.')
  return await Promise.all(
    paths.map(async (value) => {
      const raw = typeof value === 'string' ? value.trim() : ''
      if (!raw || raw.includes('\0')) return null
      const target = fullPath(root, raw, home)
      // Opening a network share hands it the person's Windows login.
      if (process.platform === 'win32' && /^[\\/]{2}/.test(target)) return null
      const real = await realOf(target).catch(() => null)
      return real ? { path: target, real, home: path.resolve(home) } : null
    }),
  )
}
