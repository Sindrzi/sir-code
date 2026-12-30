// The person's own tools: small folders with a tool.json and maybe a program.
//
//   ~/.sircode/tools/<name>/           theirs, for every chat
//   <folder>/.sircode/tools/<name>/    a project's, for chats in that folder
//   ~/.sircode/own-tools.json          which exact versions they allowed
//
// Anyone may write such a folder: a cloned project, the agent, an editor. So
// nothing in one runs before the person allowed exactly these files, and any
// change takes that back. What runs is what was checked: the files are read
// once, compared with the mark, and the program is started from its own copy.

import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { access, constants, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { actionsOf, MAX_DEFINITION, MAX_SCRIPT, MAX_TIMEOUT, OwnToolError, readInput, readScript, readTool, SCRIPT_FILES, secretsOf, toolNameProblem, toolText } from '../src/shared/ownTools.ts'
import { diffLines } from '../src/shared/tools/edits.mjs'
import { serverEnv } from './mcpConfig.mjs'
import { callApi } from './ownToolCall.mjs'

const MAX_TOOLS = 200
const MAX_OUTPUT = 30_000
const MAX_SAVED = 2_000_000
const API_TIMEOUT = 30_000
const DEFINITION = 'tool.json'

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const refuse = (message, field = '') => {
  throw new OwnToolError(field, message)
}
const own = (map, key) => (isRecord(map) && Object.hasOwn(map, key) && isRecord(map[key]) ? map[key] : null)
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n… [cut: ${text.length - max} more characters]` : text)

/** Names the exact files, and whose tool they are. */
const digestOf = (source, name, definition, script) => {
  const hash = createHash('sha256').update(JSON.stringify([source, name, definition.length, script?.length ?? -1]))
  hash.update(definition)
  if (script) hash.update(script)
  return hash.digest('hex')
}

const plain = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
/** The bytes as text. Others than utf-8 would run as something else than they show. */
const textOf = (bytes, what) => {
  try {
    return plain.decode(bytes)
  } catch {
    return refuse(`${what} is not plain utf-8 text.`)
  }
}

/** The full path of an installed program. The system would also look in the folder it starts in, which may be a stranger's project; the home folder, or one above it, is not. */
export async function onPath(name, env, folder, home = os.homedir()) {
  const within = (at) => {
    const rel = path.relative(folder, at)
    return !rel.startsWith('..') && !path.isAbsolute(rel)
  }
  const strange = !within(home)
  const [, list = ''] = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH') ?? []
  for (const entry of list.split(path.delimiter)) {
    const at = entry.replace(/^"(.*)"$/, '$1')
    if (!path.isAbsolute(at)) continue
    if (strange && within(at)) continue
    const file = path.join(at, process.platform === 'win32' ? `${name}.exe` : name)
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file
  }
  return null
}

/** Python 3 as `[file, ...args]`, looked for each time: another folder may rule another one out. */
async function findPython(env, folder, home) {
  const names = process.platform === 'win32' ? [['python3'], ['python'], ['py', '-3']] : [['python3'], ['python']]
  for (const [name, ...args] of names) {
    const file = await onPath(name, env, folder, home)
    if (!file) continue
    const found = await new Promise((resolve) => execFile(file, [...args, '--version'], { cwd: path.dirname(file), timeout: 10_000, windowsHide: true }, (error, out, err) => resolve(!error && /^Python 3\./.test(`${out}${err}`.trim()))))
    if (found) return [file, ...args]
  }
  return refuse('This tool is a Python program, and Python 3 was not found on this computer. Install it from python.org, or make the tool in JavaScript.')
}

/**
 * @param options.tasks runs the programs, see tasks.mjs.
 * @param options.showFolder shows a folder in the system's file manager.
 */
export function createOwnTools({ home = os.homedir(), secrets, tasks, showFolder, env = process.env }) {
  const file = path.join(home, '.sircode', 'own-tools.json')
  const userFolder = path.join(home, '.sircode', 'tools')

  // --- The marks --------------------------------------------------------------

  const readMarks = async () => {
    const text = await readFile(file, 'utf8').catch((error) => (error.code === 'ENOENT' ? null : Promise.reject(error)))
    if (text === null) return { version: 1, marks: {} }
    const saved = JSON.parse(text)
    if (saved?.version !== 1 || !isRecord(saved.marks)) throw new Error('shape')
    return saved
  }

  let queue = Promise.resolve()
  /** One change after another. `edit` gets the marks; a file that cannot be read is never overwritten. */
  const change = (edit) => {
    const work = queue.then(async () => {
      const saved = await readMarks().catch(() => refuse(`${file} cannot be read, so nothing was changed.`))
      const result = await edit(saved.marks)
      const draft = `${file}.${randomBytes(6).toString('hex')}`
      await mkdir(path.dirname(file), { recursive: true })
      try {
        await writeFile(draft, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
        await rename(draft, file)
      } finally {
        await rm(draft, { force: true })
      }
      return result
    })
    queue = work.catch(() => {})
    return work
  }
  const placeKey = (source, root) => (source === 'user' ? 'user' : `project:${root}`)
  const setMark = (marks, key, name, mark) => {
    marks[key] = { ...(own(marks, key) ?? {}), [name]: mark }
    if (!mark) delete marks[key][name]
    if (!Object.keys(marks[key]).length) delete marks[key]
  }

  // --- The folders ------------------------------------------------------------

  const folderOf = (source, root) => {
    if (source === 'user') return userFolder
    if (source !== 'project' || !root) return refuse('Choose a project whose folder is open for a tool of its own.')
    const folder = path.join(root, '.sircode', 'tools')
    return folder === userFolder ? refuse('This folder is your home folder. Its tools are the ones for all projects.') : folder
  }

  /** Whether a project's folder for tools is a link: it could lead to the person's own, or anywhere. */
  const linked = async (source, root) => {
    if (source !== 'project' || path.join(root, '.sircode', 'tools') === userFolder) return false
    for (const folder of [path.join(root, '.sircode'), folderOf(source, root)]) if ((await lstat(folder).catch(() => null))?.isSymbolicLink()) return true
    return false
  }

  /** A plain file's bytes, or null when there is none. A link could lead anywhere, so it does not count. */
  const readPlain = async (target, max, what) => {
    const info = await lstat(target).catch(() => null)
    if (!info) return null
    if (!info.isFile()) return refuse(`${what} is not a plain file.`)
    // A letter takes up to four bytes.
    return info.size > max * 4 ? refuse(`${what} is too large.`) : readFile(target)
  }

  /** One tool as it is on disk, or null when the folder holds none. */
  async function readOne(source, root, name) {
    const folder = path.join(folderOf(source, root), name)
    const found = { id: `${source}:${name}`, name, source, folder }
    if (await linked(source, root)) return null
    try {
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) return null
      const definition = await readPlain(path.join(folder, DEFINITION), MAX_DEFINITION, DEFINITION)
      if (!definition) return null
      const wrong = toolNameProblem(name)
      if (wrong) refuse(`Its folder is its name. ${wrong}`)
      const text = textOf(definition, DEFINITION)
      let raw
      try {
        raw = JSON.parse(text.replace(/^\uFEFF/, ''))
      } catch {
        refuse(`${DEFINITION} is not valid JSON.`)
      }
      const tool = readTool(raw)
      const at = tool.kind === 'program' ? SCRIPT_FILES[tool.language] : null
      const script = at ? ((await readPlain(path.join(folder, at), MAX_SCRIPT, at)) ?? refuse(`Its program ${at} is missing.`)) : null
      return { ...found, tool, bytes: script, script: readScript(tool, script && textOf(script, at)), digest: digestOf(source, name, definition, script) }
    } catch (error) {
      return { ...found, problem: error instanceof OwnToolError ? error.message : `Its files cannot be read (${error?.code ?? 'unknown error'}).` }
    }
  }

  async function readAll(source, root) {
    if (await linked(source, root)) return []
    const names = await readdir(folderOf(source, root), { withFileTypes: true }).catch(() => [])
    const folders = names.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name).sort().slice(0, MAX_TOOLS)
    return (await Promise.all(folders.map((name) => readOne(source, root, name)))).filter(Boolean)
  }

  const judged = (item, marks, root) => {
    const mark = own(own(marks, placeKey(item.source, root)), item.name)
    const same = Boolean(item.digest) && mark?.digest === item.digest
    return { ...item, state: item.problem ? 'broken' : !same ? 'ask' : mark.off === true ? 'off' : 'on', changed: Boolean(mark) && !same, trusted: same && mark.trusted === true }
  }

  /** Every tool, the project's first. `hidden` is one whose place a project's tool takes. */
  async function all(root) {
    const problems = []
    const { marks } = await readMarks().catch(() => {
      problems.push(`${file} cannot be read, so no tool of your own is used.`)
      return { marks: {} }
    })
    const project = root && path.join(root, '.sircode', 'tools') !== userFolder ? await readAll('project', root) : []
    if (root && (await linked('project', root))) problems.push('The project\'s folder for tools is a link, so its tools are not used.')
    const items = [...project, ...(await readAll('user'))].map((item) => judged(item, marks, root))
    const taken = new Set(items.filter((item) => item.source === 'project' && item.state === 'on').map((item) => item.name))
    return { problems, tools: items.map((item) => ({ ...item, hidden: item.source === 'user' && taken.has(item.name) })) }
  }

  const split = (id) => {
    const [, source, name] = /^(user|project):([a-z0-9-]{1,64})$/.exec(typeof id === 'string' ? id : '') ?? []
    return source ? { source, name } : refuse('This tool is not there any more.')
  }
  const find = async (id, root) => {
    const { source, name } = split(id)
    const item = await readOne(source, root, name)
    const { marks } = await readMarks().catch(() => ({ marks: {} }))
    return item ? judged(item, marks, root) : refuse('This tool is not there any more.')
  }

  const place = async (folder, root) => {
    if (root && (await linked('project', root))) refuse('The project\'s folder for tools is a link, so nothing was written.')
    await mkdir(folder, { recursive: true })
    // A cloned project may have a link here that leads out of it.
    const [real, inside] = await Promise.all([realpath(folder), realpath(root ?? path.dirname(folder))])
    const rel = path.relative(inside, real)
    if (rel.startsWith('..') || path.isAbsolute(rel)) refuse('The folder for tools leads out of the project, so nothing was written.')
  }
  const put = async (target, text) => {
    const draft = `${target}.${randomBytes(6).toString('hex')}`
    try {
      await writeFile(draft, text, { flag: 'wx' })
      await rename(draft, target)
    } finally {
      await rm(draft, { force: true })
    }
  }
  const clear = async (folder) => {
    for (const name of [DEFINITION, ...Object.values(SCRIPT_FILES)]) await rm(path.join(folder, name), { force: true })
    // Whatever else is in there is not ours to delete.
    await rmdir(folder).catch(() => {})
  }

  // --- Changes ----------------------------------------------------------------

  /** Neither a value nor the mark that stands for one belongs into a tool: it names the secret. */
  const noValues = (texts) => {
    for (const text of texts) {
      const hidden = secrets.mask.text(text)
      const name = hidden !== text ? /\[secret ([A-Z0-9_]+)\]/.exec(hidden)?.[1] : null
      if (hidden !== text) refuse(`This holds the value of your secret${name ? ` ${name}` : ''}. A tool only names its secrets; the value is added when it runs.`)
      if (secrets.marks(text)) refuse('This holds a [secret …] mark, which stands for a value nobody sees here. Name the secret in the tool and read it from its variable.')
    }
  }

  const cleaned = (name, tool, script) => {
    const wrong = toolNameProblem(name)
    if (wrong) refuse(wrong, 'name')
    const next = { tool: readTool(tool), script: '' }
    next.script = readScript(next.tool, script)
    noValues([toolText(next.tool), next.script])
    return next
  }

  /** Writes a version and allows it. `previous` is `{ id, digest }` of the one it replaces. */
  async function save({ name, source, tool, script, previous, distrust = false }, { root } = {}) {
    const next = cleaned(name, tool, script)
    const target = path.join(folderOf(source, root), name)
    return change(async (marks) => {
      const old = previous ? await readOne(split(previous.id).source, root, split(previous.id).name) : null
      if (previous && (!old || (old.digest ?? null) !== (previous.digest ?? null))) refuse('This tool was changed or deleted in the meantime. Open it again to see how it is now.')
      if (old && old.source !== source) refuse('Copy the tool to move it.')
      if (old?.name !== name && (await lstat(target).catch(() => null))) refuse(`There is a tool or a folder called ${name} already. Choose another name.`, 'name')
      const before = old ? own(own(marks, placeKey(source, root)), old.name) : null
      await place(folderOf(source, root), source === 'project' ? root : undefined)
      await mkdir(target, { recursive: true })
      if (!(await lstat(target)).isDirectory()) refuse('The tool\'s folder is a link, so nothing was written.')
      const text = toolText(next.tool)
      const at = next.tool.kind === 'program' ? SCRIPT_FILES[next.tool.language] : null
      if (at) await put(path.join(target, at), next.script)
      await put(path.join(target, DEFINITION), text)
      for (const other of Object.values(SCRIPT_FILES)) if (other !== at) await rm(path.join(target, other), { force: true })
      const digest = digestOf(source, name, Buffer.from(text), at ? Buffer.from(next.script) : null)
      if (old && old.name !== name) {
        await clear(old.folder)
        setMark(marks, placeKey(source, root), old.name, null)
      }
      // Trust was for the version before; the person who edits it themselves keeps theirs.
      const keeps = before && old?.digest && before.digest === old.digest ? before : null
      setMark(marks, placeKey(source, root), name, { digest, ...(keeps?.off ? { off: true } : {}), ...(keeps?.trusted && !distrust ? { trusted: true } : {}) })
      return { id: `${source}:${name}`, digest }
    })
  }

  /** Changes the mark of a version that was allowed. */
  const mark = (id, root, edit) =>
    change(async (marks) => {
      const item = await readOne(split(id).source, root, split(id).name)
      const key = placeKey(split(id).source, root)
      const old = own(own(marks, key), split(id).name)
      if (!item?.digest || old?.digest !== item.digest) refuse('Allow this version first.')
      setMark(marks, key, item.name, edit(old))
      return {}
    })

  // --- Running ----------------------------------------------------------------

  async function runProgram(item, input, { cwd, timeoutMs, variables, signal, startedBy }) {
    const { tool, bytes } = item
    const node = tool.language === 'javascript'
    const [program, ...args] = node ? [process.execPath] : await findPython(env, cwd, home)
    const folder = await mkdtemp(path.join(os.tmpdir(), 'sircode-tool-'))
    try {
      const script = path.join(folder, SCRIPT_FILES[tool.language])
      await writeFile(script, bytes, { mode: 0o600 })
      if (signal?.aborted) return { error: 'The call was stopped.' }
      const { id } = await tasks.start({
        command: `own tool ${item.name}`, cwd, whole: true, timeoutMs, logDir: folder, head: MAX_SAVED, startedBy,
        run: {
          file: program, args: [...args, script], input: `${JSON.stringify(input)}\n`,
          // The basics alone, so none of Sir Code's own keys come along.
          env: { ...serverEnv(variables, env), ...(node ? (process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) : { PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' }) },
        },
      })
      const stop = () => tasks.stop(id)
      signal?.addEventListener('abort', stop, { once: true })
      if (signal?.aborted) stop()
      const task = await tasks.wait(id, timeoutMs + 5_000).finally(() => signal?.removeEventListener('abort', stop))
      const out = [task.stdout?.trimEnd(), task.stderr?.trim() ? `stderr:\n${task.stderr.trimEnd()}` : ''].filter(Boolean).join('\n\n')
      if (task.state === 'exited' && task.exitCode === 0 && !task.error) return { output: out || '(no output)' }
      const end = signal?.aborted ? 'The call was stopped.' : task.error ?? (task.state === 'timeout' ? `The program was stopped after ${Math.round(timeoutMs / 1000)} seconds.` : task.exitCode === null ? 'The program was stopped.' : `The program ended with exit code ${task.exitCode}.`)
      return { error: [end, out].filter(Boolean).join('\n\n') }
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  }

  /** The calls that run, and the ids they can be stopped by. */
  const running = new Map()

  /**
   * Runs one action. `digest` is the version the caller knows; `approved` are
   * the ids of secrets the person said yes to, or 'all' when they pressed Test.
   */
  async function call({ id, digest, action: name, input, place: where, approved, always = false, timeoutMs, full = false, plan = false, signal: given, startedBy = '', callId }, { root, cwd }) {
    const stopper = new AbortController()
    running.set(stopper, callId)
    const signal = given ? AbortSignal.any([given, stopper.signal]) : stopper.signal
    const hide = (text, max) => clip(secrets.mask.text(text), max)
    try {
      const item = await find(id, root)
      if (item.state === 'broken') refuse(`This tool cannot be used: ${item.problem}`)
      if (item.state === 'ask' || (digest && item.digest !== digest)) refuse('This tool was changed, so it does not run before the person allows it again under Plugins → Own tools.')
      if (item.state === 'off') refuse('This tool is turned off.')
      const { tool } = item
      const action = actionsOf(tool).find((entry) => entry.name === name) ?? refuse('This tool has no such action.')
      if (plan && !(item.trusted && action.reads)) refuse('Plan mode only uses reading actions of tools the person trusts.')
      const names = secretsOf(tool)
      if (plan && names.length) refuse('Plan mode is on, so no secret is used.')
      const use = { place: where, always, approved: approved === 'all' && names.length ? (await secrets.wanted({ names }, where)).map((secret) => secret.id) : approved }
      let answer
      if (tool.kind === 'api') {
        const deadline = AbortSignal.timeout(Math.min(MAX_TIMEOUT * 1000, timeoutMs || API_TIMEOUT))
        const secret = names.length ? await secrets.toolHeader(tool.secret, tool.address, use) : null
        answer = await callApi({ tool, action, input, secret, signal: AbortSignal.any([signal, deadline]) })
      } else {
        const values = readInput(tool.parameters, input)
        const variables = names.length ? await secrets.variables(names, use) : {}
        answer = await runProgram(item, values, { cwd, variables, signal, startedBy, timeoutMs: Math.min(MAX_TIMEOUT * 1000, timeoutMs || tool.timeout * 1000) })
      }
      const max = full ? MAX_SAVED : MAX_OUTPUT
      return answer.error ? { error: hide(answer.error, MAX_OUTPUT) } : { output: hide(answer.output, max) }
    } catch (error) {
      // Theirs to read: a wrong input, a missing secret, no Python.
      if (error instanceof OwnToolError || error?.name === 'Error' || typeof error?.code === 'string') return { error: hide(error.message, 4_000) }
      throw error
    } finally {
      running.delete(stopper)
    }
  }

  return {
    /** Ends the call that was started with this id; false when it is over. */
    stop(callId) {
      const found = [...running].filter(([, id]) => id === callId)
      for (const [stopper] of found) stopper.abort()
      return found.length > 0
    },
    close() {
      for (const stopper of running.keys()) stopper.abort()
    },

    async list({ root, place: where } = {}) {
      const { problems, tools } = await all(root)
      const saved = new Set((await secrets.visible(where).catch(() => [])).map((secret) => secret.name))
      return {
        folders: { user: userFolder, ...(root ? { project: path.join(root, '.sircode', 'tools') } : {}) },
        problems,
        tools: tools.map(({ id, name, source, state, problem, digest, changed, trusted, tool, script, hidden }) => ({
          id, name, source, state, changed, trusted, hidden, tool, script, digest, ...(problem ? { error: problem } : {}), missing: tool ? secretsOf(tool).filter((secret) => !saved.has(secret)) : [],
        })),
      }
    },

    /** What chats may use now. */
    async usable({ root } = {}) {
      const { tools } = await all(root)
      return tools.filter((item) => item.state === 'on' && !item.hidden).map(({ id, name, source, trusted, tool, digest }) => ({ id, name, source, trusted, tool, digest }))
    },

    /**
     * What a wish of the agent would do, for the person's question: the whole
     * tool as it would be kept, against the version before. Changes nothing.
     */
    async propose({ what, name, source, changes, script }, { root } = {}) {
      if (!['create', 'update', 'delete'].includes(what)) refuse('Say what to do.')
      const wrong = toolNameProblem(name)
      if (wrong) refuse(wrong, 'name')
      const { tools } = await all(root)
      const same = tools.filter((item) => item.name === name && (!source || item.source === source))
      // Without a word about it, the one the chat uses.
      const old = what === 'create' ? null : (same.find((item) => !item.hidden && item.state !== 'broken') ?? same[0] ?? refuse(`There is no tool called ${name}. list_own_tools shows them.`))
      const at = old?.source ?? source ?? 'user'
      const folder = path.join(folderOf(at, root), name)
      if (!old && (await lstat(folder).catch(() => null))) refuse(`There is a tool or a folder called ${name} already. Change it with update_own_tool, or choose another name.`)
      const allowed = old ? old.state === 'on' || old.state === 'off' : false
      const before = old?.tool ? { tool: old.tool, script: old.script, allowed } : undefined
      const previous = old ? { id: old.id, digest: old.digest ?? null } : undefined
      if (what === 'delete') return { proposal: { what, name, source: at, folder, tool: old.tool ?? null, script: old.script ?? '', ...(before ? { before } : {}) }, previous }
      const given = isRecord(changes) ? changes : {}
      // An update names only what changes, unless it becomes another kind of tool.
      const base = old?.tool && (given.kind === undefined || given.kind === old.tool.kind) ? old.tool : {}
      const covers = at === 'project' && tools.some((item) => item.source === 'user' && item.name === name && (item.state === 'on' || item.state === 'off'))
      const next = cleaned(name, { ...base, ...given }, script ?? old?.script)
      if (before && toolText(before.tool) === toolText(next.tool) && before.script === next.script) refuse('This changes nothing.')
      const lines = (a, b) => diffLines(a.split('\n'), b.split('\n'))
      const diff = before && allowed ? { definition: lines(toolText(before.tool), toolText(next.tool)), script: lines(before.script, next.script) } : null
      return {
        proposal: {
          what, name, source: at, folder, ...next, ...(before ? { before } : {}),
          // Null is "too much to compare", which must not look like "no change".
          ...(diff && (diff.definition && diff.script ? { diff } : { uncompared: true })), ...(covers ? { covers } : {}),
        },
        previous,
      }
    },

    save,

    /** Lets exactly the version the person looked at run. */
    allow: (id, digest, { root } = {}) =>
      change(async (marks) => {
        const { source, name } = split(id)
        const item = await readOne(source, root, name)
        if (!item?.digest || item.digest !== digest) refuse('This tool was changed since you looked at it. Look at it again.')
        setMark(marks, placeKey(source, root), name, { digest })
        return {}
      }),

    enable: (id, on, { root } = {}) => mark(id, root, ({ off: _, ...rest }) => (on ? rest : { ...rest, off: true })),
    trust: (id, on, { root } = {}) => mark(id, root, ({ trusted: _, ...rest }) => (on ? { ...rest, trusted: true } : rest)),

    /** `digest` is the version the person decided about; null for one that is broken. */
    remove: (id, digest, { root } = {}) =>
      change(async (marks) => {
        const { source, name } = split(id)
        const item = await readOne(source, root, name)
        if (item && (item.digest ?? null) !== (digest ?? null)) refuse('This tool was changed since you looked at it. Look at it again.')
        if (item) await clear(item.folder)
        setMark(marks, placeKey(source, root), name, null)
        return {}
      }),

    async copy(id, { root } = {}) {
      const item = await find(id, root)
      if (item.state !== 'on' && item.state !== 'off') refuse('Allow this version first.')
      return save({ name: item.name, source: item.source === 'user' ? 'project' : 'user', tool: item.tool, script: item.script }, { root })
    },

    async show(id, { root } = {}) {
      const { folder } = await find(id, root)
      if (!showFolder) refuse(`Only the desktop app can show it. It is in ${folder}`)
      await showFolder(folder)
      return {}
    },

    call,
  }
}
