// MCP servers: which there are, whether they may run, and keeping them running.
//
// The person's own servers are in ~/.sircode/mcp.json, in the shape other apps
// use. A project's .mcp.json is someone else's file: its servers are only shown
// until the person allows those exact settings.
//
// A server starts when it is first needed. Its tool list is kept on disk, so a
// reply knows the tools without waiting for a program to start.

import { fileURLToPath } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { checkName, digestOf, expandEntry, maskEntry, McpConfigError, readEntry, readPasted, redact, showEntry, unmaskEntry, withoutKeys } from './mcpConfig.mjs'
import { connectServer } from './mcpConnect.mjs'

const TIMES = {
  /** How long a call or a reply waits for a server to connect. */
  connectMs: 10_000,
  /** How long the start itself may take: npx may have to download the server first. */
  startMs: 90_000,
  /** The first pause after a failure; it doubles up to the longest one. */
  backoffMs: 1_000,
  backoffMaxMs: 60_000,
}
/** After this many failures in a row, only the next use tries again. */
const MAX_RESTARTS = 5
/** A server that ran this long was fine: its next crash starts counting anew. */
const STEADY_MS = 60_000
const MAX_FILE = 1_000_000
/** Our own list of tools: many servers with long schemas are fine. */
const MAX_KNOWN = 100_000_000
const MAX_RESULT = 40_000
const MAX_SAVED = 2_000_000
const MAX_SCHEMA = 30_000
const IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_IMAGE = 3_900_000

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n… [cut: ${text.length - max} more characters]` : text)
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const refuse = (text) => {
  throw new McpConfigError(text)
}

const trimTool = (tool) => {
  const schema = isRecord(tool.inputSchema) ? tool.inputSchema : { type: 'object' }
  return {
    name: String(tool.name),
    title: String(tool.title ?? tool.annotations?.title ?? '').slice(0, 200),
    description: String(tool.description ?? '').slice(0, 4_000),
    // Without its schema a tool still works; the server says what is missing.
    inputSchema: JSON.stringify(schema).length > MAX_SCHEMA ? { type: 'object' } : schema,
    readOnly: tool.annotations?.readOnlyHint === true,
  }
}

/** A tool's answer as text and pictures. */
/** A server that is part of Sir Code is run by the program Sir Code itself runs in. */
const builtIn = (settings) =>
  settings.command === 'sircode:api-gen'
    ? { ...settings, command: process.execPath, args: [fileURLToPath(new URL('./apiGenMcp.mjs', import.meta.url))], env: { ...settings.env, ELECTRON_RUN_AS_NODE: '1' } }
    : settings

export function readResult(answer, full = false, clean = (text) => text) {
  const texts = []
  const images = []
  for (const part of Array.isArray(answer?.content) ? answer.content : []) {
    if (part.type === 'text') texts.push(part.text)
    else if (part.type === 'image') {
      const dataUrl = `data:${part.mimeType};base64,${part.data}`
      if (IMAGES.has(part.mimeType) && dataUrl.length < MAX_IMAGE && images.length < 3) images.push({ name: `picture ${images.length + 1}`, dataUrl })
      else texts.push(`[A picture (${part.mimeType}) that cannot be shown]`)
    } else if (part.type === 'resource') texts.push(typeof part.resource?.text === 'string' ? `${part.resource.uri}:\n${part.resource.text}` : `[A file: ${part.resource?.uri}]`)
    else if (part.type === 'resource_link') texts.push(`[Link: ${part.name ?? ''} ${part.uri}]`)
    else texts.push(`[${part.type}, not shown]`)
  }
  if (!texts.length && !images.length && answer?.structuredContent) texts.push(JSON.stringify(answer.structuredContent, null, 2))
  const text = clip(clean(texts.join('\n\n')) || (images.length ? 'It returned a picture.' : 'It returned nothing.'), full ? MAX_SAVED : MAX_RESULT)
  return answer?.isError ? { error: clip(text, 4_000) } : { output: text, ...(images.length ? { images } : {}) }
}

export function createMcp({ file, log = () => {}, connect = connectServer, times = {}, env = process.env }) {
  const T = { ...TIMES, ...times }
  const toolsFile = path.join(path.dirname(file), 'mcp-tools.json')
  const sessions = new Map()
  let closed = false

  // --- Files ----------------------------------------------------------------

  const writePrivate = async (target, value) => {
    await mkdir(path.dirname(target), { recursive: true })
    const draft = `${target}.${randomBytes(6).toString('hex')}`
    try {
      await writeFile(draft, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      await rename(draft, target)
    } finally {
      await rm(draft, { force: true })
    }
  }

  const readJson = async (target, max = MAX_FILE) => {
    const text = await readFile(target, 'utf8').catch((error) => (['ENOENT', 'ENOTDIR'].includes(error.code) ? null : Promise.reject(error)))
    if (text === null) return null
    if (text.length > max) refuse('It is too large.')
    let value
    try {
      value = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      refuse('It is not valid JSON.')
    }
    return isRecord(value) ? value : refuse('It is not valid JSON.')
  }

  const readConfig = async () => {
    const config = (await readJson(file)) ?? {}
    const own = isRecord(config.sircode) ? config.sircode : {}
    return {
      ...config,
      mcpServers: isRecord(config.mcpServers) ? config.mcpServers : {},
      sircode: { ...own, trusted: isRecord(own.trusted) ? own.trusted : {}, projects: isRecord(own.projects) ? own.projects : {} },
    }
  }

  let queue = Promise.resolve()
  /** One change of the file after another. A file that cannot be read is never overwritten. */
  const change = (edit) => {
    const work = queue.then(async () => {
      const config = await readConfig().catch((error) => refuse(`${file} cannot be read, so nothing was changed. ${error.message}`))
      const result = await edit(config)
      await writePrivate(file, config)
      return result
    })
    queue = work.catch(() => {})
    return work
  }

  // The tool lists of earlier runs, each with the settings it belongs to.
  const known = new Map()
  const loaded = readJson(toolsFile, MAX_KNOWN)
    .catch(() => null)
    .then((saved) => {
      for (const [id, item] of Object.entries(saved ?? {})) if (typeof item?.digest === 'string' && Array.isArray(item.tools)) known.set(id, item)
    })
  let saving = Promise.resolve()
  const saveKnown = () => {
    saving = saving.then(() => writePrivate(toolsFile, Object.fromEntries(known))).catch((error) => log(`MCP tool lists were not saved: ${error?.message ?? error}`))
  }

  // --- The servers ------------------------------------------------------------

  const projectId = (root, name) => `project:${createHash('sha256').update(root).digest('hex').slice(0, 12)}:${name}`

  const read = (raw) => {
    try {
      const entry = readEntry(raw)
      return { entry, digest: digestOf(entry) }
    } catch (error) {
      return { problem: error.message }
    }
  }

  /** Every server, the person's first. `root` adds those of a project's .mcp.json. */
  const all = async (root) => {
    await loaded
    const problems = []
    const config = await readConfig().catch((error) => {
      problems.push(`${file} cannot be read. ${error.message}`)
      return { mcpServers: {}, sircode: { trusted: {}, projects: {} } }
    })
    const servers = Object.entries(config.mcpServers).map(([name, raw]) => {
      const { entry, digest, problem } = read(raw)
      return { id: `user:${name}`, name, source: 'user', entry, digest, problem, cwd: os.homedir(), off: raw?.disabled === true, trusted: Boolean(digest) && config.sircode.trusted[name] === digest }
    })
    if (root) {
      const project = path.join(root, '.mcp.json')
      const found = await readJson(project).catch((error) => void problems.push(`${project} cannot be read. ${error.message}`))
      const allowed = isRecord(config.sircode.projects[root]) ? config.sircode.projects[root] : {}
      for (const [name, raw] of Object.entries(isRecord(found?.mcpServers) ? found.mcpServers : {})) {
        const { entry, digest, problem } = read(raw)
        const consent = Object.hasOwn(allowed, name) && isRecord(allowed[name]) ? allowed[name] : null
        const same = Boolean(digest) && consent?.digest === digest
        servers.push({
          id: projectId(root, name), name, source: 'project', entry, digest, problem, cwd: root,
          ask: !same, changed: Boolean(consent) && !same, off: consent?.off === true, trusted: same && consent.trusted === true,
        })
      }
    }
    return { servers, problems }
  }

  const find = async (id, root) => (await all(root)).servers.find((server) => server.id === id) ?? refuse('This server is not in the settings any more.')
  const usable = (server) => !server.problem && !server.off && !server.ask
  const listOf = (server) => {
    const item = known.get(server.id)
    return item && item.digest === server.digest ? item : null
  }

  // --- Running them -------------------------------------------------------------

  const remember = (server, { tools, instructions }) => {
    const clean = (text) => withoutKeys(text, server.entry, env)
    known.set(server.id, {
      digest: server.digest,
      tools: tools.map((tool) => trimTool({ ...tool, description: clean(tool.description ?? '') })),
      instructions: clean(instructions ?? '').slice(0, 4_000),
    })
    saveKnown()
  }

  const drop = (id) => {
    const session = sessions.get(id)
    if (!session) return Promise.resolve()
    sessions.delete(id)
    session.dropped = true
    clearTimeout(session.timer)
    session.abort?.abort()
    return Promise.resolve(session.connection?.close()).catch(() => {})
  }

  const sessionFor = (server) => {
    let session = sessions.get(server.id)
    if (session && session.digest !== server.digest) {
      void drop(server.id)
      session = undefined
    }
    if (!session) {
      session = { digest: server.digest, connection: null, starting: null, error: '', failures: 0, retryAt: 0 }
      sessions.set(server.id, session)
    }
    return session
  }

  const failed = (server, session, reason) => {
    session.connection = null
    session.error = redact(reason, server.entry, env)
    session.failures++
    const pause = Math.min(T.backoffMaxMs, T.backoffMs * 2 ** (session.failures - 1))
    session.retryAt = Date.now() + pause
    log(`MCP server ${JSON.stringify(server.name)} failed: ${session.error}`)
    // Only one that has worked is brought back by itself.
    if (session.ran && session.failures <= MAX_RESTARTS && !session.dropped && !closed) {
      clearTimeout(session.timer)
      session.timer = setTimeout(() => void start(server, session), pause)
      session.timer.unref?.()
    }
  }

  const start = (server, session) => {
    if (session.connection || session.dropped || closed) return Promise.resolve()
    if (session.starting) return session.starting
    clearTimeout(session.timer)
    const abort = (session.abort = new AbortController())
    session.starting = (async () => {
      const limit = setTimeout(() => abort.abort(), T.startMs)
      // Nothing below may finish before session.starting is set.
      await null
      try {
        const settings = builtIn(expandEntry(server.entry, env))
        const connection = await connect(settings.url ? settings : { ...settings, cwd: settings.cwd ? path.resolve(server.cwd, settings.cwd) : server.cwd }, {
          signal: abort.signal,
          clean: (text) => redact(text, server.entry, env),
          onClose: (reason) => {
            if (session.dropped || closed) return
            if (Date.now() - session.since > STEADY_MS) session.failures = 0
            failed(server, session, reason)
          },
          onTools: (tools) => !session.dropped && remember(server, { tools, instructions: connection.instructions }),
        })
        if (session.dropped || closed) return void (await connection.close())
        session.connection = connection
        session.error = ''
        session.retryAt = 0
        session.ran = true
        session.since = Date.now()
        remember(server, connection)
      } catch (error) {
        if (!session.dropped) failed(server, session, error?.message ?? String(error))
      } finally {
        clearTimeout(limit)
        session.starting = null
      }
    })()
    return session.starting
  }

  /** Waits for a connection, no longer than a reply should. */
  const ready = async (server, { limitMs = T.connectMs, signal, now = false } = {}) => {
    const session = sessionFor(server)
    if (session.connection) return session
    const deadline = Date.now() + limitMs
    if (now) Object.assign(session, { failures: 0, retryAt: 0 })
    const stopped = signal ? new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true })) : new Promise(() => {})
    if (!session.starting) {
      const pause = session.retryAt - Date.now()
      if (pause > limitMs) refuse(`${session.error}\nIt is tried again in ${Math.ceil(pause / 1_000)} seconds.`)
      if (pause > 0) await Promise.race([later(pause), stopped])
    }
    if (signal?.aborted) refuse('The call was stopped.')
    await Promise.race([start(server, session), later(Math.max(0, deadline - Date.now())), stopped])
    if (session.connection) return session
    return refuse(session.starting ? 'The server is still starting. Try again in a moment.' : session.error || 'The server is not running.')
  }

  const stateOf = (server) => {
    const session = sessions.get(server.id)
    const current = session?.digest === server.digest ? session : null
    if (server.problem) return { state: 'error', error: server.problem }
    if (server.ask) return { state: 'ask' }
    if (server.off) return { state: 'off' }
    if (current?.connection) return { state: 'ready' }
    if (current?.starting) return { state: 'starting' }
    if (current?.error) return { state: 'error', error: current.error }
    return { state: 'idle' }
  }

  /** The record that holds a server's switches: its entry, or the project's consent. */
  const consentOf = (config, server, root) => {
    const consent = config.sircode.projects[root]?.[server.name]
    return isRecord(consent) && !server.ask ? consent : refuse('Allow this server first.')
  }

  return {
    /** Every server as the app shows it: the person's own with masked secrets, a project's as it would run. */
    async list({ root } = {}) {
      const { servers, problems } = await all(root)
      return {
        file,
        problems,
        servers: servers.map((server) => ({
          id: server.id,
          name: server.name,
          source: server.source,
          ...stateOf(server),
          ...(server.entry ? { settings: server.source === 'project' ? showEntry(server.entry) : maskEntry(server.entry) } : {}),
          ...(server.digest ? { digest: server.digest } : {}),
          ...(server.changed ? { changed: true } : {}),
          trusted: server.trusted,
          tools: server.ask ? [] : (listOf(server)?.tools ?? []).map(({ name, title, description, readOnly }) => ({ name, title, description, readOnly })),
        })),
      }
    },

    /** Adds one of the person's own servers, or replaces the one with the id `previous`. */
    save({ name, previous, settings }) {
      return change(async (config) => {
        const clean = checkName(name)
        const before = previous ? Object.keys(config.mcpServers).find((key) => `user:${key}` === previous) : undefined
        if (previous && before === undefined) refuse('This server is not in the settings any more.')
        if (clean !== before && Object.hasOwn(config.mcpServers, clean)) refuse(`There already is a server called ${clean}.`)
        const old = before === undefined ? null : config.mcpServers[before]
        const entry = unmaskEntry(readEntry(settings), old ? read(old).entry : null)
        // What other apps keep in an entry stays in it.
        const { command: _c, args: _a, env: _e, cwd: _w, url: _u, headers: _h, type: _t, ...rest } = isRecord(old) ? old : {}
        const next = { ...rest, ...entry }
        config.mcpServers = before === undefined ? { ...config.mcpServers, [clean]: next } : Object.fromEntries(Object.entries(config.mcpServers).map(([key, value]) => (key === before ? [clean, next] : [key, value])))
        // Trust is for the settings the person looked at.
        const trust = before === undefined ? undefined : config.sircode.trusted[before]
        if (before !== undefined) delete config.sircode.trusted[before]
        if (trust && trust === digestOf(entry)) config.sircode.trusted[clean] = trust
        if (before !== undefined && before !== clean) {
          await drop(`user:${before}`)
          known.delete(`user:${before}`)
        }
        return { id: `user:${clean}` }
      })
    },

    /** Adds every server of a pasted JSON, or none of them. */
    paste(text) {
      return change((config) => {
        const found = readPasted(String(text ?? ''))
        for (const { name } of found) if (Object.hasOwn(config.mcpServers, name)) refuse(`There already is a server called ${name}. Remove it first, or rename the new one.`)
        for (const { name, entry, off } of found) config.mcpServers[name] = { ...entry, ...(off ? { disabled: true } : {}) }
        return { ids: found.map(({ name }) => `user:${name}`) }
      })
    },

    /** Removes the person's server; for a project's, takes the permission back. */
    async remove(id, { root } = {}) {
      const server = await find(id, root)
      await change((config) => {
        if (server.source === 'project') return void delete config.sircode.projects[root]?.[server.name]
        delete config.mcpServers[server.name]
        delete config.sircode.trusted[server.name]
      })
      await drop(id)
      known.delete(id)
      saveKnown()
    },

    async setEnabled(id, on, { root } = {}) {
      const server = await find(id, root)
      await change((config) => {
        const [record, key] = server.source === 'project' ? [consentOf(config, server, root), 'off'] : [config.mcpServers[server.name], 'disabled']
        if (!isRecord(record)) refuse('This server is not in the settings any more.')
        if (on) delete record[key]
        else record[key] = true
      })
      // Switched on again, it starts without the pause of an old failure.
      await drop(id)
    },

    /** Whether plan mode may use the tools the server itself calls read-only. */
    async setTrusted(id, on, { root } = {}) {
      const server = await find(id, root)
      if (server.problem) refuse(server.problem)
      await change((config) => {
        if (server.source === 'project') consentOf(config, server, root).trusted = on
        else if (on) config.sircode.trusted[server.name] = server.digest
        else delete config.sircode.trusted[server.name]
      })
    },

    /** The person allows a project's server, exactly as it was shown to them. */
    async allow(id, digest, { root } = {}) {
      const server = await find(id, root)
      if (server.source !== 'project') refuse('Only a project’s server needs this.')
      if (server.problem) refuse(server.problem)
      if (server.digest !== digest) refuse('The project’s file changed since it was shown. Look at it again.')
      await change((config) => {
        const allowed = isRecord(config.sircode.projects[root]) ? config.sircode.projects[root] : {}
        config.sircode.projects[root] = { ...allowed, [server.name]: { digest } }
      })
    },

    /** Starts a server afresh and says how it went. */
    async test(id, { root } = {}) {
      const server = await find(id, root)
      if (server.problem) return { state: 'error', error: server.problem }
      if (server.ask) refuse('Allow this server first.')
      if (server.off) refuse('This server is off.')
      await drop(id)
      await ready(server, { now: true }).catch(() => {})
      return { ...stateOf(server), tools: listOf(server)?.tools.length ?? 0 }
    },

    /**
     * The tools a chat may have, from memory. A server never seen before starts
     * in the background; one named in `wait` is given the time to connect.
     */
    async tools({ root, wait = [] } = {}) {
      const servers = (await all(root)).servers.filter(usable)
      await Promise.all(
        servers.map(async (server) => {
          if (listOf(server)) return
          const session = sessionFor(server)
          if (wait.includes(server.id)) await ready(server).catch(() => {})
          else if (session.retryAt <= Date.now()) void start(server, session)
        }),
      )
      return servers.map((server) => ({ id: server.id, name: server.name, trusted: server.trusted, ...stateOf(server), tools: listOf(server)?.tools ?? null, instructions: listOf(server)?.instructions ?? '' }))
    },

    /** Runs one tool. Never throws: what went wrong is the answer. */
    async call(id, tool, input, { signal, timeoutMs = 60_000, root, full = false, plan = false } = {}) {
      let server
      try {
        server = await find(id, root)
        if (server.problem) refuse(server.problem)
        if (server.ask) refuse('The project’s file changed, so the person has to allow this server again in Plugins → MCP servers.')
        if (server.off) refuse('This server is switched off in Plugins → MCP servers.')
        const deadline = Date.now() + timeoutMs
        for (let attempt = 0; ; attempt++) {
          const session = await ready(server, { limitMs: Math.min(T.connectMs, timeoutMs), signal })
          const { connection } = session
          // Names come from the server's own list; anything else is a guess.
          const known = listOf(server)?.tools.find((item) => item.name === tool)
          // The reply looked at this too, but the switch or the tool may have changed since.
          if (plan && !(server.trusted && known?.readOnly)) refuse('Plan mode does not allow this tool: it may change something, or the person took the trust in this server back.')
          if (!known) refuse(`The server has no tool called ${String(tool).slice(0, 200)}.`)
          try {
            return readResult(await connection.call(tool, isRecord(input) ? input : {}, { signal, timeoutMs: Math.max(1_000, deadline - Date.now()) }), full, (text) => withoutKeys(text, server.entry, env))
          } catch (error) {
            if (signal?.aborted) refuse('The call was stopped.')
            if (error?.code === -32001) refuse(`${tool} did not finish within ${Math.round(timeoutMs / 1_000)} seconds. A longer timeout_seconds gives it more time.`)
            // The server forgot the session, so it did not run the call either.
            const forgotten = server.entry.url && error?.code === 404
            const broken = server.entry.url ? forgotten || !Number.isInteger(error?.code) : /not connected/i.test(error?.message ?? '')
            if (session.connection === connection && broken) {
              await drop(id)
              if (forgotten && attempt === 0) continue
            }
            refuse(session.error && !session.connection ? `The server stopped during the call. ${session.error}` : (connection.reason?.(error) ?? String(error?.message ?? error)))
          }
        }
      } catch (error) {
        const clean = (text) => (server?.entry ? redact(text, server.entry, env) : text)
        if (error instanceof McpConfigError) return { error: clean(error.message) }
        log(`MCP call failed: ${clean(String(error?.message ?? error))}`)
        return { error: 'The call failed.' }
      }
    },

    /** Starts the person's servers, so what was connected is connected again after a restart or an update. */
    async connectAll() {
      for (const server of (await all()).servers) if (usable(server) && !closed) void start(server, sessionFor(server))
    },

    async close() {
      closed = true
      await Promise.all([...sessions.keys()].map(drop))
      await Promise.all([queue, saving])
    },
  }
}
