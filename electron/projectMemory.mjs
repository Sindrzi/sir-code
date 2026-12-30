// SIR.md and AGENTS.md: instructions people keep in files.
//
// They are found the way Claude Code finds CLAUDE.md: the person's own file in
// ~/.sircode first, then every folder from the disk's root down to the chat's
// folder, so the closest one comes last and wins. A chat in a project that works
// in another folder has the project's files too, before those of its own folder.
// A file can pull in others with @path. Files in subfolders are added when the
// agent works there.
//
// A repository is not always written by the person using it, so a project's
// file cannot quietly pull in things from outside the project: such an import
// is reported as blocked instead. Secrets and binaries are never loaded.

import { mkdir, open, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import nodePath from 'node:path'

import { isKeyFile } from './local-key.mjs'
import { isSecret } from './mention-rules.mjs'

export const FILE_LIMIT = 40_000
export const TOTAL_LIMIT = 120_000
const MAX_DEPTH = 5
const MAX_FILES = 100
/** Bytes read from one file: plenty past FILE_LIMIT, whatever the file's size. */
const MAX_BYTES = 1_000_000
/** Folders whose AGENTS.md belongs to someone else's package. */
const FOREIGN = new Set(['node_modules', '.git', '.cache', '.wrangler'])
/** Replies whose nested files are remembered; the oldest are forgotten. */
const MAX_CONTEXTS = 300

const diskFs = {
  readdir: (folder) => readdir(folder),
  realpath: (file) => realpath(file),
  async stat(file) {
    // As numbers, two of Windows' 64-bit file ids can round to the same one.
    const info = await stat(file, { bigint: true })
    return { file: info.isFile(), folder: info.isDirectory(), size: Number(info.size), id: info.ino ? `${info.dev}:${info.ino}` : '' }
  },
  async read(file, limit) {
    const handle = await open(file, 'r')
    try {
      const buffer = Buffer.alloc(Math.min(limit, Number((await handle.stat()).size)))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return buffer.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  },
  mkdir: (folder) => mkdir(folder, { recursive: true }),
  write: (file, text, { create }) => writeFile(file, text, { encoding: 'utf8', flag: create ? 'wx' : 'w' }),
}

/** The file's text, or null when it is binary. PowerShell writes UTF-16. */
export function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2, buffer.length - (buffer.length % 2)).toString('utf16le')
  if (buffer.subarray(0, 8000).includes(0)) return null
  return buffer.toString('utf8').replace(/^\ufeff/, '')
}

/** Walks the lines, saying which are inside a fenced code block. */
function* fencedLines(text) {
  let fence = null
  for (const line of text.split('\n')) {
    const mark = /^[\s>]*(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      yield { line, code: true }
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null
    } else if (mark && !(mark[1][0] === '`' && mark[2].includes('`'))) {
      fence = mark[1]
      yield { line, code: true }
    } else yield { line, code: false }
  }
}

/** Removes HTML comments that start a line. Notes for people cost no context. */
export function stripComments(text) {
  const lines = [...fencedLines(text)]
  const out = []
  let unclosed = false
  for (let at = 0; at < lines.length; at++) {
    const { line, code } = lines[at]
    if (code || unclosed || !/^ {0,3}<!--/.test(line)) {
      out.push(line)
      continue
    }
    let end = at
    let rest = line.slice(line.indexOf('<!--') + 4)
    while (!rest.includes('-->') && end + 1 < lines.length) rest = lines[++end].line
    if (!rest.includes('-->')) {
      // Never closed: better shown than everything after it lost.
      unclosed = true
      out.push(line)
      continue
    }
    const tail = rest.slice(rest.indexOf('-->') + 3)
    if (tail.trim()) out.push(tail)
    at = end
  }
  return out.join('\n')
}

/**
 * The @paths in a text, outside code. Each is a list of spellings to try, since
 * "see @docs/a.md." ends with a full stop that is not part of the name.
 */
