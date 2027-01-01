// Options every tool call can carry: how long it may take, whether it runs in
// the background, and how many results a list returns. They are added to the
// tool schemas on the way to the model and taken off again before a tool runs,
// so the tools themselves know nothing about them.

import { outputFileOf } from '../shared/config'
import { isMcpTool } from '../shared/mcp'
import { isOwnTool } from '../shared/ownTools'
import type { ToolDef } from './tools'

export const FOREGROUND_MAX_MS = 600_000
export const BACKGROUND_MAX_MS = 7_200_000
/** wait_for costs nothing while it waits. */
const WAIT_MAX_MS = 86_400_000

/** Tools the app answers at once or that wait for the person: nothing to put in the background. */
export const NO_BACKGROUND = new Set([
  'run_python',
  'ask_questions',
  'request_secret',
  'list_secrets',
  'write_env_file',
  'create_own_tool',
  'update_own_tool',
  'delete_own_tool',
  'list_own_tools',
  'present_plan',
  'todo_write',
  'open_tools',
  'search_tools',
  'task_output',
  'task_stop',
  'list_tasks',
  'wait_subagent',
  'wait_for',
  'voice_settings',
  'send_message',
  'list_agents',
  // These only start or steer work that already runs on its own.
  'spawn_subagent',
  'spawn_history_researcher',
  'send_subagent_message',
  'resume_subagent',
  'stop_subagent',
  'list_subagents',
  'create_chats',
  'start_chat',
  'schedule_task',
  'list_schedules',
  'update_schedule',
  'delete_schedule',
])

/** Tools that answer from memory, where a deadline would mean nothing. */
const INSTANT = new Set(['list_secrets', 'list_own_tools', 'create_own_tool', 'update_own_tool', 'delete_own_tool', 'todo_write', 'open_tools', 'search_tools', 'task_stop', 'list_tasks', 'send_message', 'list_agents'])

/** Tools the reply answers itself. Their answer is the point, so there is nothing to put in a file. */
const DIRECT = new Set(['ask_questions', 'request_secret', 'list_secrets', 'write_env_file', 'create_own_tool', 'update_own_tool', 'delete_own_tool', 'list_own_tools', 'present_plan', 'todo_write', 'open_tools', 'search_tools', 'wait_for'])

/** Tools that return a list, with the parameter that already limits it ('' when there is none). */
export const LIST_TOOLS: Record<string, string> = {
  list_files: 'limit',
  find_files: 'limit',
  code_outline: 'limit',
  grep: 'max_results',
  web_search: 'max_results',
  web_find: 'max_results',
  web_snapshot: 'max_elements',
  web_console: 'limit',
  browser_snapshot: 'max_elements',
  browser_tabs: 'limit',
  image_bbox: 'max',
  computer_use_windows: 'limit',
  computer_use_ocr: 'max_items',
  read_history: 'limit',
  search_chats: 'limit',
  read_chat: 'limit',
  chat_usage: 'limit',
  list_chats: 'limit',
  list_notes: '',
  list_skills: '',
  list_projects: '',
  list_models: '',
  list_prompt_queue: '',
  terminal_list: '',
  artifact_list: '',
  process_list: '',
}

/** Tools that enforce timeout_seconds themselves: they get the value too. */
export const OWN_TIMEOUT = new Set(['run_command', 'wait_for_http', 'wait_subagent', 'task_output'])
/** An own tool stops itself at the limit in its definition; this only waits longer than any of them. */
const OWN_TOOL_WAIT = FOREGROUND_MAX_MS + 5_000
/** The limit a call gave an own tool, or undefined for the tool's own. */
export const ownToolLimit = (timeoutMs: number): number | undefined => (timeoutMs === OWN_TOOL_WAIT || timeoutMs === BACKGROUND_MAX_MS ? undefined : Math.min(FOREGROUND_MAX_MS, timeoutMs))

const DEFAULTS: Record<string, number> = {
  run_command: 30_000,
  wait_for_http: 30_000,
  wait_subagent: 60_000,
  wait_for: BACKGROUND_MAX_MS,
  task_output: 30_000,
  ask_questions: FOREGROUND_MAX_MS,
  request_secret: FOREGROUND_MAX_MS,
  present_plan: FOREGROUND_MAX_MS,
  generate_image: 240_000,
  decide: 300_000,
  transcribe_audio: 240_000,
  speak: 240_000,
  image_bbox: 330_000,
  image_ocr: 240_000,
  fetch_url: 150_000,
  http_request: 150_000,
  download_file: 150_000,
  web_search: 150_000,
  terminal_read: 45_000,
  run_python: 120_000,
}

