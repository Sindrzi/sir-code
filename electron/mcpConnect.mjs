// One connection to an MCP server, over a started program or HTTP. The SDK is
// loaded with the first server, so the app starts without it.

import { execFile, spawn, spawnSync } from 'node:child_process'

import { serverEnv } from './mcpConfig.mjs'
import { leadsToOwn, OWN_ADDRESS } from './ownAddress.mjs'

const MAX_TOOLS = 300
const MAX_PAGES = 30
const STDERR_TAIL = 2_000
/** How long a program may take to end by itself once its input is closed. */
const GRACE = 1_500
/** Longer than any deadline a call can have; the call's own one counts. */
const LONGEST = 7_260_000
/** The SDK has the same limit for a program's output. */
const MAX_ANSWER = 10 * 1024 * 1024
const TOO_LONG = 'The server sent an answer of more than 10 MB.'
/** A server may say that its tools changed as often as it likes; they are read this often. */
const REFRESH_MS = 2_000

// lstart tells a process from a later one that got the same number.
const PS = ['ps', ['-A', '-o', 'pid=,ppid=,lstart='], { encoding: 'utf8', maxBuffer: 20_000_000, env: { ...process.env, LC_ALL: 'C' } }]
const readPs = (text) =>
  new Map(
    [...String(text ?? '').matchAll(/^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/gm)].map(([, pid, parent, started]) => [Number(pid), { parent: Number(parent), started: Date.parse(started) }]),
  )
const psNow = () => readPs(spawnSync(...PS).stdout)
const psSoon = () => new Promise((resolve) => execFile(...PS, (_, stdout) => resolve(readPs(stdout))))

/**
 * Adds to `family` what its members started: npx runs the server as its
 * grandchild. Seen while they run, because nobody can tell whose children they
 * were once their parent is gone.
 */
function meet(family, processes) {
  for (const [pid, started] of family) {
    const now = processes.get(pid)
    // ps rounds to seconds, not always the same way.
    if (!now || Math.abs(now.started - started) > 2_000) family.delete(pid)
  }
  for (const parent of family.keys()) for (const [pid, one] of processes) if (one.parent === parent && !family.has(pid)) family.set(pid, one.started)
}

/** Windows keeps the number of a parent that is gone, but taskkill no longer finds its children by it. */
const orphans = (pid, since) => `
$all = Get-CimInstance Win32_Process
$since = [DateTimeOffset]::FromUnixTimeMilliseconds(${since}).LocalDateTime
$of = @(${pid})
while ($of.Count) {
  $next = @($all | Where-Object { $of -contains $_.ParentProcessId -and $_.CreationDate -ge $since -and $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId })
  $next | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
  $of = $next
}`

/** Ends a server's program with everything it started. */
function killTree(program, { sync = false } = {}) {
  const { child, family, since } = program
  if (process.platform === 'win32') {
    const [command, args] =
      child.exitCode === null && child.signalCode === null
        ? ['taskkill', ['/pid', String(child.pid), '/T', '/F']]
        : ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', orphans(child.pid, since)]]
    if (sync) spawnSync(command, args, { stdio: 'ignore', windowsHide: true })
    else spawn(command, args, { stdio: 'ignore', windowsHide: true }).on('error', () => {})
    return
  }
  meet(family, psNow())
  for (const pid of [...family.keys()].reverse()) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
  // Also when ps could not tell anything.
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

/** The programs running now, also those still starting or being asked to end. The app's own end ends them. */
const running = new Set()
let watching = false
const endWithApp = () => {
  if (watching) return
  watching = true
  process.once('exit', () => {
    for (const program of running) killTree(program, { sync: true })
  })
}

async function overStdio(config, tail, lost) {
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const transport = new StdioClientTransport({ command: config.command, args: config.args, env: serverEnv(config.env), stderr: 'pipe', cwd: config.cwd })
  transport.stderr?.on('data', (chunk) => {
    // Twice what is shown, so a key cut in half at the start is never in it.
    tail.text = (tail.text + chunk.toString('utf8')).slice(-2 * STDERR_TAIL)
  })
  let program = null
  const look = async () => {
    if (program && process.platform !== 'win32') meet(program.family, await psSoon())
  }
  const begin = transport.start.bind(transport)
  transport.start = async () => {
    const since = Date.now() - 1_000
    await begin()
    // The SDK only tells of the output's end, which a child of the server can hold open for ever.
    const child = transport._process
    if (!child?.pid) return
    program = { child, since, family: new Map([[child.pid, Date.now()]]) }
    running.add(program)
    endWithApp()
    // Its last words may still be on their way.
    child.once('exit', () => setTimeout(lost, 100))
    child.stdin.once('error', () => lost('The program stopped reading.'))
  }
  // The SDK closes by itself when it cannot read on, and leaves the program running.
  const close = transport.close.bind(transport)
  transport.close = () => {
    lost('The connection to the program broke: it sent something that cannot be read.')
    return close()
  }
  return {
    transport,
    look,
    async end() {
      if (!program) return close().catch(() => {})
      const { child } = program
      if (child.exitCode === null && child.signalCode === null) {
        const ended = new Promise((resolve) => child.once('exit', resolve))
        await look()
        void close().catch(() => {})
        await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, GRACE))])
      }
      killTree(program)
      running.delete(program)
    },
  }
}

