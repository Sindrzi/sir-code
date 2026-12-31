// What a right click on a file offers, and how a file opens in another program.
// Code goes to an editor and never to its default program: on Windows that
// would run a script instead of showing it. A file of an unknown kind is shown
// in its folder, so nothing in a chat starts a program with one click.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { fileKind } from '../src/shared/fileKinds.ts'

const EDITORS = {
  win32: (env) => {
    const local = env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs')
    const places = [local, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean)
    return ['Microsoft VS Code\\Code.exe', 'cursor\\Cursor.exe', 'Windsurf\\Windsurf.exe', 'VSCodium\\VSCodium.exe', 'Microsoft VS Code Insiders\\Code - Insiders.exe', 'Sublime Text\\sublime_text.exe', 'Notepad++\\notepad++.exe'].flatMap((each) =>
      places.map((place) => path.win32.join(place, each)),
    )
  },
  darwin: () => ['Visual Studio Code', 'Cursor', 'Windsurf', 'VSCodium', 'Zed', 'Sublime Text', 'Xcode'].map((name) => `/Applications/${name}.app`),
  linux: (env) =>
    ['code', 'cursor', 'windsurf', 'codium', 'zed', 'subl', 'kate', 'gnome-text-editor', 'gedit', 'xed', 'mousepad', 'geany'].flatMap((name) =>
      (env.PATH ?? '').split(':').filter((folder) => folder.startsWith('/')).map((folder) => path.posix.join(folder, name)),
    ),
}

/** The program and its words that open a file in a code editor; null when none is found and the system's own must do. */
export function editorCommand(file, line, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const editor = (EDITORS[platform] ?? EDITORS.linux)(env).find((each) => exists(each))
  if (!editor) return platform === 'win32' ? ['notepad.exe', [file]] : platform === 'darwin' ? ['open', ['-t', file]] : null
  if (platform === 'darwin') return ['open', ['-a', editor, file]]
  const goes = line && /(?:code|code - insiders|cursor|windsurf|codium|vscodium)(?:\.exe)?$/i.test(editor)
  return [editor, goes ? ['--goto', `${file}:${line}`] : [file]]
}

const start = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', ...options })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })

// --- The programs of a Linux desktop, which has no "Open with" window to ask for.

