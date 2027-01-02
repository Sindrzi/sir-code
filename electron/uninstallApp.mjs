// Uninstalling where no uninstaller comes with the system: from Settings, Data.
// The app starts itself once more with REMOVE_APP and quits; that run removes
// what the person ticked (uninstallData.mjs) and then the program.

import { execFile } from 'node:child_process'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { dataHomeOf, removeFromMenu } from './linuxApp.mjs'
import { bundleOf, canReplace } from './macUpdater.mjs'

export const REMOVE_APP = '--remove-app'
const run = promisify(execFile)

/** How this copy is installed: 'mac', 'appimage', 'deb', or null when it cannot remove itself. Windows has its own way. */
export function installKind({ packed, platform = process.platform, env = process.env, program = process.execPath, hasPackage = false }) {
  if (!packed) return null
  if (platform === 'darwin') return canReplace(bundleOf(program)) ? 'mac' : null
  if (platform !== 'linux') return null
  return env.APPIMAGE ? 'appimage' : hasPackage ? 'deb' : null
}

/** @returns what the person still has to do, or '' */
export async function removeProgram({ kind, home, trash, env = process.env, program = process.execPath, exec = run }) {
  const caches = kind === 'mac' ? path.join(home, 'Library', 'Caches') : path.isAbsolute(env.XDG_CACHE_HOME ?? '') ? env.XDG_CACHE_HOME : path.join(home, '.cache')
  await rm(path.join(caches, 'sir-code-updater'), { recursive: true, force: true }).catch(() => {})
  if (kind === 'deb') {
    // The system asks for the password.
    return exec('pkexec', ['apt-get', 'remove', '-y', 'sir-code']).then(() => '', () => 'The program is still there. Run this in a terminal: sudo apt remove sir-code')
  }
  if (kind === 'appimage') removeFromMenu(dataHomeOf(home, env))
  const file = kind === 'mac' ? bundleOf(program) : env.APPIMAGE
  return trash(file).then(() => '', () => `The program is still there. Move it to the trash yourself: ${file}`)
}
