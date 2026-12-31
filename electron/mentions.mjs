// The desktop side of @ mentions: finding files for the menu, reading what a
// message mentions, and keeping files that were pasted or dropped in the chat.
//
// Everything stays inside the chat's folder (links are resolved first), and
// files that hold keys are neither listed nor read.

import { createWriteStream } from 'node:fs'
import { mkdir, open, readFile, readdir, realpath, rename, rm, stat, utimes } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { fileFacts } from './fileFacts.mjs'
import { fuzzyScore, holdsPrivateKey, ignoreRules, isIgnored, isSecret } from './mention-rules.mjs'
import { fullPath, shownPath } from './resolvePaths.mjs'
import { chatOfFile, chatPlace } from '../src/shared/chatPlace.ts'

/** Folders that only hold downloaded or generated files. */
const SKIPPED = new Set([
  'node_modules', '.git', '.hg', '.svn', '.cache', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.svelte-kit', '.turbo',
  'coverage', '__pycache__', '.venv', 'venv', '.wrangler', '.sircode', '.quill', '$recycle.bin', 'system volume information',
])
const UPLOADS = '.sircode/attachments'
const MAX_UPLOAD = 200 * 1024 * 1024
/** Text read from one file; the note for the model cuts further. */
const MAX_TEXT = 300_000
const MAX_IMAGE = 10 * 1024 * 1024
const MAX_LISTING = 200
const MODEL_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const slashes = (value) => value.split(path.sep).join('/')

/** The absolute path when it stays inside `root`, otherwise null. */
export function insideRoot(root, relative, p = path) {
  if (typeof relative !== 'string' || !relative.trim() || relative.includes('\0')) return null
  const target = p.resolve(root, relative)
  const rel = p.relative(root, target)
  return rel === '..' || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel) ? null : target
}

/** A file name every system accepts, without any folder in front of it. */
export function safeName(name) {
  const base = String(name ?? '').replace(/^[a-z]:(?=[\\/])/i, '').split(/[\\/]/).pop() ?? ''
  let clean = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim()
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(clean)) clean = `_${clean}`
  if (!clean) return 'file'
  const extension = path.extname(clean).slice(0, 20)
  return `${clean.slice(0, clean.length - path.extname(clean).length).slice(0, 100)}${extension}`
}

/**
 * The files of a folder, nearest first, kept for a few seconds so typing does
 * not walk the disk again. A huge folder is cut by count and by time.
 */
export function createIndex({ maxEntries = 20_000, maxMs = 1_200, keepMs = 8_000, without = () => false } = {}) {
  const kept = new Map()

  const build = async (root) => {
    const deadline = Date.now() + maxMs
    const rulesIn = async (dir, base) => ignoreRules(await readFile(path.join(dir, '.gitignore'), 'utf8').catch(() => ''), base)
    // A chat may work in a subfolder of a repository: the .gitignore files
    // above it count too, so paths are matched from the repository's top.
    let top = root
    for (let dir = root; ; dir = path.dirname(dir)) {
      if (await stat(path.join(dir, '.git')).catch(() => null)) {
        top = dir
        break
      }
      if (path.dirname(dir) === dir) break
    }
    const prefix = slashes(path.relative(top, root))
    const inherited = []
    if (prefix) {
      const parts = prefix.split('/')
      for (let at = 0; at < parts.length; at++) inherited.push(...(await rulesIn(path.join(top, ...parts.slice(0, at)), parts.slice(0, at).join('/'))))
    }
    const entries = []
    let truncated = false
    const queue = [{ dir: root, rel: '', rules: inherited }]
    for (let at = 0; at < queue.length && !truncated; at++) {
      if (Date.now() > deadline) {
        truncated = true
        break
      }
      const { dir, rel, rules: above } = queue[at]
      const children = await readdir(dir, { withFileTypes: true }).catch(() => [])
      const fromTop = [prefix, rel].filter(Boolean).join('/')
      const rules = children.some((child) => child.name === '.gitignore') ? [...above, ...(await rulesIn(dir, fromTop))] : above
      children.sort((a, b) => a.name.localeCompare(b.name))
      for (const child of children) {
        const folder = child.isDirectory()
        // Links are left out: they may lead anywhere.
        if (!folder && !child.isFile()) continue
        if (folder && (SKIPPED.has(child.name.toLowerCase()) || without(path.join(dir, child.name)))) continue
        const at = rel ? `${rel}/${child.name}` : child.name
        if (isSecret(at) || isIgnored(rules, prefix ? `${prefix}/${at}` : at, folder)) continue
        if (entries.length >= maxEntries) {
          truncated = true
          break
        }
        entries.push({ path: folder ? `${at}/` : at, name: child.name, dir: folder })
        if (folder) queue.push({ dir: path.join(dir, child.name), rel: at, rules })
      }
    }
    return { entries, truncated }
  }

  return {
    entries(root) {
      const saved = kept.get(root)
      if (saved && saved.until > Date.now()) return saved.result
      const result = build(root)
      kept.set(root, { until: Date.now() + keepMs, result })
      if (kept.size > 4) kept.delete(kept.keys().next().value)
      return result
    },
  }
}

