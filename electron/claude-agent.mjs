// The person's own Claude Code, run for a chat of Sir Code through Anthropic's
// Agent SDK. Sir Code ships no Claude Code and knows nothing of its sign-in:
// it looks for the program on this computer, asks it whether it is signed in,
// and starts it once for each reply.
//
// Claude Code works with its own tools. Before each of them it asks the gate
// here, which asks the Worker (src/worker/claudeAgent.ts): there the person's
// rules, the mode of the chat and the cards are. Nothing runs without an
// answer; whatever goes wrong on the way is a no.

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** The oldest version tried with the SDK this app uses; 2.1.150 to 2.1.358 passed the same test. */
export const MIN_VERSION = '2.1.150'
/** The server name under which Claude sees the app's own tools. */
const SERVER = 'sircode'
const OWN = `mcp__${SERVER}__`
/** A question may wait for the person this long. */
const PATIENCE = 24 * 60 * 60
/** Tools that would do something after the reply, when the program is gone, or beside the chat's mode. */
const LEFT_OUT = ['CronCreate', 'CronDelete', 'CronList', 'Monitor', 'ScheduleWakeup', 'RemoteTrigger', 'PushNotification', 'EnterWorktree', 'ExitWorktree', 'EnterPlanMode', 'ListAgents', 'Workflow', 'ReportFindings']

const numbers = (version) => version.split('.').map(Number)
export const isOld = (version, least = MIN_VERSION) => {
  const [have, need] = [numbers(version), numbers(least)]
  for (const [index, part] of need.entries()) if ((have[index] ?? 0) !== part) return (have[index] ?? 0) < part
  return false
}

/** The environment for Claude Code: without keys and addresses that would take the place of the person's own sign-in. */
export function claudeEnv(base) {
  const gone = /^(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_USE_\w+|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|SIRCODE_\w+)$/i
  return Object.fromEntries(Object.entries(base).filter(([name, value]) => value !== undefined && !gone.test(name)))
}