const APP_FOLDERS = (env, home) => [
  path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications'),
  path.join(home, '.local/share/flatpak/exports/share/applications'),
  ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean).map((folder) => path.join(folder, 'applications')),
  '/var/lib/flatpak/exports/share/applications',
  '/var/lib/snapd/desktop/applications',
]
export function readDesktopEntry(text) {
  const main = /^\[Desktop Entry\]([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? ''
  const value = (key) => new RegExp(`^${key}\\s*=\\s*(.*)$`, 'm').exec(main)?.[1].trim() ?? ''
  if (value('Type') !== 'Application' || value('NoDisplay') === 'true' || value('Hidden') === 'true' || value('Terminal') === 'true' || !/%[fFuU]/.test(value('Exec'))) return null
  return { name: value('Name'), types: value('MimeType').split(';').filter(Boolean) }
}
async function linuxApps(env = process.env, home = os.homedir()) {
  const apps = new Map()
  for (const folder of new Set(APP_FOLDERS(env, home))) {
    for (const name of await readdir(folder).catch(() => [])) {
      if (!name.endsWith('.desktop') || apps.has(name)) continue
      const entry = readDesktopEntry(await readFile(path.join(folder, name), 'utf8').catch(() => ''))
      if (entry?.name) apps.set(name, { ...entry, file: path.join(folder, name) })
    }
  }
  return [...apps.values()].sort((a, b) => a.name.localeCompare(b.name))
}

const FAMILY = { image: 'image/', video: 'video/', audio: 'audio/', page: 'text/html', pdf: 'application/pdf', text: 'text/', office: 'application/vnd.' }
/** Programs that say they open this kind come first. */
export const sortApps = (apps, kind, dir) => {
  const wanted = dir ? 'inode/directory' : FAMILY[kind]
  const fits = (app) => Boolean(wanted) && app.types.some((type) => type.startsWith(wanted))
  return { fitting: apps.filter(fits), others: apps.filter((app) => !fits(app)) }
}

const DEFAULTS = {
  page: 'Open in browser',
  video: 'Open in media player',
  audio: 'Open in media player',
  image: 'Open in image viewer',
  pdf: 'Open in PDF viewer',
  office: 'Open in document editor',
  text: 'Open in code editor',
}
const MANAGER = { win32: 'File Explorer', darwin: 'Finder' }

/** The menu of a file or folder, as a template. `act` does what was picked. */
export function fileMenu({ path: file, dir = false, line, platform = process.platform, apps = [] }, act) {
  const kind = dir ? null : fileKind(file)
  const manager = MANAGER[platform] ?? 'file manager'
  const app = (each) => ({ label: each.name, click: () => act.app(file, each) })
  const { fitting, others } = sortApps(apps, kind, dir)
  const openIn =
    platform === 'linux'
      ? [{ label: 'Open in', submenu: [...fitting.map(app), ...(fitting.length && others.length ? [{ type: 'separator' }] : []), ...others.map(app), ...(apps.length ? [{ type: 'separator' }] : []), { label: 'Choose a program…', click: () => act.choose(file) }] }]
      : // Windows has no such window for folders.
        platform === 'win32' && dir
        ? []
        : [{ label: 'Open in…', click: () => act.choose(file) }]
  return [
    { label: 'Show in side panel', click: () => act.panel(file, dir, line) },
    ...(dir
      ? [{ label: `Open in ${manager}`, click: () => act.system(file) }, { label: 'Open in code editor', click: () => act.editor(file) }]
      : DEFAULTS[kind]
        ? [{ label: DEFAULTS[kind], click: () => (kind === 'text' ? act.editor(file, line) : act.system(file)) }]
        : []),
    ...openIn,
    { type: 'separator' },
    ...(dir ? [] : [{ label: `Show in ${manager}`, click: () => act.reveal(file) }]),
    { label: 'Copy path', click: () => act.copy(file) },
  ]
}

/** `electron` has shell, dialog and clipboard; `panel` shows a path in the side panel. */
export function createOpener({ shell, dialog, clipboard, panel, window, failed }) {
  const tell = (work) => async (...args) => {
    try {
      const problem = await work(...args)
      if (typeof problem === 'string' && problem) failed(problem)
    } catch (error) {
      failed(error?.code === 'ENOENT' ? 'That program is not there any more.' : (error?.message ?? 'Could not open this file.'))
    }
  }
  const system = (file) => shell.openPath(file)
  const act = {
    panel,
    system: tell(system),
    editor: tell(async (file, line) => {
      const command = editorCommand(file, line)
      return command ? start(...command) : system(file)
    }),
    reveal: tell(async (file) => shell.showItemInFolder(file)),
    copy: (file) => clipboard.writeText(file),
    app: tell((file, app) => start('gio', ['launch', app.file, file])),
    choose: tell(async (file) => {
      // The system's own "Open with" window. It wants the path as it is, without quotes.
      if (process.platform === 'win32') return start('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', file], { windowsVerbatimArguments: true })
      const mac = process.platform === 'darwin'
      const picked = await dialog.showOpenDialog(window(), { title: 'Open in', defaultPath: mac ? '/Applications' : '/usr/bin', properties: ['openFile'] })
      if (picked.canceled || !picked.filePaths[0]) return
      return mac ? start('open', ['-a', picked.filePaths[0], file]) : start(picked.filePaths[0], [file])
    }),
  }
  return { act, apps: () => (process.platform === 'linux' ? linuxApps() : Promise.resolve([])) }
}
