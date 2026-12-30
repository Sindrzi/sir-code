// The app was called Quill and kept its files in <folder>/.quill. They move to
// <folder>/.sircode the first time the folder is used, never over a newer one.
import { rename, stat } from 'node:fs/promises'
import path from 'node:path'

const isDir = (p) => stat(p).then((s) => s.isDirectory(), () => false)

/** @returns {Promise<'moved' | 'kept' | 'none'>} */
export async function migrateLegacyDir(root) {
  const legacy = path.join(root, '.quill')
  if (!(await isDir(legacy))) return 'none'
  if (await isDir(path.join(root, '.sircode'))) return 'kept'
  await rename(legacy, path.join(root, '.sircode'))
  return 'moved'
}