/** Follows a redirect only within the server's own origin: elsewhere the headers would go to a stranger. */
export async function sameOriginFetch(address, init) {
  let url = new URL(String(address))
  for (let hop = 0; ; hop++) {
    if (await leadsToOwn(url)) throw new Error(OWN_ADDRESS)
    const response = await fetch(url, { ...init, redirect: 'manual' })
    const to = [301, 302, 307, 308].includes(response.status) ? response.headers.get('location') : null
    if (!to) return response
    await response.body?.cancel().catch(() => {})
    const next = new URL(to, url)
    if (next.origin !== url.origin) throw new Error(`The server redirects to ${next.origin}. Use that address instead.`)
    if (hop === 3) throw new Error('The server redirects in a circle.')
    url = next
  }
}

/** Passes an answer on up to a size. In a stream of events each one counts alone. */
function limited(response, onTooLong) {
  if (!response.body) return response
  const events = response.headers.get('content-type')?.includes('text/event-stream')
  let size = 0
  const count = new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > MAX_ANSWER) {
        const error = new Error(TOO_LONG)
        controller.error(error)
        return onTooLong()
      }
      controller.enqueue(chunk)
      if (events && /\r?\n\r?\n$/.test(new TextDecoder('latin1').decode(chunk.subarray(-4)))) size = 0
    },
  })
  return new Response(response.body.pipeThrough(count), { status: response.status, statusText: response.statusText, headers: response.headers })
}

async function overHttp(config, lost) {
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const transport = new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: { headers: config.headers },
    // Without the end of the connection, a call whose stream broke would wait for its whole time.
    fetch: async (address, init) => limited(await sameOriginFetch(address, init), () => lost(TOO_LONG)),
  })
  return {
    transport,
    look() {},
    async end() {
      await Promise.race([transport.terminateSession().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1_000))])
      await transport.close().catch(() => {})
    },
  }
}

/** What went wrong, in words for the person. */
export function reasonOf(error, tail = '', clean = (text) => text) {
  const said = clean(tail).slice(-STDERR_TAIL).trim().split('\n').slice(-6).join('\n').trim()
  if (error?.code === 'ENOENT') return 'The program was not found. Check the command, and that it is installed.'
  if (error?.code === 401 || error?.name === 'UnauthorizedError' || /\b401\b/.test(error?.message ?? '')) return 'The server refused the sign-in (401). Check the key in its headers.'
  if (error?.code === 403) return 'The server refused access (403).'
  if (error?.code === 404 || error?.code === 405) return `There is no MCP server at this address (${error.code}).`
  const cause = error?.cause?.code ?? error?.cause?.message ?? (/^E[A-Z]+$|^Connection/.test(error?.code ?? '') ? error.code : '')
  if (/fetch failed|unable to connect|ECONNREFUSED|ENOTFOUND/i.test(`${error?.message ?? ''} ${cause}`)) return `The server cannot be reached${cause ? ` (${cause})` : ''}.`
  if (error?.code === -32000) return said ? `The program ended:\n${said}` : 'The program ended without a word.'
  const text = clean(String(error?.message ?? error)).slice(0, 500)
  return said ? `${text}\n${said}` : text
}

