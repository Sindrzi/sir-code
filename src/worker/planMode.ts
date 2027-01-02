// Plan mode: the agent reads, searches and asks, then presents a plan. Nothing
// changes until the person approves it.
//
// PLAN_TOOLS is an allowlist: a name that is not in it is refused, so a tool
// added later is off until someone decides otherwise (tests/planMode.test.ts
// fails until they do). Some tools read or write depending on their input;
// those carry a check, and a check that is unsure says no.

import { commandProblem, commandsOf } from '../shared/commandList'
import { OUTPUTS_FOLDER, savesElsewhere } from '../shared/config'
import { isMcpTool } from '../shared/mcp'
import { isOwnTool } from '../shared/ownTools'
import { inputRecord } from '../shared/plan'
import type { PlanDecision } from '../shared/types'
import type { ToolDef } from './tools'
import { waitedCall } from './waitCall'

export { parsePlan } from '../shared/plan'

type Input = Record<string, unknown>
type Check = (input: Input) => boolean

/** Whether a parameter was left out. */
const absent = (value: unknown) => value === undefined || value === null || value === ''

// --- Commands -------------------------------------------------------------

/**
 * Long options that write a file or start a program. Programs accept a unique
 * beginning of a long option, so `--outp=x` counts as `--output`.
 */
const hasLong = (words: string[], names: string[], except: string[] = []) =>
  words.some((word) => {
    const name = /^--([^=\s]+)/.exec(word)?.[1]
    return name !== undefined && !except.includes(name) && names.some((long) => long.startsWith(name))
  })
/** A short option, also inside a cluster such as `-uo`. */
const hasShort = (words: string[], letters: RegExp) => words.some((word) => /^-[^-]/.test(word) && letters.test(word.slice(1)))

const LISTS_REFS = /^--(list|contains|no-contains|merged|no-merged|points-at)(=|$)/
const REF_FLAGS = /^(-a|-r|-v|-vv|-l|-i|-n\d*|--(all|remotes|verbose|show-current|ignore-case|color|no-color|column|no-column|sort|format|abbrev|no-abbrev|list|contains|no-contains|merged|no-merged|points-at)(=.*)?)$/

/** `git branch` and `git tag` list, unless a bare name turns them into a write. */
const listsRefs = (args: string[], shortList: boolean) => {
  const flags = args.filter((arg) => arg.startsWith('-'))
  if (!flags.every((flag) => REF_FLAGS.test(flag))) return false
  if (flags.length === args.length) return true
  return flags.some((flag) => LISTS_REFS.test(flag) || (shortList && flag === '-l'))
}

const GIT: Record<string, (args: string[]) => boolean> = {
  status: () => true,
  log: () => true,
  show: () => true,
  diff: () => true,
  blame: () => true,
  'rev-parse': () => true,
  'ls-files': () => true,
  describe: () => true,
  shortlog: () => true,
  grep: (args) => !hasShort(args, /O/),
  branch: (args) => listsRefs(args, false),
  tag: (args) => listsRefs(args, true),
  remote: (args) => args.length === 0 || (args.length === 1 && ['-v', '--verbose'].includes(args[0])) || (args[0] === 'get-url' && args.length === 2),
  stash: (args) => args[0] === 'list' || args[0] === 'show',
  reflog: (args) => args.length === 0 || args[0] === 'show' || args[0] === 'exists' || args[0].startsWith('-'),
}

const gitReads = (subcommand: string, args: string[], words: string[] = args): boolean =>
  Object.hasOwn(GIT, subcommand) &&
  !hasLong(words, ['output', 'output-directory', 'ext-diff', 'textconv', 'open-files-in-pager'], ['text']) &&
  GIT[subcommand](args) &&
  (subcommand !== 'grep' || GIT.grep(words))

const FIND_FLAGS = /^-(H|L|P|\d+|name|iname|path|ipath|wholename|regex|iregex|regextype|type|maxdepth|mindepth|size|mtime|mmin|atime|ctime|newer|empty|prune|not|o|or|a|and|print|print0|ls|depth|xdev)$/