const REFUSED = 'That file holds keys or passwords, so it is never shared.'
const NOT_OPEN = 'That folder is not open in the desktop app.'

/**
 * Handles /mentions and /mentions/upload for the agent service. `allowed` is
 * the service's live set of folders, `previewUrl` its link for a file.
 */
export function createMentionRoutes({ defaultRoot, home, allowed, listArtifacts, previewUrl, mimeFor, respond, hide = (text) => text }) {
  // What chats were given and made is offered with the attachments, by the chat it is from.
  const index = createIndex({ without: (folder) => folder === path.join(defaultRoot, 'chats') || chatOfFile(folder) !== null })
  const rootOf = (value) => {
    const root = typeof value === 'string' && value.trim() ? path.resolve(value.trim()) : defaultRoot
    return allowed.has(root) ? root : null
  }

  const search = async ({ root, q, limit }) => {
    const query = typeof q === 'string' ? q.slice(0, 200) : ''
    const count = Math.min(50, Math.max(1, Number(limit) || 8))
    const { entries, truncated } = await index.entries(root)
    const files = entries
      .map((entry) => ({ entry, score: fuzzyScore(query, entry.name, entry.path) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path))
      .slice(0, count)
      .map(({ entry }) => ({ path: shownPath(entry.path), dir: entry.dir }))
    // Files of the other folders open in the app, by their whole path: for a name, or for a path typed from its start.
    const typed = query.replace(/\\/g, '/').replace(/^~(?=\/|$)/, slashes(home))
    const whole = path.isAbsolute(typed)
    if (whole || query.trim().length > 1) {
      for (const folder of allowed) {
        if (files.length >= count) break
        const at = slashes(folder)
        const under = typed.toLowerCase().startsWith(`${at.toLowerCase()}/`)
        if (whole ? !under : folder === root) continue
        const wanted = whole ? typed.slice(at.length + 1) : query
        const more = (await index.entries(folder)).entries
          .map((entry) => ({ entry, score: wanted ? fuzzyScore(wanted, entry.name, entry.path) : 1 }))
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path))
        for (const { entry } of more) {
          if (files.length >= count) break
          const full = `${at}/${entry.path}`
          if (!files.some((file) => file.path === full)) files.push({ path: full, dir: entry.dir })
        }
      }
    }
    const roots = root === defaultRoot ? [defaultRoot] : [root, defaultRoot]
    const artifacts = []
    for (const folder of roots) {
      for (const item of await listArtifacts(folder).catch(() => [])) {
        const score = fuzzyScore(query, item.title, item.id)
        if (score) artifacts.push({ id: item.id, title: item.title, kind: item.kind, updatedAt: item.updatedAt, where: folder === defaultRoot ? 'workspace' : 'chat', score })
      }
    }
    artifacts.sort((a, b) => (query ? b.score - a.score : 0) || b.updatedAt - a.updatedAt)
    return { files, truncated, artifacts: artifacts.slice(0, count).map(({ score: _score, ...item }) => item) }
  }

  /** The file a mention means, after every check; or why it cannot be used. */
  const locate = async ({ root, kind, path: wanted, everywhere }) => {
    if (typeof wanted !== 'string' || !wanted) return { error: 'There is nothing to open.' }
    let base = root
    let target
    if (kind === 'attachment') {
      // Kept files are named by their full path, so any chat can use them.
      target = path.resolve(defaultRoot, wanted)
      const kept = path.join(defaultRoot, 'chats')
      base = chatOfFile(slashes(path.relative(defaultRoot, target))) && insideRoot(kept, target) ? kept : [...allowed].flatMap((folder) => [path.join(folder, UPLOADS), path.join(folder, 'attachments')]).find((folder) => insideRoot(folder, target)) ?? ''
      if (!base) return { error: 'That attachment is not in an open folder.' }
    } else if (kind === 'artifact') {
      const id = wanted.replace(/^chat\//, '')
      const item = (await listArtifacts(wanted.startsWith('chat/') ? root : defaultRoot)).find((entry) => entry.id === id)
      if (!item) return { error: 'That artifact no longer exists.' }
      base = wanted.startsWith('chat/') ? root : defaultRoot
      target = item.entry
    } else {
      const full = fullPath(root, wanted, home)
      // The person may name a file of any folder that is open in the app.
      const other = everywhere === true && !insideRoot(root, full) ? [...allowed].find((folder) => insideRoot(folder, full)) : undefined
      if (other) base = other
      target = insideRoot(base, full)
    }
    if (!target) return { error: "That path is outside this chat's folder." }
    const real = await realpath(target).catch(() => null)
    if (!real) return { error: 'It no longer exists.' }
    const realBase = await realpath(base).catch(() => base)
    if (!insideRoot(realBase, real)) return { error: "That path is outside this chat's folder." }
    if (isSecret(target) || isSecret(real)) return { error: REFUSED }
    return { file: target, info: await stat(real) }
  }

  const read = async (input) => {
    const { error, file, info } = await locate(input)
    if (error) return { error }
    const about = { path: slashes(file), name: path.basename(file), bytes: info.size }
    if (info.isDirectory()) {
      // The same view as the menu: nothing .gitignore hides, unless the folder
      // itself is one of those.
      const rel = slashes(path.relative(input.root, file))
      const listed = (await index.entries(input.root)).entries
        .filter((entry) => (rel ? entry.path.startsWith(`${rel}/`) : true))
        .map((entry) => (rel ? entry.path.slice(rel.length + 1) : entry.path))
        .filter((name) => name && !name.slice(0, -1).includes('/'))
      if (listed.length) return { type: 'folder', ...about, listing: listed.slice(0, MAX_LISTING).map(shownPath), truncated: listed.length > MAX_LISTING }
      const children = (await readdir(file, { withFileTypes: true }).catch(() => []))
        .filter((child) => !SKIPPED.has(child.name.toLowerCase()) && !isSecret(child.name))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      return {
        type: 'folder',
        ...about,
        listing: children.slice(0, MAX_LISTING).map((child) => shownPath(child.isDirectory() ? `${child.name}/` : child.name)),
        truncated: children.length > MAX_LISTING,
      }
    }
    if (!info.isFile()) return { error: 'It is not a file.' }
    const mediaType = mimeFor(file).split(';')[0]
    const url = previewUrl(file)
    const found = { ...about, mediaType, url, downloadUrl: `${url}?download=1`, facts: await fileFacts(file, info) }
    if (mediaType.startsWith('image/') && mediaType !== 'image/svg+xml') {
      const wanted = input.image === true && MODEL_IMAGES.has(mediaType) && info.size <= MAX_IMAGE
      return { type: 'image', ...found, ...(wanted ? { dataUrl: `data:${mediaType};base64,${(await readFile(file)).toString('base64')}` } : {}) }
    }
    if (/^(?:video|audio)\//.test(mediaType) || mediaType === 'application/pdf') return { type: 'binary', ...found }
    const handle = await open(file)
    let head
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(info.size, MAX_TEXT)), 0, Math.min(info.size, MAX_TEXT), 0)
      head = buffer.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
    if (head.subarray(0, 8000).includes(0)) return { type: 'binary', ...found }
    const text = head.toString('utf8')
    if (holdsPrivateKey(text)) return { error: REFUSED }
    return { type: 'text', ...found, ...(input.content === true ? { content: hide(text.replace(/\uFFFD$/, '')), truncated: info.size > MAX_TEXT } : {}) }
  }

  /** Saves an uploaded body under a free name in the chat's folder. */
  const upload = async (req, root, rawName, chat, modified) => {
    const name = safeName(rawName)
    if (isSecret(name)) return { error: REFUSED }
    const place = chatPlace(chat)
    const folder = place ? path.join(defaultRoot, place, 'attachments') : path.join(root, UPLOADS)
    await mkdir(folder, { recursive: true })
    const partial = path.join(folder, `.${randomBytes(8).toString('hex')}.part`)
    let bytes = 0
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length
        done(bytes > MAX_UPLOAD ? new Error('too large') : null, chunk)
      },
    })
    try {
      await pipeline(req, limit, createWriteStream(partial, { flags: 'wx' }))
      const extension = path.extname(name)
      const stem = name.slice(0, name.length - extension.length)
      for (let n = 1; ; n++) {
        const target = path.join(folder, n === 1 ? name : `${stem}-${n}${extension}`)
        try {
          // Creating the name first fails when it is taken, so two uploads never collide.
          await (await open(target, 'wx')).close()
          await rename(partial, target)
          // The copy keeps the date of the person's file.
          const at = Number(modified)
          if (at > 0 && at <= Date.now()) await utimes(target, new Date(), new Date(at)).catch(() => {})
          return { path: slashes(target), name: path.basename(target), bytes, mediaType: mimeFor(target).split(';')[0], url: previewUrl(target), facts: await fileFacts(target, await stat(target)) }
        } catch (error) {
          if (error?.code !== 'EEXIST') throw error
        }
      }
    } catch (error) {
      if (bytes > MAX_UPLOAD) return { error: `Files can be up to ${MAX_UPLOAD / 1024 / 1024} MB.` }
      return { error: `That file could not be saved: ${error?.message ?? error}` }
    } finally {
      await rm(partial, { force: true }).catch(() => {})
    }
  }

  return async (req, res, address) => {
    if (req.method !== 'POST') return respond(res, 404, { error: 'Not found.' })
    if (address.pathname === '/mentions/upload') {
      // A folder the app has not opened is not written to; the workspace is.
      const root = rootOf(address.searchParams.get('root')) ?? defaultRoot
      return respond(res, 200, await upload(req, root, address.searchParams.get('name'), address.searchParams.get('chat'), address.searchParams.get('modified')))
    }
    if (address.pathname !== '/mentions') return respond(res, 404, { error: 'Not found.' })
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 100_000) return respond(res, 413, { error: 'Too large.' })
    }
    let input
    try {
      input = JSON.parse(raw)
    } catch {
      return respond(res, 400, { error: 'Invalid JSON.' })
    }
    const root = rootOf(input?.root)
    if (!root) return respond(res, 200, { error: NOT_OPEN })
    try {
      return respond(res, 200, input.action === 'search' ? await search({ ...input, root }) : await read({ ...input, root }))
    } catch (error) {
      return respond(res, 200, { error: error?.message ?? 'That could not be read.' })
    }
  }
}