/** Where Claude Code keeps its own things. */
export const claudeHome = (env = process.env, home = os.homedir()) => path.resolve(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'))

/** The program behind npm's start files on Windows, which cannot be started without a shell. */
function behindShim(file) {
  const folder = path.join(path.dirname(file), 'node_modules', '@anthropic-ai', 'claude-code')
  try {
    const { bin } = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8'))
    const target = path.join(folder, typeof bin === 'string' ? bin : bin.claude)
    return existsSync(target) ? target : null
  } catch {
    return null
  }
}

/** Every place Claude Code may be, the PATH first. */
export function claudePlaces({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const win = platform === 'win32'
  const names = win ? ['claude.exe', 'claude.cmd'] : ['claude']
  const folders = [
    ...String(env.PATH ?? env.Path ?? '').split(win ? ';' : ':'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    ...(win ? [path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm')] : ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin')]),
  ].filter((folder) => path.isAbsolute(folder))
  const found = [...new Set(folders)].flatMap((folder) => names.map((name) => path.join(folder, name))).filter((file) => existsSync(file))
  return found.map((file) => (/\.cmd$/i.test(file) ? behindShim(file) : file)).filter(Boolean)
}

/** Runs the program once for its answer. Never throws. */
const ask = (file, args, env) =>
  new Promise((resolve) => {
    const script = /\.[cm]?js$/i.test(file)
    execFile(script ? 'node' : file, script ? [file, ...args] : args, { env, timeout: 20_000, windowsHide: true, maxBuffer: 1_000_000 }, (error, stdout) => resolve({ failed: Boolean(error), stdout: String(stdout ?? '') }))
  })

/** Looks for a Claude Code that this app can work with. `chosen` is a path the person gave. */
export async function findClaude({ chosen = '', env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const clean = claudeEnv(env)
  const given = chosen && existsSync(chosen) ? [/\.(?:cmd|ps1)$/i.test(chosen) ? behindShim(chosen) : chosen].filter(Boolean) : []
  let old = null
  for (const file of chosen ? given : claudePlaces({ env, platform, home })) {
    const version = /(\d+\.\d+\.\d+)[^\n]*Claude Code/i.exec((await ask(file, ['--version'], clean)).stdout)?.[1]
    if (!version) continue
    if (isOld(version)) {
      old ??= { state: 'old', path: file, version, needs: MIN_VERSION }
      continue
    }
    const { stdout } = await ask(file, ['auth', 'status'], clean)
    let auth = null
    try {
      auth = JSON.parse(stdout.slice(stdout.indexOf('{')))
    } catch {
      /* an answer that says nothing counts as signed out */
    }
    if (auth?.loggedIn !== true) return { state: 'signed_out', path: file, version }
    return { state: 'ready', path: file, version, home: typeof auth.configDirectory === 'string' ? auth.configDirectory : claudeHome(clean, home), apiKey: /key|third_party/.test(String(auth.authMethod)) }
  }
  return old ?? { state: 'missing', ...(chosen ? { path: chosen } : {}) }
}

/** What the app shows of a model; the program's own list says what there is. */
const modelOf = (model) => ({
  id: String(model.value),
  name: String(model.displayName ?? model.value),
  description: String(model.description ?? ''),
  efforts: Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels.map(String) : [],
  ...(model.supportsFastMode === true ? { fast: String(model.resolvedModel ?? model.value) } : {}),
})

/** A list a reply's input is read from; it ends with `end`. */
function feed() {
  const waiting = []
  let wake = null
  let over = false
  return {
    push(item) {
      if (over) return false
      waiting.push(item)
      wake?.()
      return true
    },
    end() {
      over = true
      wake?.()
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (waiting.length) yield waiting.shift()
        if (over) return
        await new Promise((resolve) => (wake = resolve))
        wake = null
      }
    },
  }
}

const said = (content, uuid) => ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, ...(uuid ? { uuid, priority: 'next' } : {}) })
const sdk = () => import('@anthropic-ai/claude-agent-sdk')
const refusal = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })
const decision = (permissionDecision) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision } })
const CLOSED = 'Sir Code could not ask for permission, so this did not run.'

/** What a folder brings along that Claude Code would run or start on its own: settings with hooks, servers, skills, helpers. */
export function projectSetup(folder) {
  const found = []
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (at !== claudeHomeParent) for (const name of SETUP) if (existsSync(path.join(at, name))) found.push(path.join(at, name))
    if (path.dirname(at) === at) return found
  }
}
const claudeHomeParent = path.resolve(os.homedir())
const SETUP = ['.mcp.json', ...['settings.json', 'settings.local.json', 'skills', 'agents', 'commands', 'plugins', 'hooks'].map((name) => path.join('.claude', name))]

/** Files of Claude Code that a reply may use without a question; its sign-in is never opened. */
export function claudeOwn(tool, input, folder) {
  const given = input?.file_path ?? input?.notebook_path ?? input?.path
  const named = [given, input?.command].filter((value) => typeof value === 'string').join('\n')
  if (/\.credentials\.json/i.test(named)) return { deny: "That file holds Claude Code's sign-in and stays private." }
  if (typeof given !== 'string' || !path.isAbsolute(given)) return null
  const real = (file) => {
    try {
      return realpathSync(file)
    } catch {
      // Not made yet: its folder says where it will be.
      return path.dirname(file) === file ? file : path.join(real(path.dirname(file)), path.basename(file))
    }
  }
  const closed = { deny: "That file holds Claude Code's sign-in and stays private." }
  if (path.basename(real(path.resolve(given))).toLowerCase() === '.credentials.json') return closed
  if (!['Read', 'Write', 'Edit'].includes(tool)) return null
  const parts = path.relative(real(folder), real(path.resolve(given))).split(path.sep)
  if (parts[0] === '..' || path.isAbsolute(parts[0])) return null
  const plan = parts[0] === 'plans' && parts.length === 2 && parts[1].endsWith('.md')
  const memory = parts[0] === 'projects' && parts[2] === 'memory' && parts.length > 3
  const reads = tool === 'Read' && ['plans', 'skills', 'commands', 'agents', 'plugins', 'projects'].includes(parts[0])
  return plan || memory || reads ? { allow: true } : null
}