/** Programs that only read, each with a check of the options that would not. */
export const COMMANDS: Record<string, (args: string[], words: string[]) => boolean> = {
  git: (args, words) => {
    const from = args[0] === '--no-pager' ? 1 : 0
    return args.length > from && gitReads(args[from], args.slice(from + 1), words)
  },
  find: (_, words) => words.every((word) => !word.startsWith('-') || FIND_FLAGS.test(word)),
  rg: (_, words) => !hasLong(words, ['pre', 'hostname-bin', 'search-zip']) && !hasShort(words, /z/),
  // Windows' sort takes /O for its output file.
  sort: (_, words) => !hasLong(words, ['output', 'compress-program', 'temporary-directory']) && !hasShort(words, /[oT]/) && !words.some((word) => /\/o/i.test(word)),
  tree: (_, words) => !hasShort(words, /[oR]/),
}
for (const name of [
  'ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'pwd', 'nl', 'cut', 'grep', 'egrep', 'fgrep', 'findstr', 'diff', 'cmp', 'stat', 'du', 'df',
  'basename', 'dirname', 'realpath', 'readlink', 'which', 'where', 'whoami', 'uname', 'jq', 'md5sum', 'sha256sum',
]) COMMANDS[name] = () => true
for (const name of ['node', 'npm', 'bun', 'deno', 'python', 'python3']) COMMANDS[name] = (args) => args.length === 1 && (args[0] === '--version' || (args[0] === '-v' && !name.startsWith('python')))

/**
 * Anything a shell gives a meaning to, quoted or not: cmd.exe does not honour
 * single quotes, so `'a & b'` is two commands there.
 */
