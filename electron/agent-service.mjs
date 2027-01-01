// The files workspace, on the user's real disk.
//
// The web app is a Worker: it has no filesystem. This service runs inside the
// desktop app's main process and is the only thing that touches the disk, so a
// tool call from the model arrives here over loopback HTTP and the answer goes
// back as text. Everything is confined to one workspace folder: a path that
// resolves outside it is refused rather than clamped.
//
// Core tools need only Node's http, fs and child_process, and the app starts
// even before optional packages exist. The image tools load sharp and
// tesseract.js lazily and use a local Python for zero-shot detection.

import { spawn } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, realpathSync } from 'node:fs'
import { chmod, lstat, open, readFile, readdir, realpath, stat, statfs } from 'node:fs/promises'
import { connect } from 'node:net'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrateLegacyDir } from './legacy.mjs'

import { attachBrowserBridge } from './browser-bridge.mjs'
import { runBrowserTool, BROWSER_TOOL_NAMES } from './browser-control.mjs'
import { hostOfChat } from './chatPages.mjs'
import { createClaudeAgent } from './claude-agent.mjs'
import { createClaudeCloud } from './claude-cloud.mjs'
import { createClaudeAgentRoutes, createClaudeSettings } from './claudeAgentRoutes.mjs'
import { runComputerUse, COMPUTER_USE_TOOL_NAMES } from './computer-use.mjs'
// Everything that writes comes from here, so a reply's changes can be undone.
import { changing, commandWatch, cp, createCheckpointRoutes, createCheckpoints, mkdir, recording, rename, replace, rm, rmdir, saveStream, withoutContent, writeFile } from './checkpoints.mjs'
import { createRanker, EMBEDDING_VERSION, modelEmbed, vectorFile } from './embeddings.mjs'
import { isKey, KEY_HEADER, sameKey } from './local-key.mjs'
import { createSpeech } from './speech.mjs'
import { startScheduleTicker } from './schedule-ticker.mjs'
import { createKeyRoutes } from './keyRoutes.mjs'
import { createSecrets, SecretError } from './secrets.mjs'
import { wholeLetters } from './secretMask.mjs'
import { createTaskManager } from './tasks.mjs'
import { envValue, withVariables } from './envFile.mjs'
import { gitArgs } from './gitArgs.mjs'
import { outerFetch, leadsToOwn, OWN_ADDRESS, ownAddress } from './ownAddress.mjs'
import { createProjectMemory, nestedText, touchedPaths } from './projectMemory.mjs'
import { createMcp } from './mcp.mjs'
import { createMcpRoutes } from './mcpRoutes.mjs'
import { createOwnToolRoutes } from './ownToolRoutes.mjs'
import { createOwnTools } from './ownTools.mjs'
import { createMentionRoutes } from './mentions.mjs'
import { createCommandFiles } from './commandFiles.mjs'
import { createPlaces, realOf, within } from './protectedPlaces.mjs'
import { fullPath, resolvePaths, shownPath, whichHome } from './resolvePaths.mjs'
import { pageAddress } from './webAddress.mjs'
import { createSkillFiles } from './skillFiles.mjs'
import { createSkillPackages } from './skillPackages.mjs'
import { fileFacts } from './fileFacts.mjs'
import { commandEnds, commandText, readCommands } from '../src/shared/commandList.ts'
import { chatPlace, isChatPlace, isOthers } from '../src/shared/chatPlace.ts'
import { durationText } from '../src/shared/fileFacts.ts'
import { belowKeys, judgeKeys } from '../src/shared/keysFolder.ts'
import { diffLines, editLines, lineRange, numbered, replaceOnce } from '../src/shared/tools/edits.mjs'
import { formatFetchedPage, htmlToText } from '../src/shared/tools/pages.mjs'
import { globToRegExp, matchLines, searchPattern } from '../src/shared/tools/search.mjs'
import { ToolError } from '../src/shared/tools/toolError.mjs'

export const HOST = '127.0.0.1'
export const PORT = Number(process.env.SIRCODE_FILES_PORT || 4319)

/** Largest file the agent may write, and largest answer it may read back. */
const MAX_WRITE = 5_000_000
const MAX_ANSWER = 400_000
/** Above this a file is only readable in line ranges. */
const MAX_WHOLE_READ = 20_000_000
/** A command's output is cut here, and it never runs longer than this. */
const MAX_OUTPUT = 24_000
/** The same for a result that goes to a file instead of the model. */
const MAX_SAVED = 2_000_000
const MAX_TIMEOUT = 600_000
/** The deadline of a command in the background. */
const MAX_BACKGROUND = 7_200_000
/** Directories never worth walking: noise, and enormous. */
const IGNORED = new Set(['node_modules', '.git', '.cache', 'dist', '.next', '__pycache__', '.wrangler'])

/**
 * What the keys in preview links are made from, kept across app restarts so
 * that links in saved messages go on working. Older messages have it in their
 * links itself; see `previewed`.
 */
async function previewTokenFor(file) {
  if (typeof file === 'string' && file.trim()) {
    try {
      const saved = (await readFile(file, 'utf8')).trim()
      if (/^[a-f0-9]{32}$/.test(saved)) return saved
    } catch {
      /* first run */
    }
  }
  const token = randomBytes(16).toString('hex')
  if (typeof file === 'string' && file.trim()) {
    try {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, token, 'utf8')
    } catch {
      /* a token that only lives this run still works */
    }
  }
  return token
}

/** Moves a folder's old .quill directory to .sircode once per run, before its first use. */
const migratedRoots = new Map()
const migrateOnce = (root) => {
  if (!migratedRoots.has(root)) migratedRoots.set(root, migrateLegacyDir(root).catch(() => 'none'))
  return migratedRoots.get(root)
}

/** Where image tools save their results, relative to the chat's folder. */
const IMAGE_DIR = '.sircode/analysis'
const VISION_SCRIPT = fileURLToPath(new URL('./image_vision.py', import.meta.url))
const IMAGE_FORMATS = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp' }
const IMAGE_MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.opus': 'audio/ogg',
  '.mkv': 'video/x-matroska',
  '.jfif': 'image/jpeg',
  '.xhtml': 'application/xhtml+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

const mimeFor = (file) => MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'

/** The person's keys and passwords; the service sets it up when it starts. */
let secrets = null
/** Takes their values out of a text. Goes before every cut, which could leave half a value. */
export const hide = (text) => (secrets ? secrets.mask.text(text) : text)
/** What the call in flight may use: the chat it is for, what the person said yes to, and whether each use needs that. Without a chat it uses nothing. */
const secretUse = () => {
  const { place, approved, asks, keys } = pathPolicy.getStore()?.secretUse ?? {}
  return { place: place && typeof place === 'object' ? place : undefined, approved: Array.isArray(approved) ? approved : [], always: asks === true, keys: keys === true }
}

/**
 * The path policy for the tool call in flight. A chat with a folder works inside
 * it; a path that escapes is refused with the absolute path attached, so the
 * reply can ask the person and then call again with allowOutside. A chat with no
 * folder runs with allowOutside from the start. In Auto it is 'auto': every path
 * but one where Sir Code keeps its own things, see protectedPlaces.mjs.
 */
const pathPolicy = new AsyncLocalStorage()

