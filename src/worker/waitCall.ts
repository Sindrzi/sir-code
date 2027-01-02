// What a wait_for call waits for. It is read here once: the permission checks
// judge the call that is repeated (`waitedCall`), and waiting.ts repeats
// exactly that one.

import { commandProblem, commandsOf } from '../shared/commandList'
import { isMcpTool } from '../shared/mcp'
import { isOwnTool } from '../shared/ownTools'
import { inputRecord } from '../shared/plan'

/** The app's own tools a wait may repeat: they look at something and cost nothing. git and http_request only as far as they read. */
export const LOOKS = [
  'run_command', 'git', 'list_files', 'find_files', 'json_query', 'grep', 'fetch_url', 'http_request', 'port_check', 'system_info', 'process_list', 'clipboard_read',
  'terminal_read', 'web_info', 'web_find', 'web_text', 'web_get', 'web_console', 'browser_text', 'computer_use_windows',
] as const

export const FILE_EVENTS = ['created', 'changed', 'deleted', 'new_line', 'matches'] as const
export const CALL_EVENTS = ['matches', 'not_matches', 'changed', 'succeeds', 'fails'] as const
export type WaitEvent = (typeof FILE_EVENTS)[number] | (typeof CALL_EVENTS)[number]

export type Wait = {
  /** What the agent waits for, in a few words. */
  what: string
  /** A file or folder; '' when a call is repeated. */
  path: string
  /** The call that is repeated, or for a path the one that asks for the same access. */
  call: { name: string; input: Record<string, unknown> }
  until: WaitEvent
  pattern: string
  everyMs: number
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

export function readWait(input: unknown): Wait | { error: string } {
  const record = inputRecord(input)
  if (!record) return { error: 'wait_for needs a path to watch, or a tool with its input to repeat.' }
  const [path, tool, pattern] = [text(record.path), text(record.tool), text(record.pattern)]
  if (Boolean(path) === Boolean(tool)) return { error: 'Give wait_for either a path to watch, or a tool with its input to repeat.' }

  const connected = isMcpTool(tool) || isOwnTool(tool)
  if (tool && !connected && !(LOOKS as readonly string[]).includes(tool)) return { error: `wait_for cannot repeat ${tool.slice(0, 60)}. It takes a tool that only looks: ${LOOKS.join(', ')}, or a tool of a connector.${/^(read_|file_info)/.test(tool) ? ' To watch a file, give its path.' : ''}` }
  const given = inputRecord(record.input)
  if (!given) return { error: `input must be an object with the input of ${tool}.` }
  const { run_in_background, output_file, timeout_seconds, ...plain } = given
  const call = path ? { name: 'file_info', input: { path } } : { name: tool, input: connected ? given : plain }
  if (tool === 'run_command' && (commandProblem(plain) !== null || commandsOf(plain).length !== 1)) return { error: 'To wait on run_command, give one command in its input.' }

  const events: readonly string[] = path ? FILE_EVENTS : CALL_EVENTS
  const until = text(record.until) || (pattern ? 'matches' : 'changed')
  if (!events.includes(until)) return { error: `For a ${path ? 'path' : 'tool'}, until is one of: ${events.join(', ')}.` }
  if (['matches', 'not_matches', 'new_line'].includes(until)) {
    if (!pattern) return { error: `until "${until}" needs a pattern.` }
    if (pattern.length > 500) return { error: 'The pattern is too long: 500 characters at most.' }
    try {
      new RegExp(pattern, 'im')
    } catch {
      return { error: 'The pattern is not a valid regular expression.' }
    }
  }
  const every = Number(record.every_seconds)
  return {
    what: text(record.what).replace(/\s+/g, ' ').slice(0, 200) || (path ? `${path}: ${until}` : `${tool}: ${until}`),
    path,
    call,
    until: until as WaitEvent,
    pattern,
    everyMs: (Number.isFinite(every) && every > 0 ? Math.min(3_600, Math.max(path ? 1 : 2, every)) : path ? 2 : 5) * 1_000,
  }
}

/** The call a wait repeats, which is what its permission is about. Null for any other tool, and for a wait that cannot start. */
export function waitedCall(name: string, input: unknown): Wait['call'] | null {
  if (name !== 'wait_for') return null
  const wait = readWait(input)
  return 'error' in wait ? null : wait.call
}
