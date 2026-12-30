// SIR.md and AGENTS.md files, as the desktop service finds them for a folder.

export type ProjectMemoryFile = {
  path: string
  /** user: ~/.sircode. project: shared with the repository. local: SIR.local.md. import: pulled in with @path. */
  scope: 'user' | 'project' | 'local' | 'import'
  content: string
  /** Its length before it was cut. */
  chars: number
  truncated?: boolean
  importedBy?: string
}

/** An import that was not loaded: outside the project, a secret, or not text. */
export type BlockedImport = { path: string; importedBy: string; reason: 'outside' | 'secret' | 'binary' }

/** A subfolder's file that came with a tool's answer; `sent` is its length then. */
export type JoinedFile = Omit<ProjectMemoryFile, 'content'> & { sent: number }

export type ProjectMemory = {
  files: ProjectMemoryFile[]
  /** Files of subfolders that joined the last reply; see JOINED_NOTE. */
  joined?: JoinedFile[]
  blocked: BlockedImport[]
  /** Something did not fit the limits. */
  truncated: boolean
  /** The home folder, where ~/.sircode lives. */
  home?: string
  /** Folders of the project or the chat that are not on the disk any more. */
  missing?: string[]
  /** Folders that are not open in the desktop app, so their files were not read. */
  notOpen?: string[]
  /** The desktop service did not answer. */
  offline?: boolean
}

/** The folder of a chat whose first message is not sent: read only when it is open already. */
export type Unsent = { draft?: string | null }

/** What the context window says of files that joined the last reply (messageForModel). */
export const JOINED_NOTE = 'Joined the last reply from subfolders. The next messages carry at most the first 600 characters of each tool result, counted under Messages; the files come whole again when a file there is opened.'

/** What the app is told: the same list without the texts. */
export type ProjectMemoryInfo = Omit<ProjectMemory, 'files'> & Unsent & {
  /** The chat's folder, or null when it has none. */
  root: string | null
  /** The folder of its project, also when the chat works in another one. */
  project: string | null
  files: Omit<ProjectMemoryFile, 'content'>[]
}

/** The folders paths are shown from. */
export type MemoryFolders = Pick<ProjectMemoryInfo, 'root' | 'project' | 'home'>

const separator = (path: string) => (path.includes('\\') ? '\\' : '/')
/** A path below a folder, written the folder's way. */
export const joinPath = (folder: string, name: string) => `${folder.replace(/[\\/]+$/, '')}${separator(folder)}${name.split('/').join(separator(folder))}`

/** A path as the person knows it: relative to the chat's folder, by the project's name, or from ~. */
export function shownPath(path: string, { root, project, home }: MemoryFolders): string {
  const slash = separator(path)
  for (const [folder, prefix] of [
    [root, ''],
    [project, `${project?.split(/[\\/]/).filter(Boolean).pop() ?? ''}${slash}`],
    [home, `~${slash}`],
  ] as const) {
    if (!folder) continue
    const start = joinPath(folder, '')
    if (slash === '\\' ? path.toLowerCase().startsWith(start.toLowerCase()) : path.startsWith(start)) return prefix + path.slice(start.length)
  }
  return path
}

/** Why files may be left out, for the context window and /memory. */
export function memoryProblems({ offline, missing = [], notOpen = [], draft }: Pick<ProjectMemoryInfo, 'offline' | 'missing' | 'notOpen' | 'draft'>): string[] {
  if (offline) return ["The desktop app does not answer, so SIR.md and AGENTS.md are not read. Open the Sir Code desktop app: the files are on this computer's disk."]
  return [
    ...missing.map((folder) => `There is no folder at ${folder}, so its files are not used. Choose another folder for the chat or its project.`),
    ...[...new Set(notOpen)].map((folder) =>
      folder === draft ? `${folder} is not open yet. Its files are read when you send the first message.` : `${folder} is not open in the desktop app, so its files are not used. Choose the folder again for the chat or its project.`,
    ),
  ]
}