/** What a call may do with `.sircode` folders, the app's data and the server's state; the service sets it up when it starts. */
let places = createPlaces()
/** The person's home folder, which `~` in a path stands for; the service sets it when it starts. */
let homeFolder = os.homedir()
const PRIVATE = "That file holds Sir Code's own keys and stays private."
/** Whether a file that main.mjs would write itself, in the app's workspace, belongs to the app. */
export const isProtected = (root, target) => places.judge(root, target) !== 'free' || places.steers(target)
/** The file in `HEAD:src/a.ts`, `1,5:src/a.ts` or `:(top)src/a.ts`; else the text itself. */
const afterColon = (text) => (/^[A-Za-z]:[\\/]/.test(text) ? text : text.replace(/^:\([^)]*\)|^:[!^/]+|^[^:]*:(?!$)/, ''))
/** A command that names the file outright. The mask covers what other ways may print. */
const namesSecrets = (given) => {
  const text = String(given)
  if (/\.sircode["']?[\\/]+["']?(?:secrets(?:\.json|-key)|own-tools\.json)/i.test(text)) return true
  // In two steps: one pattern for both would read the rest of the text again for every `.sircode`.
  const folder = text.search(/\.sircode/i)
  return folder >= 0 && /\bown-tools\.json/i.test(text.slice(folder + '.sircod'.length))
}

const escapes = (root, target) => !within(root, target)

/** The app's workspace, where the folder of each chat is; the service sets it when it starts. */
let sharedRoot = ''
/** The chat that a tool call works for, '' when none is named. */
const callingChat = () => pathPolicy.getStore()?.chat ?? ''
/** The calling chat's own folder (chatPlace.ts). No question there, whatever folder the chat works in. */
const isOwnPlace = (target) => {
  const place = chatPlace(callingChat())
  if (!place || !sharedRoot) return false
  const folder = path.join(sharedRoot, place)
  if (!within(folder, target)) return false
  // A link in it can lead anywhere.
  const real = realOf(target)
  return real !== null && within(path.join(realOf(sharedRoot) ?? sharedRoot, place), real)
}

/** Resolves a path against the chat's folder, refusing an escape unless allowed; `writes` when the call changes what is there. */
function inside(root, relative, { folder = false, writes = false } = {}) {
  if (typeof relative !== 'string') throw new ToolError('A file path is required.')
  const raw = relative.trim()
  if (!raw) {
    if (folder) return root
    throw new ToolError('A file path is required.')
  }
  if (raw.includes('\0')) throw new ToolError('That path is not valid.')
  const unclear = whichHome(root, raw, homeFolder)
  if (unclear) throw new ToolError(unclear)
  const target = sharedRoot && isChatPlace(raw) ? path.resolve(sharedRoot, raw) : fullPath(root, raw, homeFolder)
  if (isOwnPlace(target)) return target
  const kind = places.judge(root, target)
  if (kind === 'refused') throw new ToolError(PRIVATE)
  const steers = writes && places.steers(target)
  if (kind === 'free' && !steers && !escapes(root, target)) return target
  return mayUse(relative, target, kind === 'asks' || steers)
}

/** The target when the call may use it, else the question for the person; `keys` where Sir Code keeps its own things. */
function mayUse(given, target, keys) {
  const { allowOutside } = pathPolicy.getStore() ?? {}
  if (allowOutside === true || (allowOutside === 'auto' && (!keys || secretUse().keys))) return target
  const error = new ToolError(keys ? `"${given}" is where Sir Code keeps its own things (${target}).` : `"${given}" is outside this chat's folder (${target}).`)
  error.outside = target
  error.keys = keys
  throw error
}

/** Before a target is moved, replaced or deleted with all that is in it. */
async function checkTaking(root, given, target) {
  const kind = await places.judgeTaking(root, target)
  if (kind === 'refused') throw new ToolError(PRIVATE)
  if (kind === 'asks') mayUse(given, target, true)
}

const display = (root, absolute) => {
  const rel = path.relative(root, absolute)
  if (!rel) return '.'
  return shownPath((escapes(root, absolute) ? absolute : rel).split(path.sep).join('/'))
}

/** An entry of `walk` as a list has it. With a `~` on its way it is given from the chat's folder, so that it reads back as it stands. */
const nameIn = (root, { rel, absolute }) => {
  const whole = display(root, absolute)
  return whole.split('/').includes('~') ? whole : rel
}

const size = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

/** The limit of an answer, or far more when the call saves it to a file. */
const roomFor = (limit) => (pathPolicy.getStore()?.full ? MAX_SAVED : limit)

const cut = (raw, most = MAX_ANSWER, limit = roomFor(most), text = hide(raw)) =>
  text.length > limit ? `${text.slice(0, limit)}\n… [cut: ${text.length - limit} more characters]` : text

/** Walks a folder, breadth-first in name order, bounded by `limit`. */
async function walk(root, start, { depth = Infinity, limit = 400 } = {}) {
  const entries = []
  let truncated = false
  // What other chats were given and made is theirs: it is only found by a path that leads there.
  const chat = callingChat()
  const sorted = chat && !isOthers(start, chat)
  let others = false
  const isTheirs = (absolute) => sorted && (isOthers(absolute, chat) || absolute === path.join(sharedRoot, 'attachments'))
  // From above, the places of the app are left out; one the person let the call into is shown.
  const judge = escapes(root, start) || places.judge(root, start) !== 'free' ? places.judgeBelow(start, start, { own: false }) : places.judgeBelow(root, start, { own: true })
  const visit = async (dir, level, prefix) => {
    let children
    try {
      children = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    children.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    for (const child of children) {
      if (IGNORED.has(child.name)) continue
      if (entries.length >= limit) {
        truncated = true
        return
      }
      const rel = prefix ? `${prefix}/${child.name}` : child.name
      const absolute = path.join(dir, child.name)
      if (isTheirs(absolute)) {
        others = true
        continue
      }
      if (judge(absolute, child.isSymbolicLink()) !== 'free') continue
      if (child.isDirectory()) {
        entries.push({ rel, dir: true, absolute })
        if (level < depth) await visit(absolute, level + 1, rel)
      } else {
        let bytes = 0
        try {
          bytes = (await stat(absolute)).size
        } catch {
          /* vanished between readdir and stat */
        }
        entries.push({ rel, dir: false, absolute, bytes })
      }
    }
  }
  await visit(start, 1, '')
  return { entries, truncated, others }
}

let decoder1250
let decoderTried = false

/**
 * Child output is UTF-8 for most tools, but Windows shells answer in the
 * console code page. Decoding as UTF-8 first, and falling back only when that
 * fails, keeps both readable instead of showing replacement characters.
 */
function decode(chunk) {
  const text = chunk.toString('utf8')
  if (!text.includes('\uFFFD')) return text
  if (!decoderTried) {
    decoderTried = true
    try {
      decoder1250 = new TextDecoder('windows-1250')
    } catch {
      decoder1250 = null
    }
  }
  if (decoder1250) return decoder1250.decode(chunk)
  return text.replace(/\uFFFD/g, ' ')
}

/** Gives a stream of a program as text, also when a letter falls on the edge of two chunks. */
function readOutput(stream, take) {
  const letters = wholeLetters()
  stream.on('data', (chunk) => take(decode(letters.push(chunk))))
  stream.on('end', () => take(decode(letters.end())))
}

const where = (root) => `Workspace folder: ${root}`

/** A file's text, or a refusal for binary and oversized files. */
async function readText(file, root) {
  const info = await stat(file)
  if (info.isDirectory()) throw new ToolError(`${display(root, file)} is a folder; use list_files.`)
  if (info.size > MAX_WHOLE_READ) throw new ToolError(`${display(root, file)} is ${size(info.size)}; read it in line ranges with start_line/end_line.`)
  const buffer = await readFile(file)
  if (buffer.subarray(0, 8000).includes(0)) throw new ToolError(`${display(root, file)} is a binary file, not text.`)
  return buffer.toString('utf8')
}

const OTHERS = 'Folders with the attachments and pictures of other chats are left out.'

async function listFiles(root, input) {
  const start = inside(root, input.path ?? '.', { folder: true })
  const info = await stat(start).catch(() => null)
  if (!info) throw new ToolError(`There is no folder at ${display(root, start)}.`)
  if (!info.isDirectory()) throw new ToolError(`${display(root, start)} is a file; use read_file.`)
  const depth = Number.isInteger(input.depth) ? Math.min(5, Math.max(1, input.depth)) : 1
  const limit = Number.isInteger(input.limit) ? Math.min(1000, Math.max(1, input.limit)) : 200
  const matches = typeof input.pattern === 'string' && input.pattern ? globToRegExp(input.pattern) : null
  const { entries, truncated, others } = await walk(root, start, { depth, limit: matches ? limit * 10 : limit })
  const shown = matches ? entries.filter((entry) => matches.test(entry.rel)) : entries
  const cutList = shown.slice(0, limit)
  const isEmpty = !shown.length
  const header = matches
    ? `${display(root, start)} — ${cutList.length} ${cutList.length === 1 ? 'match' : 'matches'} for "${input.pattern}"`
    : `${display(root, start)} — ${cutList.length} ${cutList.length === 1 ? 'entry' : 'entries'}${depth > 1 ? `, ${depth} levels deep` : ''}`
  const lines = cutList.map((entry) => (entry.dir ? `${nameIn(root, entry)}/` : `${nameIn(root, entry)}  (${size(entry.bytes)})`))
  const notes = []
  if (truncated || shown.length > cutList.length) notes.push(`Showing ${cutList.length} of more; narrow the path or pass a pattern.`)
  if (depth < 5 && cutList.some((entry) => entry.dir)) notes.push('Folders are listed one level deep; pass depth to go deeper.')
  if (others) notes.push(OTHERS)
  if (isEmpty) return `${where(root)}\n\n${header}\n(empty)${others ? `\n\n${OTHERS}` : ''}`
  return [where(root), '', header, ...lines, ...(notes.length ? ['', ...notes] : [])].join('\n')
}

async function findFiles(root, input) {
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : ''
  if (!pattern) throw new ToolError('A file name pattern is required, e.g. "**/*.test.ts" or "*config*".')
  const start = inside(root, input.path ?? '.', { folder: true })
  const info = await stat(start).catch(() => null)
  if (!info) throw new ToolError(`There is no folder at ${display(root, start)}.`)
  if (!info.isDirectory()) throw new ToolError(`${display(root, start)} is a file; use read_file.`)
  const limit = Number.isInteger(input.limit) ? Math.min(500, Math.max(1, input.limit)) : 100
  const matches = globToRegExp(pattern)
  // Search the whole workspace, not only the first `limit` entries: a name
  // search that stops before src/ because public/ is large is useless.
  const { entries, truncated, others } = await walk(root, start, { depth: 12, limit: 12_000 })
  const found = entries.filter((entry) => !entry.dir && matches.test(entry.rel))
  const shown = found.slice(0, limit)
  const header = `${display(root, start)} — ${shown.length} ${shown.length === 1 ? 'file' : 'files'} matching "${pattern}"`
  const lines = shown.map((entry) => `${nameIn(root, entry)}  (${size(entry.bytes)})`)
  const notes = []
  if (found.length > shown.length) notes.push(`Showing ${shown.length} of at least ${found.length}; narrow the folder or pattern.`)
  if (truncated) notes.push('The search stopped after 12,000 entries; narrow the folder or pattern.')
  if (others) notes.push(OTHERS)
  return [where(root), '', header, ...(lines.length ? lines : ['(none)']), ...(notes.length ? ['', ...notes] : [])].join('\n')
}

async function readFileTool(root, input) {
  const file = inside(root, input.path)
  const exists = await stat(file).catch(() => null)
  if (!exists) throw new ToolError(`There is no file at ${display(root, file)}. Create it with write_file first.`)
  const content = await readText(file, root)
  const lines = content.split('\n')
  const total = lines.length
  const hasRange = input.start_line !== undefined || input.end_line !== undefined || input.lines !== undefined
  if (!hasRange && input.numbered !== true) return `File: ${display(root, file)} (${total} lines)\n\n${cut(content)}`
  const count = Number.isInteger(input.lines) ? Math.max(1, Math.min(400, input.lines)) : input.numbered === true ? 120 : 400
  const range = lineRange(total, { start: input.start_line, end: input.end_line, count })
  const body = input.numbered === true ? numbered(content, range).text : lines.slice(range.start - 1, range.end).join('\n')
  return `File: ${display(root, file)} (lines ${range.start}-${range.end} of ${total})\n\n${cut(body)}`
}

async function writeFileTool(root, input) {
  const file = inside(root, input.path, { writes: true })
  if (typeof input.content !== 'string') throw new ToolError('content must be a string.')
  if (input.content.length > MAX_WRITE) throw new ToolError(`That is ${size(input.content.length)} of text; the limit is ${size(MAX_WRITE)}.`)
  const existing = await stat(file).catch(() => null)
  if (existing?.isDirectory()) throw new ToolError(`${display(root, file)} is a folder.`)
  if (existing && existing.size > 2048 && input.content.length < existing.size * 0.25 && input.overwrite !== true) {
    throw new ToolError(
      `${display(root, file)} already holds ${size(existing.size)} and the new text is only ${size(input.content.length)} — that looks like an accidental truncation. Read the file, use edit_file for changes, or pass overwrite: true to replace it.`,
    )
  }
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, input.content, 'utf8')
  const lines = input.content.split('\n').length
  const edition = existing ? `Replaced ${display(root, file)}` : `Created ${display(root, file)}`
  return `${edition} — ${lines} ${lines === 1 ? 'line' : 'lines'}, ${size(Buffer.byteLength(input.content))}.`
}

async function editFileTool(root, input) {
  const file = inside(root, input.path, { writes: true })
  const edits = Array.isArray(input.edits) ? input.edits : [{ old_string: input.old_string, new_string: input.new_string, replace_all: input.replace_all }]
  if (!edits.length) throw new ToolError('Provide old_string/new_string or an edits array.')
  const original = await readFile(file, 'utf8').catch(() => {
    throw new ToolError(`There is no file at ${display(root, file)}. Create it with write_file first.`)
  })
  let content = original
  const done = []
  for (const [index, edit] of edits.entries()) {
    if (typeof edit?.old_string !== 'string' || !edit.old_string) throw new ToolError(`Edit ${index + 1}: old_string must be the exact text to replace.`)
    if (typeof edit.new_string !== 'string') throw new ToolError(`Edit ${index + 1}: new_string must be a string.`)
    const result = replaceOnce(content, edit.old_string, edit.new_string, edit.replace_all === true)
    if (result.error === 'missing') throw new ToolError(`Edit ${index + 1}: that text does not appear in ${display(root, file)}. Read the file and copy the exact text.`)
    if (result.error === 'multiple') throw new ToolError(`Edit ${index + 1}: that text appears ${result.occurrences} times. Include more surrounding text so it is unique, or pass replace_all: true.`)
    content = result.text
    const count = result.occurrences === 1 ? '1 occurrence' : `${result.occurrences} occurrences`
    done.push(`edit ${index + 1}: ${count}${result.loose ? ' (indentation matched loosely)' : ''}`)
  }
  if (content.length > MAX_WRITE) throw new ToolError(`The result would be ${size(content.length)}, over the ${size(MAX_WRITE)} limit.`)
  if (content === original) return `No change to ${display(root, file)}.`
  await writeFile(file, content, 'utf8')
  return `Edited ${display(root, file)} — ${done.join('; ')}.`
}

async function editManyTool(root, input) {
  const edits = Array.isArray(input.edits) ? input.edits : []
  if (!edits.length) throw new ToolError('Provide an edits array with path, old_string and new_string.')
  if (edits.length > 30) throw new ToolError('At most 30 edits in one call.')
  const files = new Map()
  const counts = new Map()
  for (const [index, edit] of edits.entries()) {
    if (typeof edit?.path !== 'string' || !edit.path.trim()) throw new ToolError(`Edit ${index + 1}: a file path is required.`)
    if (typeof edit.old_string !== 'string' || !edit.old_string) throw new ToolError(`Edit ${index + 1}: old_string must be the exact text to replace.`)
    if (typeof edit.new_string !== 'string') throw new ToolError(`Edit ${index + 1}: new_string must be a string.`)
    const file = inside(root, edit.path, { writes: true })
    let entry = files.get(file)
    if (!entry) {
      const info = await stat(file).catch(() => null)
      if (!info) throw new ToolError(`Edit ${index + 1}: there is no file at ${display(root, file)}. No file was changed.`)
      if (info.isDirectory()) throw new ToolError(`Edit ${index + 1}: ${display(root, file)} is a folder. No file was changed.`)
      const original = await readFile(file, 'utf8')
      entry = { original, content: original }
      files.set(file, entry)
    }
    const result = replaceOnce(entry.content, edit.old_string, edit.new_string, edit.replace_all === true)
    if (result.error === 'missing') {
      throw new ToolError(`Edit ${index + 1}: that text does not appear in ${display(root, file)}. Read the file and copy the exact text. No file was changed.`)
    }
    if (result.error === 'multiple') {
      throw new ToolError(
        `Edit ${index + 1}: that text appears ${result.occurrences} times in ${display(root, file)}. Include more surrounding text or pass replace_all: true. No file was changed.`,
      )
    }
    entry.content = result.text
    counts.set(file, (counts.get(file) ?? 0) + result.occurrences)
  }
  const changed = [...files].filter(([, entry]) => entry.content !== entry.original)
  if (!changed.length) return 'No changes: the replacement text was already there.'
  for (const [file, entry] of changed) {
    if (entry.content.length > MAX_WRITE) throw new ToolError(`${display(root, file)} would be ${size(entry.content.length)}, over the ${size(MAX_WRITE)} limit. No file was changed.`)
  }
  const written = []
  try {
    for (const [file, entry] of changed) {
      await writeFile(file, entry.content, 'utf8')
      written.push(file)
    }
  } catch (error) {
    const done = written.length ? written.map((file) => display(root, file)).join(', ') : 'none'
    const failed = changed[written.length] ? display(root, changed[written.length][0]) : 'a file'
    throw new ToolError(`Wrote ${done}, then failed on ${failed}: ${error.message}. Check the files; this call is not atomic.`)
  }
  const total = changed.reduce((sum, [file]) => sum + (counts.get(file) ?? 0), 0)
  const rows = changed.map(([file]) => `- ${display(root, file)}: ${counts.get(file)} ${counts.get(file) === 1 ? 'replacement' : 'replacements'}`)
  return `Edited ${changed.length} ${changed.length === 1 ? 'file' : 'files'} with ${total} ${total === 1 ? 'replacement' : 'replacements'}:\n${rows.join('\n')}`
}

/** Several files or ranges, one answer: fewer round trips, less context. */
async function readManyTool(root, input) {
  const list = Array.isArray(input.files) ? input.files : []
  if (!list.length) throw new ToolError('List the files to read, e.g. ["src/a.ts", "src/b.ts:10-40"].')
  if (list.length > 12) throw new ToolError('At most 12 files in one call.')
  const parts = []
  let used = 0
  for (const item of list) {
    let relative = typeof item === 'string' ? item : item?.path
    let start = typeof item === 'object' && item ? item.start_line : undefined
    let end = typeof item === 'object' && item ? item.end_line : undefined
    if (typeof relative !== 'string' || !relative.trim()) throw new ToolError('Every entry needs a file path.')
    // "path:10-40" is a convenient shorthand for a range.
    const range = /^(.*?):(\d+)(?:-(\d+))?$/.exec(relative)
    if (range && typeof item === 'string') {
      relative = range[1]
      start = Number(range[2])
      end = range[3] ? Number(range[3]) : Number(range[2])
    }
    const file = inside(root, relative)
    const exists = await stat(file).catch(() => null)
    if (!exists) {
      parts.push(`=== ${display(root, file)}\n(no such file)`)
      continue
    }
    const shown = numbered(await readText(file, root), { start, end, count: 200 })
    const section = `=== ${display(root, file)} (lines ${shown.start}-${shown.end} of ${shown.total})\n${shown.text}`
    if (used + section.length > MAX_ANSWER) {
      parts.push(`=== ${display(root, file)}\n(not shown: the answer is already ${size(used)})`)
      continue
    }
    used += section.length
    parts.push(section)
  }
  return parts.join('\n\n')
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/** Metadata and a checksum, without putting the file's text in the answer. */
async function fileInfo(root, input) {
  const file = inside(root, input.path)
  const info = await stat(file).catch(() => null)
  if (!info) throw new ToolError(`There is no file or folder at ${display(root, file)}.`)
  const lines = [
    `Path: ${display(root, file)}`,
    `Type: ${info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'}`,
    `Size: ${size(info.size)} (${info.size} bytes)`,
    `Modified: ${info.mtime.toISOString()}`,
    `Created: ${info.birthtime.toISOString()}`,
    `Permissions: ${(info.mode & 0o777).toString(8).padStart(3, '0')}`,
    `MIME: ${info.isDirectory() ? 'inode/directory' : mimeFor(file)}`,
  ]
  if (info.isDirectory()) {
    const children = await readdir(file).catch(() => [])
    lines.push(`Entries: ${children.length}`)
    return lines.join('\n')
  }
  const { width, height, durationMs, taken } = await fileFacts(file, info)
  if (width) lines.push(`Dimensions: ${width}×${height} px`)
  if (durationMs) lines.push(`Duration: ${durationText(durationMs)}`)
  if (taken) lines.push(`Taken: ${taken}`)
  if (info.size > 100 * 1024 * 1024) {
    lines.push('SHA-256: not computed (the file is over 100 MB)')
    return lines.join('\n')
  }
  lines.push(`SHA-256: ${await hashFile(file)}`)
  if (info.size <= MAX_WHOLE_READ) {
    const buffer = await readFile(file).catch(() => null)
    if (buffer && !buffer.subarray(0, 8000).includes(0)) {
      const text = buffer.toString('utf8')
      lines.push(
        'Kind: text',
        `Lines: ${text.length ? text.split(/\r?\n/).length : 0}`,
        `Words: ${(text.match(/\S+/g) ?? []).length}`,
        `Characters: ${text.length}`,
      )
    } else lines.push('Kind: binary')
  }
  return lines.join('\n')
}

/** How much of the end of a file one look reads. */
const WATCHED_BYTES = 4 * 1024 * 1024
const WATCHED_ENTRIES = 2_000

/**
 * One look of a wait at a file or folder (waiting.ts), as JSON for the Worker:
 * whether it is there, a sign that changes with it, and the first line that
 * matches. `from` leaves out what was there before: 'end', or the `at` of the
 * look before; a file that still has `sign` is not read again.
 */
async function lookAt(root, input) {
  const target = inside(root, input.path)
  const info = await stat(target).catch((error) => {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw new ToolError(`${display(root, target)} cannot be read (${error?.code ?? 'unknown error'}).`)
  })
  if (!info) return JSON.stringify({ there: false, sign: '', at: 0 })
  if (info.isDirectory()) {
    if (input.pattern) throw new ToolError('A folder has no lines. Wait for it to change, or give the path of a file.')
    const { entries } = await walk(root, target, { limit: WATCHED_ENTRIES })
    // The app's own files change with every command.
    const watched = entries.filter(({ rel }) => !/(^|\/)\.sircode(\/|$)/.test(rel))
    const signs = await Promise.all(watched.map(async ({ rel, dir, absolute, bytes }) => (dir ? `${rel}/` : `${rel} ${bytes} ${(await stat(absolute).catch(() => null))?.mtimeMs ?? 0}`)))
    return JSON.stringify({ there: true, sign: createHash('sha256').update(signs.join('\n')).digest('hex'), at: 0 })
  }
  const state = { there: true, sign: `${info.size} ${info.mtimeMs} ${info.ino}`, at: info.size }
  if (!input.pattern || input.from === 'end' || input.sign === state.sign) return JSON.stringify(state)
  // Shorter than before: it was started anew.
  const from = Math.max(Number(input.from) > info.size ? 0 : Number(input.from) || 0, info.size - WATCHED_BYTES)
  const handle = await open(target, 'r')
  try {
    const mark = Buffer.alloc(2)
    await handle.read(mark, 0, 2, 0)
    // PowerShell writes its files so.
    const wide = mark[0] === 0xff && mark[1] === 0xfe
    const start = wide ? from - (from % 2) : from
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(info.size - start), 0, info.size - start, start)
    const read = buffer.subarray(0, bytesRead)
    const text = read.toString(wide ? 'utf16le' : 'utf8')
    // A line that is not finished is read again with the next look.
    state.at = start + (wide ? (text.lastIndexOf('\n') + 1) * 2 : read.lastIndexOf(10) + 1)
    const pattern = new RegExp(String(input.pattern), 'i')
    const line = text.split(/\r?\n/).find((each) => pattern.test(each.slice(0, 2_000)))
    if (line !== undefined) state.line = line.trim().slice(0, 1_000)
    return JSON.stringify(state)
  } finally {
    await handle.close()
  }
}

async function editLinesTool(root, input) {
  const file = inside(root, input.path, { writes: true })
  const edits = Array.isArray(input.edits) ? input.edits : [input]
  if (!edits.length) throw new ToolError('Provide edits: [{op, start_line, end_line, content}].')
  const original = await readFile(file, 'utf8').catch(() => {
    throw new ToolError(`There is no file at ${display(root, file)}.`)
  })
  const { text: content, total, labels } = editLines(original, edits)
  if (content.length > MAX_WRITE) throw new ToolError(`The result would be ${size(content.length)}, over the ${size(MAX_WRITE)} limit.`)
  if (content === original) return `No change to ${display(root, file)}.`
  await writeFile(file, content, 'utf8')
  return `Edited ${display(root, file)} — ${labels.join('; ')}. Now ${total} lines.`
}

/** Search with the shape of grep: regex, context lines, files or counts. */
async function grepTool(root, input) {
  const query = typeof input.query === 'string' ? input.query : ''
  if (!query) throw new ToolError('A search pattern is required.')
  const pattern = searchPattern(query, { regex: input.regex !== false, wholeWord: input.whole_word === true, caseSensitive: input.case_sensitive === true })
  const start = inside(root, input.path ?? '.', { folder: true })
  const matches = typeof input.pattern === 'string' && input.pattern ? globToRegExp(input.pattern) : null
  const limit = Number.isInteger(input.max_results) ? Math.min(300, Math.max(1, input.max_results)) : 60
  const context = Number.isInteger(input.context) ? Math.min(6, Math.max(0, input.context)) : 0
  const mode = ['content', 'files', 'count'].includes(input.mode) ? input.mode : 'content'
  const { entries } = await walk(root, start, { depth: 12, limit: 4000 })
  const output = []
  const files = []
  let found = 0
  let scanned = 0
  let clipped = false
  for (const entry of entries) {
    if (found >= limit) break
    if (entry.dir) continue
    if (matches && !matches.test(entry.rel)) continue
    if (entry.bytes > MAX_WRITE) continue
    let text
    try {
      text = await readText(entry.absolute, root)
    } catch {
      continue
    }
    scanned++
    const lines = matchLines(text, pattern, { limit: limit - found, context: mode === 'content' ? context : 0 })
    const hits = lines.filter(({ hit }) => hit).length
    if (!hits) continue
    const name = nameIn(root, entry)
    files.push(mode === 'files' ? name : `${name}: ${hits}`)
    found += hits
    if (found >= limit) clipped = true
    if (mode !== 'content') continue
    let previous = 0
    for (const { line, text, hit } of lines) {
      if (context && previous && line > previous + 1) output.push('--')
      const mark = hit ? ':' : '-'
      output.push(`${name}${mark}${line}${mark} ${hide(text).trim().slice(0, 240)}`)
      previous = line
      if (output.length > 500) {
        clipped = true
        break
      }
    }
    if (output.length > 500) break
  }
  const where = display(root, start)
  if (!found) return `No matches for "${query}" in ${where} (${scanned} files searched).`
  const header = `${found} ${found === 1 ? 'match' : 'matches'} in ${files.length} ${files.length === 1 ? 'file' : 'files'} for "${query}" in ${where} (${scanned} searched):`
  const body = mode === 'content' ? output : files
  const notes = []
  if (clipped) notes.push(`Stopped at ${limit} matches; narrow the search with path or pattern.`)
  return [header, '', ...body, ...(notes.length ? ['', ...notes] : [])].join('\n')
}

async function createDirTool(root, input) {
  const dir = inside(root, input.path, { folder: true, writes: true })
  if (dir === root) return `Workspace folder already exists: ${root}`
  const existing = await stat(dir).catch(() => null)
  if (existing?.isFile()) throw new ToolError(`${display(root, dir)} is a file.`)
  await mkdir(dir, { recursive: true })
  return `${existing ? 'Folder already existed' : 'Created folder'} ${display(root, dir)}/`
}

/** Where an entry really stands: its folder with links resolved, but not the entry itself. */
const entryOf = (target) => path.join(realOf(path.dirname(target)) ?? path.dirname(target), path.basename(target))

async function moveFileTool(root, input) {
  const from = inside(root, input.from, { writes: true })
  const to = inside(root, input.to, { writes: true })
  if (from === root || to === root) throw new ToolError('The workspace folder itself cannot be moved.')
  await checkTaking(root, input.from, from)
  await checkTaking(root, input.to, to)
  const source = await stat(from).catch(() => null)
  if (!source) throw new ToolError(`There is nothing at ${display(root, from)}.`)
  const [really, wanted] = [entryOf(from), entryOf(to)]
  if (really === wanted) throw new ToolError(`${display(root, from)} is already there.`)
  if (within(really, wanted)) throw new ToolError(`${display(root, from)} cannot be moved into itself.`)
  if (within(wanted, really)) throw new ToolError(`${display(root, from)} is inside ${display(root, to)}, so it cannot take its place. Move it somewhere else first.`)
  const target = await stat(to).catch(() => null)
  // Where capitals do not count, a new spelling of the name finds the file itself.
  const itself = target && target.ino === source.ino && target.dev === source.dev && really.toLowerCase() === wanted.toLowerCase()
  if (target && !itself) {
    if (input.overwrite !== true) throw new ToolError(`${display(root, to)} already exists; pass overwrite: true to replace it.`)
    if (target.isDirectory() && !source.isDirectory()) throw new ToolError(`${display(root, to)} is a folder.`)
  }
  await mkdir(path.dirname(to), { recursive: true })
  try {
    const left = target && !itself ? await replace(from, to) : await rename(from, to)
    return `Moved ${display(root, from)} → ${display(root, to)}.${left ? ` What was there before could not be deleted and is now ${display(root, left)}.` : ''}`
  } catch (error) {
    const kept = error?.aside ? ` What was at ${display(root, to)} is now ${display(root, error.aside)}.` : ''
    if (error?.code === 'EXDEV') throw new ToolError(`${display(root, to)} is on another drive, and this tool only moves within one. Nothing was moved: copy it there with a command instead.${kept}`)
    throw new ToolError(`${display(root, from)} could not be moved (${error?.code ?? error?.message}).${kept || ' Nothing was changed.'}`)
  }
}

async function deleteFileTool(root, input) {
  const target = inside(root, input.path, { folder: true, writes: true })
  if (target === root) throw new ToolError('The workspace folder itself cannot be deleted.')
  await checkTaking(root, input.path, target)
  const info = await stat(target).catch(() => null)
  if (!info) throw new ToolError(`There is nothing at ${display(root, target)}.`)
  if (info.isDirectory()) {
    if (input.recursive !== true) {
      // Every name counts, also those that searches skip: rmdir takes only an empty folder.
      const children = await readdir(target)
      if (children.length) throw new ToolError(`${display(root, target)} is a folder with ${children.length} entries; pass recursive: true to delete it and everything in it.`)
      await rmdir(target)
      return `Deleted empty folder ${display(root, target)}/.`
    }
    await rm(target, { recursive: true, force: true })
    return `Deleted folder ${display(root, target)}/ and its contents.`
  }
  await rm(target, { force: true })
  return `Deleted ${display(root, target)}.`
}

/** The variables for a program that the call names secrets for. */
const secretVariables = async (input) => (input.secrets === undefined || input.secrets === null || input.secrets.length === 0 ? {} : await secrets.variables(input.secrets, secretUse()))

const MARKED = 'The text has a [secret …] mark in it, which stands for a value you cannot see. Written out, it would replace the real value. Leave that part as it is, or use write_env_file or the secrets parameter.'
const refuseMarks = (text) => {
  if (secrets?.marks(text)) throw new ToolError(MARKED)
}

/** Every command runs as a task here; the service sets it up when it starts. */
let commandTasks = null

const NOT_ASKED = "That command could reach the place where Sir Code keeps its own things, so it needs the person's permission, and nobody was asked."
/** Whether a command that starts in these folders names the app's data or the server's state. */
const reaches = (command, at) => places.judgeLine(command, { at }).asks

/** Starts the command of a call, or its list of them, in the workspace as one task with a deadline. One that only `reads` changes no files. */
async function startCommand(root, input, { timeoutMs, keep = false, full = false, reads = false } = {}) {
  const { commands, mode, error } = readCommands(input)
  if (error) throw new ToolError(error)
  for (const command of commands) {
    if (namesSecrets(command)) throw new ToolError(PRIVATE)
    refuseMarks(command)
  }
  const cwd = input.cwd ? inside(root, input.cwd, { folder: true }) : root
  const info = await stat(cwd).catch(() => null)
  if (!info?.isDirectory()) throw new ToolError(`There is no folder at ${display(root, cwd)}.`)
  const { place, keys } = secretUse()
  const real = await realpath(cwd)
  if (place && !keys && commands.some((command) => reaches(command, [cwd, real]))) throw new ToolError(NOT_ASKED)
  const below = belowKeys(real)
  // The question was judged by the path as given; a link can lead elsewhere.
  if (place && !keys && below !== belowKeys(cwd) && commands.some((command) => judgeKeys(command, below).asks)) {
    throw new ToolError(`${display(root, cwd)} is a link into a .sircode folder. Run this with the real path as cwd, so the person can be asked.`)
  }
  const env = await secretVariables(input)
  const watch = reads ? null : await commandWatch({ cwd })
  // The log sits in the chat's own folder, where its file tools can read it.
  const started = commandTasks.start({ command: commandText(commands), ...(commands.length > 1 ? { commands, mode } : {}), cwd, where: display(root, cwd), timeoutMs, keep, logDir: path.join(root, '.sircode', 'tasks'), startedBy: pathPolicy.getStore()?.startedBy ?? '', env, watch, ...(full ? { head: MAX_SAVED } : {}) })
  started.catch(() => watch?.end())
  return started
}

/**
 * Looks at a call of Claude Code as at one of the app's own tools, after the
 * person's side has allowed it: throws when the path or the command is not to
 * be used. Gives what ends the record of its changes.
 */
async function beginClaudeCall(root, { tool, input, cwd }) {
  const at = typeof cwd === 'string' && path.isAbsolute(cwd) ? cwd : root
  const given = input?.file_path ?? input?.notebook_path ?? input?.path
  // Its own folder may have moved with a cd; the chat's folder stays what it was.
  const full = typeof given === 'string' && given.trim() && !/^[~/\\]|^[A-Za-z]:/.test(given.trim()) ? path.resolve(at, given) : given
  if (['Bash', 'PowerShell'].includes(tool)) {
    const command = String(input?.command ?? '')
    if (namesSecrets(command)) throw new ToolError(PRIVATE)
    refuseMarks(command)
    const { place, keys } = secretUse()
    const real = realOf(at) ?? at
    if (place && !keys && (reaches(command, [at, real]) || judgeKeys(command, belowKeys(real)).asks)) throw new ToolError(NOT_ASKED)
    const watch = await commandWatch({ cwd: at })
    return () => watch?.end()
  }
  if (['Write', 'Edit', 'NotebookEdit'].includes(tool)) {
    for (const text of [input?.content, input?.new_string, input?.new_source]) if (typeof text === 'string') refuseMarks(text)
    return changing(inside(root, full, { writes: true }))
  }
  if (tool === 'Read') {
    inside(root, full)
    return null
  }
  if (['Glob', 'Grep'].includes(tool)) {
    const target = inside(root, full ?? at, { folder: true })
    // It would read what is in there without asking about each file.
    if (await places.holds(target)) throw new ToolError(PRIVATE)
  }
  return null
}

/** How a command ended, in a few words. */
const endOf = ({ state, exitCode }, timeoutMs) =>
  state === 'timeout' ? `stopped after ${Math.round(timeoutMs / 1000)}s (timeout)` : state === 'killed' ? 'stopped before it finished' : `exit code ${exitCode}`

/** The most each text may take so that all fit in `total`: short ones leave their room to the long ones. */
function shareOf(lengths, total) {
  let left = total
  for (const [index, length] of lengths.toSorted((a, b) => a - b).entries()) {
    const share = Math.floor(left / (lengths.length - index))
    if (length > share) return share
    left -= length
  }
  return total
}

/** What a finished list says to the model: how each command ended, then a block for each. */
function listAnswer({ parts, where, timeoutMs, head = MAX_OUTPUT }) {
  const limit = Math.min(head, shareOf(parts.flatMap((part) => [part.stdout.length, part.stderr.length]), 2 * head))
  const blocks = parts.map((part, index) => {
    const lines = ['', `[${index + 1}] $ ${part.command}`]
    if (part.state === 'waiting') return [...lines, 'not run'].join('\n')
    if (part.stdout.trim()) lines.push(cut(part.stdout.trimEnd(), limit))
    if (part.stderr.trim()) lines.push('stderr:', cut(part.stderr.trimEnd(), limit))
    if (!part.stdout.trim() && !part.stderr.trim()) lines.push('(no output)')
    return [...lines, '', part.error ?? endOf(part, timeoutMs)].join('\n')
  })
  const ends = parts.map((part) => (part.state === 'waiting' ? 'not run' : part.error ? 'could not start' : endOf(part, timeoutMs)))
  return [commandEnds(ends), `in ${where}`, ...blocks].join('\n')
}

/** What a finished command says to the model: its output, then how it ended. */
function commandAnswer(task) {
  if (task.parts) return listAnswer(task)
  const parts = [`$ ${task.command}`, `in ${task.where}`, '']
  if (task.stdout?.trim()) parts.push(cut(task.stdout.trimEnd(), task.head ?? MAX_OUTPUT))
  if (task.stderr?.trim()) parts.push('', 'stderr:', cut(task.stderr.trimEnd(), task.head ?? MAX_OUTPUT))
  if (!task.stdout?.trim() && !task.stderr?.trim()) parts.push(task.tail?.trim() ? task.tail.trim() : '(no output)')
  parts.push('', task.error ?? endOf(task, task.timeoutMs))
  return parts.join('\n')
}

/** Runs the command or the list of a call to its end, with a deadline and bounded output. */
async function runCommand(root, input) {
  const timeoutMs = Number.isInteger(input.timeout_seconds) ? Math.min(MAX_TIMEOUT, Math.max(1, input.timeout_seconds * 1000)) : 30_000
  const { id } = await startCommand(root, input, { timeoutMs })
  return commandAnswer(await commandTasks.wait(id, timeoutMs + 5_000))
}

function webUrl(raw) {
  let url
  try {
    url = new URL(String(raw))
  } catch {
    throw new ToolError('That is not a valid URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ToolError('Only http and https URLs can be fetched.')
  return url
}

/** Largest answer that is read as text, and largest file that is downloaded. */
const MAX_BODY = 10 * 1024 * 1024
const MAX_DOWNLOAD = 100 * 1024 * 1024

/** The bytes of an answer as they come. It ends with an error above `limit`, whatever size the server named. */
async function* bodyOf(response, limit) {
  let bytes = 0
  // Leaving the loop closes the connection.
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length
    if (bytes > limit) throw new ToolError(`The answer is larger than ${size(limit)}, the limit here.`)
    yield chunk
  }
}

/** `response.text()` with that limit. */
async function bodyText(response) {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of bodyOf(response, MAX_BODY)) text += decoder.decode(chunk, { stream: true })
  return text + decoder.decode()
}

const flavour = (contentType) => (contentType || '').split(';')[0].trim() || 'unknown'

async function webSearch(root, input, host) {
  if (!host.webSearch) throw new ToolError('Web search is only available in the desktop app.')
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (!query) throw new ToolError('A search query is required.')
  const site = typeof input.site === 'string' ? input.site.trim().replace(/^site:/i, '') : ''
  const max = Math.min(10, Math.max(1, Number(input.max_results) || 6))
  const depth = input.depth === 'deep' ? 'deep' : 'auto'
  return await host.webSearch({ query: site ? `${query} site:${site}` : query, max, depth })
}

async function fetchUrl(root, input) {
  const url = webUrl(input.url)
  let response
  try {
    response = await outerFetch(url, { signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'sir-code/1.0' } })
  } catch (error) {
    if (error?.name === 'OwnAddress') throw new ToolError(OWN_ADDRESS)
    throw new ToolError(error?.name === 'TimeoutError' ? 'The site took too long to answer.' : 'The site could not be reached.')
  }
  const type = flavour(response.headers.get('content-type'))
  const body = await bodyText(response).catch((error) => {
    if (error instanceof ToolError) throw new ToolError(`${error.message} Save it with download_file instead.`)
    throw new ToolError('The answer broke off before it was complete.')
  })
  const isHtml = type.includes('html')
  const title = isHtml ? (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim() : ''
  const text = isHtml ? htmlToText(body) : body
  return formatFetchedPage({
    url: response.url,
    title,
    text: cut(text, 30_000),
    status: `${response.status} ${response.statusText}`.trim(),
    type,
    size: size(Buffer.byteLength(body)),
  })
}

async function httpRequest(root, input) {
  const url = webUrl(input.url)
  let method = String(input.method || 'GET').toUpperCase()
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) throw new ToolError(`${method} is not a method this tool sends.`)
  const headers = { 'user-agent': 'sir-code/1.0', ...(input.headers && typeof input.headers === 'object' ? input.headers : {}) }
  let body
  if (input.json !== undefined) {
    body = JSON.stringify(input.json)
    headers['content-type'] ??= 'application/json'
  } else if (typeof input.body === 'string') body = input.body
  const send = new Headers()
  try {
    for (const [name, value] of Object.entries(headers)) send.set(name, String(value))
  } catch {
    throw new ToolError('One of the headers has a name or a value that cannot be sent.')
  }
  const own = await secrets.headers(url.href, secretUse())
  for (const [name, value] of own) send.set(name, value)
  let response
  let at = url
  const signal = AbortSignal.timeout(30_000)
  try {
    // Redirects are followed here, one by one, so a key never goes along to another host.
    for (let hops = 0; ; hops++) {
      if (await leadsToOwn(at)) throw new ToolError(OWN_ADDRESS)
      response = await fetch(at, { method, headers: send, body: method === 'GET' || method === 'HEAD' ? undefined : body, redirect: 'manual', signal })
      const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')
      if (!next) break
      if (hops >= 20) throw new ToolError('The site redirects too many times.')
      const to = webUrl(new URL(next, at))
      await response.body?.cancel().catch(() => {})
      if (to.origin !== at.origin) for (const name of ['authorization', 'cookie', 'proxy-authorization', ...own.map(([header]) => header)]) send.delete(name)
      if ((response.status === 303 && method !== 'HEAD') || (response.status < 303 && method === 'POST')) {
        method = 'GET'
        for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) send.delete(name)
      }
      at = to
    }
  } catch (error) {
    if (error instanceof ToolError) throw error
    throw new ToolError(error?.name === 'TimeoutError' ? 'The request timed out.' : 'The request could not be made.')
  }
  const text = await bodyText(response).catch((error) => {
    if (error instanceof ToolError) throw new ToolError(`${error.message} Save it with download_file instead.`)
    throw new ToolError('The answer broke off before it was complete.')
  })
  const picked = ['content-type', 'date', 'server', 'location', 'cache-control'].map((name) => [name, response.headers.get(name)]).filter(([, value]) => value)
  return [
    `${method} ${at.href}`,
    ...(own.length ? [at.origin === url.origin ? 'Sent with the secret saved for this host.' : 'The secret saved for the first host was not sent on to this one.'] : []),
    `Status: ${response.status} ${response.statusText}`.trim(),
    ...picked.map(([name, value]) => `${name}: ${value}`),
    '',
    text ? cut(text, 30_000) : '(empty body)',
  ].join('\n')
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function probePort(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    let settled = false
    const finish = (open) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

async function portCheck(root, input) {
  const host = typeof input.host === 'string' && input.host.trim() ? input.host.trim() : '127.0.0.1'
  const port = Number(input.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ToolError('port must be a whole number between 1 and 65535.')
  const waitSeconds = Math.min(30, Math.max(0, Number(input.wait_seconds) || 0))
  const started = Date.now()
  let open = false
  while (true) {
    const remaining = waitSeconds * 1000 - (Date.now() - started)
    open = await probePort(host, port, Math.max(250, Math.min(1500, remaining || 1500)))
    if (open || Date.now() - started >= waitSeconds * 1000) break
    await delay(Math.min(250, Math.max(0, waitSeconds * 1000 - (Date.now() - started))))
  }
  const elapsed = ((Date.now() - started) / 1000).toFixed(1)
  return open
    ? `${host}:${port} accepts TCP connections (checked in ${elapsed}s).`
    : `${host}:${port} did not accept a TCP connection within ${elapsed}s. It may be closed, blocked, or listening on another interface.`
}

async function waitForHttp(root, input) {
  const url = webUrl(input.url)
  const wantedStatus = Number.isInteger(input.expected_status) ? input.expected_status : 0
  if (wantedStatus && (wantedStatus < 100 || wantedStatus > 599)) throw new ToolError('expected_status must be between 100 and 599, or 0 for any 2xx-3xx answer.')
  const wantedText = typeof input.text === 'string' ? input.text : ''
  const timeoutSeconds = Math.min(120, Math.max(1, Number(input.timeout_seconds) || 30))
  const interval = Math.min(5000, Math.max(200, Number(input.interval_ms) || 500))
  const started = Date.now()
  const deadline = started + timeoutSeconds * 1000
  let attempts = 0
  let last = 'no request completed'
  while (true) {
    attempts++
    const remaining = deadline - Date.now()
    try {
      const response = await outerFetch(url, {
        signal: AbortSignal.timeout(Math.max(500, Math.min(10_000, remaining))),
        headers: { 'user-agent': 'sircode-wait/1.0' },
      })
      const statusOk = wantedStatus ? response.status === wantedStatus : response.status >= 200 && response.status < 400
      if (!statusOk) {
        last = `HTTP ${response.status} ${response.statusText}`.trim()
        await response.body?.cancel().catch(() => {})
      } else if (wantedText) {
        const body = await bodyText(response)
        if (body.includes(wantedText)) {
          const elapsed = ((Date.now() - started) / 1000).toFixed(1)
          return [
            `${url.href} is ready.`,
            `Status: ${response.status} ${response.statusText}`.trim(),
            `Waited: ${elapsed}s after ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`,
            ...(response.url !== url.href ? [`Final URL: ${response.url}`] : []),
            `Found the expected text: ${JSON.stringify(wantedText)}`,
          ].join('\n')
        }
        last = `HTTP ${response.status}, but the expected text was not there yet (${body.length} characters read)`
      } else {
        const elapsed = ((Date.now() - started) / 1000).toFixed(1)
        return [
          `${url.href} is ready.`,
          `Status: ${response.status} ${response.statusText}`.trim(),
          `Waited: ${elapsed}s after ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`,
          ...(response.url !== url.href ? [`Final URL: ${response.url}`] : []),
        ].join('\n')
      }
    } catch (error) {
      if (error?.name === 'OwnAddress') throw new ToolError(OWN_ADDRESS)
      // Asking again would only fetch as much again.
      if (error instanceof ToolError) throw error
      last = error?.name === 'TimeoutError' ? 'the request timed out' : String(error?.message || 'the request failed')
    }
    if (Date.now() >= deadline) break
    await delay(Math.min(interval, Math.max(0, deadline - Date.now())))
  }
  throw new ToolError(`No successful answer from ${url.href} within ${timeoutSeconds}s (${attempts} attempts). Last result: ${last}.`)
}

async function downloadFile(root, input) {
  const url = webUrl(input.url)
  const target = inside(root, input.path, { writes: true })
  const existing = await stat(target).catch(() => null)
  if (existing?.isDirectory()) throw new ToolError(`${display(root, target)} is a folder.`)
  if (existing && input.overwrite !== true) throw new ToolError(`${display(root, target)} already exists; pass overwrite: true to replace it.`)
  let response
  try {
    response = await outerFetch(url, { signal: AbortSignal.timeout(60_000), headers: { 'user-agent': 'sir-code/1.0' } })
  } catch (error) {
    if (error?.name === 'OwnAddress') throw new ToolError(OWN_ADDRESS)
    throw new ToolError('The file could not be downloaded.')
  }
  if (!response.ok) throw new ToolError(`The server answered ${response.status}.`)
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > MAX_DOWNLOAD) {
    await response.body?.cancel().catch(() => {})
    throw new ToolError(`That file is ${size(declared)}; the limit is ${size(MAX_DOWNLOAD)}.`)
  }
  await mkdir(path.dirname(target), { recursive: true })
  const bytes = await saveStream(target, bodyOf(response, MAX_DOWNLOAD)).catch((error) => {
    if (error instanceof ToolError) throw new ToolError(`${error.message} Nothing was saved.`)
    if (error?.code === 'ENOSPC') throw new ToolError('The disk is full. Nothing was saved.')
    throw new ToolError(['EACCES', 'EPERM', 'EBUSY'].includes(error?.code) ? `${display(root, target)} could not be written.` : 'The download broke off before it was complete. Nothing was saved.')
  })
  return `Downloaded ${display(root, target)} — ${size(bytes)}${declared ? '' : ' (size unknown to the server)'}.`
}

const GIT_READ_ONLY = ['status', 'diff', 'log', 'show', 'branch', 'remote', 'stash', 'blame', 'rev-parse', 'ls-files', 'grep', 'describe', 'tag', 'shortlog', 'reflog']

async function gitTool(root, input) {
  const subcommand = String(input.subcommand || '').trim()
  if (!GIT_READ_ONLY.includes(subcommand)) throw new ToolError(`Only read-only git commands are available: ${GIT_READ_ONLY.join(', ')}.`)
  const args = Array.isArray(input.args) ? input.args.map(String) : []
  const cwd = input.cwd ? inside(root, input.cwd, { folder: true }) : root
  const room = roomFor(MAX_OUTPUT)
  const line = `git ${subcommand} ${args.join(' ')}`.trim()
  if (namesSecrets(line)) throw new ToolError(PRIVATE)
  const { refused, paths, texts } = gitArgs(subcommand, args)
  if (refused) throw new ToolError(`git ${subcommand} does not take ${refused} here: this tool passes on only options that choose what is shown, written in full.`)
  for (const text of texts) for (const each of [text, afterColon(text)]) if (places.judge(root, path.resolve(cwd, each)) === 'refused') throw new ToolError(PRIVATE)
  // Of two files or folders that are there, diff shows everything, also what git does not keep.
  const withState = subcommand === 'diff' && paths.filter((given) => existsSync(path.resolve(cwd, given))).length > 1
  for (const given of paths) {
    // `HEAD:src/a.ts` names a file inside a commit; `a..b` and `HEAD~2` are no paths, and stay inside.
    for (const each of new Set([given, afterColon(given)])) {
      const target = path.resolve(cwd, each)
      if (await places.holds(target, { withState })) throw new ToolError(PRIVATE)
      if (path.isAbsolute(each) || /^\.\.(?:[\\/]|$)/.test(each) || places.judge(root, target) !== 'free') inside(root, target)
    }
  }
  // reflog and stash have a word of their own first; their options come after it.
  const lead = /^(?:reflog|stash)$/.test(subcommand) && args[0] && !args[0].startsWith('-') ? args.slice(0, 1) : []
  const quiet = ['diff', 'log', 'show', 'blame'].includes(subcommand) || (subcommand === 'reflog' && (!lead.length || lead[0] === 'show')) || (subcommand === 'stash' && ['show', 'list'].includes(lead[0]))
  return await new Promise((resolve) => {
    // Neither the folder's settings nor its attributes may start a program here.
    const child = spawn('git', ['-c', 'core.fsmonitor=false', subcommand, ...lead, ...(quiet ? ['--no-ext-diff', '--no-textconv'] : []), ...args.slice(lead.length)], { cwd, windowsHide: true, env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' } })
    let output = ''
    let failed = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
    readOutput(child.stdout, (text) => {
      if (output.length < room) output += text
    })
    readOutput(child.stderr, (text) => {
      if (failed.length < 4000) failed += text
    })
    const done = (summary) => {
      clearTimeout(timer)
      const parts = [`$ ${line}`, `in ${display(root, cwd)}`, '']
      if (output.trim()) parts.push(cut(output.trimEnd(), MAX_OUTPUT))
      if (failed.trim()) parts.push('', 'stderr:', cut(failed.trimEnd(), 4000))
      if (!output.trim() && !failed.trim()) parts.push('(no output)')
      parts.push('', summary)
      resolve(parts.join('\n'))
    }
    child.on('error', (error) => done(error?.code === 'ENOENT' ? 'git is not installed on this computer' : `could not start git: ${error.message}`))
    child.on('close', (code) => done(code === 0 ? 'exit code 0' : `exit code ${code} (not a git repository? then run git init)`))
  })
}

async function systemInfo(root, input) {
  const cpus = os.cpus()
  const [drive] = [root.slice(0, root.indexOf(':') + 1) || '/']
  let free = ''
  try {
    const stats = await statfs(drive + (process.platform === 'win32' ? '\\' : ''))
    free = ` — ${size(stats.bavail * stats.bsize)} free of ${size(stats.blocks * stats.bsize)}`
  } catch {
    /* not every platform reports it */
  }
  const hours = Math.floor(os.uptime() / 3600)
  const disk = free ? free.replace(/^ — /, '') : 'unknown'
  return [
    `Computer: ${os.hostname()} (${os.platform()} ${os.release()}, ${os.arch()})`,
    `User: ${os.userInfo().username} · home ${os.homedir()}`,
    `CPU: ${cpus[0]?.model?.trim() ?? 'unknown'} — ${cpus.length} cores`,
    `Memory: ${size(os.freemem())} free of ${size(os.totalmem())}`,
    `Disk ${root.slice(0, 2)}: ${disk}`,
    `Uptime: ${hours}h ${Math.round((os.uptime() % 3600) / 60)}m`,
    `Now: ${new Date().toString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
    `Workspace: ${root}`,
  ].join('\n')
}

async function clipboardRead(root, input, host) {
  if (!host.clipboardRead) throw new ToolError('The clipboard is only available in the desktop app.')
  const text = await host.clipboardRead()
  return text ? `Clipboard (${text.length} characters):\n\n${cut(text, 20_000)}` : 'The clipboard is empty.'
}

async function clipboardWrite(root, input, host) {
  if (!host.clipboardWrite) throw new ToolError('The clipboard is only available in the desktop app.')
  const text = typeof input.text === 'string' ? input.text : ''
  if (!text) throw new ToolError('Nothing to copy: text is empty.')
  await host.clipboardWrite(text)
  return `Copied ${text.length} characters to the clipboard.`
}

async function openPath(root, input, host) {
  const target = inside(root, input.path)
  const info = await stat(target).catch(() => null)
  if (!info) throw new ToolError(`There is nothing at ${display(root, target)}.`)
  // The call may use this path, so the sidebar can serve it too instead of
  // answering 403 after the reply said it opened.
  await pathPolicy.getStore()?.serve?.(target, info.isDirectory())
  if (info.isDirectory()) {
    if (!host.previewFolder) throw new ToolError('Previews are only available in the desktop app.')
    const shown = await host.previewFolder(target)
    if (!shown) throw new ToolError('The app window is not ready to show the folder.')
    return `Opened folder ${display(root, target)} in the right sidebar.`
  }
  if (!info.isFile()) throw new ToolError(`There is nothing to open at ${display(root, target)}.`)
  if (!host.preview) throw new ToolError('Previews are only available in the desktop app.')
  const shown = await host.preview(target)
  if (!shown) throw new ToolError('The app window is not ready to show a preview.')
  return `Opened ${display(root, target)} in the right sidebar preview.`
}

// ---------------------------------------------------------------------------
// Terminals: long-lived shells the model can talk to across several turns.
// A session keeps its own buffer, so writing and reading are separate steps.

/** Ends a line in a shell. Only Windows wants the \r; elsewhere it would be a part of the last word. */
const ENTER = process.platform === 'win32' ? '\r\n' : '\n'
const SESSIONS = new Map()
const MAX_BUFFER = 200_000
let sessionCount = 0
/** Everything a terminal prints also goes here, for the app's own terminal panel. */
const TERMINAL_LISTENERS = new Set()

const shellFor = () => (process.platform === 'win32' ? process.env.COMSPEC || 'cmd.exe' : process.env.SHELL || '/bin/bash')

/** Shells a person or the model can ask for by name. */
const SHELL_NAMES = ['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh']

function resolveShell(name) {
  if (name === undefined || name === null || name === '') return shellFor()
  const key = String(name).trim().toLowerCase()
  if (!SHELL_NAMES.includes(key)) {
    throw new ToolError(`Unknown shell "${name}". Use one of: ${SHELL_NAMES.join(', ')}.`)
  }
  const windows = process.platform === 'win32'
  if (key === 'cmd') return windows ? process.env.ComSpec || 'cmd.exe' : 'cmd'
  if (key === 'powershell') return windows ? 'powershell.exe' : 'pwsh'
  if (key === 'pwsh') return windows ? 'pwsh.exe' : 'pwsh'
  if (key === 'bash') return windows ? 'bash.exe' : process.env.SHELL || '/bin/bash'
  if (key === 'sh') return windows ? 'sh.exe' : '/bin/sh'
  return windows ? 'zsh.exe' : '/bin/zsh'
}

export function onTerminalOutput(listener) {
  TERMINAL_LISTENERS.add(listener)
  return () => TERMINAL_LISTENERS.delete(listener)
}

function pushOutput(session, text) {
  session.buffer += text
  // The buffer's length stops growing once it is full; this count does not.
  session.printed += text.length
  if (session.buffer.length > MAX_BUFFER) {
    const dropped = session.buffer.length - MAX_BUFFER
    session.buffer = session.buffer.slice(dropped)
    session.cursor = Math.max(0, session.cursor - dropped)
  }
  session.idleAt = Date.now()
  for (const wake of session.waiters.splice(0)) wake()
  for (const listener of TERMINAL_LISTENERS) {
    try {
      listener(session.id, text, session.exited ? { code: session.code } : null)
    } catch {
      /* one broken listener must not stop the terminal */
    }
  }
}

/** Runs `shell` in a session, replacing whatever ran before it. With `command` the session is that one command, and ends with it. */
function attachShell(session, shell, command) {
  const options = { cwd: session.cwd, windowsHide: true, env: { ...process.env, ...session.env } }
  // A group of its own, so that stopping it also stops what it started.
  session.group = process.platform !== 'win32'
  const child = command ? spawn(command, { ...options, shell: true, detached: session.group }) : spawn(shell, [], { ...options, detached: session.group })
  session.child = child
  session.shell = shell
  session.exited = false
  session.code = null
  for (const stream of [child.stdout, child.stderr]) {
    const letters = wholeLetters()
    const hidden = secrets?.mask.stream(3)
    const show = (bytes, last = false) => {
      const text = decode(bytes)
      const shown = hidden ? hidden.push(text) + (last ? hidden.end() : '') : text
      if (shown) pushOutput(session, shown)
    }
    stream?.on('data', (chunk) => show(letters.push(chunk)))
    stream?.on('end', () => show(letters.end(), true))
  }
  child.on('error', (error) => {
    if (session.child !== child) return
    session.exited = true
    pushOutput(session, `\n[could not start ${shell}: ${error.message}]`)
  })
  child.on('exit', (code) => {
    if (session.child !== child) return
    session.exited = true
    session.code = code
    if (command) pushOutput(session, '')
    else pushOutput(session, `\n[process exited with code ${code ?? 'unknown'}]`)
  })
}

function stopChild(session) {
  if (!session.child || session.exited) return
  try {
    if (session.group && session.child.pid) process.kill(-session.child.pid, 'SIGTERM')
    else session.child.kill('SIGTERM')
  } catch {
    /* it has just ended */
  }
  if (process.platform === 'win32' && session.child.pid) spawn('taskkill', ['/pid', String(session.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}

function switchShell(session, name) {
  const shell = resolveShell(name)
  stopChild(session)
  session.buffer = ''
  session.cursor = 0
  session.keys = keysStart(session)
  attachShell(session, shell)
  pushOutput(session, `[shell: ${shell}]\n`)
  return shell
}

/** Where a new shell of the session is, seen from the places of the app; see keysFolder.ts and protectedPlaces.mjs. `typed` is a line that is not finished. */
function keysStart(session) {
  let real = session.cwd
  try {
    real = realpathSync.native(session.cwd)
  } catch {
    /* not there: the shell does not start either */
  }
  const found = [belowKeys(session.cwd), belowKeys(real)].filter((below) => below !== null)
  return { below: found.length ? Math.min(...found) : null, near: { at: [...new Set([session.cwd, real])] }, typed: '' }
}
/** What a line does, read together with an unfinished one before it. */
function judgeLine({ keys: { typed, below, near } }, text) {
  const own = judgeKeys(typed + text, below)
  const app = places.judgeLine(typed + text, near)
  return { asks: own.asks || app.asks, below: own.below, near: app.from }
}
/** Remembers where the line can leave the shell. */
function noteLine(session, text, submit = true) {
  const open = !submit || /[\\^`]$/.test(text)
  if (open) session.keys.typed += submit ? `${text}\n` : text
  else {
    const { below, near } = judgeLine(session, text)
    session.keys = { below, near, typed: '' }
  }
}

/** `secrets` are those it was started with, as `{ id, name }`, for the chat `chat`. */
function createSession(cwd, shellName, env = {}, { secrets = [], chat = '', command = '' } = {}) {
  const session = {
    env,
    secrets,
    chat,
    id: `term-${++sessionCount}`,
    child: null,
    shell: '',
    cwd,
    buffer: '',
    printed: 0,
    cursor: 0,
    startedAt: Date.now(),
    idleAt: Date.now(),
    exited: false,
    code: null,
    waiters: [],
  }
  session.keys = keysStart(session)
  attachShell(session, command || resolveShell(shellName), command)
  SESSIONS.set(session.id, session)
  return session
}

function sessionById(id) {
  const session = SESSIONS.get(String(id ?? ''))
  if (!session) {
    const known = [...SESSIONS.keys()]
    throw new ToolError(known.length ? `No terminal ${id}. Open ones: ${known.join(', ')}.` : 'No terminal is open. Start one with terminal_start.')
  }
  return session
}

/** A terminal that has secrets is there for its own chat alone, and for the person. */
const isOpenTo = (session, chat) => !session.secrets.length || (Boolean(chat) && session.chat === chat)
const openSessions = () => [...SESSIONS.values()].filter((session) => isOpenTo(session, secretUse().place?.chat))
function toolSession(id) {
  const open = openSessions()
  const session = open.find((each) => each.id === String(id ?? ''))
  if (!session) throw new ToolError(open.length ? `No terminal ${id}. Open ones: ${open.map((each) => each.id).join(', ')}.` : 'No terminal is open. Start one with terminal_start.')
  return session
}

async function terminalStart(root, input) {
  const cwd = input.cwd ? inside(root, input.cwd, { folder: true }) : root
  const info = await stat(cwd).catch(() => null)
  if (!info?.isDirectory()) throw new ToolError(`There is no folder at ${display(root, cwd)}.`)
  const env = await secretVariables(input)
  const { place } = secretUse()
  const given = Object.keys(env).length ? await secrets.wanted({ names: input.secrets }, place) : []
  const session = createSession(cwd, input.shell, env, { secrets: given.map(({ id, name }) => ({ id, name })), chat: place?.chat ?? '' })
  return `Started ${session.id}: ${session.shell}\nin ${display(root, cwd)}${Object.keys(env).length ? `\nwith the variables ${Object.keys(env).join(', ')}` : ''}\n\nWrite to it with terminal_write, then read the result with terminal_read.`
}

/** Switches an open terminal to another shell, keeping its id. */
async function terminalShell(root, input) {
  const session = toolSession(input.session)
  const shell = switchShell(session, input.shell)
  return `${session.id} now runs ${shell}.`
}

/** The app's own terminal: same sessions the model's tools use. */
export function openUserTerminal({ cwd, shell } = {}) {
  const session = createSession(path.resolve(cwd || defaultWorkspace()), shell)
  return { id: session.id, shell: session.shell, cwd: session.cwd }
}

/** One command that the person started, such as a backend. The agent can read it like any terminal. */
export function startUserRun({ cwd, command, file = null }) {
  const session = createSession(path.resolve(cwd), undefined, { BROWSER: 'none' }, { command: String(command) })
  session.file = file
  return { id: session.id }
}

/** The runs of files, for a window that was loaded again. */
export const userRuns = () =>
  [...SESSIONS.values()].filter((session) => session.file).map(({ id, file, buffer, exited, code }) => ({ id, file, output: buffer, ended: exited ? { code } : null }))

/** Ends what runs in a terminal; what it printed stays. */
export function stopUserRun(id) {
  const session = SESSIONS.get(String(id))
  if (session) stopChild(session)
  return Boolean(session)
}

/** Nothing the person started outlives the app. */
export function stopAllRuns() {
  for (const session of SESSIONS.values()) stopChild(session)
}

export function terminalSnapshot(id) {
  const session = sessionById(id)
  return { id: session.id, shell: session.shell, cwd: session.cwd, output: session.buffer, exited: session.exited }
}

export function writeUserTerminal(id, line) {
  const session = sessionById(id)
  const text = String(line ?? '')
  // `terminal bash` and friends change the shell instead of running a command.
  const ask = /^terminal\s+(\S+)\s*$/i.exec(text.trim())
  if (ask) {
    const shell = switchShell(session, ask[1])
    return { shell }
  }
  if (!session.exited) {
    noteLine(session, text)
    session.child.stdin.write(`${text}${ENTER}`)
  }
  return { shell: session.shell }
}

export function switchUserTerminalShell(id, name) {
  const session = sessionById(id)
  return { shell: switchShell(session, name) }
}

export function closeUserTerminal(id) {
  const session = sessionById(id)
  SESSIONS.delete(session.id)
  stopChild(session)
  return { ok: true }
}

async function terminalWrite(root, input) {
  const session = toolSession(input.session)
  if (session.exited) throw new ToolError(`${session.id} has already exited. Start a new terminal.`)
  const text = typeof input.input === 'string' ? input.input : ''
  if (!text) throw new ToolError('Nothing to write: input is empty.')
  if (namesSecrets(text)) throw new ToolError(PRIVATE)
  refuseMarks(text)
  // What is written runs with the secrets, like a new command would.
  const { approved, always, keys } = secretUse()
  const unasked = (await secrets.again(session.secrets)).filter((item) => (always || !item.withoutAsking) && !approved.includes(item.id))
  if (unasked.length) throw new ToolError(`This terminal has ${unasked.map((item) => item.name).join(', ')}, so writing to it needs the person's permission, and nobody was asked.`)
  if (!keys && judgeLine(session, text).asks) throw new ToolError("With what this terminal did before, that line could reach the folder with Sir Code's own keys, so it needs the person's permission, and nobody was asked. Send it again so they can be.")
  const submit = input.submit !== false
  noteLine(session, text, submit)
  session.child.stdin.write(submit ? `${text}${ENTER}` : text)
  return `Wrote ${text.length} characters to ${session.id}${submit ? ' and pressed Enter' : ''}. Read the output with terminal_read.`
}

async function terminalRead(root, input) {
  const session = toolSession(input.session)
  const wait = Math.min(10, Math.max(0, Number(input.wait_seconds) || 0)) * 1000
  if (wait > 0) {
    // Collect until the terminal goes quiet: a command that has already echoed
    // its line may still be about to print its results.
    const deadline = Date.now() + wait
    let last = session.printed
    let quietSince = Date.now()
    while (Date.now() < deadline && !session.exited) {
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (session.printed !== last) {
        last = session.printed
        quietSince = Date.now()
      } else if (Date.now() - quietSince >= 500) break
    }
  }
  const fresh = session.buffer.slice(session.cursor)
  session.cursor = session.buffer.length
  const state = session.exited ? `exited with code ${session.code ?? 'unknown'}` : 'running'
  const head = `${session.id} (${session.shell}, ${state}) in ${display(root, session.cwd)}`
  return fresh.trim() ? `${head}\n\n${cut(fresh, 20_000)}` : `${head}\n\n(no new output)`
}

async function terminalList(root, input) {
  const open = openSessions()
  if (!open.length) return 'No terminal is open. Start one with terminal_start.'
  const now = Date.now()
  const lines = open.map(
    (session) =>
      `${session.id}  ${session.shell}  ${display(root, session.cwd)}  ${session.exited ? `exited (${session.code})` : 'running'}  started ${Math.round((now - session.startedAt) / 1000)}s ago, idle ${Math.round((now - session.idleAt) / 1000)}s`,
  )
  return ['Open terminals:', ...lines].join('\n')
}

async function terminalClose(root, input) {
  const session = toolSession(input.session)
  SESSIONS.delete(session.id)
  stopChild(session)
  return `Closed ${session.id}.`
}

async function processList(root, input) {
  const filter = typeof input.filter === 'string' ? input.filter.trim().toLowerCase() : ''
  const windows = process.platform === 'win32'
  const [command, args] = windows ? ['tasklist', ['/FO', 'CSV', '/NH']] : ['ps', ['-eo', 'pid=,comm=,args=']]
  const output = await new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true })
    let text = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
    readOutput(child.stdout, (more) => {
      if (text.length < 400_000) text += more
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(text)
    })
  })
  if (!output.trim()) throw new ToolError('The list of processes could not be read.')
  const rows = output
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .map((line) =>
      windows
        ? line.split('","').map((cell) => cell.replace(/^"|"$/g, '').replace(/[\u00a0\u202f]/g, ' '))
        : line.trim().split(/\s+/),
    )
    .filter((cells) => cells.length >= (windows ? 5 : 3))
    .filter((cells) => !filter || cells.join(' ').toLowerCase().includes(filter))
  if (!rows.length) return `No process matches "${input.filter}".`
  const shown = rows.slice(0, 60)
  const lines = windows
    ? shown.map((cells) => `${cells[1].padStart(7)}  ${cells[0]}  ${cells[4]}`)
    : shown.map((cells) => `${cells[0].padStart(7)}  ${cells[1]}  ${cells.slice(2).join(' ')}`)
  return [`Processes${filter ? ` matching "${input.filter}"` : ''}: ${rows.length}${rows.length > shown.length ? ` (showing ${shown.length})` : ''}`, '', ...lines].join('\n')
}

