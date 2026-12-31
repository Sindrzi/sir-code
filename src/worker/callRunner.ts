// Runs one tool call with the options every call may carry: a deadline, the
// background, and a result cap. The chat and the helpers share it, so work
// moves to the background the same way in both.

import { extendCommand, followCommand, outcomeResult, startCommand, startTask, stopCommand, trackTask, type TaskTarget } from './backgroundTasks'
import { BACKGROUND_MAX_MS, capLines, LIST_TOOLS, OWN_TIMEOUT, readCallOptions } from './callOptions'
import { commandProblem, commandsOf, commandText } from '../shared/commandList'
import { OUTPUTS_FOLDER } from '../shared/config'
import { isOwnTool } from '../shared/ownTools'
import type { CheckpointRef } from './checkpoints'
import { id } from './db'
import { commandReads } from './planMode'
import type { SecretUse } from './secrets'
import { saveSideUsage } from './sideUsage'
import type { AllowOutside, ToolOutcome } from './tools'
import { runWait } from './waiting'

type Watch = {
  timeoutMs: number
  /** The person moved this call to the background. */
  detached: () => boolean
  /** The reply was stopped. */
  stopped: () => boolean
  /** Held for the person's permission; that time is not the tool's. */
  paused: () => boolean
  poll?: number
}

export type Raced<T> = { kind: 'done'; value: T } | { kind: 'detached' } | { kind: 'timeout' } | { kind: 'stopped' }

/** Waits for work, unless it is moved away, stopped or out of time. The work itself goes on. */
export async function raceDetach<T>(work: Promise<T>, watch: Watch): Promise<Raced<T>> {
  const done = work.then((value): Raced<T> => ({ kind: 'done', value }))
  // Whoever takes the work over handles its failure; without this a late one
  // would be reported as unhandled.
  done.catch(() => {})
  const poll = watch.poll ?? 200
  let used = 0
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const from = Date.now()
    const tick = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), Math.min(poll, Math.max(1, watch.timeoutMs - used)))
    })
    const first = await Promise.race([done, tick]).finally(() => clearTimeout(timer))
    if (first) return first
    if (watch.stopped()) return { kind: 'stopped' }
    if (watch.detached()) return { kind: 'detached' }
    if (!watch.paused()) used += Date.now() - from
    if (used >= watch.timeoutMs) return { kind: 'timeout' }
  }
}

export type CallHost = {
  target: TaskTarget
  /** The chat's folder; none means the whole computer. */
  folder: string | null
  stopped: () => boolean
  paused: () => boolean
  detached: () => boolean
  /** Whether the call can be moved to the background from now on. */
  setDetachable: (value: boolean) => void
  /** The secrets this call may use. */
  secretUse?: SecretUse
  /** The reply a command's file changes are undone with. */
  checkpoint?: CheckpointRef
  /** Runs any tool but run_command. `full` asks for the result without the usual cuts. `released` turns true once nobody waits for it. `saving` marks the app's own copy of a result. `callId` is what an own tool is stopped by. `asIs` is the call as it came, for a question about it. `allowed` keeps the person's yes to a path outside for a call that is repeated. */
  exec: (name: string, input: unknown, opts: { timeoutMs: number; released: () => boolean; full?: boolean; saving?: boolean; callId?: string; asIs?: unknown; allowed?: { outside?: AllowOutside } }) => Promise<ToolOutcome>
  /** Whether the call was judged in Auto, which asks about a path outside the folder only where the app's own keys could be. */
  auto: boolean
  /** Asks the person about a path outside the folder, with the call as it came. */
  askOutside: (path: string, input: unknown, keys: boolean) => Promise<OutsideAnswer>
}

/** What the call may do now, or what the model is told. 'auto' when the mode changed to Auto while the card was open. */
export type OutsideAnswer = { allow: true | 'auto' } | { refusal: string }

/** Calls that end by themselves when released: their work is a task already. */
const WAITS = new Set(['wait_subagent'])

const started = (taskId: string, moved: boolean, logPath?: string | null) =>
  [
    `${moved ? 'Moved to the background by the person' : 'Started in the background'} (task id ${taskId}). You will be notified when it finishes.`,
    ...(logPath ? [`Output: ${logPath}`] : []),
  ].join('\n')

const seconds = (ms: number) => `${Math.round(ms / 1000)} seconds`

/** A structured result longer than this goes to a file without being asked. */
const LONG_RESULT = 12_000

/** Puts a result in a file when the call asked for that, and says where it is. */
async function saveOutcome(host: CallHost, name: string, outputFile: string | null, outcome: ToolOutcome, released: () => boolean): Promise<ToolOutcome> {
  if (outcome.error) return outcome
  const { file, ...rest } = outcome
  const text = outcome.output ?? 'Done.'
  if (!outputFile && !(file && text.length > LONG_RESULT)) return rest
  const stamp = `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${id().slice(0, 4)}`
  const path = outputFile && outputFile !== 'auto' ? outputFile : `${OUTPUTS_FOLDER}/${name}-${stamp}.${file?.extension ?? 'txt'}`
  const saved = await host.exec('write_file', { path, content: file?.text ?? text, overwrite: true }, { timeoutMs: 60_000, released, saving: true })
  if (saved.error) return { ...rest, output: `${text}\n\n(Not saved to ${path}: ${saved.error})` }
  // How a command ended matters even when its output does not.
  return { ...rest, output: [`Result saved, not shown. ${saved.output ?? path}`, file?.summary].filter(Boolean).join('\n') }
}

