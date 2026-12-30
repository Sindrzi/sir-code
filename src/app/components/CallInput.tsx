// All of what a tool call is given, on the cards that ask for a yes. A field
// is never left out: what the card does not know it shows under its own name.

import { Fragment } from 'react'

import { readCommands, type CommandMode } from '../../shared/commandList'
import { outputFileOf } from '../../shared/config'
import { mcpNames } from '../../shared/mcp'
import { isOwnTool } from '../../shared/ownTools'
import { isProse, shownLine } from '../../shared/shownText'
import { ownToolLimit, readCallOptions, theirName } from '../../worker/callOptions'
import { CallText, type CallPart } from './CallText'

const written = (value: unknown): string => (typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? ''))
const given = (value: unknown) => value !== undefined
const listed = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string')

const ORDER: Record<CommandMode, string> = {
  stop_on_error: 'One after another, until one fails',
  continue: 'One after another, even when one fails',
  parallel: 'All at the same time',
}
/** What a call is about, before its other fields. */
const FIRST = ['command', 'input', 'code', 'method', 'url', 'path', 'from', 'to', 'id', 'message', 'task', 'prompt', 'content', 'text']

type Fact = { label: string; text: string }

/** The options every call can carry, as they are applied and not only as they were asked for. */
function optionFacts(tool: string, input: Record<string, unknown>): Fact[] {
  const { output_file: file, run_in_background: background, timeout_seconds: asked } = input
  const { timeoutMs, background: applied } = readCallOptions(tool, input)
  const limitMs = isOwnTool(tool) ? ownToolLimit(timeoutMs) : timeoutMs
  const seconds = limitMs === undefined ? null : Math.round(limitMs / 1_000)
  return [
    ...(given(file) ? [{ label: 'Result goes to', text: shownLine(outputFileOf(input) ?? written(file)) }] : []),
    ...(given(background) ? [{ label: 'In the background', text: applied ? 'Yes' : 'No' }] : []),
    ...(given(asked) ? [{ label: 'Time limit', text: `${seconds === null ? 'The limit of the tool itself' : `${seconds} seconds`}${Number(asked) === seconds ? '' : ` (${shownLine(written(asked))} asked for)`}` }] : []),
  ]
}

function read(tool: string, input: unknown): { facts: Fact[]; parts: CallPart[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { facts: [], parts: given(input) && input !== null ? [{ text: written(input) }] : [] }
  const { output_file, run_in_background, timeout_seconds, ...fields } = input as Record<string, unknown>
  const options = optionFacts(tool, input as Record<string, unknown>)
  const connected = isOwnTool(tool) || mcpNames(tool) !== null

  if (tool === 'run_command') {
    const call = readCommands(input)
    // It cannot run, so nothing in it is singled out.
    if ('error' in call) return { facts: [], parts: [{ text: written(input) }] }
    const { cwd, secrets } = fields
    const several = call.commands.length > 1
    const told = ['command', 'commands', 'cwd', 'secrets', ...(several ? ['mode'] : [])]
    return {
      facts: [
        ...(given(cwd) ? [{ label: 'Folder', text: shownLine(written(cwd)) }] : []),
        ...(several ? [{ label: 'Order', text: ORDER[call.mode] }] : []),
        ...options,
        ...secretFacts(secrets),
        // Named by the call itself, so marked apart from the names above.
        ...Object.entries(fields)
          .filter(([key, value]) => given(value) && !told.includes(key))
          .map(([key, value]) => ({ label: `Field “${shownLine(key)}”`, text: written(value) })),
      ],
      parts: call.commands.map((text, index) => ({ text, ...(several ? { label: String(index + 1) } : {}) })),
    }
  }

  // Only the app's own tools mean the person's secrets by it.
  const { secrets, ...others } = fields
  const shown = connected ? fields : others
  const lead: CallPart[] = []
  if (tool === 'git' && typeof shown.subcommand === 'string' && (shown.args === undefined || listed(shown.args))) {
    // An argument with a space in it is still one argument.
    lead.push({ text: ['git', shown.subcommand, ...(shown.args ?? []).map((arg) => (/^[^\s"']+$/.test(arg) ? arg : JSON.stringify(arg)))].join(' ') })
    delete shown.subcommand
    delete shown.args
  }
  const keys = [...FIRST.filter((key) => Object.hasOwn(shown, key)), ...Object.keys(shown).filter((key) => !FIRST.includes(key))]
  return {
    facts: [...options, ...(connected ? [] : secretFacts(secrets))],
    parts: [
      ...lead,
      ...keys
        .filter((key) => given(shown[key]))
        .map((key) => ({ label: isOwnTool(tool) ? theirName(key) : key, text: written(shown[key]), prose: isProse(tool, key) })),
    ],
  }
}

/** The names of the secrets a call asks for; the call never holds their values. */
const secretFacts = (secrets: unknown): Fact[] => (!given(secrets) || (listed(secrets) && !secrets.length) ? [] : [{ label: 'Secrets', text: shownLine(listed(secrets) ? secrets.join(', ') : written(secrets)) }])

export function CallInput({ tool, input, outside }: { tool: string; input: unknown; /** The path outside the chat's folder that the question is about. */ outside?: string }) {
  const { facts, parts } = read(tool, input)
  if (outside !== undefined) facts.unshift({ label: 'Path outside', text: shownLine(outside) })
  return (
    <>
      {facts.length > 0 && (
        <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[12.5px] leading-relaxed">
          {facts.map(({ label, text }, index) => (
            <Fragment key={index}>
              <dt className="max-w-32 text-muted [overflow-wrap:anywhere]">{label}</dt>
              <dd className="min-w-0">
                <CallText parts={[{ text }]} rows={4} className="font-mono" />
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
      {parts.length > 0 && <CallText call parts={parts} rows={12} className="mb-1.5 mt-1.5 box-content rounded-control bg-surface-2 px-2.5 py-2 font-mono text-[12.5px] text-fg" />}
    </>
  )
}