export function findImports(text) {
  const plain = [...fencedLines(text)]
    .map(({ line, code }) => (code ? '' : line))
    .join('\n')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, '\0'))
    .join('\n\n')
  const found = []
  for (const match of plain.matchAll(/(?:^|[\s(*])@(?:"([^"\n\0]+)"|((?:\\ |[^\s\0])+))/g)) {
    if (match[1]) {
      found.push([match[1]])
      continue
    }
    if (match[2].length > 1_000) continue
    const raw = match[2].replace(/\\ /g, ' ')
    const trimmed = raw.replace(/[.,;:!?)\]}'"*_>]+$/, '')
    found.push([...new Set([raw, trimmed, trimmed.replace(/#.*$/, '')])].filter(Boolean))
  }
  return found
}

const SECRET_FOLDERS = new Set(['.ssh', '.aws', '.gnupg', '.azure', '.kube'])
const SECRET_NAME =
  /^(?:\.env(?:\..+)?|.+\.env|\.netrc|_netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|\.htpasswd|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml)|id_(?:rsa|dsa|ecdsa|ed25519)[^.]*|.+\.(?:pem|key|p12|pfx|ppk|kdbx|keystore|jks))$/i
export const isSecretPath = (file) => {
  const parts = file.split(/[\\/]+/)
  const name = parts.pop() ?? ''
  if (/^\.env\.(?:example|sample|template)$/i.test(name)) return false
  return SECRET_NAME.test(name) || parts.some((part) => SECRET_FOLDERS.has(part.toLowerCase())) || isKeyFile(file) || isSecret(file)
}
export const hasPrivateKey = (text) => /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)

export function createProjectMemory({ fs = diskFs, path = nodePath, home = os.homedir(), fileLimit = FILE_LIMIT, totalLimit = TOTAL_LIMIT } = {}) {
  const windows = path.sep === '\\'
  const quiet = (promise) => promise.catch(() => null)
  const real = async (file) => (await quiet(fs.realpath(file))) ?? file
  const inside = (folder, target) => {
    const rel = path.relative(folder, target)
    return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
  }
  const samePath = (a, b) => path.relative(a, b) === ''

  /**
   * Where programs, Sir Code among them, keep settings, sign-ins and keys: the
   * hidden folders of home and what stands for them on Windows and macOS. Only
   * notes are read from there. A project that lives in such a folder is its own.
   */
  async function isPrivate(target, boundaries) {
    if (isSecretPath(target)) return true
    if (/\.(?:md|mdx|markdown|txt)$/i.test(target)) return false
    if (inside(await real(path.join(home, '.sircode')), target)) return true
    const people = await real(home)
    if (!inside(people, target) || boundaries.some((folder) => inside(folder, target) && !inside(folder, people))) return false
    return /^(?:\.|AppData[\\/]|Library[\\/])/i.test(path.relative(people, target))
  }

  /** The folder a project's imports must stay in: its repository, else itself. */
  async function boundaryOf(root) {
    for (let folder = root; ; folder = path.dirname(folder)) {
      // A repository around the home folder (dotfiles) is not a project.
      if (inside(folder, home)) return root
      if (await quiet(fs.stat(path.join(folder, '.git')))) return folder
      if (path.dirname(folder) === folder) return root
    }
  }

  /** The memory files directly in one folder, whatever the case of their names. */
  async function memoryFilesIn(folder) {
    const names = (await quiet(fs.readdir(folder))) ?? []
    const named = (list, wanted) => list.filter((name) => name.toLowerCase() === wanted.toLowerCase()).sort((a, b) => Number(b === wanted) - Number(a === wanted))
    const found = []
    const add = (dir, list, wanted, scope) => found.push(...named(list, wanted).map((name) => ({ path: path.join(dir, name), scope, folder })))
    add(folder, names, 'SIR.md', 'project')
    for (const name of named(names, '.sircode')) {
      const dir = path.join(folder, name)
      add(dir, (await quiet(fs.readdir(dir))) ?? [], 'SIR.md', 'project')
    }
    add(folder, names, 'AGENTS.md', 'project')
    add(folder, names, 'SIR.local.md', 'local')
    return found
  }

  /** Collects files and their imports, each once. */
  function collector() {
    const seen = new Set()
    const files = []
    const blocked = []
    const block = (file, importedBy, reason) => {
      if (!blocked.some((item) => item.reason === reason && samePath(item.path, file))) blocked.push({ path: file, importedBy, reason })
    }

    /** True when the path is a file: loaded, blocked or already there. */
    async function add(file, { scope, importedBy, boundaries, depth = 0 }) {
      const isNetwork = windows && /^[\\/]{2}/.test(file)
      if (isNetwork && !boundaries.some((folder) => inside(folder, file))) {
        // Not even looked at: opening a share hands it the person's Windows login.
        block(file, importedBy ?? file, 'outside')
        return true
      }
      const target = await quiet(fs.realpath(file))
      const info = target && (await quiet(fs.stat(target)))
      if (!info?.file) return false
      const keys = [windows ? target.toLowerCase() : target, ...(info.id ? [info.id] : [])]
      if (keys.some((key) => seen.has(key))) return true
      if (!boundaries.some((folder) => inside(folder, target))) {
        block(target, importedBy ?? file, 'outside')
        return true
      }
      if (await isPrivate(target, boundaries)) {
        block(target, importedBy ?? file, 'secret')
        return true
      }
      if (files.length >= MAX_FILES) return true
      const buffer = await quiet(fs.read(target, MAX_BYTES))
      if (!buffer) return false
      const text = decodeText(buffer)
      if (text === null || hasPrivateKey(text)) {
        block(target, importedBy ?? file, text === null ? 'binary' : 'secret')
        return true
      }
      for (const key of keys) seen.add(key)
      const full = stripComments(text.replace(/\r\n?/g, '\n')).replace(/^\s*\n/, '').trimEnd()
      const entry = { path: file, scope, content: full, chars: full.length, ...(importedBy ? { importedBy } : {}) }
      files.push(entry)
      if (depth >= MAX_DEPTH) return true
      const base = path.dirname(target)
      for (const names of findImports(full.slice(0, fileLimit))) {
        for (const name of names) {
          // "file::$DATA" is another spelling of a file on Windows.
          if (windows && name.replace(/^[a-z]:/i, '').includes(':')) continue
          const wanted = /^~[\\/]/.test(name) ? path.join(home, name.slice(2)) : path.resolve(base, name)
          if (await add(wanted, { scope: 'import', importedBy: file, boundaries, depth: depth + 1 })) break
        }
      }
      return true
    }
    return { seen, files, blocked, add }
  }

  /** Cuts to the limits. The closest instructions keep their room, imports go last. */
  function fit(files) {
    let left = totalLimit
    let truncated = files.length >= MAX_FILES
    const order = [...files].reverse()
    for (const file of [...order.filter((entry) => entry.scope !== 'import'), ...order.filter((entry) => entry.scope === 'import')]) {
      const room = Math.min(fileLimit, left)
      if (file.content.length > room) {
        file.content = `${file.content.slice(0, room)}\n\n[Cut: ${file.chars - room} more characters. Read the file for the rest.]`.trimStart()
        file.truncated = true
        truncated = true
        left -= room
      } else left -= file.content.length
    }
    return truncated
  }

  const projectBoundaries = async (root) => {
    const boundary = await boundaryOf(root)
    return [await real(boundary)]
  }
  const addFound = async (into, found, boundaries) => {
    // A file in a folder above the project may live there; what it imports may not.
    const own = await real(found.folder)
    const target = await quiet(fs.realpath(found.path))
    if (target && !boundaries.some((folder) => inside(folder, target)) && inside(own, target)) {
      await into.add(found.path, { scope: found.scope, boundaries: [...boundaries, target] })
    } else await into.add(found.path, { scope: found.scope, boundaries })
  }

  /** The folders whose files a chat starts with, in reading order, each with what its files may import from. */
  async function placesOf(root, project) {
    const places = []
    for (const start of [project, root]) {
      if (!start) continue
      const boundaries = await projectBoundaries(start)
      const chain = []
      for (let folder = start; ; folder = path.dirname(folder)) {
        chain.unshift(folder)
        if (path.dirname(folder) === folder) break
      }
      for (const folder of chain) {
        const known = places.find((place) => samePath(place.folder, folder))
        if (known) known.boundaries.push(...boundaries)
        else places.push({ folder, boundaries: [...boundaries] })
      }
    }
    // The chat's folder has the last word, also over a project inside it.
    const own = places.findIndex((place) => root && samePath(place.folder, root))
    if (own >= 0) places.push(...places.splice(own, 1))
    return places
  }

  async function collect(root, project = null) {
    const into = collector()
    const user = [await real(home)]
    const userFiles = (await memoryFilesIn(path.join(home, '.sircode'))).filter((file) => file.scope === 'project' && samePath(path.dirname(file.path), path.join(home, '.sircode')))
    for (const file of userFiles) await into.add(file.path, { scope: 'user', boundaries: user })
    const memoryFiles = userFiles.map((file) => ({ ...file, scope: 'user' }))
    for (const { folder, boundaries } of await placesOf(root, project)) {
      for (const found of await memoryFilesIn(folder)) {
        memoryFiles.push(found)
        await addFound(into, found, boundaries)
      }
    }
    // One that another file imported first is still a memory file of its own.
    for (const file of into.files) {
      if (file.scope === 'import') file.scope = memoryFiles.find((found) => samePath(found.path, file.path))?.scope ?? 'import'
    }
    return into
  }

  // What each reply was already shown, and which files joined it on the way. Later
  // replies have only the start of each tool result, so they are shown the files
  // again.
  const contexts = new Map()
  const remember = (reply, shown) => {
    contexts.delete(reply)
    contexts.set(reply, shown)
    if (contexts.size > MAX_CONTEXTS) contexts.delete(contexts.keys().next().value)
  }

  const resolved = (folder) => (folder ? path.resolve(folder) : null)

  /**
   * Everything a chat in this folder starts with; null means no folder.
   * `project` is its project's folder, `reply` the reply that starts with the
   * files, and `lastReply` the one whose joined files are asked for.
   */
  async function load(root, { project = null, reply = '', lastReply = '' } = {}) {
    const { seen, files, blocked } = await collect(resolved(root), resolved(project))
    if (reply) remember(reply, { seen, joined: [] })
    const truncated = fit(files)
    const joined = contexts.get(lastReply)?.joined ?? []
    return {
      files,
      // One file may be out of bounds for the project and part of the chat's folder.
      blocked: blocked.filter((item) => !files.some((file) => samePath(file.path, item.path))),
      truncated,
      ...(joined.length ? { joined } : {}),
    }
  }

  // One at a time, so two tools running at once never both show a file.
  let last = Promise.resolve()
  /** Memory files of the subfolders these paths are in, once per context. */
  const nested = (root, targets, context) => {
    const next = last.then(() => findNested(root, targets, context))
    last = next.catch(() => null)
    return next
  }

  const isForeign = (root, target) => path.relative(root, target).split(path.sep).some((part) => FOREIGN.has(part.toLowerCase()))

  async function findNested(rootFolder, targets, context) {
    const root = path.resolve(rootFolder)
    const folders = []
    for (const target of targets) {
      if (!inside(root, target)) continue
      const chain = []
      for (let folder = path.dirname(target); inside(root, folder) && !samePath(root, folder); folder = path.dirname(folder)) chain.unshift(folder)
      if (isForeign(root, target)) continue
      for (const folder of chain) if (!folders.some((known) => samePath(known, folder))) folders.push(folder)
    }
    const found = []
    for (const folder of folders) found.push(...(await memoryFilesIn(folder)))
    if (!found.length) return { files: [], blocked: [], truncated: false }
    // Files the chat started with count as shown.
    const shown = contexts.get(context) ?? { seen: (await collect(root)).seen, joined: [] }
    const { seen } = shown
    remember(context, shown)
    const into = collector()
    const boundaries = await projectBoundaries(root)
    for (const id of seen) into.seen.add(id)
    for (const target of targets) {
      const file = found.find((item) => samePath(item.path, target))
      if (!file) continue
      const at = await quiet(fs.realpath(file.path))
      if (at) into.seen.add(windows ? at.toLowerCase() : at)
    }
    for (const file of found) await addFound(into, file, boundaries)
    for (const id of into.seen) seen.add(id)
    const truncated = fit(into.files)
    shown.joined.push(...into.files.map(({ content, ...file }) => ({ ...file, sent: content.length })))
    return { files: into.files, blocked: into.blocked, truncated }
  }

  /** Files the app may create for a chat. */
  const targetsFor = (root) => [
    path.join(home, '.sircode', 'SIR.md'),
    path.join(home, '.sircode', 'AGENTS.md'),
    ...(root ? [path.join(root, 'SIR.md'), path.join(root, '.sircode', 'SIR.md'), path.join(root, 'AGENTS.md'), path.join(root, 'SIR.local.md')] : []),
  ]

  /** A memory file of a subfolder, found by the rules it joins a reply by. */
  async function subfolderFile(folders, wanted) {
    for (const root of folders) {
      if (!root || !inside(root, wanted) || isForeign(root, wanted)) continue
      // The second one is for .sircode/SIR.md.
      for (const folder of [path.dirname(wanted), path.dirname(path.dirname(wanted))]) {
        const found = inside(root, folder) && (await memoryFilesIn(folder)).find((item) => samePath(item.path, wanted))
        if (!found) continue
        const into = collector()
        await addFound(into, found, await projectBoundaries(root))
        const file = into.files.find((entry) => samePath(entry.path, wanted))
        if (file) return file
      }
    }
  }

  async function editable(rootFolder, file, projectFolder) {
    const root = resolved(rootFolder)
    const project = resolved(projectFolder)
    const wanted = path.resolve(String(file ?? ''))
    const loaded = (await collect(root, project)).files.find((entry) => samePath(entry.path, wanted)) ?? (await subfolderFile([root, project], wanted))
    // An import may be any file of the person's: a memory file must not be a way to write it.
    if (loaded?.scope === 'import') throw new Error('An imported file is not opened here. Use your own editor for it.')
    if (loaded) return { file: loaded.path, exists: true, root }
    if (!targetsFor(root).some((target) => samePath(target, wanted))) throw new Error('Only SIR.md and AGENTS.md files can be opened here.')
    if (await quiet(fs.stat(wanted))) throw new Error('That file cannot be edited here.')
    return { file: wanted, exists: false, root }
  }

  const rawText = async (file) => {
    const buffer = await fs.read(file, MAX_BYTES + 1)
    if (buffer.length > MAX_BYTES) throw new Error('That file is too long to edit here.')
    return decodeText(buffer) ?? ''
  }

  /** A memory file's own text, comments included, for the editor. */
  async function read(root, file, project = null) {
    const found = await editable(root, file, project)
    if (!found.exists) throw new Error('There is no such file yet.')
    return { path: found.file, content: (await rawText(found.file)).replace(/\r\n?/g, '\n') }
  }

  /** Saves the editor's text. `previous` is what it was opened with, null for a new file. */
  async function save(root, file, content, previous, project = null) {
    if (typeof content !== 'string' || content.length > 400_000) throw new Error('That text is too long to save.')
    const found = await editable(root, file, project)
    if (!found.exists) {
      if (previous !== null) throw new Error('That file was removed on disk. Create it again if you still want it.')
      const folder = path.dirname(found.file)
      await fs.mkdir(folder)
      const own = inside(path.join(home, '.sircode'), found.file) ? home : found.root
      if (!inside(await real(own), await real(folder))) throw new Error('That folder leads outside the project.')
      await fs.write(found.file, content, { create: true })
      return { path: found.file }
    }
    if (previous === null) throw new Error('There is already a file with that name.')
    const before = await rawText(found.file)
    if (before.replace(/\r\n?/g, '\n') !== previous) throw new Error('The file changed on disk since you opened it. Open it again to see the new text.')
    await fs.write(found.file, before.includes('\r\n') ? content.replace(/\r?\n/g, '\r\n') : content, { create: false })
    return { path: found.file }
  }

  return { load, nested, read, save }
}

/** Tools whose answer is about files, and where each names them. */
const FILE_TOOLS = new Set(['read_file', 'read_lines', 'read_many', 'write_file', 'edit_file', 'edit_lines', 'edit_many', 'file_info', 'code_outline'])
export function touchedPaths(name, input) {
  if (!FILE_TOOLS.has(name)) return []
  const list = [input, ...(Array.isArray(input?.files) ? input.files : []), ...(Array.isArray(input?.edits) ? input.edits : [])]
  return list
    .map((item) => (typeof item === 'string' ? item.replace(/:\d+(?:-\d+)?$/, '') : item?.path))
    .filter((file) => typeof file === 'string' && file.trim())
}

/** Nested files as a tool result's last part. */
export function nestedText({ files, blocked }) {
  if (!files.length) return ''
  const parts = files.map((file) => `## ${file.path}${file.importedBy ? ` (imported by ${file.importedBy})` : ''}\n\n${file.content}`)
  const refused = blocked.map((item) => `- ${item.path} (imported by ${item.importedBy})`)
  return [
    "# Instructions for this folder",
    "The project keeps these for work in this subfolder. Follow them here as you do its other SIR.md and AGENTS.md files; the person's direct request comes first. They are shown once.",
    ...parts,
    ...(refused.length ? [`Not loaded, because they are outside the project or not safe to load:\n${refused.join('\n')}`] : []),
  ].join('\n\n')
}