/**
 * Connects, says hello and reads the tool list. `onClose` hears of an end
 * nobody asked for, `onTools` of a new list. `clean` takes secrets out of a text
 * before it is cut, so that no half of one is left.
 */
export async function connectServer(config, { signal, onClose = () => {}, onTools = () => {}, clean } = {}) {
  const [{ Client }, types] = await Promise.all([import('@modelcontextprotocol/sdk/client/index.js'), import('@modelcontextprotocol/sdk/types.js')])
  const tail = { text: '' }
  let live = false
  let ending = null
  let over = false
  const end = () => {
    over = true
    return (ending ??= link.end())
  }
  /** The connection is of no more use, whoever noticed it first. */
  const lost = (why) => {
    if (over) return
    const reason = typeof why === 'string' ? reasonOf(new Error(why), tail.text, clean) : reasonOf({ code: -32000 }, tail.text, clean)
    if (live) onClose(reason)
    void end()
  }
  const link = config.url ? await overHttp(config, lost) : await overStdio(config, tail, lost)
  const client = new Client({ name: 'sir-code', version: '1.0.0' }, { capabilities: {} })

  const readTools = async () => {
    const tools = []
    let cursor
    for (let page = 0; page < MAX_PAGES && tools.length < MAX_TOOLS; page++) {
      // The plain request: listTools() would also check every later answer against the server's own schema.
      const answer = await client.request({ method: 'tools/list', params: cursor ? { cursor } : {} }, types.ListToolsResultSchema, { signal, timeout: 60_000 })
      tools.push(...answer.tools)
      cursor = answer.nextCursor
      if (!cursor) break
    }
    return tools.slice(0, MAX_TOOLS)
  }

  let refresh = null
  let again = false
  let readAt = 0
  const toolsChanged = () => {
    if (over) return
    if (refresh) return void (again = true)
    refresh = setTimeout(async () => {
      again = false
      await readTools().then((tools) => over || onTools(tools), () => {})
      readAt = Date.now()
      refresh = null
      if (again) toolsChanged()
    }, Math.max(100, readAt + REFRESH_MS - Date.now()))
    refresh.unref?.()
  }

  client.onclose = () => lost()
  // Broken lines on a stream are the server's affair; what they break shows in the call.
  client.onerror = () => {}
  const stop = () => void end()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    signal?.throwIfAborted()
    await client.connect(link.transport, { signal, timeout: 90_000 })
    const tools = client.getServerCapabilities()?.tools ? await readTools() : []
    client.setNotificationHandler(types.ToolListChangedNotificationSchema, toolsChanged)
    await link.look()
    // It may have ended since its list; from here on onClose tells.
    if (over) throw Object.assign(new Error('Closed'), { code: -32000 })
    live = true
    return {
      tools,
      instructions: client.getInstructions() ?? '',
      call: (name, input, { signal: stopped, timeoutMs }) =>
        client
          .request({ method: 'tools/call', params: { name, arguments: input } }, types.CallToolResultSchema, { signal: stopped, timeout: Math.min(LONGEST, timeoutMs), maxTotalTimeout: LONGEST })
          // A call may have started another program.
          .finally(() => void link.look()),
      reason: (error) => reasonOf(error, '', clean),
      close: end,
    }
  } catch (error) {
    // A program that dies at once closes its output a moment before its last words arrive.
    if (!config.url) await new Promise((resolve) => setTimeout(resolve, 50))
    const reason = signal?.aborted ? 'It did not answer in time.' : reasonOf(error, tail.text, clean)
    await end()
    throw new Error(reason)
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}