// The sidebar browser. The page, its clicks and its typing live in the app
// window; these are the model's handles on it.
/** Hidden names, but `.sircode` has artifacts and pictures; what is private in it is judged elsewhere. */
const isHiddenName = (name) => name.startsWith('.') && name.toLowerCase() !== '.sircode' && name !== '.well-known'
/** The file behind an address of a preview. */
const fileOfPreview = (pathname) => path.resolve(decodeURIComponent(pathname.slice('/preview/'.length).split('/').slice(1).join('/')))
/**
 * Not the app itself in a browser either: there the agent could answer its own
 * questions. `localhost:4319` counts too. A preview of a file is fine where the
 * file itself is.
 */
async function refuseOwn(root, address) {
  try {
    pageAddress(address)
  } catch (error) {
    throw new ToolError(error.message)
  }
  for (const each of [address, `http://${address}`]) {
    if (!(await leadsToOwn(each))) continue
    if (await leadsToOwn(each, { look: true })) throw new ToolError(OWN_ADDRESS)
    inside(root, fileOfPreview(new URL(each).pathname))
  }
}

async function webOpen(root, input, host) {
  if (!host.webOpen) throw new ToolError('The browser is only available in the desktop app.')
  const url = typeof input.url === 'string' ? input.url.trim() : ''
  if (!url) throw new ToolError('A URL or address is required.')
  await refuseOwn(root, url)
  return await host.webOpen(url)
}