/** Adds what a call to another model cost to the chat. */
async function countSpent({ db, owner, conversationId }: TaskTarget, name: string, { spent }: ToolOutcome): Promise<void> {
  if (!spent) return
  await saveSideUsage(db, owner, { id: id(), conversationId, kind: 'decision', title: name, model: spent.model }, { prompt: spent.tokens, completion: 0 }, spent.cost, spent.requests).catch((error) =>
    console.error('Could not save what a tool spent', error),
  )
}

/** Runs one call; `backgrounded` says a task goes on after it. */
export async function runCall(host: CallHost, name: string, rawInput: unknown): Promise<ToolOutcome & { backgrounded?: boolean }> {
  const options = readCallOptions(name, rawInput)
  if (name === 'run_command') return runCommandCall(host, rawInput, options)
  if (name === 'wait_for') return runWait(host, rawInput, options.timeoutMs)
  const { target } = host
  const { input, timeoutMs, background } = options

  let released = background
  const callId = isOwnTool(name) ? crypto.randomUUID() : undefined
  const task = () => startTask(target, { kind: 'tool', title: name, tool: name, refId: callId })
  const cap = (outcome: ToolOutcome): ToolOutcome =>
    options.maxResults !== null && LIST_TOOLS[name] === '' && outcome.output ? { ...outcome, output: capLines(outcome.output, options.maxResults) } : outcome
  const work = host.exec(name, input, { timeoutMs, released: () => released, full: options.outputFile !== null, asIs: rawInput, ...(callId ? { callId } : {}) }).then(async (outcome) => {
    await countSpent(target, name, outcome)
    return saveOutcome(host, name, options.outputFile, cap(outcome), () => released)
  })

  if (background) {
    work.catch(() => {})
    const record = await task()
    trackTask(target, record.id, work.then((outcome) => outcomeResult(outcome)))
    return { output: started(record.id, false), backgrounded: true }
  }

  host.setDetachable(true)
  // A tool that keeps its own time gets a little longer to say how it went.
  const raced = await raceDetach(work, {
    timeoutMs: OWN_TIMEOUT.has(name) || isOwnTool(name) ? timeoutMs + 15_000 : timeoutMs,
    detached: host.detached,
    stopped: host.stopped,
    paused: host.paused,
  }).finally(() => host.setDetachable(false))
  released = true
  if (raced.kind === 'done') return raced.value
  if (raced.kind === 'stopped') return { error: 'The reply was stopped while this ran.' }
  if (raced.kind === 'timeout') return { error: `${name} did not finish within ${seconds(timeoutMs)}. It may still be going; try a longer timeout_seconds or run_in_background.` }
  if (WAITS.has(name)) return { output: 'The person moved this wait to the background: stop waiting and go on. You will be notified when it finishes.', backgrounded: true }
  const record = await task()
  trackTask(target, record.id, work.then((outcome) => outcomeResult(outcome)))
  return { output: started(record.id, true), backgrounded: true }
}

async function runCommandCall(host: CallHost, rawInput: unknown, { input, timeoutMs, background, outputFile }: ReturnType<typeof readCallOptions>): Promise<ToolOutcome & { backgrounded?: boolean }> {
  const problem = commandProblem(input)
  if (problem) return { error: problem }
  const commands = commandsOf(input)
  const { target, folder } = host
  const { env } = target
  const begin = (allowOutside: AllowOutside) => startCommand(env, input, folder ?? undefined, { chat: target.conversationId, timeoutMs, keep: background, allowOutside, full: outputFile !== null, ...(host.secretUse ? { secretUse: host.secretUse } : {}), ...(host.checkpoint ? { checkpoint: host.checkpoint, reads: commands.every(commandReads) } : {}) })
  let allow: AllowOutside = (!folder || host.auto) && 'auto'
  let command = await begin(allow)
  while ('outside' in command) {
    if (allow === true) return { error: `That path is still outside this chat's folder: ${command.outside}.` }
    const answer = await host.askOutside(command.outside, rawInput, command.keys === true)
    if ('refusal' in answer) return { error: answer.refusal }
    allow = answer.allow
    command = await begin(allow)
  }
  if ('error' in command) return { error: command.error }
  const { id: commandId, logPath } = command
  let released = background
  const run = async () => {
    const result = await followCommand(env, commandId)
    if (!outputFile) return result
    // A list says how each command ended in its first line, a single command in its last.
    const summary = commands.length > 1 ? result.output.split('\n', 1)[0] : result.output.slice(result.output.lastIndexOf('\n') + 1)
    const { output = '' } = await saveOutcome(host, 'run_command', outputFile, { output: result.output, file: { text: result.output, extension: 'txt', summary } }, () => released)
    return { ...result, output }
  }
  const follow = async (moved: boolean, work = run()) => {
    const record = await startTask(target, { kind: 'command', title: commandText(commands), tool: 'run_command', refId: commandId, logPath })
    trackTask(target, record.id, work)
    return { output: started(record.id, moved, logPath), backgrounded: true }
  }
  if (background) return follow(false)

  const work = run()
  host.setDetachable(true)
  // The service enforces the deadline; this one only covers a lost service.
  const raced = await raceDetach(work, { timeoutMs: timeoutMs + 15_000, detached: host.detached, stopped: host.stopped, paused: () => false }).finally(() =>
    host.setDetachable(false),
  )
  if (raced.kind === 'done') return { output: raced.value.output }
  released = true
  if (raced.kind === 'detached') {
    await extendCommand(env, commandId, BACKGROUND_MAX_MS)
    return follow(true, work)
  }
  await stopCommand(env, commandId)
  return { error: raced.kind === 'stopped' ? 'The reply was stopped, and the command with it.' : `The command did not finish within ${seconds(timeoutMs)}.` }
}