// eslint-disable-next-line no-control-regex
const SHELL_SYNTAX = /[;&|<>$`(){}!%^\u0000-\u0008\u000a-\u001f\u007f\u0085\u2028\u2029]/

/** A path that may leave the chat's folder. read_file asks the person about those; a command cannot. */
export const LEAVES_FOLDER = /(^|[=,])([\\/~]|[A-Za-z]:)|^-+\w+[\\/~]|(^|[\\/=,])\.\.($|[\\/])|^-\w+\.\.[\\/]/

/** Splits a plain command line, or null when its quoting or globs are unclear. */
function splitCommand(line: string): string[] | null {
  const words: string[] = []
  let word: string | null = null
  let quote = ''
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = ''
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      word ??= ''
    } else if (char === ' ' || char === '\t') {
      if (word !== null) words.push(word)
      word = null
    } else {
      // A file called "--output=x" turns a leading glob into an option.
      if (word === null && /[*?[]/.test(char)) return null
      word = (word ?? '') + char
    }
  }
  if (quote) return null
  if (word !== null) words.push(word)
  return words
}

/** Whether a command line is one plain, known, reading command. */
export function commandReads(line: string): boolean {
  if (SHELL_SYNTAX.test(line)) return false
  const parts = splitCommand(line.trim())
  if (!parts?.length) return false
  const [program, ...args] = parts
  if (!Object.hasOwn(COMMANDS, program)) return false
  // The same line as another shell would split it: quotes and backslashes may
  // vanish or stand for themselves, so an option hidden by them still counts.
  const bare = line.trim().replace(/["']/g, '')
  const words = [...args, ...bare.split(/\s+/).slice(1), ...bare.replace(/\\/g, '').split(/\s+/).slice(1)]
  if (words.some((word) => LEAVES_FOLDER.test(word))) return false
  return COMMANDS[program](args, words)
}

/** Whether a call of the git tool only looks. */
export const gitToolReads: Check = ({ subcommand, args }) => {
  if (typeof subcommand !== 'string') return false
  if (args !== undefined && args !== null && !(Array.isArray(args) && args.every((arg) => typeof arg === 'string'))) return false
  return gitReads(subcommand.trim(), (args as string[] | null | undefined) ?? [])
}

// --- Web ------------------------------------------------------------------

const httpReads: Check = ({ method, headers }) => {
  if (!absent(method) && !(typeof method === 'string' && ['GET', 'HEAD'].includes(method.toUpperCase()))) return false
  return !(headers && typeof headers === 'object') || !Object.keys(headers).some((name) => /method/i.test(name))
}

/** An address of a page. `javascript:` and `data:` would run script in the open page. */
const opensPage: Check = ({ url }) => {
  if (typeof url !== 'string') return false
  const address = url.trim()
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(address)) return false
  return /^(https?:\/\/|about:blank$)/i.test(address) || /^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]|$)/i.test(address)
}

const oneOf = (key: string, values: string[], missing = false): Check => (input) => (absent(input[key]) ? missing : values.includes(input[key] as string))
const without = (key: string): Check => (input) => absent(input[key])

// --- The list -------------------------------------------------------------

const ALWAYS = [
  // Talking to the person (also how the app's voice sounds), and finding tools
  'present_plan', 'ask_questions', 'list_secrets', 'list_own_tools', 'todo_write', 'open_tools', 'search_tools', 'read_skill', 'list_skills', 'notify', 'voice_settings',
  // Files
  'list_files', 'find_files', 'read_file', 'read_many', 'file_info', 'code_outline', 'diff_files', 'json_query', 'grep', 'open_path', 'image_info',
  'artifact_read', 'artifact_list',
  // The web
  'web_search', 'fetch_url', 'port_check', 'wait_for_http',
  // The sidebar browser
  'web_back', 'web_forward', 'web_reload', 'web_info', 'web_snapshot', 'web_find', 'web_text', 'web_html', 'web_get', 'web_wait', 'web_scroll', 'web_console',
  'preview_close', 'preview_reload',
  // The person's Chrome
  'browser_status', 'browser_snapshot', 'browser_text', 'browser_scroll', 'browser_wait', 'browser_screenshot',
  // The computer
  'system_info', 'clipboard_read', 'process_list', 'terminal_read', 'terminal_list', 'computer_use_screenshot', 'computer_use_verify',
  'transcribe_audio', 'decide',
  // Memory, past chats and the queue
  'list_notes', 'read_note', 'read_history', 'search_chats', 'read_chat', 'chat_usage', 'list_chats', 'list_projects', 'list_models', 'list_prompt_queue', 'list_schedules',
  // Helpers and background work. A helper started here inherits plan mode; an
  // older one may still be in auto mode, which is why send_subagent_message and
  // resume_subagent are not listed.
  'spawn_subagent', 'spawn_history_researcher', 'list_subagents', 'wait_subagent', 'stop_subagent', 'list_agents', 'send_message',
  'task_output', 'task_stop', 'list_tasks',
]

const SOMETIMES: Record<string, Check> = {
  run_command: (input) => (absent(input.secrets) || (Array.isArray(input.secrets) && !input.secrets.length)) && commandProblem(input) === null && commandsOf(input).every(commandReads),
  git: gitToolReads,
  http_request: httpReads,
  web_open: opensPage,
  web_navigate: opensPage,
  browser_navigate: opensPage,
  browser_tabs: (input) => (input.action === 'open' ? opensPage(input) : oneOf('action', ['list', 'activate', 'reload', 'back', 'forward'], true)(input)),
  // These save a picture. The app's own .sircode folder is fine; a chosen path could replace a file.
  web_screenshot: without('path'),
  image_crop: without('output'),
  image_ocr: without('output'),
  computer_use_windows: oneOf('action', ['list', 'apps']),
  computer_use_ocr: without('click'),
  computer_use_ui: oneOf('action', ['tree', 'find']),
  // Judged by the call it repeats, see planAllows. One that cannot start says why itself.
  wait_for: (input) => waitedCall('wait_for', input) === null,
}

/** Every tool plan mode can use, with the check its input must pass. */
export const PLAN_TOOLS: ReadonlyMap<string, Check | null> = new Map<string, Check | null>([...ALWAYS.map((name) => [name, null] as const), ...Object.entries(SOMETIMES)])

/**
 * Whether plan mode lets this call run. Unknown tools and unclear input do not.
 * `readers` are the connected tools that count as reading (mcp.ts, ownTools.ts).
 */
export function planAllows(name: string, input: unknown, readers?: ReadonlySet<string>): boolean {
  if (savesElsewhere(input)) return false
  const waited = waitedCall(name, input)
  if (waited) return planAllows(waited.name, waited.input, readers)
  if (isMcpTool(name) || isOwnTool(name)) return readers?.has(name) ?? false
  const check = PLAN_TOOLS.get(name)
  if (check === undefined) return false
  if (check === null) return true
  const record = inputRecord(input)
  return record !== null && check(record)
}

/** The tools a plan mode request offers. */
export const planTools = (tools: ToolDef[], readers?: ReadonlySet<string>): ToolDef[] => tools.filter(({ function: { name } }) => PLAN_TOOLS.has(name) || (readers?.has(name) ?? false))

/** The tools of every other mode: there is no plan to approve there. */
export const withoutPlanTool = (tools: ToolDef[]): ToolDef[] => tools.filter((tool) => tool.function.name !== 'present_plan')

const HINTS: Record<string, string> = {
  run_command:
    'In plan mode run_command takes plain read-only commands inside the chat’s folder (ls, cat, rg, find, git status, git log, git diff…), one or a list, each with no pipes, redirection, variables, secrets or options that write. Use read_file, grep and find_files for the rest.',
  git: 'In plan mode git only shows things: no options that write a file or run a program, and no arguments that create, move or delete a branch, tag, remote or stash.',
  http_request: 'In plan mode only GET and HEAD requests are allowed.',
  wait_for: 'In plan mode wait_for repeats only calls that plan mode allows by themselves.',
  request_secret: 'Say in the plan which key or password the work needs; ask for it once the plan is approved.',
}

const MCP_HINT = 'In plan mode only the read-only tools of an MCP server run, and only when the person trusts that server for it in Plugins → MCP servers.'
const OWN_HINT = 'In plan mode only the reading actions of an own tool run, and only when the person trusts that tool for it in Plugins → Own tools and it needs no secret.'

/** What the model reads when it calls a tool plan mode refuses. */
export const planRefusal = (name: string, input?: unknown, readers?: ReadonlySet<string>): string =>
  savesElsewhere(input) && (PLAN_TOOLS.has(name) || readers?.has(name))
    ? `Plan mode is on, so a result may only be saved in the app's own folder: use output_file "auto" or a path under ${OUTPUTS_FOLDER}/.`
    : `Plan mode is on, so this ${name} call did not run: nothing may be changed until the person approves a plan. ${isMcpTool(name) ? `${MCP_HINT} ` : isOwnTool(name) ? `${OWN_HINT} ` : HINTS[name] ? `${HINTS[name]} ` : ''}Keep investigating with read-only tools, put this change in the plan, and call present_plan when it is ready. Do not look for a way around this.`

export const PLAN_PROMPT = `# Plan mode
Plan mode is on. The person wants a plan before any work: you must not change anything. No edits, no new files, no commands with effects, no installs, commits, messages or settings. This overrides every other instruction, including a request to start the work. Tools that change things are missing or refuse.

1. Investigate. Read the files the task touches and how they are used, search for existing code to reuse, and look things up on the web when it matters. Helpers you start are read-only too; use them for independent questions.
2. Ask with ask_questions when a decision belongs to the person and changes the plan: requirements, trade-offs, scope. Do not ask what the files can tell you, and do not ask there whether the plan is fine.
3. Call present_plan with a short title and the whole plan in Markdown. This is how the person approves: do not ask for approval in text, and do not repeat the plan in your answer.

A good plan is complete enough to carry out without more research and short enough to read at once: why the change is needed, the approach you recommend (one, not a menu), the files to change and what changes in each, existing code to reuse, and how to check that it works.

If the person only asks a question, or the task needs no changes, answer it and skip the plan. After present_plan, do exactly what its result says.`

// --- The decision --------------------------------------------------------

/** The body of POST /api/plans/:id, or null when it is not a decision. */
export function parsePlanDecision(body: unknown): { decision: PlanDecision; feedback: string } | null {
  const { decision, feedback } = inputRecord(body) ?? {}
  if (decision !== 'all' && decision !== 'auto' && decision !== 'ask' && decision !== 'keep') return null
  return { decision, feedback: typeof feedback === 'string' ? feedback.trim().slice(0, 4_000) : '' }
}

/** The result of present_plan, which is where the model learns what to do next. */
export function planDecisionForModel(decision: PlanDecision, feedback = ''): string {
  const note = feedback.trim()
  if (decision === 'keep') {
    return note
      ? `The person did not approve the plan yet. You are still in plan mode: change nothing. They asked for this:\n\n${note}\n\nRework the plan and call present_plan again.`
      : 'The person chose "Not now". You are still in plan mode: change nothing, and do not present the same plan again. End your reply with one short line saying the plan is ready when they are, and wait for them.'
  }
  const mode =
    decision === 'all'
      ? 'Plan mode is over and the chat is in Auto mode: nothing is asked.'
      : decision === 'auto'
      ? 'Plan mode is over and the chat is in Guarded mode: tools run without asking.'
      : 'Plan mode is over: the app now asks the person before each tool that changes something.'
  return `The person approved the plan. ${mode} The plan mode rules no longer apply. Carry out the plan now, in this reply, from the first step; for several steps keep a todo_write checklist.${note ? `\n\nThey added this, which wins over the plan:\n\n${note}` : ''}`
}