async function webRead(root, input, host) {
  if (!host.webRead) throw new ToolError('The browser is only available in the desktop app.')
  return await host.webRead()
}

async function webClick(root, input, host) {
  if (!host.webClick) throw new ToolError('The browser is only available in the desktop app.')
  const hasPoint = Number.isFinite(Number(input.x)) && Number.isFinite(Number(input.y))
  if (!input.selector && !input.text && !hasPoint) throw new ToolError('Give a selector, some text, or an x and y to click.')
  return await host.webClick(input)
}

async function webType(root, input, host) {
  if (!host.webType) throw new ToolError('The browser is only available in the desktop app.')
  if (typeof input.selector !== 'string' || !input.selector.trim()) throw new ToolError('A selector for the field is required.')
  if (typeof input.text !== 'string' || !input.text) throw new ToolError('Nothing to type: text is empty.')
  return await host.webType(input)
}

async function webBack(root, input, host) {
  if (!host.webBack) throw new ToolError('The browser is only available in the desktop app.')
  return await host.webBack()
}

async function webCall(name, host, ...args) {
  if (typeof host[name] !== 'function') throw new ToolError('This browser tool is only available in the desktop app.')
  return await host[name](...args)
}

async function webNavigate(root, input, host) {
  const url = typeof input.url === 'string' ? input.url.trim() : ''
  if (!url) throw new ToolError('A URL or address is required.')
  await refuseOwn(root, url)
  return await webCall('webNavigate', host, url)
}

async function webInfo(root, input, host) {
  return await webCall('webInfo', host)
}

async function webSnapshot(root, input, host) {
  return await webCall('webSnapshot', host, input)
}

async function webFind(root, input, host) {
  if (typeof input.query !== 'string' || !input.query.trim()) throw new ToolError('Some text to find is required.')
  return await webCall('webFind', host, input)
}

async function webText(root, input, host) {
  return await webCall('webText', host, input)
}

async function webHtml(root, input, host) {
  return await webCall('webHtml', host, input)
}

async function webGet(root, input, host) {
  if (typeof input.selector !== 'string' || !input.selector.trim()) throw new ToolError('A selector is required.')
  return await webCall('webGet', host, input)
}

async function webWait(root, input, host) {
  const hasTarget = ['selector', 'text', 'url_includes'].some((key) => typeof input[key] === 'string' && input[key].trim())
  if (!hasTarget) throw new ToolError('Give a selector, text or url_includes to wait for.')
  return await webCall('webWait', host, input)
}

async function webPress(root, input, host) {
  if (typeof input.key !== 'string' || !input.key.trim()) throw new ToolError('A key is required, e.g. Enter or Tab.')
  return await webCall('webPress', host, input)
}

async function webHover(root, input, host) {
  const hasTarget = Boolean(input.selector || input.text) || (Number.isFinite(Number(input.x)) && Number.isFinite(Number(input.y)))
  if (!hasTarget) throw new ToolError('Give a selector, text or x and y coordinates to hover.')
  return await webCall('webHover', host, input)
}

async function webScroll(root, input, host) {
  return await webCall('webScroll', host, input)
}

async function webSelect(root, input, host) {
  if (typeof input.selector !== 'string' || !input.selector.trim()) throw new ToolError('A selector for the select field is required.')
  return await webCall('webSelect', host, input)
}

async function webEval(root, input, host) {
  if (typeof input.code !== 'string' || !input.code.trim()) throw new ToolError('Some JavaScript code is required.')
  return await webCall('webEval', host, input)
}

async function webConsole(root, input, host) {
  return await webCall('webConsole', host, input)
}

async function webScreenshot(root, input, host) {
  return await webCall('webScreenshot', host, input)
}

async function webForward(root, input, host) {
  return await webCall('webForward', host)
}

async function webReload(root, input, host) {
  return await webCall('webReload', host)
}

async function previewClose(root, input, host) {
  if (!host.previewClose) throw new ToolError('Previews are only available in the desktop app.')
  const done = await host.previewClose()
  if (!done) throw new ToolError('The app window is not ready to close the preview.')
  return 'Closed the sidebar preview and went back to the file list.'
}

async function previewReload(root, input, host) {
  if (!host.previewReload) throw new ToolError('Previews are only available in the desktop app.')
  const done = await host.previewReload()
  if (!done) throw new ToolError('The app window is not ready to reload the preview.')
  return 'Reloaded the file in the sidebar preview.'
}

// Artifacts are self-contained HTML pages the agent builds for the person to
// look at. They live beside the project, in .sircode/artifacts, and open in the
// same preview the Files app uses.
const ARTIFACT_DIR = '.sircode/artifacts'

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