/**
 * `begin(call)` looks at a call the person's side has allowed, as the app's own
 * tools look at theirs: it throws when the path is not to be used, and answers
 * with what is to be done once the call is over. `mask` hides secret values.
 */
export function createClaudeAgent({ begin, mask = (value) => value, log = () => {}, chosenPath = () => '', env = () => process.env }) {
  const live = new Map()
  let known = null
  /** What the program said of itself, by path and version. */
  const described = new Map()

  /** Several ask at once when the app starts; the program is started once for them. */
  let looking = null
  function status(again = false) {
    if (!again && known && Date.now() - known.at < 60_000) return Promise.resolve(known.value)
    if (looking && !again) return looking
    const one = look().finally(() => looking === one && (looking = null))
    return (looking = one)
  }
  async function look() {
    const value = await findClaude({ chosen: chosenPath(), env: env() })
    if (value.state === 'ready') Object.assign(value, await describe(value))
    known = { at: Date.now(), value }
    return value
  }

  /** The models and commands, from the program itself. Nothing is sent to a model for it. */
  async function describe({ path: file, version, apiKey }) {
    const key = `${file}\n${version}\n${apiKey}`
    if (described.has(key)) return described.get(key)
    const input = feed()
    let query = null
    try {
      query = (await sdk()).query({ prompt: input, options: { cwd: os.homedir(), env: claudeEnv(env()), pathToClaudeCodeExecutable: file, persistSession: false, permissionMode: 'default', settingSources: ['user'], stderr: () => {} } })
      const late = new Promise((_, reject) => setTimeout(() => reject(new Error('Claude Code did not say which models it has.')), 30_000).unref())
      const [models, commands] = await Promise.race([Promise.all([query.supportedModels(), query.supportedCommands()]), late])
      const facts = { models: models.map(modelOf), commands: commands.map(({ name, description, argumentHint }) => ({ name, description: description ?? '', hint: argumentHint ?? '' })) }
      described.set(key, facts)
      return facts
    } catch (error) {
      log(`claude agent: ${error?.message ?? error}`)
      return { models: [], commands: [], problem: 'Claude Code did not start. Check it in a terminal, then look again.' }
    } finally {
      input.end()
      query?.close()
    }
  }

  /** Runs one reply. `emit` gets each event; resolves when the program has ended. */
  async function reply(spec, emit) {
    const found = await status()
    if (found.state !== 'ready') {
      known = null
      return emit({ type: 'end', code: found.state })
    }
    const input = feed()
    /** Questions to the Worker that have no answer yet, by id. */
    const open = new Map()
    /** What to do when a call is over, by its id. */
    const after = new Map()
    /** What canUseTool answers for the calls that need an answer of the person's in them. */
    const filled = new Map()
    const gated = new Set()
    let finished = false
    const directions = new Set()
    const helpers = new Set()
    let [stopped, answered, settling, hadHelpers, problem, query] = [false, false, null, false, '', null]
    const question = (event) =>
      new Promise((resolve) => {
        if (stopped) return resolve(null)
        open.set(event.id, { resolve, event })
        // What was written before the call arrives first.
        setImmediate(() => emit(event))
      })
    const over = async (id, late) => {
      const done = after.get(id)
      after.delete(id)
      await Promise.resolve(done?.()).catch((error) => late || log(`claude agent: ${error?.message ?? error}`))
    }

    const gate = async (hook, callId) => {
      try {
        const id = callId ?? hook.tool_use_id
        gated.add(id)
        if (hook.tool_name.startsWith(OWN)) return decision('allow')
        const own = claudeOwn(hook.tool_name, hook.tool_input, found.home)
        if (own) return own.deny ? refusal(own.deny) : decision('allow')
        const answer = await question({ type: 'gate', id, tool: hook.tool_name, input: hook.tool_input, cwd: hook.cwd, ...(hook.agent_id ? { helper: hook.agent_id, helperType: hook.agent_type ?? '' } : {}) })
        if (!answer) return refusal(CLOSED)
        if (answer.deny !== undefined) return refusal(String(answer.deny) || CLOSED)
        if (!answer.fill) return decision('allow')
        filled.set(id, answer.fill)
        return decision('ask')
      } catch (error) {
        log(`claude agent gate: ${error?.message ?? error}`)
        return refusal(CLOSED)
      }
    }
    const ended = async (hook, callId) => {
      await over(callId ?? hook.tool_use_id)
      if (hook.hook_event_name !== 'PostToolUse') return {}
      const shown = mask(hook.tool_response)
      return JSON.stringify(shown) === JSON.stringify(hook.tool_response) ? {} : { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: shown } }
    }
    const permit = async (tool, given, { toolUseID }) => {
      const answer = filled.get(toolUseID)
      filled.delete(toolUseID)
      if (!answer) return { behavior: 'deny', message: CLOSED }
      return { behavior: 'allow', updatedInput: { ...given, ...answer.input }, ...(answer.leavePlan ? { updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] } : {}) }
    }

    const finish = () => {
      input.end()
      // Commands it left in the background end with the reply; a program that does not go is closed.
      setTimeout(() => query.close(), 3_000).unref()
    }
    /** Says that there is an answer and nothing is going on any more; the Worker then sends more or finishes. */
    const settle = () => {
      clearTimeout(settling)
      if (!answered || helpers.size || directions.size) return
      // A helper's end starts another turn by itself.
      settling = setTimeout(() => emit({ type: 'idle' }), hadHelpers ? 700 : 0)
    }
    const run = {
      answer(id, body) {
        const asked = open.get(id)
        if (!asked) return { error: 'gone' }
        return (async () => {
          if (asked.event.type === 'gate' && body.deny === undefined && !body.fill) {
            // Throws when the path needs a question of its own; the gate stays open for the next answer.
            after.set(asked.event.id, await begin({ tool: asked.event.tool, input: asked.event.input, cwd: asked.event.cwd, root: spec.cwd, allowed: body }))
          }
          open.delete(id)
          asked.resolve(body)
          return { ok: true }
        })()
      },
      steer(content) {
        const uuid = randomUUID()
        directions.add(uuid)
        clearTimeout(settling)
        answered = false
        if (input.push(said(content, uuid))) return true
        directions.delete(uuid)
        return false
      },
      finish,
      async stop() {
        if (stopped) return
        stopped = true
        for (const { resolve } of open.values()) resolve(null)
        open.clear()
        if (!query) return
        const close = setTimeout(() => query.close(), 2_000)
        await query.interrupt().catch(() => {})
        clearTimeout(close)
        finish()
      },
    }
    live.set(spec.reply, run)
    // Claude Code asks in a terminal whether a folder is trusted, and not here: what the folder brings along could run at once.
    const setup = spec.trusted ? [] : projectSetup(spec.cwd)
    const trust = setup.length ? (await question({ type: 'trust', id: randomUUID(), files: setup }))?.allow === true : true
    if (stopped) {
      live.delete(spec.reply)
      return emit({ type: 'end' })
    }
    const { query: start } = await sdk()
    query = start({
      prompt: input,
      options: {
        cwd: spec.cwd,
        env: { ...claudeEnv(env()), CLAUDE_AGENT_SDK_CLIENT_APP: 'sir-code' },
        pathToClaudeCodeExecutable: found.path,
        ...(spec.model && spec.model !== 'default' ? { model: spec.model } : {}),
        ...(spec.effort ? { effort: spec.effort } : {}),
        settingSources: trust ? ['user', 'project', 'local'] : ['user'],
        // Lines in a skill that run when it is opened would pass the gate by.
        // Fast is paid from the account's credits, so the person's own setting for a terminal does not count here.
        settings: { disableSkillShellExecution: true, fastMode: spec.fast === true },
        settingsDelivery: 'argv',
        permissionMode: spec.plan ? 'plan' : 'default',
        systemPrompt: { type: 'preset', preset: 'claude_code', append: spec.append ?? '' },
        includePartialMessages: true,
        forwardSubagentText: true,
        disallowedTools: LEFT_OUT,
        ...(spec.resume ? { resume: spec.resume, ...(spec.fork ? { forkSession: true } : {}), ...(spec.at ? { resumeSessionAt: spec.at } : {}) } : {}),
        ...(spec.tools?.length ? { mcpServers: { [SERVER]: await ownTools(spec.tools, question) } } : {}),
        hooks: {
          PreToolUse: [{ timeout: PATIENCE, hooks: [gate] }],
          PostToolUse: [{ timeout: 60, hooks: [ended] }],
          PostToolUseFailure: [{ timeout: 60, hooks: [ended] }],
        },
        canUseTool: permit,
        stderr: (text) => (problem = `${problem}${text}`.slice(-2_000)),
      },
    })

    input.push(said(spec.prompt))
    try {
      for await (const message of query) {
        if (message.type === 'command_lifecycle' && message.state !== 'queued') directions.delete(message.command_uuid)
        for (const uuid of message.user_message_uuids ?? []) directions.delete(uuid)
        if (message.type === 'system') {
          if (message.subtype === 'task_started' && /agent|workflow/.test(message.task_type ?? '')) {
            helpers.add(message.task_id)
            hadHelpers = true
          }
          if (message.subtype === 'task_notification') helpers.delete(message.task_id)
          // Another turn has begun.
          if (message.subtype === 'init' || message.subtype === 'status') clearTimeout(settling)
        }
        if (message.type === 'stream_event') clearTimeout(settling)
        if (message.type === 'user' && Array.isArray(message.message?.content)) {
          for (const block of message.message.content) if (block.type === 'tool_result') await over(block.tool_use_id)
          const unasked = message.message.content.find((block) => block.type === 'tool_result' && !block.is_error && !gated.has(block.tool_use_id))
          if (unasked && !stopped) {
            log('claude agent: a tool ran without the gate being asked')
            emit({ type: 'end', code: 'ungated' })
            stopped = true
            query.close()
            return
          }
        }
        emit({ type: 'message', message })
        if (message.type === 'result') {
          // A session that is not there ends with one too, and nothing was asked.
          answered = true
          if (message.num_turns > 0 || message.subtype === 'success') finished = true
          settle()
        }
        if (message.type === 'system' && message.subtype === 'task_notification') settle()
      }
      emit({ type: 'end' })
    } catch (error) {
      // The result before it has said the same already.
      const text = `${error?.message ?? error}`
      emit({ type: 'end', ...(stopped || finished ? {} : { code: /No conversation found|No message found/i.test(`${text}\n${problem}`) ? 'no_session' : 'failed', detail: mask(text).slice(0, 500) }) })
    } finally {
      live.delete(spec.reply)
      if (!finished) known = null
      for (const { resolve } of open.values()) resolve(null)
      for (const id of [...after.keys()]) await over(id, true)
    }
  }

  return { status, reply, run: (id) => live.get(id) ?? null, close: () => Promise.all([...live.values()].map((run) => run.stop())) }
}

/** The app's own tools as a server inside this program. Each call is judged and carried out by the Worker. */
async function ownTools(tools, question) {
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js')
  const { CallToolRequestSchema, ListToolsRequestSchema } = await import('@modelcontextprotocol/sdk/types.js')
  const server = new Server({ name: SERVER, version: '1' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const id = params._meta?.['claudecode/toolUseId'] ?? randomUUID()
    const answer = await question({ type: 'tool', id: `${id}`, tool: params.name, input: params.arguments ?? {} })
    return answer ? { content: answer.content, ...(answer.failed ? { isError: true } : {}) } : { content: [{ type: 'text', text: CLOSED }], isError: true }
  })
  return { type: 'sdk', name: SERVER, instance: server, timeout: PATIENCE * 1000 }
}