/** How long a tool may take when the call does not say. */
export const defaultTimeoutMs = (name: string): number =>
  DEFAULTS[name] ?? (isOwnTool(name) ? OWN_TOOL_WAIT : isMcpTool(name) ? 60_000 : name.startsWith('computer_use_') ? 330_000 : name.startsWith('browser_') ? 45_000 : 35_000)

/** An own tool's parameter with the name of an option goes by this until the tool gets it. No parameter can be called so. */
const THEIRS = '@'
const OPTIONS = ['run_in_background', 'timeout_seconds', 'max_results', 'output_file']
/** The input of an own tool's action with those `parameters`: a name that means both is the tool's. */
export const keepTheirs = (input: unknown, parameters: { name: string }[]): unknown =>
  input && typeof input === 'object' && !Array.isArray(input)
    ? Object.fromEntries(Object.entries(input).map(([key, value]) => [OPTIONS.includes(key) && parameters.some((entry) => entry.name === key) ? THEIRS + key : key, value]))
    : input
/** A parameter's own name, without the mark keepTheirs put on it. Any other key with an @ is what the model wrote. */
export const theirName = (key: string): string => (OPTIONS.some((option) => key === THEIRS + option) ? key.slice(THEIRS.length) : key)
/** The same input with the tool's own names. */
export const giveTheirs = (input: unknown): unknown =>
  input && typeof input === 'object' && !Array.isArray(input) ? Object.fromEntries(Object.entries(input).map(([key, value]) => [theirName(key), value])) : input

export function withCallOptions(defs: ToolDef[]): ToolDef[] {
  return defs.map((tool) => {
    const { name, parameters } = tool.function
    const own = (parameters.properties ?? {}) as Record<string, unknown>
    const added: Record<string, unknown> = {}
    if (name in LIST_TOOLS && !own.max_results) added.max_results = { type: 'integer', description: 'How many results to return.' }
    if (!INSTANT.has(name) && !own.timeout_seconds) added.timeout_seconds = { type: 'integer', description: 'Give up after this many seconds (max 600; 7200 in the background).' }
    const theirs = (option: string) => isOwnTool(name) && Object.hasOwn(own, option)
    if (!NO_BACKGROUND.has(name) && !theirs('run_in_background')) {
      added.run_in_background = { type: 'boolean', description: 'Return at once and keep working; you are notified when it finishes.' }
    }
    if (!DIRECT.has(name) && !theirs('output_file')) {
      added.output_file = { type: 'string', description: 'Save the whole result to this file and get only its path back ("auto" picks a name).' }
    }
    if (!Object.keys(added).length) return tool
    return { ...tool, function: { ...tool.function, parameters: { ...parameters, properties: { ...own, ...added } } } }
  })
}

export type CallOptions = {
  /** The tool's own input, without the options. */
  input: unknown
  timeoutMs: number
  background: boolean
  maxResults: number | null
  /** Where the result goes instead of the answer: a path, 'auto', or null. */
  outputFile: string | null
}

const numeric = (value: unknown): number | null => {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

export function readCallOptions(name: string, input: unknown): CallOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { input, timeoutMs: defaultTimeoutMs(name), background: false, maxResults: null, outputFile: null }
  }
  const { run_in_background, timeout_seconds, max_results, output_file, ...rest } = input as Record<string, unknown>
  const own: Record<string, unknown> = rest
  const background = run_in_background === true && !NO_BACKGROUND.has(name)
  const asked = numeric(timeout_seconds)
  const timeoutMs =
    asked !== null && asked > 0
      ? Math.min(name === 'wait_for' ? WAIT_MAX_MS : background ? BACKGROUND_MAX_MS : FOREGROUND_MAX_MS, Math.max(1_000, Math.round(asked * 1_000)))
      : background
        ? BACKGROUND_MAX_MS
        : defaultTimeoutMs(name)
  if (OWN_TIMEOUT.has(name) && timeout_seconds !== undefined) own.timeout_seconds = Math.round(timeoutMs / 1_000)

  const results = numeric(max_results)
  const maxResults = name in LIST_TOOLS && results !== null ? Math.max(1, Math.round(results)) : null
  const param = LIST_TOOLS[name]
  if (param && maxResults !== null) own[param] = maxResults
  return { input: own, timeoutMs, background, maxResults, outputFile: outputFileOf({ output_file }) }
}

/** Keeps a list's heading line and its first `max` lines. */
export function capLines(output: string, max: number): string {
  const lines = output.split('\n')
  const more = lines.length - 1 - max
  if (more <= 0) return output
  return [...lines.slice(0, max + 1), `(${more} more line${more === 1 ? '' : 's'} not shown; raise max_results to see ${more === 1 ? 'it' : 'them'})`].join('\n')
}