const artifactPage = (title, body, description = '') => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; padding: 40px 28px 64px; background: #faf9f7; color: #23211d; font: 16px/1.65 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 760px; margin: 0 auto; }
  h1 { font-size: 30px; line-height: 1.2; letter-spacing: -0.02em; margin: 0 0 8px; }
  h2 { font-size: 20px; margin: 32px 0 10px; }
  h3 { font-size: 16px; margin: 24px 0 8px; }
  p, li { max-width: 68ch; }
  .lede { margin: 0 0 28px; color: #6d675d; font-size: 15px; }
  a { color: #8a5a19; }
  code { background: #efede8; border-radius: 5px; padding: 1px 5px; font: 0.9em ui-monospace, "Cascadia Code", Menlo, monospace; }
  pre { background: #24211c; color: #f3eee4; border-radius: 10px; padding: 14px 16px; overflow: auto; }
  pre code { background: none; padding: 0; color: inherit; }
  table { border-collapse: collapse; width: 100%; margin: 16px 0; font-size: 14px; }
  th, td { border-bottom: 1px solid #e2ded7; padding: 8px 10px; text-align: left; }
  th { color: #6d675d; font-weight: 600; }
  blockquote { margin: 16px 0; padding: 2px 16px; border-left: 3px solid #d8c9ae; color: #6d675d; }
  img, video { max-width: 100%; height: auto; border-radius: 8px; }
  hr { border: 0; border-top: 1px solid #e2ded7; margin: 28px 0; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
${description ? `<p class="lede">${escapeHtml(description)}</p>` : ''}
${body}
</main>
</body>
</html>
`

/** Resolves an artifact path, keeping every artifact inside .sircode/artifacts. */
function artifactTarget(root, raw) {
  const cleaned = String(raw ?? '').replace(/\\/g, '/').trim().replace(/^\/+/, '')
  if (!cleaned) throw new ToolError('An artifact path is required, e.g. "report.html".')
  const relative = cleaned.includes('/') ? cleaned : `${ARTIFACT_DIR}/${cleaned}`
  const target = inside(root, relative)
  const folder = inside(root, ARTIFACT_DIR, { folder: true })
  if (target !== folder && !target.startsWith(folder + path.sep)) throw new ToolError('Artifacts live in .sircode/artifacts.')
  return target
}

const artifactExists = async (target) => Boolean((await stat(target).catch(() => null))?.isFile())

/** A file of a new artifact, which has to stay in the artifact's own folder. */
function artifactFile(folder, raw) {
  const file = String(raw ?? '').trim()
  const full = sharedRoot && isChatPlace(file) ? path.resolve(sharedRoot, file) : fullPath(folder, file, homeFolder)
  if (!within(folder, full) || full === folder) throw new ToolError(`"${raw}" is outside the artifact's folder. Give paths relative to it, e.g. "assets/style.css".`)
  return inside(folder, file)
}

async function artifactCreate(root, input, host) {
  if (!host.preview) throw new ToolError('Artifacts are only available in the desktop app.')
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : 'Artifact'
  // A page with its own files, a slide deck, or a Word document.
  if (Array.isArray(input.files) && input.files.length) {
    const folder = inside(root, ARTIFACT_DIR, { folder: true })
    await mkdir(folder, { recursive: true })
    const slug = artifactSlug(title)
    let target = path.join(folder, slug)
    for (let n = 2; await stat(target).catch(() => null); n++) target = path.join(folder, `${slug}-${n}`)
    const wanted = typeof input.entry === 'string' && input.entry.trim() ? input.entry : 'index.html'
    // All checked before any is written, so a refused one leaves no half of an artifact.
    const files = input.files
      .filter((file) => file && typeof file.path === 'string' && typeof file.content === 'string')
      .map((file) => [artifactFile(target, file.path), file])
    const entry = artifactFile(target, wanted)
    await mkdir(target, { recursive: true })
    for (const [destination, file] of files) {
      await mkdir(path.dirname(destination), { recursive: true })
      await writeFile(destination, file.content, 'utf8')
    }
    if (!(await artifactExists(entry))) throw new ToolError('The entry file was not among the files, e.g. "index.html".')
    await writeFile(
      path.join(target, ARTIFACT_MANIFEST),
      JSON.stringify({ title, kind: input.kind === 'slides' ? 'slides' : 'page', entry: path.relative(target, entry).split(path.sep).join('/'), description: typeof input.description === 'string' ? input.description : '', createdAt: Date.now() }, null, 2),
      'utf8',
    )
    const shown = await host.preview(entry)
    return `Created artifact ${display(root, entry)} with ${input.files.length} files${shown ? ' and opened it in the sidebar preview' : ''}.`
  }
  if (input.kind === 'slides' || input.kind === 'document') {
    const made = await createArtifact(root, {
      title,
      kind: input.kind,
      description: typeof input.description === 'string' ? input.description : '',
      slides: Array.isArray(input.slides) ? input.slides : [],
      text: typeof input.text === 'string' ? input.text : '',
    })
    const shown = await host.preview(made.entry)
    return `Created ${input.kind} artifact ${display(root, made.entry)}${shown ? ' and opened it in the sidebar preview' : ''}.`
  }
  const body = typeof input.html === 'string' ? input.html : typeof input.content === 'string' ? input.content : ''
  if (!body.trim()) throw new ToolError('Nothing to put in the artifact: send html.')
  const folder = inside(root, ARTIFACT_DIR, { folder: true })
  await mkdir(folder, { recursive: true })
  const slug = artifactSlug(title)
  let target = path.join(folder, `${slug}.html`)
  for (let n = 2; await artifactExists(target); n++) target = path.join(folder, `${slug}-${n}.html`)
  await writeFile(target, input.full_page === true ? body : artifactPage(title, body, typeof input.description === 'string' ? input.description : ''), 'utf8')
  const shown = await host.preview(target)
  return `Created artifact ${display(root, target)}${shown ? ' and opened it in the sidebar preview' : ''}.`
}

async function artifactUpdate(root, input, host) {
  if (!host.preview) throw new ToolError('Artifacts are only available in the desktop app.')
  const target = artifactTarget(root, input.path)
  if (!(await artifactExists(target))) throw new ToolError(`There is no artifact at ${display(root, target)}.`)
  const body = typeof input.html === 'string' ? input.html : typeof input.content === 'string' ? input.content : ''
  if (!body.trim()) throw new ToolError('Nothing to write: send html.')
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : path.basename(target, '.html')
  await writeFile(target, input.full_page === true ? body : artifactPage(title, body, typeof input.description === 'string' ? input.description : ''), 'utf8')
  const shown = await host.preview(target)
  return `Updated artifact ${display(root, target)}${shown ? ' and showed it in the sidebar preview' : ''}.`
}

async function artifactRead(root, input, host) {
  const target = artifactTarget(root, input.path)
  if (!(await artifactExists(target))) throw new ToolError(`There is no artifact at ${display(root, target)}.`)
  const text = await readFile(target, 'utf8')
  return [`Artifact ${display(root, target)} (${text.length} characters):`, '', hide(text).slice(0, 100_000)].join('\n')
}

async function artifactList(root, input, host) {
  const items = await listArtifacts(root)
  if (!items.length) return 'There are no artifacts yet. Create one with artifact_create.'
  const rows = items.map(
    (item) =>
      `${display(root, item.entry)} — “${item.title}” — ${item.kind}${item.files > 1 ? `, ${item.files} files` : ''} — ${Math.round(item.bytes / 1024)} KB — ${new Date(item.updatedAt).toISOString().slice(0, 16).replace('T', ' ')}`,
  )
  return [`Artifacts (${rows.length}):`, ...rows].join('\n')
}

// A linked file may be the way to start a project: package.json, a server
// entry, or a Python app. That earns a play button beside the link.
// What actually opens a listening socket, as opposed to merely importing a
// framework or defining an app object. The play button must not appear for a
// library, a test, or a build/watch script.
const NODE_SERVER = /(?:\b(?:http|https|net|tls)\s*\.\s*createServer\s*\(|\.listen\s*\(|\bBun\s*\.\s*serve\s*\(|\bDeno\s*\.\s*serve\s*\(|\bserve\s*\(\s*\{[^}]*\bfetch\s*:)/m
const PYTHON_RUN = /(?:\b(?:app|application|server|api)\s*\.\s*run\s*\(|\buvicorn\s*\.\s*run\s*\(|\b(?:Threading)?HTTPServer\s*\(|\bsocketserver\.TCPServer\b)/i
const PYTHON_TEST = /^(?:test_|conftest\.py$)/i
const SERVER_ENTRY = /^(?:server|index|app|main|api|run|start)\.(?:m?js|cjs|ts|mts|cts|py)$/i
const SERVER_CONFIG = /^(?:vite|next|nuxt|astro|svelte|remix|webpack|rollup|parcel)\.config\.(?:m?js|cjs|ts|mts|cts)$/i
const TEST_FILE = /(?:^|[._-])(?:test|spec|tests)(?:[._-]|$)/i

/** Comments and strings can mention listen() or django without running them. */
const stripComments = (source, python = false) =>
  python
    ? source.split('\n').map((line) => line.replace(/(^|\s)#.*$/, '$1')).join('\n')
    : source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
const stripJs = (source) => stripComments(source).replace(/(['"`])(?:\\[\s\S]|(?!\1)[^\\])*\1/g, '""')
const stripPython = (source) =>
  stripComments(source, true)
    .replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, '""')
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')

async function projectFile(folder, name) {
  try {
    return await readFile(path.join(folder, name), 'utf8')
  } catch {
    return null
  }
}

async function packageFolder(folder, root) {
  let current = folder
  for (let depth = 0; depth < 5; depth++) {
    const raw = await projectFile(current, 'package.json')
    if (raw) {
      try {
        const pkg = JSON.parse(raw)
        if (pkg && typeof pkg === 'object') return { folder: current, pkg }
      } catch {
        return null
      }
    }
    const parent = path.dirname(current)
    if (parent === current || (root && !parent.startsWith(root))) break
    current = parent
  }
  return null
}

async function packageManager(folder) {
  for (const [lock, manager] of [
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun'],
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
  ]) {
    if (await stat(path.join(folder, lock)).catch(() => null)) return manager
  }
  return 'npm'
}

function pythonPlan(base, folder, source) {
  const name = base.toLowerCase()
  if (PYTHON_TEST.test(name)) return null
  const clean = stripPython(source)
  if (name === 'manage.py') {
    // Keep string literals here: DJANGO_SETTINGS_MODULE usually lives in one.
    const unquoted = stripComments(source, true)
    if (!/\bdjango\b|execute_from_command_line|DJANGO_SETTINGS_MODULE/i.test(unquoted)) return null
    return { command: 'python manage.py runserver', cwd: folder, label: 'Django server', kind: 'python' }
  }
  const stem = path.basename(base, path.extname(base))
  const app = /^\s*([A-Za-z_]\w*)\s*=\s*(?:FastAPI|Flask)\s*\(/m.exec(clean)?.[1] ?? 'app'
  const fastapi = /\bFastAPI\s*\(/.test(clean)
  const flask = /\bFlask\s*\(/.test(clean)
  if (PYTHON_RUN.test(clean)) return { command: `python ${JSON.stringify(base)}`, cwd: folder, label: `python ${base}`, kind: 'python' }
  // An app object without a run call is still a server; the framework CLI can
  // start it, and that is better than running a file that exits immediately.
  if (fastapi) return { command: `python -m uvicorn ${JSON.stringify(`${stem}:${app}`)} --reload`, cwd: folder, label: `uvicorn ${stem}:${app}`, kind: 'python' }
  if (flask) {
    const target = app === 'app' ? stem : `${stem}:${app}`
    return { command: `python -m flask --app ${JSON.stringify(target)} run`, cwd: folder, label: `flask ${target}`, kind: 'python' }
  }
  return null
}

/** Does a package script actually start a listening server? */
async function scriptRunsServer(command, cwd) {
  const cmd = command.trim()
  if (!cmd) return false
  // "vite build --watch" and "next build" are builds, not servers; a command
  // that builds and then starts/previews is still a server.
  if (/\bbuild\b/i.test(cmd) && !/\b(?:start|serve|preview)\b/i.test(cmd)) return false
  const direct = /\b(?:vite|next\s+(?:dev|start)|nuxt\s+(?:dev|start|preview)|astro\s+(?:dev|preview)|remix\s+vite:dev|ng\s+(?:serve|dev)|vue-cli-service\s+serve|svelte-kit\s+(?:dev|preview)|react-scripts\s+start|webpack(?:-dev-server)?\s+serve|parcel|serve|http-server|uvicorn|flask\s+(?:(?:--app\s+\S+)\s+)?run|gunicorn|django-admin\s+runserver|manage\.py\s+runserver|http\.server)\b/i
  if (direct.test(cmd)) return true
  // A bare runtime command is only a server when the file it runs is one.
  const match = /(?:^|[\s"'&|;])(?:node|tsx|ts-node|nodemon|bun|deno(?:\s+run)?|python3?)\s+(?:--?[\w-]+\s+)*(?:watch\s+|serve\s+|run\s+)?["']?([^\s"'&|;]+\.(?:m?js|cjs|ts|mts|cts|py))/.exec(cmd)
  if (!match) return false
  const file = path.resolve(cwd, match[1])
  const info = await stat(file).catch(() => null)
  if (!info?.isFile() || info.size > 200_000) return false
  const source = await readFile(file, 'utf8').catch(() => '')
  if (/\.py$/i.test(file)) {
    // The script runs this exact file, so a framework CLI suggestion would not
    // help here: it needs its own run call.
    return PYTHON_RUN.test(stripPython(source))
  }
  return NODE_SERVER.test(stripJs(source))
}

async function detectServerPlan(absolute, root) {
  const info = await stat(absolute).catch(() => null)
  if (!info) return null
  const base = path.basename(absolute)
  const relative = path.relative(root, absolute)
  if (TEST_FILE.test(base) || /(?:^|[\\/])(?:__tests__|tests?)[\\/]/i.test(relative)) return null
  const folder = info.isDirectory() ? absolute : path.dirname(absolute)
  const isProjectFolder = info.isDirectory()
  const isManifest = base.toLowerCase() === 'package.json'
  const isConfig = SERVER_CONFIG.test(base)
  const entryLike = SERVER_ENTRY.test(base)
  const source = info.isFile() && info.size <= 200_000 ? (await readFile(absolute, 'utf8').catch(() => '')) : ''
  const python = /\.py$/i.test(base) ? pythonPlan(base, folder, source) : null
  const nodeServer = /\.(?:m?js|cjs|ts|mts|cts)$/i.test(base) && NODE_SERVER.test(stripJs(source))
  if (!isProjectFolder && !isManifest && !isConfig && !nodeServer && !python && !entryLike) return null

  // A linked folder must be the project itself, not any folder inside one.
  let found = null
  if (isProjectFolder) {
    const raw = await projectFile(absolute, 'package.json')
    if (raw) {
      try {
        const pkg = JSON.parse(raw)
        if (pkg && typeof pkg === 'object') found = { folder: absolute, pkg }
      } catch {
        /* not a usable manifest */
      }
    }
  } else {
    found = await packageFolder(folder, root)
  }
  if (found) {
    const scripts = found.pkg.scripts && typeof found.pkg.scripts === 'object' ? found.pkg.scripts : {}
    // One unusable script does not hide another: dev may build while start runs.
    for (const script of ['dev', 'start', 'serve', 'preview']) {
      const command = scripts[script]
      if (typeof command !== 'string' || !command.trim()) continue
      if (!(isManifest || isProjectFolder || isConfig || nodeServer)) continue
      if (!(await scriptRunsServer(command, found.folder))) continue
      const manager = await packageManager(found.folder)
      return {
        command: `${manager} run ${script}`,
        cwd: found.folder,
        label: `${manager} run ${script}`,
        kind: 'node',
      }
    }
  }
  if (python) return python
  if (nodeServer) return { command: `node ${JSON.stringify(base)}`, cwd: folder, label: `node ${base}`, kind: 'node' }
  return null
}

async function artifactDelete(root, input, host) {
  const target = artifactTarget(root, input.path)
  if (!(await stat(target).catch(() => null))) throw new ToolError(`There is no artifact at ${display(root, target)}.`)
  await rm(target, { recursive: true, force: true })
  return `Deleted artifact ${display(root, target)}.`
}

async function artifactOpen(root, input, host) {
  if (!host.preview) throw new ToolError('Artifacts are only available in the desktop app.')
  const target = artifactTarget(root, input.path)
  if (!(await artifactExists(target))) throw new ToolError(`There is no artifact at ${display(root, target)}.`)
  const shown = await host.preview(target)
  if (!shown) throw new ToolError('The app window is not ready to show a preview.')
  return `Opened artifact ${display(root, target)} in the sidebar preview.`
}

// The Artifacts panel lists every artifact, including pages made of several
// files, PDFs, documents and presentations. A folder with an artifact.json
// describes itself; anything else is read from its extension.
const ARTIFACT_MANIFEST = 'artifact.json'

const artifactSlug = (value) =>
  String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    // Windows reads these as devices, also with an ending.
    .replace(/^(con|prn|aux|nul|com\d|lpt\d)$/, '$1-artifact') || 'artifact'

const artifactKindOf = (file) => {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.html' || ext === '.htm') return 'page'
  if (ext === '.pdf') return 'pdf'
  if (ext === '.docx' || ext === '.doc') return 'document'
  if (ext === '.pptx' || ext === '.ppt' || ext === '.key') return 'slides'
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return 'image'
  if (['.md', '.txt', '.csv', '.json'].includes(ext)) return 'text'
  return 'file'
}

const humanArtifactTitle = (value) => String(value).replace(/[-_]+/g, ' ').replace(/\.[^.]+$/, '').replace(/\b\w/g, (char) => char.toUpperCase())

async function readManifest(folder) {
  try {
    const manifest = JSON.parse(await readFile(path.join(folder, ARTIFACT_MANIFEST), 'utf8'))
    return manifest && typeof manifest === 'object' ? manifest : null
  } catch {
    return null
  }
}

async function artifactEntry(folder) {
  const manifest = await readManifest(folder)
  // The manifest is only a file in the folder: a page it names elsewhere is passed over.
  if (typeof manifest?.entry === 'string' && within(folder, path.resolve(folder, manifest.entry))) {
    try {
      const entry = inside(folder, manifest.entry)
      if (await artifactExists(entry)) return { entry, manifest }
    } catch {
      /* not a page that may be shown */
    }
  }
  const index = path.join(folder, 'index.html')
  if (await artifactExists(index)) return { entry: index, manifest }
  const names = await readdir(folder).catch(() => [])
  const html = names.find((name) => /\.html?$/i.test(name))
  if (html) return { entry: path.join(folder, html), manifest }
  const first = names.find((name) => name !== ARTIFACT_MANIFEST)
  return { entry: first ? path.join(folder, first) : folder, manifest }
}

/** Everything in .sircode/artifacts, newest first. */
async function listArtifacts(root) {
  const folder = inside(root, ARTIFACT_DIR, { folder: true })
  const names = await readdir(folder).catch(() => [])
  const items = []
  for (const name of names) {
    if (name === ARTIFACT_MANIFEST) continue
    const target = path.join(folder, name)
    const info = await stat(target).catch(() => null)
    if (!info) continue
    if (info.isDirectory()) {
      const { entry, manifest } = await artifactEntry(target)
      const entryInfo = await stat(entry).catch(() => null)
      if (!entryInfo?.isFile()) continue
      let files = 0
      let bytes = 0
      const visit = async (dir) => {
        const children = await readdir(dir, { withFileTypes: true }).catch(() => [])
        for (const child of children) {
          if (child.name === ARTIFACT_MANIFEST) continue
          if (child.isDirectory()) await visit(path.join(dir, child.name))
          else {
            files += 1
            bytes += (await stat(path.join(dir, child.name)).catch(() => null))?.size ?? 0
          }
        }
      }
      await visit(target)
      items.push({
        id: name,
        title: typeof manifest?.title === 'string' && manifest.title.trim() ? manifest.title.trim() : humanArtifactTitle(name),
        description: typeof manifest?.description === 'string' ? manifest.description : '',
        kind: typeof manifest?.kind === 'string' ? manifest.kind : artifactKindOf(entry),
        entry,
        entryName: path.relative(target, entry).split(path.sep).join('/'),
        files,
        bytes,
        updatedAt: entryInfo.mtimeMs,
      })
      continue
    }
    if (!info.isFile()) continue
    items.push({
      id: name,
      title: humanArtifactTitle(name),
      description: '',
      kind: artifactKindOf(name),
      entry: target,
      entryName: name,
      files: 1,
      bytes: info.size,
      updatedAt: info.mtimeMs,
    })
  }
  return items.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Creates a folder artifact: a page, a slide deck or a Word document. */
async function createArtifact(root, input = {}) {
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : 'Untitled artifact'
  const kind = ['page', 'slides', 'document'].includes(input.kind) ? input.kind : 'page'
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 300) : ''
  const folder = inside(root, ARTIFACT_DIR, { folder: true })
  await mkdir(folder, { recursive: true })
  const slug = artifactSlug(title)
  let target = path.join(folder, slug)
  for (let n = 2; await stat(target).catch(() => null); n++) target = path.join(folder, `${slug}-${n}`)
  await mkdir(target, { recursive: true })
  const entry = kind === 'document' ? 'document.docx' : 'index.html'
  if (kind === 'document') {
    await writeFile(path.join(target, entry), docxBuffer(title, typeof input.text === 'string' ? input.text : ''))
  } else if (kind === 'slides') {
    const slides = Array.isArray(input.slides) ? input.slides : []
    await writeFile(path.join(target, entry), slidesHtml(title, description, slides), 'utf8')
  } else {
    await writeFile(path.join(target, entry), artifactPage(title, typeof input.html === 'string' && input.html.trim() ? input.html : starterPage(title), description), 'utf8')
  }
  await writeFile(
    path.join(target, ARTIFACT_MANIFEST),
    JSON.stringify({ title, kind, entry, description, createdAt: Date.now() }, null, 2),
    'utf8',
  )
  return { id: path.basename(target), entry: path.join(target, entry), kind, title }
}

/** Copies files or folders from the computer into the artifacts folder. */
async function importArtifact(root, source) {
  const folder = inside(root, ARTIFACT_DIR, { folder: true })
  await mkdir(folder, { recursive: true })
  const info = await stat(source).catch(() => null)
  if (!info) throw new ToolError('That file no longer exists.')
  const base = path.basename(source)
  const extension = info.isDirectory() ? '' : path.extname(base)
  const stem = info.isDirectory() ? artifactSlug(base) : artifactSlug(path.basename(base, extension))
  let name = `${stem}${extension}`
  for (let n = 2; await stat(path.join(folder, name)).catch(() => null); n++) name = `${stem}-${n}${extension}`
  const target = path.join(folder, name)
  await cp(source, target, { recursive: true })
  if (info.isDirectory() && !(await readManifest(target))) {
    const { entry } = await artifactEntry(target)
    await writeFile(
      path.join(target, ARTIFACT_MANIFEST),
      JSON.stringify({ title: humanArtifactTitle(base), kind: artifactKindOf(entry), entry: path.relative(target, entry).split(path.sep).join('/'), createdAt: Date.now() }, null, 2),
      'utf8',
    )
  }
  return { id: name, entry: target }
}

async function removeArtifact(root, id) {
  const file = inside(root, `${ARTIFACT_DIR}/${String(id ?? '').replace(/^\/+/, '')}`)
  const folder = inside(root, ARTIFACT_DIR, { folder: true })
  if (file === folder || !file.startsWith(folder + path.sep)) throw new ToolError('That is not an artifact.')
  if (!(await stat(file).catch(() => null))) throw new ToolError('That artifact no longer exists.')
  await rm(file, { recursive: true, force: true })
  return true
}

function starterPage(title) {
  return [
    `<h2>${escapeHtml(title)}</h2>`,
    '<p>Start writing here, or ask Sir Code to fill this page. It lives in <code>.sircode/artifacts</code> and can use extra files beside it: stylesheets, scripts, images and fonts.</p>',
  ].join('\n')
}

function slidesHtml(title, description, slides) {
  const list = slides.length
    ? slides
    : [{ title, body: description || 'Ask Sir Code to write this presentation.' }, { title: 'Second slide', body: 'Add points, quotes or a chart.' }, { title: 'Third slide', body: 'Export to PDF when it is ready.' }]
  const rendered = list
    .map((slide, index) => {
      const heading = escapeHtml(typeof slide?.title === 'string' ? slide.title : `Slide ${index + 1}`)
      const body = typeof slide?.html === 'string' ? slide.html : `<p>${escapeHtml(typeof slide?.body === 'string' ? slide.body : '')}</p>`
      return `<section class="slide"><span class="number">${index + 1} / ${list.length}</span><h1>${heading}</h1>${body}</section>`
    })
    .join('\n')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body { background: #171614; color: #f5f1e8; font: 28px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  .deck { height: 100%; }
  .slide { display: none; height: 100%; padding: 8vh 9vw; flex-direction: column; justify-content: center; background: radial-gradient(1200px 700px at 15% 10%, #2c2924 0%, #171614 60%); }
  .slide.active { display: flex; }
  .slide h1 { font-size: clamp(34px, 5vw, 64px); line-height: 1.1; letter-spacing: -0.03em; margin: 0 0 24px; }
  .slide p, .slide li { max-width: 60ch; color: #d9d2c4; }
  .slide ul { padding-left: 1.2em; }
  .slide code { background: #2f2b25; border-radius: 6px; padding: 2px 7px; font-size: 0.8em; }
  .number { position: fixed; right: 28px; bottom: 22px; font-size: 13px; letter-spacing: 0.08em; color: #8d8577; }
  .progress { position: fixed; left: 0; bottom: 0; height: 3px; background: #d9b06a; transition: width .2s; }
  @media print {
    body { background: #171614; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .deck { height: auto; }
    .slide { display: flex !important; height: 100vh; break-after: page; page-break-after: always; }
    .number, .progress { display: none; }
  }
</style></head>
<body><main class="deck">${rendered}</main><div class="progress"></div>
<script>
  const slides = [...document.querySelectorAll('.slide')]
  const progress = document.querySelector('.progress')
  let at = 0
  const show = (index) => {
    at = Math.max(0, Math.min(slides.length - 1, index))
    slides.forEach((slide, i) => slide.classList.toggle('active', i === at))
    progress.style.width = ((at + 1) / slides.length) * 100 + '%'
  }
  addEventListener('keydown', (event) => {
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(event.key)) { event.preventDefault(); show(at + 1) }
    if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key)) { event.preventDefault(); show(at - 1) }
    if (event.key === 'Home') show(0)
    if (event.key === 'End') show(slides.length - 1)
  })
  show(0)
</script></body></html>`
}

// A tiny ZIP writer (stored entries) for the Word file, so the app needs no
// extra package to make a .docx.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
const crc32 = (buffer) => {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function zipStore(files) {
  const locals = []
  const central = []
  let offset = 0
  const now = new Date()
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)) & 0xffff
  const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(0, 8)
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28)
    locals.push(local, name, data)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(20, 6); header.writeUInt16LE(0, 8); header.writeUInt16LE(0, 10)
    header.writeUInt16LE(time, 12); header.writeUInt16LE(date, 14); header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(data.length, 20); header.writeUInt32LE(data.length, 24); header.writeUInt16LE(name.length, 28)
    header.writeUInt16LE(0, 30); header.writeUInt16LE(0, 32); header.writeUInt16LE(0, 34); header.writeUInt16LE(0, 36)
    header.writeUInt32LE(0, 38); header.writeUInt32LE(offset, 42)
    central.push(header, name)
    offset += local.length + name.length + data.length
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, ...central, end])
}

const xmlText = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char])

function docxBuffer(title, text) {
  const paragraphs = []
  const source = text.trim() ? text.replace(/\r\n?/g, '\n').split('\n') : ['Ask Sir Code to write this document, or edit it on your computer.']
  paragraphs.push(`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">${xmlText(title)}</w:t></w:r></w:p>`)
  for (const raw of source) {
    const line = raw.trimEnd()
    if (!line.trim()) continue
    const heading = /^(#{1,3})\s+(.*)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      paragraphs.push(`<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr><w:r><w:t xml:space="preserve">${xmlText(heading[2])}</w:t></w:r></w:p>`)
      continue
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    if (bullet) {
      paragraphs.push(`<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">${xmlText(bullet[1])}</w:t></w:r></w:p>`)
      continue
    }
    paragraphs.push(`<w:p><w:r><w:t xml:space="preserve">${xmlText(line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1'))}</w:t></w:r></w:p>`)
  }
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style></w:styles>`
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`
  return zipStore([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/_rels/document.xml.rels', data: documentRels },
  ])
}

async function previewFile(root, input, host) {
  if (!host.preview) throw new ToolError('Previews are only available in the desktop app.')
  const target = inside(root, input.path)
  const info = await stat(target).catch(() => null)
  if (!info?.isFile()) throw new ToolError(`There is no file at ${display(root, target)}.`)
  const shown = await host.preview(target)
  if (!shown) throw new ToolError('The app window is not ready to show a preview.')
  return `Showing ${display(root, target)} in the right sidebar preview.`
}

const NOTICE_KINDS = ['done', 'error', 'approval', 'question', 'time']

async function notifyUser(root, input, host) {
  if (!host.notify) throw new ToolError('Notifications are only available in the desktop app.')
  const title = typeof input.title === 'string' && input.title.trim() ? hide(input.title.trim()).slice(0, 80) : 'Sir Code'
  const body = typeof input.body === 'string' ? hide(input.body).slice(0, 400) : ''
  const result = await host.notify(title, body)
  if (!result?.shown) throw new ToolError(`The notification was not shown: ${result?.reason || 'the system did not accept it'}.`)
  if (result.via === 'app') return `The system refused the notification (${result.reason}). The message was put in the Sir Code window instead: ${title}`
  return `Notification shown: ${title}${body ? ` — ${body}` : ''}`
}

// ---------------------------------------------------------------------------
// Images: inspect, crop and zoom, OCR, and zero-shot boxes. sharp and
// tesseract.js are loaded only when a picture tool is used, so the app still
// starts when they are missing; the detector needs a local Python with
// transformers and torch.

async function loadSharp() {
  try {
    return (await import('sharp')).default
  } catch {
    throw new ToolError('The image tools need the sharp package. Run bun install in the app folder.')
  }
}

async function readPicture(sharp, root, input) {
  const target = inside(root, input.path)
  const info = await stat(target).catch(() => null)
  if (!info?.isFile()) throw new ToolError(`There is no image at ${display(root, target)}.`)
  const meta = await sharp(target).metadata().catch(() => null)
  if (!meta?.width || !meta?.height) throw new ToolError(`${display(root, target)} is not an image sharp can read.`)
  if (meta.width * meta.height > 80_000_000) throw new ToolError('That image is too large to analyse safely (over 80 megapixels).')
  return { target, info, meta }
}

/** The image as it is seen, with EXIF rotation applied. */
async function uprightPicture(sharp, target) {
  const loaded = await sharp(target).rotate().toBuffer({ resolveWithObject: true })
  return { data: loaded.data, width: loaded.info.width, height: loaded.info.height }
}

const wholeNumber = (value, label) => {
  const number = Number(value)
  if (!Number.isFinite(number)) throw new ToolError(`${label} must be a number.`)
  return Math.round(number)
}

function cropRectangle(input, width, height) {
  const normalized = input.normalized === true
  const x = normalized ? Math.round(Number(input.x) * width) : Math.round(Number(input.x))
  const y = normalized ? Math.round(Number(input.y) * height) : Math.round(Number(input.y))
  const boxWidth = normalized ? Math.round(Number(input.width) * width) : Math.round(Number(input.width))
  const boxHeight = normalized ? Math.round(Number(input.height) * height) : Math.round(Number(input.height))
  if (![x, y, boxWidth, boxHeight].every(Number.isFinite)) throw new ToolError('The crop rectangle needs numeric x, y, width and height.')
  if (boxWidth < 1 || boxHeight < 1) throw new ToolError('The crop needs a width and height of at least 1 pixel.')
  if (x < 0 || y < 0 || x + boxWidth > width + 1 || y + boxHeight > height + 1) {
    throw new ToolError(`That rectangle is outside the image, which is ${width}×${height} pixels.`)
  }
  const left = Math.max(0, x)
  const top = Math.max(0, y)
  return { left, top, width: Math.min(boxWidth, width - left), height: Math.min(boxHeight, height - top) }
}

const outputFormat = (output) => IMAGE_FORMATS[path.extname(output ?? '').toLowerCase()] ?? 'webp'

async function encodePicture(sharp, buffer, format) {
  if (format === 'png') return await sharp(buffer).png({ compressionLevel: 9 }).toBuffer()
  if (format === 'jpeg') return await sharp(buffer).jpeg({ quality: 88 }).toBuffer()
  return await sharp(buffer).webp({ quality: 88 }).toBuffer()
}

async function savePicture(sharp, root, output, prefix, raw, format) {
  const encoded = await encodePicture(sharp, raw, format)
  const extension = format === 'jpeg' ? '.jpg' : `.${format}`
  let target
  if (typeof output === 'string' && output.trim()) {
    target = inside(root, output, { writes: true })
    if (!IMAGE_FORMATS[path.extname(target).toLowerCase()]) target += extension
  } else {
    const place = chatPlace(callingChat())
    target = inside(root, `${place ? `${place}/analysis` : IMAGE_DIR}/${prefix}-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}${extension}`)
  }
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, encoded)
  return { target, encoded }
}

/** A bounded WebP copy for the model: pictures cost context, so keep them small. */
async function pictureForModel(sharp, buffer) {
  let encoded = await sharp(buffer)
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 84 })
    .toBuffer()
  if (encoded.length > 2_000_000) {
    encoded = await sharp(buffer)
      .resize({ width: 1100, height: 1100, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer()
  }
  if (encoded.length > 3_500_000) return null
  return { name: 'image.webp', dataUrl: `data:image/webp;base64,${encoded.toString('base64')}` }
}

/**
 * A picture in the size decision models take: each side 280 to 1568 pixels and
 * at most 2.4 megapixels, as PNG or JPEG. A long thin one is padded, and
 * scaleX and scaleY turn a place in the padded picture back into the original.
 */
async function decisionPicture(root, file) {
  const sharp = await loadSharp()
  const { target } = await pathPolicy.run({ allowOutside: true }, () => readPicture(sharp, root, { path: file }))
  const { data, width, height } = await uprightPicture(sharp, target)
  const [least, most, pixels] = [280, 1568, 2_400_000]
  const fits = Math.min(most / width, most / height, Math.sqrt(pixels / (width * height)))
  const scale = Math.min(fits, Math.max(1, least / Math.min(width, height)))
  const inner = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
  const outer = { width: Math.max(least, inner.width), height: Math.max(least, inner.height) }
  const bytes = await sharp(data)
    .resize({ ...inner, fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .extend({ right: outer.width - inner.width, bottom: outer.height - inner.height, background: '#ffffff' })
    .jpeg({ quality: 88 })
    .toBuffer()
  return { dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`, scaleX: outer.width / inner.width, scaleY: outer.height / inner.height }
}

/**
 * A picture as it is sent to an API: upright, no longer than `side`, and, with
 * `most`, made smaller until its bytes fit.
 */
async function sentPicture(root, file, side, most, region) {
  const sharp = await loadSharp()
  const { target } = await pathPolicy.run({ allowOutside: true }, () => readPicture(sharp, root, { path: file }))
  let { data, width, height } = await uprightPicture(sharp, target)
  if (['x', 'y', 'width', 'height'].some((key) => region[key] !== undefined)) {
    if (region.width === undefined || region.height === undefined) throw new ToolError('A region needs width and height (and optionally x and y).')
    const rect = cropRectangle({ ...region, x: region.x ?? 0, y: region.y ?? 0 }, width, height)
    data = await sharp(data).extract(rect).toBuffer()
    ;({ width, height } = rect)
  }
  const { hasAlpha } = await sharp(data).metadata()
  const limit = Math.max(64, Math.min(4096, Math.round(Number(side)) || 2048))
  let longest = Math.min(limit, Math.max(width, height))
  for (;;) {
    const fitted = sharp(data).resize({ width: longest, height: longest, fit: 'inside' })
    // PNG keeps text sharp; a photo too large as one goes as JPEG.
    let type = 'image/png'
    let bytes = await fitted.clone().png().toBuffer()
    if (most && bytes.length > most) {
      type = 'image/jpeg'
      bytes = await (hasAlpha ? fitted.flatten({ background: '#ffffff' }) : fitted).jpeg({ quality: 85 }).toBuffer()
    }
    if (!most || bytes.length <= most || longest <= 256) return { dataUrl: `data:${type};base64,${bytes.toString('base64')}` }
    longest = Math.round(longest * 0.8)
  }
}

async function imageInfo(root, input) {
  const sharp = await loadSharp()
  const { target, info, meta } = await readPicture(sharp, root, input)
  const megapixels = (meta.width * meta.height) / 1_000_000
  return [
    `${display(root, target)}`,
    `${meta.width}×${meta.height} px (${megapixels.toFixed(2)} MP), ${meta.format ?? 'unknown format'}, ${meta.channels ?? '?'} channels, ${meta.hasAlpha ? 'with alpha' : 'no alpha'}`,
    `orientation ${meta.orientation ?? 1}, density ${meta.density ?? '?'} dpi, ${(info.size / 1024).toFixed(1)} KB`,
    ...(meta.pages && meta.pages > 1 ? [`${meta.pages} pages`] : []),
  ].join('\n')
}

async function imageCrop(root, input) {
  const sharp = await loadSharp()
  const { target } = await readPicture(sharp, root, input)
  const loaded = await uprightPicture(sharp, target)
  const rect = cropRectangle(input, loaded.width, loaded.height)
  let raw = await sharp(loaded.data).extract(rect).toBuffer()
  const scale = Math.min(4, Math.max(1, Number(input.scale) || 1))
  if (scale > 1) {
    const width = Math.max(1, Math.min(4000, Math.round(rect.width * scale)))
    const height = Math.max(1, Math.min(4000, Math.round(width * (rect.height / rect.width))))
    raw = await sharp(raw).resize({ width, height, kernel: 'lanczos3' }).toBuffer()
  }
  const format = outputFormat(input.output)
  const saved = await savePicture(sharp, root, input.output, 'crop', raw, format)
  const picture = await pictureForModel(sharp, saved.encoded)
  const outInfo = await sharp(saved.encoded).metadata()
  const output = `Cropped ${rect.width}×${rect.height} px at ${rect.left},${rect.top} from ${display(root, target)}${scale > 1 ? ` and scaled ${scale}×` : ''} → ${outInfo.width}×${outInfo.height} px. Saved as ${display(root, saved.target)}.`
  return { output, ...(picture ? { images: [picture] } : {}) }
}

let OCR = null

async function ocrFor(lang, cachePath) {
  if (OCR && OCR.lang === lang && OCR.cachePath === cachePath) return OCR.worker
  if (OCR) await OCR.worker.terminate().catch(() => {})
  OCR = null
  let createWorker
  try {
    ;({ createWorker } = await import('tesseract.js'))
  } catch {
    throw new ToolError('OCR needs the tesseract.js package. Run bun install in the app folder.')
  }
  await mkdir(cachePath, { recursive: true })
  const worker = await createWorker(lang, 1, { cachePath })
  OCR = { lang, cachePath, worker }
  return worker
}

function ocrLines(data) {
  const lines = []
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const text = String(line.text ?? '').trim()
        const box = line.bbox
        if (!text || !box) continue
        lines.push({ text, confidence: Number(line.confidence) || 0, x: box.x0, y: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0 })
      }
    }
  }
  return lines
}

async function imageOcr(root, input) {
  const sharp = await loadSharp()
  const { target } = await readPicture(sharp, root, input)
  const loaded = await uprightPicture(sharp, target)
  const region = ['x', 'y', 'width', 'height'].some((key) => input[key] !== undefined)
  let raw = loaded.data
  let rect = { left: 0, top: 0, width: loaded.width, height: loaded.height }
  if (region) {
    if (input.width === undefined || input.height === undefined) throw new ToolError('A region needs width and height (and optionally x and y).')
    rect = cropRectangle({ ...input, x: input.x ?? 0, y: input.y ?? 0 }, loaded.width, loaded.height)
    raw = await sharp(loaded.data).extract(rect).toBuffer()
  }
  const lang = (typeof input.lang === 'string' ? input.lang.trim().toLowerCase() : 'eng') || 'eng'
  if (!/^[a-z]{3}(\+[a-z]{3}){0,2}$/.test(lang)) throw new ToolError('lang must be Tesseract language codes such as "eng", "pol" or "eng+pol".')
  const worker = await ocrFor(lang, path.join(root, '.sircode/models/tesseract'))
  const { data } = await worker.recognize(raw, {}, { text: true, blocks: true })
  const lines = ocrLines(data)
  const text = hide(String(data.text ?? '').trim())
  if (!lines.length && !text) {
    return `No readable text was found in ${display(root, target)}${region ? ' in that region' : ''} (language ${lang}). Try a larger crop, a sharper source, or another language.`
  }
  const items = lines.map((line, index) => ({
    x: line.x,
    y: line.y,
    width: line.width,
    height: line.height,
    label: String(index + 1),
    color: '#1677ff',
  }))
  const marked = await drawBoxes(sharp, raw, rect.width, rect.height, items)
  const saved = await savePicture(sharp, root, input.output, 'ocr', marked, input.output ? outputFormat(input.output) : 'png')
  const picture = await pictureForModel(sharp, saved.encoded)
  const listing = lines
    .slice(0, 80)
    .map((line, index) => `${index + 1}. [${line.x},${line.y} ${line.width}×${line.height}] ${Math.round(line.confidence)}% ${line.text}`)
    .join('\n')
  const output = [
    `OCR (${lang}) read ${lines.length} line${lines.length === 1 ? '' : 's'} in ${display(root, target)}${region ? ` (region ${rect.left},${rect.top} ${rect.width}×${rect.height})` : ''}.`,
    `Overlay: ${display(root, saved.target)}.`,
    listing,
    lines.length > 80 ? `… ${lines.length - 80} more lines.` : '',
    '',
    'Text:',
    text.slice(0, 12_000) + (text.length > 12_000 ? '\n… [cut]' : ''),
  ]
    .filter((line) => line !== '')
    .join('\n')
  return { output, ...(picture ? { images: [picture] } : {}) }
}

const escapeXml = (value) => String(value).replace(/[<>&"']/g, (character) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[character])

async function drawBoxes(sharp, buffer, width, height, items) {
  if (!items.length) return buffer
  const font = Math.max(12, Math.round(Math.min(width, height) * 0.018))
  const stroke = Math.max(2, Math.round(Math.min(width, height) / 500))
  const parts = []
  for (const item of items) {
    const x = Math.max(0, Math.round(item.x))
    const y = Math.max(0, Math.round(item.y))
    const right = Math.min(width - 1, Math.round(item.x + item.width))
    const bottom = Math.min(height - 1, Math.round(item.y + item.height))
    if (right <= x || bottom <= y) continue
    const label = escapeXml(item.label)
    const labelHeight = font + 6
    const labelWidth = Math.min(width - x, Math.max(font + 8, Math.round(label.length * font * 0.62 + 8)))
    const labelY = y >= labelHeight + 2 ? y - labelHeight : y
    const color = /^#[0-9a-f]{6}$/i.test(item.color ?? '') ? item.color : '#ff4d4f'
    parts.push(
      `<rect x="${x}" y="${y}" width="${right - x}" height="${bottom - y}" fill="none" stroke="${color}" stroke-width="${stroke}"/>`,
      `<rect x="${x}" y="${labelY}" width="${labelWidth}" height="${labelHeight}" fill="${color}" opacity="0.9"/>`,
      `<text x="${x + 4}" y="${labelY + font}" font-family="Segoe UI, Arial, sans-serif" font-size="${font}" fill="#ffffff">${label}</text>`,
    )
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${parts.join('')}</svg>`
  return await sharp(buffer).composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).toBuffer()
}

async function runVision(root, payload) {
  const python = process.env.SIRCODE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  // The request travels in a file rather than stdin: a redirected stdin can
  // hang on Windows' Python launcher while torch is loading.
  const requestFile = inside(root, `${IMAGE_DIR}/.vision-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}.json`)
  await mkdir(path.dirname(requestFile), { recursive: true })
  await writeFile(requestFile, JSON.stringify(payload))
  try {
    return await new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const child = spawn(python, [VISION_SCRIPT, requestFile], {
      cwd: root,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        TRANSFORMERS_VERBOSITY: 'error',
        TOKENIZERS_PARALLELISM: 'false',
        HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
        HF_HUB_ETAG_TIMEOUT: '15',
        HF_HUB_DOWNLOAD_TIMEOUT: '120',
      },
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      finish(reject, new ToolError('The detector did not finish within 5 minutes. The first run may still be downloading its model; try again once it is cached.'))
    }, 300_000)
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 5_000_000) stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 100_000) stderr += chunk
    })
    child.on('error', (error) => {
      finish(reject, new ToolError(error?.code === 'ENOENT' ? 'Zero-shot detection needs Python on PATH (or set SIRCODE_PYTHON).' : `The detector could not start: ${error?.message ?? error}`))
    })
    child.on('close', (code) => {
      if (code !== 0) {
        const last = stderr.trim().split('\n').filter(Boolean).slice(-1)[0] ?? 'unknown error'
        const hint = /ModuleNotFoundError/i.test(last) ? ' Install transformers and torch for that Python.' : ''
        return finish(reject, new ToolError(`The detector failed: ${hide(last).slice(0, 400)}${hint}`))
      }
      try {
        finish(resolve, JSON.parse(stdout))
      } catch {
        finish(reject, new ToolError('The detector returned an unreadable answer.'))
      }
    })
    })
  } finally {
    await rm(requestFile, { force: true }).catch(() => {})
  }
}

async function imageBbox(root, input) {
  const sharp = await loadSharp()
  const { target } = await readPicture(sharp, root, input)
  const loaded = await uprightPicture(sharp, target)
  const labels = Array.isArray(input.labels)
    ? [...new Set(input.labels.filter((label) => typeof label === 'string').map((label) => label.trim()).filter(Boolean))].slice(0, 12)
    : []
  if (!labels.length) throw new ToolError('Give at least one label to look for.')
  const threshold = Math.min(0.9, Math.max(0.01, Number(input.threshold) || 0.05))
  const max = Math.min(100, Math.max(1, wholeNumber(input.max ?? 30, 'max')))
  const temporary = inside(root, `${IMAGE_DIR}/.vision-${Date.now().toString(36)}.png`)
  await mkdir(path.dirname(temporary), { recursive: true })
  await writeFile(temporary, await sharp(loaded.data).png().toBuffer())
  let result
  try {
    result = await runVision(root, { image: temporary, labels, threshold, max })
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
  const boxes = (Array.isArray(result?.boxes) ? result.boxes : [])
    .map((box) => ({
      label: typeof box.label === 'string' ? box.label : 'object',
      score: Math.min(1, Math.max(0, Number(box.score) || 0)),
      x1: Math.max(0, Math.min(loaded.width, Number(box.x1) || 0)),
      y1: Math.max(0, Math.min(loaded.height, Number(box.y1) || 0)),
      x2: Math.max(0, Math.min(loaded.width, Number(box.x2) || 0)),
      y2: Math.max(0, Math.min(loaded.height, Number(box.y2) || 0)),
    }))
    .filter((box) => box.x2 - box.x1 > 1 && box.y2 - box.y1 > 1)
    .slice(0, max)
  if (!boxes.length) {
    return `No boxes at threshold ${threshold} for ${labels.map((label) => `"${label}"`).join(', ')}. Try a lower threshold (0.03-0.05) or more literal labels.`
  }
  const palette = ['#ff4d4f', '#1677ff', '#52c41a', '#faad14', '#722ed1', '#13c2c2']
  const items = boxes.map((box) => ({
    x: box.x1,
    y: box.y1,
    width: box.x2 - box.x1,
    height: box.y2 - box.y1,
    label: `${box.label} ${box.score.toFixed(2)}`,
    color: palette[Math.max(0, labels.indexOf(box.label)) % palette.length],
  }))
  const marked = await drawBoxes(sharp, loaded.data, loaded.width, loaded.height, items)
  const saved = await savePicture(sharp, root, input.output, 'bbox', marked, input.output ? outputFormat(input.output) : 'png')
  const picture = await pictureForModel(sharp, saved.encoded)
  const listing = boxes
    .map((box, index) => `${index + 1}. ${box.label} ${box.score.toFixed(3)} [${Math.round(box.x1)},${Math.round(box.y1)} → ${Math.round(box.x2)},${Math.round(box.y2)}] (${Math.round(box.x2 - box.x1)}×${Math.round(box.y2 - box.y1)})`)
    .join('\n')
  const output = [
    `Zero-shot detection (${result?.model ?? 'OWL-ViT'}) for ${labels.map((label) => `"${label}"`).join(', ')}: ${boxes.length} box${boxes.length === 1 ? '' : 'es'} at threshold ${threshold}.`,
    `Annotated copy: ${display(root, saved.target)}.`,
    'Scores are confidence, not certainty: check the boxes in the picture. Coordinates are pixels in the upright image.',
    listing,
  ].join('\n')
  return { output, ...(picture ? { images: [picture] } : {}) }
}

// --- code_outline ---------------------------------------------------------
//
// A file's shape without its body: declarations with their line numbers, so a
// big file can be navigated with read_file ranges instead of read whole.
const OUTLINE_RULES = [
  {
    test: /\.([cm]?[jt]sx?|cjs)$/i,
    rules: [
      { kind: 'function', re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/ },
      {
        kind: 'function',
        re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
      },
      { kind: 'class', re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
      { kind: 'type', re: /^\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/ },
    ],
  },
  {
    test: /\.py$/i,
    rules: [
      { kind: 'function', re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/ },
      { kind: 'class', re: /^\s*class\s+([A-Za-z_]\w*)/ },
    ],
  },
  {
    test: /\.go$/i,
    rules: [
      { kind: 'function', re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/ },
      { kind: 'type', re: /^type\s+([A-Za-z_]\w*)/ },
    ],
  },
  {
    test: /\.rs$/i,
    rules: [
      { kind: 'function', re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:const\s+)?fn\s+([A-Za-z_]\w*)/ },
      { kind: 'type', re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|union)\s+([A-Za-z_]\w*)/ },
      { kind: 'impl', re: /^\s*impl(?:<[^>]*>)?\s+([A-Za-z_][\w:<>, ]*)/ },
    ],
  },
  {
    test: /\.(java|cs|kt|kts|scala)$/i,
    rules: [
      {
        kind: 'class',
        re: /^\s*(?:(?:public|private|protected|internal|abstract|final|sealed|static|data|open|partial)\s+)*(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/,
      },
      {
        kind: 'function',
        re: /^\s*(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|synchronized|suspend|func)\s+)+[\w<>[\],.?\s]+?\s+([A-Za-z_]\w*)\s*\(/,
      },
    ],
  },
  {
    test: /\.php$/i,
    rules: [
      { kind: 'class', re: /^\s*(?:(?:abstract|final)\s+)*(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/ },
      { kind: 'function', re: /^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+([A-Za-z_]\w*)/ },
    ],
  },
  {
    test: /\.rb$/i,
    rules: [
      { kind: 'function', re: /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/ },
      { kind: 'class', re: /^\s*(?:class|module)\s+([A-Za-z_]\w*)/ },
    ],
  },
  {
    test: /\.(md|mdx)$/i,
    headings: true,
    rules: [{ kind: 'heading', re: /^(#{1,4})\s+(.+?)\s*#*\s*$/ }],
  },
]

async function codeOutline(root, input) {
  const file = inside(root, input.path)
  const info = await stat(file).catch(() => null)
  if (!info) throw new ToolError(`There is no file at ${display(root, file)}.`)
  if (info.isDirectory()) throw new ToolError(`${display(root, file)} is a folder; use list_files.`)
  const language = OUTLINE_RULES.find((entry) => entry.test.test(file))
  if (!language) throw new ToolError('code_outline reads JavaScript, TypeScript, Python, Go, Rust, Java, C#, Kotlin, Scala, PHP, Ruby and Markdown files. Use grep for another language.')
  const filter = typeof input.filter === 'string' ? input.filter.trim().toLowerCase() : ''
  const limit = Number.isInteger(input.limit) ? Math.min(400, Math.max(1, input.limit)) : 200
  const text = hide(await readText(file, root))
  const lines = text.split('\n')
  const found = []
  // The mark of the Markdown code block the line is in; a "#" there is not a heading.
  let fence = ''
  for (const [index, line] of lines.entries()) {
    if (language.headings) {
      const [, mark, rest] = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line) ?? []
      if (fence) {
        if (mark?.startsWith(fence) && !rest.trim()) fence = ''
        continue
      }
      // Backticks after the opening ones make it code within a line.
      if (mark && !(mark[0] === '`' && rest.includes('`'))) {
        fence = mark
        continue
      }
    }
    if (!line.trim() || line.length > 500) continue
    if (language.headings) {
      const match = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line)
      if (!match) continue
      const name = match[2].trim()
      if (filter && !name.toLowerCase().includes(filter)) continue
      found.push({ line: index + 1, kind: `h${match[1].length}`, name, source: line.trim() })
      continue
    }
    for (const rule of language.rules) {
      const match = rule.re.exec(line)
      if (!match) continue
      const name = match[1].trim().replace(/\s+/g, ' ')
      if (!name) break
      if (filter && !name.toLowerCase().includes(filter)) break
      found.push({ line: index + 1, kind: rule.kind, name, source: line.trim() })
      break
    }
  }
  const shown = found.slice(0, limit)
  const width = String(lines.length).length
  const body = shown.map(
    (entry) => `${String(entry.line).padStart(width)}  ${entry.kind.padEnd(9)} ${entry.name}  ${entry.source.length > 120 ? `${entry.source.slice(0, 117)}…` : entry.source}`,
  )
  const header = `${display(root, file)} — ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}, ${found.length} ${found.length === 1 ? 'declaration' : 'declarations'}${filter ? ` matching "${filter}"` : ''}`
  const notes = []
  if (!found.length) notes.push(filter ? 'Nothing matched that filter.' : 'No declarations found; read_file shows the file.')
  if (found.length > shown.length) notes.push(`Showing ${shown.length} of ${found.length}; narrow with filter.`)
  notes.push('Read a range around a line with read_file start_line/end_line, or edit_lines.')
  return [header, '', ...body, ...(notes.length ? ['', ...notes] : [])].join('\n')
}

// --- diff_files -----------------------------------------------------------

async function diffFiles(root, input) {
  const left = inside(root, input.a)
  const right = inside(root, input.b)
  const [leftInfo, rightInfo] = await Promise.all([stat(left).catch(() => null), stat(right).catch(() => null)])
  if (!leftInfo) throw new ToolError(`There is no file at ${display(root, left)}.`)
  if (!rightInfo) throw new ToolError(`There is no file at ${display(root, right)}.`)
  if (leftInfo.isDirectory() || rightInfo.isDirectory()) throw new ToolError('diff_files compares two files, not folders.')
  const context = Number.isInteger(input.context) ? Math.min(8, Math.max(0, input.context)) : 3
  const [leftText, rightText] = [await readText(left, root), await readText(right, root)]
  const a = leftText.split('\n')
  const b = rightText.split('\n')
  if (leftText === rightText) {
    return `${display(root, left)} and ${display(root, right)} are identical (${a.length} ${a.length === 1 ? 'line' : 'lines'}).`
  }
  const ops = diffLines(a, b)
  if (!ops) {
    throw new ToolError(
      `${display(root, left)} (${a.length} lines) and ${display(root, right)} (${b.length} lines) differ too much to diff line by line here. Compare the parts you need with read_file, or use run_command with \"git diff --no-index\".`,
    )
  }
  const aPos = []
  const bPos = []
  let al = 1
  let bl = 1
  for (const op of ops) {
    aPos.push(al)
    bPos.push(bl)
    if (op.type !== 'add') al++
    if (op.type !== 'del') bl++
  }
  const changes = ops.map((op, index) => (op.type === 'eq' ? -1 : index)).filter((index) => index >= 0)
  const groups = []
  let start = Math.max(0, changes[0] - context)
  let lastIndex = changes[0]
  for (const index of changes.slice(1)) {
    if (index - lastIndex - 1 > context * 2) {
      groups.push([start, Math.min(ops.length, lastIndex + context + 1)])
      start = Math.max(0, index - context)
    }
    lastIndex = index
  }
  groups.push([start, Math.min(ops.length, lastIndex + context + 1)])
  const out = [`--- ${display(root, left)}`, `+++ ${display(root, right)}`]
  let added = 0
  let removed = 0
  for (const [from, to] of groups) {
    const slice = ops.slice(from, to)
    const aCount = slice.filter((op) => op.type !== 'add').length
    const bCount = slice.filter((op) => op.type !== 'del').length
    out.push(`@@ -${aPos[from]},${aCount} +${bPos[from]},${bCount} @@`)
    for (const op of slice) {
      if (op.type === 'add') {
        added++
        out.push(`+${op.line}`)
      } else if (op.type === 'del') {
        removed++
        out.push(`-${op.line}`)
      } else out.push(` ${op.line}`)
    }
  }
  let text = hide(out.join('\n'))
  if (text.length > 20_000) text = `${text.slice(0, 20_000)}\n… (diff cut at 20,000 characters; compare smaller ranges)`
  return `${display(root, left)} → ${display(root, right)}: +${added} −${removed} lines\n\n${text}`
}

// --- json_query -----------------------------------------------------------

const jsonKind = (value) => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const jsonSummary = (value) => {
  if (Array.isArray(value)) return `array, ${value.length} ${value.length === 1 ? 'item' : 'items'}`
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
    const shown = keys.slice(0, 12)
    return `object, ${keys.length} ${keys.length === 1 ? 'key' : 'keys'}${shown.length ? `: ${shown.join(', ')}${keys.length > shown.length ? ', …' : ''}` : ''}`
  }
  if (typeof value === 'string') return `"${value.length > 80 ? `${hide(value).slice(0, 77)}…` : value}"`
  return String(value)
}

/** Walks one `a.b[0].c` path, with `*` for every item of an array or object. */
function resolveJsonPath(data, segments) {
  let current = [data]
  for (const segment of segments) {
    const next = []
    for (const value of current) {
      if (segment === '*') {
        if (Array.isArray(value)) next.push(...value)
        else if (value && typeof value === 'object') next.push(...Object.values(value))
        else return { error: `Cannot take * of ${jsonKind(value)}.` }
        continue
      }
      if (Array.isArray(value)) {
        const index = Number(segment)
        if (!Number.isInteger(index) || index < 0 || index >= value.length) {
          return { error: `Index ${segment} is out of range; the array has ${value.length} items.` }
        }
        next.push(value[index])
        continue
      }
      if (!value || typeof value !== 'object') return { error: `Cannot read "${segment}" from ${jsonKind(value)}.` }
      if (!(segment in value)) {
        const keys = Object.keys(value)
        return {
          error: `There is no key "${segment}". Available: ${keys.slice(0, 20).join(', ')}${keys.length > 20 ? ', …' : ''}`,
        }
      }
      next.push(value[segment])
    }
    current = next
  }
  return { values: current }
}

async function jsonQuery(root, input) {
  const file = inside(root, input.path)
  const info = await stat(file).catch(() => null)
  if (!info) throw new ToolError(`There is no file at ${display(root, file)}.`)
  if (info.isDirectory()) throw new ToolError(`${display(root, file)} is a folder.`)
  if (info.size > 8_000_000) throw new ToolError(`${display(root, file)} is ${size(info.size)}; too large to parse here.`)
  const raw = await readFile(file, 'utf8')
  let data
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (error) {
    throw new ToolError(`${display(root, file)} is not valid JSON: ${error.message}. Use read_file to see the problem.`)
  }
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (!query) {
    const body =
      data && typeof data === 'object' && !Array.isArray(data)
        ? Object.keys(data).map((key) => `  ${key}: ${jsonSummary(data[key])}`)
        : [`  ${jsonSummary(data)}`]
    return [
      `${display(root, file)} — ${jsonKind(data)}, ${size(info.size)}`,
      '',
      data && typeof data === 'object' && !Array.isArray(data) ? `Top-level keys (${Object.keys(data).length}):` : 'Top level:',
      ...body,
      '',
      'Pass query to read one value, e.g. "scripts.dev" or "dependencies.react" or "items.*.id".',
    ].join('\n')
  }
  const segments = query
    .replace(/\[(\d+)\]/g, '.$1')
    .replace(/^\.+|\.+$/g, '')
    .split('.')
    .filter(Boolean)
  const result = resolveJsonPath(data, segments)
  if (result.error) throw new ToolError(`${query}: ${result.error}`)
  const value = result.values.length === 1 ? result.values[0] : result.values
  const rendered = hide(typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? String(value)))
  const limited = rendered.length > 12_000 ? `${rendered.slice(0, 12_000)}\n… (cut at 12,000 characters)` : rendered
  return [`${display(root, file)} → ${query} (${jsonKind(value)})`, '', limited].join('\n')
}


// --- Secrets --------------------------------------------------------------

/** What the chat can use, without the values. */
async function listSecrets() {
  const items = await secrets.visible(secretUse().place)
  if (!items.length) return 'There are no secrets for this chat. Ask for one with request_secret.'
  const where = { chat: 'this chat', project: 'this project', all: 'all projects' }
  const rows = items.map((item) => {
    const uses = [
      item.host ? `sent to https://${item.host} by http_request` : '',
      item.env ? `for programs as ${item.kind === 'basic' ? `${item.name}_USERNAME and ${item.name}_PASSWORD` : item.name}` : 'not for programs',
    ].filter(Boolean)
    return `- ${item.name}${item.label ? ` — ${item.label}` : ''}: ${item.kind}, ${where[item.scope]}, ${uses.join(', ')}${item.withoutAsking ? ', without a question in Auto' : ''}${item.locked ? `. NOT USABLE: ${item.locked}` : ''}`
  })
  return [`Secrets this chat can use (${rows.length}). Their values stay hidden from you:`, ...rows].join('\n')
}

/** Puts secrets into a .env file of the chat's folder, which git is told to leave out first. */
async function writeEnvFile(root, input) {
  if (typeof input.path !== 'string' || !input.path.trim()) throw new ToolError('Give the path of a .env file.')
  const unclear = whichHome(root, input.path.trim(), homeFolder)
  if (unclear) throw new ToolError(unclear)
  const target = fullPath(root, input.path.trim(), homeFolder)
  const [top, folder] = await Promise.all([realpath(root), realpath(path.dirname(target)).catch(() => null)])
  if (!folder) throw new ToolError(`There is no folder for ${input.path}. Create it first.`)
  if (escapes(root, target) || escapes(top, folder)) throw new ToolError("write_env_file only writes inside this chat's folder.")
  if (!/^\.env[\w.-]*$/.test(path.basename(target))) throw new ToolError('The file must be a .env file, for example .env or .env.local.')
  const before = await lstat(target).catch(() => null)
  if (before && !before.isFile()) throw new ToolError(`${display(root, target)} is not a plain file.`)
  if (!Array.isArray(input.secrets) || !input.secrets.length) throw new ToolError('Name the secrets to write, for example ["OPENAI_API_KEY"].')
  const variables = await secrets.variables(input.secrets, { ...secretUse(), always: true })
  for (const [name, value] of Object.entries(variables)) {
    variables[name] = envValue(value)
    if (variables[name] === null) throw new ToolError(`The value of ${name} has signs that a .env file cannot hold. Give it to the program with the secrets parameter of run_command.`)
  }
  const git = (...args) =>
    new Promise((resolve) => {
      const child = spawn('git', args, { cwd: folder, windowsHide: true, stdio: 'ignore' })
      child.on('error', () => resolve(-1))
      child.on('close', resolve)
    })
  const name = path.basename(target)
  if ((await git('ls-files', '--error-unmatch', '--', name)) === 0) throw new ToolError(`git already keeps ${display(root, target)}, so a key in it would end up in the history. Take it out with git rm --cached first.`)
  let ignored = ''
  if ((await git('check-ignore', '-q', '--', name)) !== 0) {
    const list = path.join(folder, '.gitignore')
    const text = await readFile(list, 'utf8').catch((error) => {
      if (error?.code === 'ENOENT') return ''
      throw error
    })
    if (!text.split(/\r?\n/).includes(`/${name}`)) {
      await writeFile(list, `${text}${text && !text.endsWith('\n') ? '\n' : ''}/${name}\n`, 'utf8')
      ignored = ` Added it to ${display(root, path.join(path.dirname(target), '.gitignore'))}.`
    }
  }
  const old = before ? await readFile(target, 'utf8') : ''
  await withoutContent(async () => {
    await writeFile(target, withVariables(old, variables), { mode: 0o600 })
    await chmod(target, 0o600).catch(() => {})
  })
  return `Wrote ${Object.keys(variables).join(', ')} to ${display(root, target)}.${ignored} The values are now in that file in plain text: tell the person.`
}

/** Tools that put the model's own words into files, and where those words are. */
const WRITES = {
  write_file: (input) => [input.content],
  edit_file: (input) => [input.new_string, ...list(input.edits).map((edit) => edit?.new_string)],
  edit_many: (input) => list(input.edits).map((edit) => edit?.new_string),
  edit_lines: (input) => [input.content, ...list(input.edits).map((edit) => edit?.content)],
  artifact_create: (input) => [JSON.stringify(input)],
  artifact_update: (input) => [JSON.stringify(input)],
}
const list = (value) => (Array.isArray(value) ? value : [])

/** A mark written out would take the place of the real value. */
async function checkMarks(root, name, input, saving) {
  if (!Object.hasOwn(WRITES, name) || !WRITES[name](input).some((text) => secrets?.marks(text))) return
  if (saving && typeof input.path === 'string') {
    // The app keeps a long result, marks and all, but never over a file of the person's.
    const target = inside(root, input.path)
    if (!escapes(path.join(root, '.sircode', 'outputs'), target) || !(await lstat(target).catch(() => null))) return
  }
  throw new ToolError(MARKED)
}

const TOOLS = {
  list_secrets: listSecrets,
  write_env_file: writeEnvFile,
  list_files: listFiles,
  find_files: findFiles,
  read_file: readFileTool,
  read_many: readManyTool,
  file_info: fileInfo,
  wait_for: lookAt,
  code_outline: codeOutline,
  diff_files: diffFiles,
  json_query: jsonQuery,
  write_file: writeFileTool,
  edit_file: editFileTool,
  edit_lines: editLinesTool,
  edit_many: editManyTool,
  grep: grepTool,
  create_dir: createDirTool,
  move_file: moveFileTool,
  delete_file: deleteFileTool,
  run_command: runCommand,
  web_search: webSearch,
  fetch_url: fetchUrl,
  http_request: httpRequest,
  port_check: portCheck,
  wait_for_http: waitForHttp,
  download_file: downloadFile,
  git: gitTool,
  system_info: systemInfo,
  clipboard_read: clipboardRead,
  clipboard_write: clipboardWrite,
  open_path: openPath,
  image_info: imageInfo,
  image_crop: imageCrop,
  image_ocr: imageOcr,
  image_bbox: imageBbox,
  preview_close: previewClose,
  preview_reload: previewReload,
  artifact_create: artifactCreate,
  artifact_update: artifactUpdate,
  artifact_read: artifactRead,
  artifact_list: artifactList,
  artifact_delete: artifactDelete,
  web_open: webOpen,
  web_click: webClick,
  web_type: webType,
  web_back: webBack,
  web_navigate: webNavigate,
  web_info: webInfo,
  web_snapshot: webSnapshot,
  web_find: webFind,
  web_text: webText,
  web_html: webHtml,
  web_get: webGet,
  web_wait: webWait,
  web_press: webPress,
  web_hover: webHover,
  web_scroll: webScroll,
  web_select: webSelect,
  web_eval: webEval,
  web_console: webConsole,
  web_screenshot: webScreenshot,
  web_forward: webForward,
  web_reload: webReload,
  terminal_start: terminalStart,
  terminal_shell: terminalShell,
  terminal_write: terminalWrite,
  terminal_read: terminalRead,
  terminal_list: terminalList,
  terminal_close: terminalClose,
  process_list: processList,
  notify: notifyUser,
}

// Computer Use keeps its own tool names; they are exposed to the model with a
// computer_use_ prefix so their origin is clear in the approval prompt.
for (const name of COMPUTER_USE_TOOL_NAMES) {
  TOOLS[`computer_use_${name}`] = (_root, input) => runComputerUse(name, input)
}

// The external browser's extension connects to the same loopback service on a
// WebSocket; its tools are exposed as browser_* so they never collide with the
// app's own webview tools (web_*).
for (const name of BROWSER_TOOL_NAMES) {
  TOOLS[`browser_${name}`] = (_root, input) => runBrowserTool(name, input, hide, undefined, pathPolicy.getStore()?.chat)
}

/** Every tool this service runs, for the test that each one's writes are kept. */
export const TOOL_NAMES = Object.keys(TOOLS)

async function run(root, name, input, host = {}, options = {}) {
  const tool = TOOLS[name]
  if (!tool) throw new ToolError(`Unknown tool: ${name}`)
  if (input !== undefined && (typeof input !== 'object' || input === null)) throw new ToolError('Tool input must be an object.')
  // The policy travels with this call only, so two chats working at once never
  // see each other's permissions.
  return await pathPolicy.run(
    { allowOutside: options.allowOutside, full: options.full === true, serve: options.serve, startedBy: options.startedBy, secretUse: options.secretUse, chat: options.chat },
    async () => {
      await checkMarks(root, name, input ?? {}, options.saving === true)
      return recording(options.recorder, () => tool(root, input ?? {}, host))
    },
  )
}

/** What a request may do outside its folder: all with a yes, 'auto' all but the places of the app. */
const outsideOf = (body) => body?.allowOutside === true || (body?.allowOutside === 'auto' ? 'auto' : false)

function respond(res, status, body) {
  return answer(res, status, secrets ? secrets.mask.deep(body) : body)
}

/** Without the mask: only for the person's own look at a value. */
function answer(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(payload)
}

/**
 * Starts the service. Resolves once it is listening, so the window is only
 * opened when the agent's tools are actually available.
 */
export async function startAgentService({ root, port = PORT, log: print = () => {}, host = {}, previewTokenFile, dataFolder, stateFolder, onYield, home, githubFetch, key, appUrl } = {}) {
  if (!isKey(key)) throw new Error('The file service needs the local key; see local-key.mjs.')
  const defaultRoot = path.resolve(root)
  sharedRoot = defaultRoot
  const log = (line) => print(hide(String(line)))
  homeFolder = home ?? os.homedir()
  places = createPlaces({ keys: path.join(home ?? os.homedir(), '.sircode'), data: dataFolder ? path.resolve(dataFolder) : null, state: stateFolder ? path.resolve(stateFolder) : null })
  secrets = createSecrets({ ...(home ? { home } : {}), system: host.secrets ?? null, log, keys: [key] })
  // Known before the first tool runs, so their values are hidden from the start.
  await secrets.refresh()
  const { mask } = secrets
  const projectMemory = createProjectMemory({ ...(home ? { home } : {}) })
  const skillFiles = createSkillFiles({ ...(home ? { home } : {}) })
  const commandFiles = createCommandFiles({ ...(home ? { home } : {}) })
  const skillPackages = createSkillPackages({ ...(home ? { home } : {}), ...(githubFetch ? { fetch: githubFetch } : {}) })
  const checkpoints = createCheckpoints({ dir: path.join(home ?? os.homedir(), '.sircode', 'checkpoints'), log, holdsSecret: mask.holds })
  const checkpointRoutes = createCheckpointRoutes(checkpoints, respond)
  const claudeSettings = createClaudeSettings({ file: path.join(home ?? os.homedir(), '.sircode', 'claude-agent.json'), read: (file) => readFileSync(file, 'utf8'), write: async (file, text) => (await mkdir(path.dirname(file), { recursive: true }), await writeFile(file, text)) })
  const claudeAgent = createClaudeAgent({
    begin: ({ root: folder, allowed, ...call }) =>
      pathPolicy.run({ allowOutside: outsideOf(allowed), secretUse: allowed.secretUse, chat: allowed.chat }, () => recording(checkpoints.recorder(allowed.checkpoint, folder), () => beginClaudeCall(folder, call))),
    mask: mask.deep,
    log,
    chosenPath: claudeSettings.path,
  })
  void checkpoints.tidy()
  const PREVIEW_TOKEN = await previewTokenFor(previewTokenFile)
  const disown = [ownAddress(() => port, { pages: (pathname) => previewed(pathname) !== null }), ...(appUrl ? [ownAddress(appUrl)] : [])]
  await mkdir(defaultRoot, { recursive: true })
  // Before anything (artifacts, files, tools) can create .sircode/ here and
  // leave an old .quill/ behind for good.
  await migrateOnce(defaultRoot)
  commandTasks = createTaskManager({ dir: path.join(defaultRoot, '.sircode', 'tasks'), decode, mask })
  // search_tools' embedding model. It loads in the background when it is
  // already downloaded; otherwise the first search starts the download.
  const embeddingDir = path.join(defaultRoot, '.sircode', 'models', 'embeddings')
  const ranker = createRanker({ embed: modelEmbed(embeddingDir), store: vectorFile(embeddingDir, EMBEDDING_VERSION), log })
  const warmRanker = () => ranker.warm().catch((error) => log(`Embedding model unavailable: ${error?.message ?? error}`))
  const speech = createSpeech({ dir: path.join(defaultRoot, '.sircode', 'models', 'speech') })
  const prepareDocs = (docs) =>
    warmRanker()
      .then(() => (ranker.ready() ? ranker.prepare(docs) : null))
      .catch(() => {})
  if (await stat(embeddingDir).catch(() => null)) void warmRanker()
  // Folders the tools may touch: the workspace, plus the folders of projects the
  // app has opened. Anything else is refused rather than silently clamped.
  const allowed = new Set([defaultRoot])
  const allowWorkspace = (folder) => {
    if (typeof folder !== 'string' || !folder.trim()) return null
    const resolved = path.resolve(folder.trim())
    allowed.add(resolved)
    return resolved
  }
  const claudeAgentRoutes = createClaudeAgentRoutes({
    agent: claudeAgent,
    cloud: createClaudeCloud(),
    settings: claudeSettings,
    respond,
    mask: mask.deep,
    rootOf: (folder) => {
      const wanted = typeof folder === 'string' && folder.trim() ? path.resolve(folder.trim()) : defaultRoot
      return allowed.has(wanted) ? wanted : null
    },
    log,
  })
  /** What open_path showed outside those folders: a file or a folder, and the chat it is for until that leaves Auto. */
  let served = []
  /** Whether a page that Auto opened may have what is beside it: not in the home folder, at a drive's root or above a place of the app. */
  const hasBeside = async (page, folder) => {
    const real = realOf(folder)
    const homes = [os.homedir(), home].flatMap((each) => (each ? [path.resolve(each), realOf(each)] : []))
    if (real === null || real === path.parse(real).root || homes.some((each) => each === folder || each === real)) return false
    return places.judge(path.parse(folder).root, folder, { own: false }) === 'free' && (await places.judgeTaking(page, folder)) === 'free'
  }
  const serve = async ({ chat, auto }, target, isFolder) => {
    if ([...allowed].some((folder) => within(folder, target) && places.judge(folder, target) === 'free')) return
    const parent = path.dirname(target)
    // Outside Auto a page has its pictures and styles from beside it, but not where the app keeps its own things.
    const beside = !isFolder && !auto && places.judge(path.parse(parent).root, parent, { own: false }) === 'free'
    served = served.filter((each) => each.at !== target || each.chat !== chat)
    const grant = { at: beside ? parent : target, isFolder: isFolder || beside, chat: auto ? chat : null }
    served.push(grant)
    if (!auto || isFolder || !/\.html?$/i.test(target) || !(await hasBeside(target, parent))) return
    // The chat may have left Auto while the folder was looked through: then its grant is gone.
    served = served.map((each) => (each === grant ? { ...grant, page: parent } : each))
  }
  /** What the person opened in the side panel: a file, or the folder of a page, whose pictures and styles are beside it. Only previews may use it; the tools keep their own rules. */
  const opened = new Map()
  const openedByPerson = (absolute) => {
    if (opened.has(absolute)) return true
    for (const folder of new Set(opened.values())) {
      if (!folder || !within(folder, absolute)) continue
      const real = realOf(absolute)
      if (real !== null && within(realOf(folder) ?? folder, real) && places.judge(folder, absolute, { own: false }) === 'free') return true
    }
    return false
  }
  const personUrl = async (file) => {
    const absolute = path.resolve(String(file ?? ''))
    const parent = path.dirname(absolute)
    opened.set(absolute, /\.x?html?$/i.test(absolute) && (await hasBeside(absolute, parent)) ? parent : null)
    return addressOf(absolute)
  }
  const endServing = (chat) => {
    served = served.filter((each) => each.chat !== chat)
  }
  // The files panel browses the same folders the tools may touch.
  const rootFor = (absolute) => {
    for (const folder of allowed) if (within(folder, absolute) && places.judge(folder, absolute) === 'free') return folder
    for (const { at, isFolder, page } of served) {
      const real = page && within(page, absolute) ? realOf(absolute) : null
      if (real !== null && within(realOf(page) ?? page, real) && places.judge(page, absolute, { own: false }) === 'free') return page
      const folder = isFolder ? at : path.dirname(at)
      if ((isFolder ? within(at, absolute) : path.relative(at, absolute) === '') && places.judge(folder, absolute, { own: false }) === 'free') return folder
    }
    return null
  }
  const resolveShown = (target) => {
    const absolute = path.resolve(String(target ?? ''))
    if (!rootFor(absolute)) throw new ToolError('That path is outside the workspace and its projects.')
    return absolute
  }
  const previewUrl = (file) => {
    return addressOf(resolveShown(file))
  }
  /**
   * How far the key in a file's link reaches. A page can fetch what its own
   * link opens, so that is its project (`../` keeps working) or the folder it
   * was opened with. Every other file is alone.
   */
  const reachOf = (absolute) => {
    if (!/\.x?html?$/i.test(absolute)) return absolute
    const [project] = [...allowed].filter((folder) => within(folder, absolute) && places.judge(folder, absolute) === 'free').sort((a, b) => b.length - a.length)
    const beside = served.map(({ at, isFolder, page }) => page ?? (isFolder ? at : null)).concat([...opened.values()])
    const reach = project ?? beside.find((folder) => folder && within(folder, absolute)) ?? absolute
    const names = path.relative(reach, absolute).split(path.sep)
    // A site that was built into a hidden folder, such as .vitepress/dist, stays in that one.
    const up = names.length - 1 - names.slice(0, -1).findLastIndex(isHiddenName)
    // Counted from the file, so that it is spelled as in the link, also where capitals do not count.
    return reach === absolute ? absolute : path.resolve(absolute, ...Array(up).fill('..'))
  }
  const keyFor = (reach) => createHmac('sha256', PREVIEW_TOKEN).update(reach).digest('hex').slice(0, 32)
  /** The file a preview link leads to and how far its key reaches, null when the key is wrong. `old` is a link from before each key had its own reach. */
  const previewed = (pathname) => {
    let file
    try {
      file = fileOfPreview(pathname)
    } catch {
      return null
    }
    const given = pathname.split('/')[2] ?? ''
    if (given === PREVIEW_TOKEN) return { file, old: true }
    for (let reach = file; ; reach = path.dirname(reach)) {
      if (keyFor(reach) === given) return { file, reach }
      if (path.dirname(reach) === reach) return null
    }
  }
  /** Whether a page may have a file its key reaches: no hidden one, where keys and passwords are, and in the workspace no other project's. */
  const mayReach = ({ file, reach }) => {
    if (file === reach) return true
    if (path.relative(reach, file).split(path.sep).some(isHiddenName)) return false
    return path.relative(reach, defaultRoot) !== '' || ![...allowed].some((folder) => folder !== reach && within(reach, folder) && within(folder, file))
  }
  const addressOf = (absolute) => {
    const segments = absolute.split(/[\\/]+/).map(encodeURIComponent).join('/')
    return `http://${HOST}:${port}/preview/${keyFor(reachOf(absolute))}/${segments}`
  }
  // Read-only git for the Diff app. Only the app's own window reaches these.
  const git = (cwd, args, limit = 400_000) =>
    new Promise((resolve) => {
      const child = spawn('git', args, { cwd, windowsHide: true, env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' } })
      let out = ''
      let err = ''
      const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
      readOutput(child.stdout, (text) => {
        if (out.length < limit) out += text
      })
      readOutput(child.stderr, (text) => {
        if (err.length < 4000) err += text
      })
      child.on('error', (error) => {
        clearTimeout(timer)
        resolve({ code: -1, out: '', err: error?.code === 'ENOENT' ? 'git is not installed on this computer' : error.message })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ code: code ?? -1, out, err })
      })
    })
  const repoRoot = async (cwd) => {
    const info = await stat(cwd).catch(() => null)
    if (!info?.isDirectory()) return { error: 'There is no folder there.' }
    const top = await git(cwd, ['rev-parse', '--show-toplevel'])
    return top.code === 0 ? { root: top.out.trim() } : { error: top.err.trim() || 'Not a git repository.' }
  }
  const gitStatus = async (folder) => {
    const cwd = resolveShown(folder)
    const repo = await repoRoot(cwd)
    if (!repo.root) return { repo: false, path: cwd, error: repo.error }
    const branch = await git(repo.root, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const status = await git(repo.root, ['status', '--porcelain=v1', '--branch'])
    const files = []
    let ahead = 0
    let behind = 0
    for (const line of status.out.split('\n')) {
      if (!line) continue
      if (line.startsWith('## ')) {
        const aheadCount = /ahead (\d+)/.exec(line)
        const behindCount = /behind (\d+)/.exec(line)
        if (aheadCount) ahead = Number(aheadCount[1])
        if (behindCount) behind = Number(behindCount[1])
        continue
      }
      const raw = line.slice(0, 2)
      const rest = line.slice(3)
      const target = rest.includes(' -> ') ? rest.split(' -> ')[1] : rest
      files.push({ status: raw.trim() || '?', staged: raw[0] !== ' ' && raw[0] !== '?', path: shownPath(target).replace(/^"~(?=\/)/, '"./~') })
    }
    return { repo: true, root: repo.root, branch: branch.code === 0 ? branch.out.trim() : 'HEAD', ahead, behind, files }
  }
  const gitLog = async (folder, limit = 30) => {
    const cwd = resolveShown(folder)
    const repo = await repoRoot(cwd)
    if (!repo.root) return { repo: false, error: repo.error, commits: [] }
    const log = await git(repo.root, ['log', `--max-count=${Math.min(100, Math.max(1, Number(limit) || 30))}`, '--pretty=format:%h%x1f%an%x1f%ar%x1f%s'])
    const commits = log.out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [hash, author, when, subject] = line.split('\x1f')
        return { hash, author, when, subject }
      })
    return { repo: true, root: repo.root, commits }
  }
  const gitDiff = async (folder, options = {}) => {
    const cwd = resolveShown(folder)
    const repo = await repoRoot(cwd)
    if (!repo.root) return { diff: repo.error ?? 'Not a git repository.' }
    let diff = ''
    const commit = typeof options.commit === 'string' && /^[0-9a-f]{4,40}$/i.test(options.commit) ? options.commit : null
    if (commit) {
      const shown = await git(repo.root, ['show', '--format=', '--no-color', commit])
      diff = shown.out || shown.err
    } else {
      const args = ['diff', '--no-color']
      if (options.staged) args.push('--cached')
      if (options.file) args.push('--', String(options.file))
      const result = await git(repo.root, args)
      diff = result.out
      // An untracked file has no diff; show its text as all-new lines instead.
      if (!diff.trim() && options.file && !options.staged) {
        const target = path.join(repo.root, String(options.file))
        const info = rootFor(target) ? await stat(target).catch(() => null) : null
        if (info?.isFile() && info.size <= 200_000) {
          const buffer = await readFile(target)
          if (!buffer.subarray(0, 8000).includes(0)) {
            const lines = buffer.toString('utf8').split('\n')
            diff = [`diff --git a/${options.file} b/${options.file}`, 'new file', '--- /dev/null', `+++ b/${options.file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n')
          }
        }
      }
      if (!diff.trim()) diff = result.err.trim() || '(no changes)'
    }
    return { diff: diff.length > 200_000 ? `${diff.slice(0, 200_000)}\n… [cut]` : diff }
  }
  const mentionRoutes = createMentionRoutes({ defaultRoot, home: homeFolder, allowed, listArtifacts, previewUrl, mimeFor, respond, hide: mask.ending })
  const mcp = createMcp({ file: path.join(home ?? os.homedir(), '.sircode', 'mcp.json'), log })
  const mcpRoutes = createMcpRoutes({ mcp, allowed, respond })
  void mcp.connectAll().catch((error) => log(`MCP servers were not started: ${error?.message ?? error}`))
  const ownTools = createOwnTools({ ...(home ? { home } : {}), secrets, tasks: commandTasks, showFolder: host.showFolder })
  const ownToolRoutes = createOwnToolRoutes({ ownTools, allowed, defaultRoot, respond })
  const keyRoutes = createKeyRoutes({ keys: host.keys ?? null, stateFolder: stateFolder ? path.resolve(stateFolder) : null, answer, log })
  // The person's keys and passwords. The Worker names the chat and its project;
  // only `reveal` answers with a value, and only for the token of a PIN.
  const secretActions = {
    list: ({ scope, scopeId }) => secrets.list({ scope, scopeId }),
    visible: async ({ place }) => ({ items: await secrets.visible(place) }),
    wanted: async ({ names, url, session, input, place, commands, folder, cwd }) => {
      if (session === undefined) {
        // A relative cwd counts from the chat's folder, like inside() reads it.
        const from = fullPath(typeof folder === 'string' && folder.trim() ? folder.trim() : defaultRoot, typeof cwd === 'string' ? cwd.trim() : '', homeFolder)
        const at = [from, await realpath(from).catch(() => from)]
        return { items: names || url ? await secrets.wanted({ names, url }, place) : [], keys: Array.isArray(commands) && commands.some((command) => reaches(String(command), at)) }
      }
      const found = SESSIONS.get(String(session))
      if (!found || !isOpenTo(found, place?.chat)) return { items: [] }
      return { items: found.secrets.length ? await secrets.again(found.secrets) : [], keys: typeof input === 'string' && judgeLine(found, input).asks }
    },
    add: async ({ item }) => ({ item: await secrets.add(item ?? {}) }),
    unlock: ({ pin }) => secrets.unlock(pin),
    reveal: ({ id, token }) => secrets.reveal(id, token),
    change: async ({ id, changes, token }) => ({ item: await secrets.change(id, changes ?? {}, token) }),
    remove: async ({ id, token }) => (await secrets.remove(id, token), { ok: true }),
    forget: async ({ token }) => (await secrets.forget(token), { ok: true }),
    'remove-place': ({ scope, scopeId }) => secrets.removePlace(scope, scopeId),
    reset: async () => (await secrets.reset(), { ok: true }),
  }
  const secretRoutes = async (req, res, name) => {
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 300_000) return answer(res, 413, { error: 'Too large.' })
    }
    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      return answer(res, 400, { error: 'Invalid JSON.' })
    }
    if (!Object.hasOwn(secretActions, name) || !payload || typeof payload !== 'object') return answer(res, 404, { error: 'Not found.' })
    try {
      return answer(res, 200, await secretActions[name](payload))
    } catch (error) {
      if (error instanceof SecretError) return answer(res, 200, { error: error.message, code: error.code, ...(error.waitMs ? { waitMs: error.waitMs } : {}) })
      log(`secrets: ${name} failed (${error?.code ?? error?.name ?? 'error'})`)
      return answer(res, 200, { error: 'The secrets could not be used on this computer.', code: 'store' })
    }
  }
  const server = createServer((req, res) => {
    // Every body but a recording and an attached file is text. Joined as raw chunks, a letter
    // like ż that falls on the edge of two chunks would be broken.
    if (!req.url?.startsWith('/speech/') && !req.url?.startsWith('/mentions/upload')) req.setEncoding('utf8')
    void (async () => {
      try {
        const remote = req.socket.remoteAddress ?? ''
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return respond(res, 403, { error: 'Loopback only.' })
        const address = new URL(req.url ?? '/', `http://${HOST}`)
        // File previews for the app's right sidebar. Media tags cannot send a
        // custom header, so the unguessable token in the URL is the key. The
        // path form keeps relative links inside an HTML page working.
        if ((req.method === 'GET' || req.method === 'HEAD') && address.pathname.startsWith('/preview/')) {
          const shown = previewed(address.pathname)
          if (!shown || (!shown.old && !mayReach(shown))) return respond(res, 403, { error: 'Refused.' })
          const { file } = shown
          if (!rootFor(file) && !openedByPerson(file)) return respond(res, 403, { error: 'Refused.' })
          if (shown.old) {
            // A link of an older message goes on to the one of today. No page needs that for its own files.
            if (req.headers['sec-fetch-site'] === 'same-origin') return respond(res, 403, { error: 'Refused.' })
            res.writeHead(302, { location: addressOf(file) + address.search, 'cache-control': 'no-store' })
            return res.end()
          }
          const info = await stat(file).catch(() => null)
          if (!info?.isFile()) return respond(res, 404, { error: 'Not found.' })
          const headers = { 'content-type': mimeFor(file), 'accept-ranges': 'bytes', 'cache-control': 'no-store' }
          if (address.searchParams.get('download') === '1') {
            headers['content-disposition'] = `attachment; filename="${path.basename(file).replace(/["\\\r\n]/g, '_')}"`
          }
          const total = info.size
          if (req.headers.range) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
            const start = match?.[1] ? Number(match[1]) : 0
            const end = Math.min(match?.[2] ? Number(match[2]) : total - 1, total - 1)
            if (!match || !Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
              res.writeHead(416, { 'content-range': `bytes */${total}` })
              return res.end()
            }
            res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${total}`, 'content-length': end - start + 1 })
            if (req.method === 'HEAD') return res.end()
            return createReadStream(file, { start, end }).pipe(res)
          }
          res.writeHead(200, { ...headers, 'content-length': total })
          if (req.method === 'HEAD') return res.end()
          return createReadStream(file).pipe(res)
        }
        // Only Sir Code's own parts know the key, so no page and no other
        // program can drive the disk.
        if (!sameKey(req.headers[KEY_HEADER], key)) return respond(res, 403, { error: 'Refused.' })
        const keyRoute = /^\/keys\/([a-z]+)$/.exec(address.pathname)
        if (keyRoute) return await keyRoutes(req, res, keyRoute[1])
        const secretRoute = /^\/secrets\/([a-z-]+)$/.exec(address.pathname)
        if (req.method === 'POST' && secretRoute) return await secretRoutes(req, res, secretRoute[1])
        // A secret saved by another Sir Code on this computer is hidden too.
        await secrets.refresh()
        if (req.method === 'GET' && req.url === '/health') return respond(res, 200, { ok: true, workspace: defaultRoot })
        // The dev server's stand-in service makes room for the desktop app's.
        if (req.method === 'POST' && address.pathname === '/yield') {
          if (!onYield) return respond(res, 409, { error: 'This service stays.' })
          res.once('finish', onYield)
          return respond(res, 200, { ok: true })
        }
        // Whether the app's window is closed and only the tray icon is left.
        if (req.method === 'GET' && address.pathname === '/window') return respond(res, 200, { closed: host.windowClosed?.() === true })
        // A chat finished, stopped or needs the person. The reply does not wait
        // for the notification itself.
        if (req.method === 'POST' && address.pathname === '/notify') {
          let rawNotice = ''
          for await (const chunk of req) {
            rawNotice += chunk
            if (rawNotice.length > 20_000) return respond(res, 413, { error: 'Too large.' })
          }
          let payload
          try {
            payload = JSON.parse(rawNotice)
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          const { kind, conversationId, title, body, approvalId } = payload ?? {}
          if (!NOTICE_KINDS.includes(kind) || typeof conversationId !== 'string' || typeof title !== 'string' || typeof body !== 'string') {
            return respond(res, 400, { error: 'Give a kind, conversationId, title and body.' })
          }
          if (!host.announce) return respond(res, 503, { error: 'Notifications are only available in the desktop app.' })
          void Promise.resolve(host.announce({
            kind, conversationId, title: hide(title).slice(0, 80), body: hide(body).slice(0, 400),
            // What was hidden or cut cannot be decided on.
            ...(kind === 'approval' && typeof approvalId === 'string' && approvalId.length <= 200 && body.length <= 400 && hide(body) === body ? { approvalId } : {}),
          })).catch((error) =>
            log(`notification failed: ${error?.message ?? error}`),
          )
          return respond(res, 200, { ok: true })
        }
        // A scheduled run opens its folder itself: no window may be there to do
        // it, and the folder comes from the task the person saved.
        if (req.method === 'POST' && address.pathname === '/workspace') {
          let raw = ''
          for await (const chunk of req) {
            raw += chunk
            if (raw.length > 5_000) return respond(res, 413, { error: 'Too large.' })
          }
          let folder
          try {
            folder = JSON.parse(raw)?.folder
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          if (typeof folder !== 'string' || !folder.trim()) return respond(res, 400, { error: 'Give a folder.' })
          const info = path.isAbsolute(folder.trim()) ? await stat(folder.trim()).catch(() => null) : null
          const open = Boolean(info?.isDirectory())
          if (open) allowWorkspace(folder)
          return respond(res, 200, { open })
        }
        // Whether a phone may name this folder. `saved` has those of projects and chats.
        if (req.method === 'POST' && address.pathname === '/workspace/named') {
          let raw = ''
          for await (const chunk of req) {
            raw += chunk
            if (raw.length > 12_000_000) return respond(res, 413, { error: 'Too large.' })
          }
          try {
            const { folder, saved } = JSON.parse(raw)
            return respond(res, 200, { named: await places.judgeNamed(folder, [...allowed, ...saved]) })
          } catch {
            return respond(res, 400, { error: 'Give a folder and the saved ones.' })
          }
        }
        // Speech to text on this computer, for dictation and voice mode.
        if (req.method === 'GET' && address.pathname === '/speech') return respond(res, 200, { models: await speech.status() })
        if (req.method === 'POST' && address.pathname === '/speech/download') {
          await speech.download(address.searchParams.get('model'))
          return respond(res, 200, { ok: true })
        }
        if (req.method === 'POST' && address.pathname === '/speech/open') {
          await speech.open(address.searchParams.get('model'))
          return respond(res, 200, { ok: true })
        }
        if (req.method === 'POST' && address.pathname === '/speech/transcribe') {
          // Whoever asked is gone: nobody waits for the text.
          const gone = new AbortController()
          res.once('close', () => gone.abort())
          const parts = []
          let received = 0
          for await (const chunk of req) {
            received += chunk.length
            if (received > 25_000_000) return respond(res, 413, { error: 'That recording is too long.' })
            parts.push(chunk)
          }
          try {
            return respond(res, 200, await speech.transcribe(address.searchParams.get('model'), Buffer.concat(parts), address.searchParams.get('language') ?? '', gone.signal))
          } catch (error) {
            log(`speech recognition failed: ${error?.message ?? error}`)
            return respond(res, 200, { error: 'This computer could not turn that recording into text.' })
          }
        }
        // A chat left Auto: what it opened by itself outside its folder is no longer shown.
        if (req.method === 'POST' && address.pathname === '/previews/end') {
          let raw = ''
          for await (const chunk of req) {
            raw += chunk
            if (raw.length > 5_000) return respond(res, 413, { error: 'Too large.' })
          }
          let chat
          try {
            chat = JSON.parse(raw)?.chat
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          if (typeof chat !== 'string' || !chat) return respond(res, 400, { error: 'Say which chat.' })
          endServing(chat)
          return respond(res, 200, { ok: true })
        }
        if (req.method === 'POST' && (address.pathname === '/chats/forget' || address.pathname === '/chats/copy')) {
          let raw = ''
          for await (const chunk of req) {
            raw += chunk
            if (raw.length > 5_000_000) return respond(res, 413, { error: 'Too large.' })
          }
          let ids
          try {
            ids = JSON.parse(raw)
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          const folderOf = (chat) => (chatPlace(chat) ? path.join(defaultRoot, chatPlace(chat)) : null)
          // A link in its place is not followed: only a folder the app made goes or is copied.
          const isFolder = async (at) => (await lstat(at).catch(() => null))?.isDirectory() ?? false
          const isMade = async (folder) => folder !== null && (await isFolder(path.dirname(folder))) && (await isFolder(folder))
          if (address.pathname === '/chats/forget') {
            for (const chat of Array.isArray(ids?.chats) ? ids.chats : []) {
              const folder = folderOf(chat)
              if (await isMade(folder)) await rm(folder, { recursive: true, force: true })
            }
            return respond(res, 200, { ok: true })
          }
          const [from, to] = [folderOf(ids?.from), folderOf(ids?.to)]
          if (!to || !(await isMade(from)) || (await isFolder(to))) return respond(res, 200, { copied: false })
          await cp(from, to, { recursive: true })
          return respond(res, 200, { copied: true })
        }
        if (address.pathname.startsWith('/checkpoints/')) return await checkpointRoutes(req, res, address)
        if (/^\/claude-agent(\/|$)/.test(address.pathname)) return await claudeAgentRoutes(req, res, address)
        if (/^\/mcp(\/|$)/.test(address.pathname)) return await mcpRoutes(req, res, address)
        if (address.pathname.startsWith('/own-tools/')) return await ownToolRoutes(req, res, address)
        if (address.pathname.startsWith('/mentions')) return await mentionRoutes(req, res, address)
        // Pictures and audio for the API-powered tools: the Worker generates or
        // fetches them, this process reads and writes the files. Only loopback
        // callers with the desktop header reach it, like every tool.
        if (req.method === 'POST' && address.pathname === '/binary') {
          let rawBinary = ''
          for await (const chunk of req) {
            rawBinary += chunk
            if (rawBinary.length > 45_000_000) return respond(res, 413, { error: 'Too large.' })
          }
          let payload
          try {
            payload = JSON.parse(rawBinary)
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          try {
            const requested = typeof payload?.root === 'string' && payload.root.trim() ? path.resolve(payload.root.trim()) : defaultRoot
            if (!allowed.has(requested)) {
              return respond(res, 200, { error: 'That project folder is not open in the desktop app. Reopen the project to give the tools access.' })
            }
            await migrateOnce(requested)
            let file
            try {
              file = pathPolicy.run({ allowOutside: outsideOf(payload), chat: payload?.chat }, () => inside(requested, payload?.path, { writes: ['place', 'write'].includes(payload?.action) }))
            } catch (error) {
              if (payload?.action === 'place' && error instanceof ToolError) return respond(res, 200, { refused: error.message })
              throw error
            }
            if (payload?.action === 'place') return respond(res, 200, {})
            if (payload?.action === 'decision-image') return respond(res, 200, await decisionPicture(requested, file))
            if (payload?.action === 'picture') return respond(res, 200, await sentPicture(requested, file, payload.side, Number(payload.bytes) || 0, payload.region ?? {}))
            if (payload?.action === 'read') {
              const info = await stat(file).catch(() => null)
              if (!info?.isFile()) return respond(res, 200, { error: `There is no file at ${display(requested, file)}.` })
              if (info.size > 25_000_000) return respond(res, 200, { error: `${display(requested, file)} is ${size(info.size)}; the limit for this tool is 25 MB.` })
              const bytes = await readFile(file)
              const mediaType = mimeFor(file)
              // Its letters would leave as base64 of the whole file, out of the mask's sight.
              if (!/^(?:image\/(?!svg)|audio|video)/.test(mediaType) && mask.holds(bytes)) return respond(res, 200, { error: `${display(requested, file)} holds a secret, so it is not sent on.` })
              return respond(res, 200, {
                name: path.basename(file),
                mediaType,
                bytes: info.size,
                dataUrl: `data:${mediaType};base64,${bytes.toString('base64')}`,
              })
            }
            if (payload?.action === 'write') {
              if (typeof payload.dataUrl !== 'string' || !/^data:(image|audio)\/[\w.+-]+;base64,/.test(payload.dataUrl)) {
                return respond(res, 200, { error: 'Only image or audio data can be saved this way.' })
              }
              const encoded = payload.dataUrl.slice(payload.dataUrl.indexOf(',') + 1)
              const bytes = Buffer.from(encoded, 'base64')
              if (!bytes.length || bytes.length > 25_000_000) return respond(res, 200, { error: 'That file is empty or larger than 25 MB.' })
              await recording(checkpoints.recorder(payload.checkpoint, requested), async () => {
                await mkdir(path.dirname(file), { recursive: true })
                await writeFile(file, bytes)
              })
              return respond(res, 200, {
                output: `Saved ${display(requested, file)} (${size(bytes.length)}).`,
                path: display(requested, file),
                bytes: bytes.length,
                mediaType: mimeFor(file),
              })
            }
            return respond(res, 400, { error: 'Unknown binary action.' })
          } catch (error) {
            if (error instanceof ToolError && error.outside) return respond(res, 200, { outside: error.outside, keys: error.keys, error: error.message })
            if (error instanceof ToolError) return respond(res, 200, { error: error.message })
            throw error
          }
        }
        // Metadata and preview links for a workspace file the agent wants to
        // show in the chat: the tokenised preview URL already serves media.
        // Ranks tool texts against a search by meaning. Not ready yet means
        // "search by words this time"; the model loads meanwhile.
        if (req.method === 'POST' && address.pathname === '/embed-rank') {
          let rawRank = ''
          for await (const chunk of req) rawRank += chunk
          let payload
          try {
            payload = JSON.parse(rawRank)
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          const query = typeof payload?.query === 'string' ? payload.query.slice(0, 2000) : ''
          const docs = Array.isArray(payload?.docs)
            ? payload.docs.filter((doc) => typeof doc?.id === 'string' && typeof doc?.text === 'string').slice(0, 800)
            : []
          if (!query || !docs.length) return respond(res, 400, { error: 'Give a query and docs.' })
          if (!ranker.ready()) {
            // The first time, embedding the tool list takes most of a second on
            // a slow CPU, so it happens now, while this search goes by words.
            void prepareDocs(docs)
            return respond(res, 503, { error: 'loading' })
          }
          try {
            return respond(res, 200, { scores: await ranker.rank(query, docs) })
          } catch (error) {
            return respond(res, 500, { error: String(error?.message ?? error) })
          }
        }
        if (req.method === 'POST' && address.pathname === '/attach') {
          let rawAttach = ''
          for await (const chunk of req) rawAttach += chunk
          let payload
          try {
            payload = JSON.parse(rawAttach)
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          try {
            const requested = typeof payload?.root === 'string' && payload.root.trim() ? path.resolve(payload.root.trim()) : defaultRoot
            if (!allowed.has(requested)) {
              return respond(res, 200, { error: 'That project folder is not open in the desktop app. Reopen the project to give the tools access.' })
            }
            await migrateOnce(requested)
            const file = pathPolicy.run({ chat: payload?.chat }, () => inside(requested, payload?.path))
            const info = await stat(file).catch(() => null)
            if (!info?.isFile()) return respond(res, 200, { error: `There is no file at ${display(requested, file)}.` })
            const mediaType = mimeFor(file)
            const kind = mediaType.startsWith('image/')
              ? 'image'
              : mediaType.startsWith('video/')
                ? 'video'
                : mediaType.startsWith('audio/')
                  ? 'audio'
                  : mediaType === 'application/pdf'
                    ? 'pdf'
                    : 'file'
            const url = previewUrl(file)
            return respond(res, 200, {
              name: path.basename(file),
              path: display(requested, file),
              bytes: info.size,
              mediaType,
              kind,
              url,
              downloadUrl: `${url}?download=1`,
            })
          } catch (error) {
            if (error instanceof ToolError) return respond(res, 200, { error: error.message })
            throw error
          }
        }
        // SIR.md and AGENTS.md for a chat's folder. A folder the app has not
        // opened gives only the person's own file, and says so.
        const memoryRoute = /^\/project-memory(?:\/(read|save))?$/.exec(address.pathname)
        if (req.method === 'POST' && memoryRoute) {
          let rawMemory = ''
          for await (const chunk of req) {
            rawMemory += chunk
            if (rawMemory.length > 2_000_000) return respond(res, 413, { error: 'Too large.' })
          }
          let payload
          try {
            payload = JSON.parse(rawMemory)
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          // The chat's folder, and its project's when that is another one.
          const named = [payload?.root, payload?.project].map((value) => (typeof value === 'string' && value.trim() ? path.resolve(value.trim()) : null))
          const [folder, project] = named.map((value) => (value && allowed.has(value) ? value : null))
          for (const open of new Set([folder, project])) if (open) await migrateOnce(open)
          try {
            if (memoryRoute[1] === 'read') return respond(res, 200, await projectMemory.read(folder, payload?.path, project))
            if (memoryRoute[1] === 'save') {
              if (secrets.marks(payload?.content)) throw new Error(MARKED)
              return respond(res, 200, await projectMemory.save(folder, payload?.path, payload?.content, typeof payload?.previous === 'string' ? payload.previous : null, project))
            }
          } catch (error) {
            return respond(res, 200, { error: error?.message ?? 'The file could not be used.' })
          }
          const [reply, lastReply] = [payload?.reply, payload?.lastReply].map((value) => (typeof value === 'string' ? value.slice(0, 200) : ''))
          const notOpen = [payload?.root, payload?.project].filter((_, at) => named[at] && ![folder, project][at])
          return respond(res, 200, { ...(await projectMemory.load(folder, { project, reply, lastReply })), home: home ?? os.homedir(), ...(notOpen.length ? { notOpen } : {}) })
        }
        // Where paths lead, for the permission rules, and the person's own slash
        // commands. Neither is a tool: only the app asks for them.
        const appRoute = /^\/(?:resolve|commands(?:\/(save|remove))?)$/.exec(address.pathname)
        if (req.method === 'POST' && appRoute) {
          let rawBody = ''
          for await (const chunk of req) {
            rawBody += chunk
            if (rawBody.length > 200_000) return respond(res, 413, { error: 'Too large.' })
          }
          try {
            const payload = JSON.parse(rawBody) ?? {}
            const named = typeof payload.root === 'string' && payload.root.trim() ? path.resolve(payload.root.trim()) : null
            if (address.pathname === '/resolve') return respond(res, 200, { paths: await resolvePaths(named ?? defaultRoot, payload.paths, homeFolder) })
            const folder = named && allowed.has(named) ? named : null
            if (appRoute[1]) {
              if (secrets.marks(payload.content)) throw new Error(MARKED)
              if (named && !folder) throw new Error('Open a chat in this project once, so the app may write to its folder.')
              return respond(res, 200, await commandFiles[appRoute[1]](folder, payload))
            }
            return respond(res, 200, { ...(await commandFiles.list(folder)), home: home ?? os.homedir(), ...(named && !folder ? { notOpen: true } : {}) })
          } catch (error) {
            return respond(res, 200, { error: error?.message ?? 'That did not work.' })
          }
        }
        // Skills: the person's and the open project's, and packages from GitHub.
        const skillRoute = /^\/skills(?:\/(read|look|install|remove))?$/.exec(address.pathname)
        if (req.method === 'POST' && skillRoute) {
          let rawSkills = ''
          for await (const chunk of req) {
            rawSkills += chunk
            if (rawSkills.length > 200_000) return respond(res, 413, { error: 'Too large.' })
          }
          let payload
          try {
            payload = JSON.parse(rawSkills) ?? {}
          } catch {
            return respond(res, 400, { error: 'Invalid JSON.' })
          }
          const named = typeof payload.root === 'string' && payload.root.trim() ? path.resolve(payload.root.trim()) : null
          const folder = named && allowed.has(named) ? named : null
          try {
            if (skillRoute[1] === 'read') return respond(res, 200, await skillFiles.read(folder, payload.id, payload.file))
            if (skillRoute[1]) return respond(res, 200, await skillPackages[skillRoute[1]](payload))
            return respond(res, 200, { ...(await skillFiles.list(folder)), home: home ?? os.homedir(), ...(named && !folder ? { notOpen: true } : {}) })
          } catch (error) {
            return respond(res, 200, { error: error?.message ?? 'The skills could not be used.' })
          }
        }
        // Commands as tasks: started here, then watched, moved to the background
        // or stopped by id, so nobody holds a connection open for hours.
        const taskRoute = /^\/tasks\/([\w-]+)(?:\/(stop|extend))?$/.exec(address.pathname)
        if (taskRoute) {
          const [, taskId, action] = taskRoute
          let payload = {}
          if (req.method === 'POST') {
            let rawTask = ''
            for await (const chunk of req) {
              rawTask += chunk
              if (rawTask.length > 2_000_000) return respond(res, 413, { error: 'Too large.' })
            }
            try {
              payload = rawTask ? JSON.parse(rawTask) : {}
            } catch {
              return respond(res, 400, { error: 'Invalid JSON.' })
            }
          }
          const deadline = Math.min(MAX_BACKGROUND, Math.max(1_000, Number(payload?.timeoutMs) || 30_000))
          if (req.method === 'POST' && taskId === 'start' && !action) {
            try {
              const requested = typeof payload?.root === 'string' && payload.root.trim() ? path.resolve(payload.root.trim()) : defaultRoot
              const allowOutside = outsideOf(payload)
              if (allowOutside !== true && !allowed.has(requested)) {
                return respond(res, 200, { error: 'That project folder is not open in the desktop app. Reopen the project to give the tools access.' })
              }
              if (allowed.has(requested)) await migrateOnce(requested)
              const started = await pathPolicy.run({ allowOutside, secretUse: payload?.secretUse, chat: payload?.chat }, () =>
                recording(checkpoints.recorder(payload?.checkpoint, requested), () =>
                  startCommand(requested, payload?.input ?? {}, { timeoutMs: deadline, keep: payload?.keep === true, full: payload?.full === true, reads: payload?.reads === true }),
                ),
              )
              return respond(res, 200, started)
            } catch (error) {
              if (error instanceof ToolError && error.outside) return respond(res, 200, { outside: error.outside, keys: error.keys })
              return respond(res, 200, { error: error?.message ?? 'The command could not start.' })
            }
          }
          if (req.method === 'POST' && taskId === 'bar' && !action) {
            if (typeof payload?.startedBy !== 'string' || !payload.startedBy) return respond(res, 400, { error: 'Say whose commands to stop.' })
            commandTasks.bar(payload.startedBy)
            return respond(res, 200, { ok: true })
          }
          if (req.method === 'POST' && action === 'stop') return respond(res, 200, { stopped: commandTasks.stop(taskId) })
          if (req.method === 'POST' && action === 'extend') return respond(res, 200, { extended: commandTasks.extend(taskId, deadline) })
          if (req.method === 'GET' && !action) {
            const wait = Math.min(20_000, Math.max(0, Number(address.searchParams.get('wait')) || 0))
            const task = wait ? await commandTasks.wait(taskId, wait) : commandTasks.status(taskId)
            if (!task) return respond(res, 404, { error: 'There is no such command.' })
            const { id, state, exitCode, tail, logPath } = task
            return respond(res, 200, { id, state, exitCode, tail, logPath, ...(state === 'running' ? {} : { output: commandAnswer(task) }) })
          }
          return respond(res, 404, { error: 'Not found.' })
        }
        if (req.method !== 'POST' || req.url !== '/tool') return respond(res, 404, { error: 'Not found.' })
        let raw = ''
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 12_000_000) return respond(res, 413, { error: 'Too large.' })
        }
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          return respond(res, 400, { error: 'Invalid JSON.' })
        }
        try {
          // A chat inside a project names its folder; only folders the app has
          // opened are accepted.
          const requested = typeof body?.root === 'string' && body.root.trim() ? path.resolve(body.root.trim()) : defaultRoot
          // A reply that already got the person's permission sends allowOutside;
          // a chat with no folder sends it for every call, and Auto sends 'auto'.
          const allowOutside = outsideOf(body)
          if (allowOutside !== true && !allowed.has(requested)) {
            return respond(res, 200, { error: 'That project folder is not open in the desktop app. Reopen the project to give the tools access.' })
          }
          if (allowed.has(requested)) await migrateOnce(requested)
          const owner = { chat: typeof body?.checkpoint?.chat === 'string' ? body.checkpoint.chat : '', auto: body?.auto === true }
          if (owner.chat && !owner.auto) endServing(owner.chat)
          const chat = typeof body?.chat === 'string' ? body.chat : ''
          const result = await run(requested, body?.name, body?.input, hostOfChat(host, chat), {
            chat,
            allowOutside,
            full: body?.full === true,
            startedBy: typeof body?.startedBy === 'string' ? body.startedBy : '',
            secretUse: body?.secretUse,
            saving: body?.saving === true,
            recorder: checkpoints.recorder(body?.checkpoint, requested),
            serve: (target, isFolder) => serve(owner, target, isFolder),
          })
          // A subfolder's own SIR.md or AGENTS.md comes with the first file
          // touched there. The reply names itself, so it is shown once in it.
          if (typeof result === 'string' && typeof body?.memoryKey === 'string' && body.memoryKey) {
            const touched = touchedPaths(body.name, body.input)
            if (touched.length) {
              const found = await projectMemory
                .nested(requested, pathPolicy.run({ allowOutside: true }, () => touched.map((file) => inside(requested, file))), body.memoryKey.slice(0, 200))
                .catch(() => null)
              const text = found ? nestedText(found) : ''
              if (text) return respond(res, 200, { output: `${result}\n\n${text}` })
            }
          }
          // Most tools answer with text; the image tools also return pictures
          // for the model, which travel beside the text, never inside it.
          respond(res, 200, typeof result === 'string' ? { output: result } : result)
        } catch (error) {
          // Not a failure: the reply asks the person, then calls again.
          if (error instanceof ToolError && error.outside) return respond(res, 200, { outside: error.outside, keys: error.keys })
          if (error instanceof ToolError || error instanceof SecretError) return respond(res, 200, { error: error.message })
          const message =
            error?.code === 'ENOENT' ? 'There is no such file or folder.' : error?.code === 'EACCES' ? 'Permission denied.' : (error?.message ?? 'The tool failed.')
          log(`tool ${body?.name} failed: ${message}`)
          respond(res, 200, { error: message })
        }
      } catch (error) {
        log(`agent service error: ${error?.message ?? error}`)
        respond(res, 500, { error: 'The tool service failed.' })
      }
    })()
  })
  const browserBridge = attachBrowserBridge(server, { log })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, HOST, () => {
      server.off('error', reject)
      resolve()
    })
  })
  // With 0 the system gave one that is free.
  port = server.address().port
  log(`agent service on http://${HOST}:${port} (workspace ${defaultRoot})`)
  const stopTicker = appUrl ? startScheduleTicker({ appUrl, key, log }) : () => {}
  return {
    root: defaultRoot,
    port,
    allowWorkspace,
    previewUrl,
    personUrl,
    serverPlan: (file) => {
      const text = String(file ?? '')
      const absolute = resolveShown(path.isAbsolute(text) ? text : path.resolve(defaultRoot, text))
      return detectServerPlan(absolute, rootFor(absolute) ?? defaultRoot)
    },
    artifacts: () => listArtifacts(defaultRoot),
    createArtifact: (input) => createArtifact(defaultRoot, input),
    importArtifact: (source) => importArtifact(defaultRoot, source),
    removeArtifact: (id) => removeArtifact(defaultRoot, id),
    gitStatus,
    gitLog,
    gitDiff,
    close: async () => {
      stopTicker()
      for (const drop of disown) drop()
      browserBridge.close()
      ownTools.close()
      await claudeAgent.close()
      await mcp.close()
      if (OCR) {
        const current = OCR
        OCR = null
        await current.worker.terminate().catch(() => {})
      }
      await new Promise((resolve) => {
        server.close(() => resolve(undefined))
        server.closeAllConnections?.()
      })
    },
  }
}

/**
 * Starts the desktop app's service. start-sircode.ps1 runs the dev server first,
 * and that one brings a stand-in service on the same port that has no window:
 * no notifications, previews or browser tools. It is asked to step aside.
 */
export async function claimAgentService(options) {
  const ask = (route, init) =>
    fetch(`http://${HOST}:${options.port ?? PORT}${route}`, { headers: { [KEY_HEADER]: options.key }, signal: AbortSignal.timeout(2_000), ...init }).catch(() => null)
  if ((await ask('/yield', { method: 'POST' }))?.ok) {
    for (let attempt = 0; attempt < 50 && (await ask('/health')); attempt++) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return await startAgentService(options)
}

/** A workspace folder when the app has not been given one. */
export function defaultWorkspace() {
  return path.join(os.homedir(), 'Sir Code Workspace')
}
