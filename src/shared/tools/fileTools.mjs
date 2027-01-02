// The tools that list, read, search and change text files. The computer runs
// them over its disk (electron/agent-service.mjs), the cloud over the files of
// an account (src/worker/cloud/tools.ts), with the same answers.

import { diffLines, editLines, lineRange, numbered, replaceOnce } from './edits.mjs'
import { globToRegExp, matchLines, searchPattern } from './search.mjs'
import { ToolError } from './toolError.mjs'

/** Largest file the agent may write, and largest answer it may read back. */
export const MAX_WRITE = 5_000_000
const MAX_ANSWER = 400_000
/** Above this a file is only readable in line ranges. */
export const MAX_WHOLE_READ = 20_000_000

export const size = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

/** Folders no search goes into. */
export const IGNORED = new Set(['node_modules', '.git', '.cache', 'dist', '.next', '__pycache__', '.wrangler'])

const OTHERS = 'Folders with the attachments and pictures of other chats are left out.'

/** The last lines of file_info. */
export function textFacts(bytes) {
  if (!bytes || bytes.subarray(0, 8000).includes(0)) return ['Kind: binary']
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
  return ['Kind: text', `Lines: ${text.length ? text.split(/\r?\n/).length : 0}`, `Words: ${(text.match(/\S+/g) ?? []).length}`, `Characters: ${text.length}`]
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

// --- json_query -----------------------------------------------------------

const jsonKind = (value) => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const jsonSummary = (value, hide) => {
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

/**
 * The tools over one place for files. `root` is the chat's folder and a target
 * is a string that ends with the path, as `inside` gives it.
 *
 * inside(root, path, { folder, writes }): the target, or a ToolError
 * display(root, target), nameIn(root, entry), where(root): how it is named in an answer
 * look(target): { folder, bytes }, or null when nothing is there
 * bytesOf(target): its content as bytes
 * write(target, text): with the folders on its way
 * walk(root, target, { depth, limit }): { entries: [{ rel, dir, absolute, bytes }], truncated, others }
 * hide(text): without the values of secrets; cut(text): hidden, and as long as an answer may be
 */
export function fileTools({ inside, display, nameIn, where, look, bytesOf, write, walk, hide, cut }) {
  const utf8 = new TextDecoder('utf-8', { ignoreBOM: true })
  const textOf = async (target) => utf8.decode(await bytesOf(target))

  /** A file's text, or a refusal for binary and oversized files. */
  async function readText(file, root) {
    const info = await look(file)
    if (info?.folder) throw new ToolError(`${display(root, file)} is a folder; use list_files.`)
    if (info?.bytes > MAX_WHOLE_READ) throw new ToolError(`${display(root, file)} is ${size(info.bytes)}; read it in line ranges with start_line/end_line.`)
    const bytes = await bytesOf(file)
    if (bytes.subarray(0, 8000).includes(0)) throw new ToolError(`${display(root, file)} is a binary file, not text.`)
    return utf8.decode(bytes)
  }

  async function listFiles(root, input) {
    const start = inside(root, input.path ?? '.', { folder: true })
    const info = await look(start)
    if (!info) throw new ToolError(`There is no folder at ${display(root, start)}.`)
    if (!info.folder) throw new ToolError(`${display(root, start)} is a file; use read_file.`)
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
    const info = await look(start)
    if (!info) throw new ToolError(`There is no folder at ${display(root, start)}.`)
    if (!info.folder) throw new ToolError(`${display(root, start)} is a file; use read_file.`)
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
    const exists = await look(file)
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
    const existing = await look(file)
    if (existing?.folder) throw new ToolError(`${display(root, file)} is a folder.`)
    if (existing && existing.bytes > 2048 && input.content.length < existing.bytes * 0.25 && input.overwrite !== true) {
      throw new ToolError(
        `${display(root, file)} already holds ${size(existing.bytes)} and the new text is only ${size(input.content.length)} — that looks like an accidental truncation. Read the file, use edit_file for changes, or pass overwrite: true to replace it.`,
      )
    }
    await write(file, input.content)
    const lines = input.content.split('\n').length
    const edition = existing ? `Replaced ${display(root, file)}` : `Created ${display(root, file)}`
    return `${edition} — ${lines} ${lines === 1 ? 'line' : 'lines'}, ${size(new TextEncoder().encode(input.content).length)}.`
  }

  async function editFileTool(root, input) {
    const file = inside(root, input.path, { writes: true })
    const edits = Array.isArray(input.edits) ? input.edits : [{ old_string: input.old_string, new_string: input.new_string, replace_all: input.replace_all }]
    if (!edits.length) throw new ToolError('Provide old_string/new_string or an edits array.')
    const original = await textOf(file).catch(() => {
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
    await write(file, content)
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
        const info = await look(file)
        if (!info) throw new ToolError(`Edit ${index + 1}: there is no file at ${display(root, file)}. No file was changed.`)
        if (info.folder) throw new ToolError(`Edit ${index + 1}: ${display(root, file)} is a folder. No file was changed.`)
        const original = await textOf(file)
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
        await write(file, entry.content)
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
      const exists = await look(file)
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

  async function editLinesTool(root, input) {
    const file = inside(root, input.path, { writes: true })
    const edits = Array.isArray(input.edits) ? input.edits : [input]
    if (!edits.length) throw new ToolError('Provide edits: [{op, start_line, end_line, content}].')
    const original = await textOf(file).catch(() => {
      throw new ToolError(`There is no file at ${display(root, file)}.`)
    })
    const { text: content, total, labels } = editLines(original, edits)
    if (content.length > MAX_WRITE) throw new ToolError(`The result would be ${size(content.length)}, over the ${size(MAX_WRITE)} limit.`)
    if (content === original) return `No change to ${display(root, file)}.`
    await write(file, content)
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

  async function codeOutline(root, input) {
    const file = inside(root, input.path)
    const info = await look(file)
    if (!info) throw new ToolError(`There is no file at ${display(root, file)}.`)
    if (info.folder) throw new ToolError(`${display(root, file)} is a folder; use list_files.`)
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

  async function diffFiles(root, input) {
    const left = inside(root, input.a)
    const right = inside(root, input.b)
    const [leftInfo, rightInfo] = await Promise.all([look(left), look(right)])
    if (!leftInfo) throw new ToolError(`There is no file at ${display(root, left)}.`)
    if (!rightInfo) throw new ToolError(`There is no file at ${display(root, right)}.`)
    if (leftInfo.folder || rightInfo.folder) throw new ToolError('diff_files compares two files, not folders.')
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

  async function jsonQuery(root, input) {
    const file = inside(root, input.path)
    const info = await look(file)
    if (!info) throw new ToolError(`There is no file at ${display(root, file)}.`)
    if (info.folder) throw new ToolError(`${display(root, file)} is a folder.`)
    if (info.bytes > 8_000_000) throw new ToolError(`${display(root, file)} is ${size(info.bytes)}; too large to parse here.`)
    const raw = await textOf(file)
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
          ? Object.keys(data).map((key) => `  ${key}: ${jsonSummary(data[key], hide)}`)
          : [`  ${jsonSummary(data, hide)}`]
      return [
        `${display(root, file)} — ${jsonKind(data)}, ${size(info.bytes)}`,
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

  return {
    list_files: listFiles,
    find_files: findFiles,
    read_file: readFileTool,
    read_many: readManyTool,
    code_outline: codeOutline,
    diff_files: diffFiles,
    json_query: jsonQuery,
    write_file: writeFileTool,
    edit_file: editFileTool,
    edit_lines: editLinesTool,
    edit_many: editManyTool,
    grep: grepTool,
  }
}
