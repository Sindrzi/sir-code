// What a Linux desktop needs to know of an AppImage, which no package manager
// installs: an entry in the menu, with the icon. The desktop also tells the app
// by this entry's name, for its windows and for global shortcuts on Wayland.

import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** `desktopName` in the packed package.json, without its ending. */
export const LINUX_ID = 'io.github.sindrzi.SirCode'

const places = (dataHome) => ({
  entry: path.join(dataHome, 'applications', `${LINUX_ID}.desktop`),
  icon: path.join(dataHome, 'icons', 'hicolor', '512x512', 'apps', `${LINUX_ID}.png`),
})
export const dataHomeOf = (home, env = process.env) => (path.isAbsolute(env.XDG_DATA_HOME ?? '') ? env.XDG_DATA_HOME : path.join(home, '.local', 'share'))

/** As the Exec line wants a path: quoted, with its own signs escaped, and % doubled. */
const quoted = (file) => `"${file.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`

export const entryText = (file, icon) =>
  ['[Desktop Entry]', 'Type=Application', 'Name=Sir Code', 'Comment=An AI coding app', `Exec=${quoted(file)}`, `Icon=${icon}`, 'Terminal=false', 'Categories=Development;', `StartupWMClass=${LINUX_ID}`, ''].join('\n')

/** An AppImage is replaced by its update only in a folder that lets it. */
export const canWrite = (folder) => {
  try {
    accessSync(folder, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Puts the AppImage in the menu, or leads the entry to where it is now. */
export function addToMenu({ file, icon, dataHome, log = () => {} }) {
  try {
    const at = places(dataHome)
    const text = entryText(file, at.icon)
    if (!existsSync(at.icon)) {
      mkdirSync(path.dirname(at.icon), { recursive: true })
      copyFileSync(icon, at.icon)
    }
    if (existsSync(at.entry) && readFileSync(at.entry, 'utf8') === text) return
    mkdirSync(path.dirname(at.entry), { recursive: true })
    writeFileSync(at.entry, text)
  } catch (error) {
    log(`[menu] ${error?.message ?? error}`)
  }
}

export function removeFromMenu(dataHome) {
  for (const file of Object.values(places(dataHome))) rmSync(file, { force: true })
}

/** An AppImage starts with its own folders in these; the programs the agent runs must not get them. */
export function cleanEnv(env) {
  const own = env.APPDIR
  if (!own) return
  for (const name of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
    if (env[name] === undefined) continue
    const rest = env[name].split(':').filter((part) => part && part !== own && !part.startsWith(`${own}/`))
    if (rest.length) env[name] = [...new Set(rest)].join(':')
    else delete env[name]
  }
  for (const name of ['APPDIR', 'ARGV0', 'OWD', 'APPIMAGE_SILENT_INSTALL']) delete env[name]
}
