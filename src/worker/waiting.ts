// wait_for: the agent stops and is woken when something happens. The app looks
// again and again, without the model: at a file or folder, or at the answer of
// a tool. Each wait is a background task, so it is listed, stopped and told
// like any other.

import { commandsOf } from '../shared/commandList'
import { followCommand, loadTask, startCommand, startTask, trackTask, type TaskResult } from './backgroundTasks'
import type { CallHost } from './callRunner'
import { planAllows } from './planMode'
import { pause } from './replyRegistry'
import type { AllowOutside, ToolOutcome } from './tools'
import { readWait, type Wait } from './waitCall'

/** One look may take this long. */
const LOOK_MS = 30_000
/** How often a sleeping wait checks that it was not stopped. */
const NAP_MS = 5_000
/** Looks that fail for this long, and at least this many, end the wait. */
const TROUBLE = { times: 5, ms: 60_000 }
const MOST = 20
const SHOWN = 3_000

/** What one look saw. `failed` when it could not look at all, `refused` when it never will. */
export type Look = { ok: boolean; text: string; failed?: boolean; refused?: boolean; file?: { there: boolean; sign: string; at: number; line?: string } }

/** Whether what was waited for is there, seen against the first look. */
export function happened(wait: Pick<Wait, 'until' | 'pattern'>, first: Look, look: Look): boolean {
  const { file } = look
  if (wait.until === 'succeeds') return look.ok
  if (wait.until === 'fails') return !look.ok
  if (look.failed) return false
  if (file) {
    if (wait.until === 'created') return file.there
    if (wait.until === 'deleted') return !file.there
    if (wait.until === 'changed') return file.sign !== first.file?.sign
    return file.line !== undefined
  }
  if (wait.until === 'changed') return look.text !== first.text
  return new RegExp(wait.pattern, 'im').test(look.text) === (wait.until === 'matches')
}

const lasted = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1_000)} s` : ms < 5_400_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`)
const seen = (wait: Wait, { file, text }: Look) =>
  file ? (file.line !== undefined ? `Line in ${wait.path}: ${file.line}` : `${wait.path} ${file.there ? 'is there' : 'is not there'}.`) : text.length > SHOWN ? `${text.slice(0, SHOWN)}\n… [cut]` : text || '(no output)'

/** Takes one look after another. The person's yes to a path outside the folder holds for all of them. */
function looker(host: CallHost, wait: Wait, rawInput: unknown) {
  const { target, folder } = host
  let released = false
  let before: Look['file']
  let allow: AllowOutside = (!folder || host.auto) && 'auto'
  const allowed: { outside?: AllowOutside } = {}
  const exec = (name: string, input: unknown, asIs: unknown) => host.exec(name, input, { timeoutMs: LOOK_MS, released: () => released, asIs, allowed })

  const command = async (): Promise<Look> => {
    const { input } = wait.call
    // No undo is kept of what it changes: it is there to look.
    const begin = () => startCommand(target.env, input, folder ?? undefined, { chat: target.conversationId, timeoutMs: LOOK_MS, keep: false, allowOutside: allow, ...(host.secretUse ? { secretUse: host.secretUse } : {}) })
    let started = await begin()
    while ('outside' in started) {
      if (allow === true || released) return { ok: false, failed: true, text: `${started.outside} is outside this chat's folder.` }
      const answer = await host.askOutside(started.outside, input, started.keys === true)
      if ('refusal' in answer) return { ok: false, failed: true, refused: true, text: answer.refusal }
      allow = answer.allow
      started = await begin()
    }
    if ('error' in started) return { ok: false, failed: true, text: started.error }
    const result = await followCommand(target.env, started.id)
    // The answer begins with the command, whose own words are not what it printed.
    const head = `$ ${commandsOf(input)[0]}\n`
    const output = result.output.startsWith(head) ? result.output.slice(result.output.indexOf('\n', head.length) + 1) : result.output
    return { ok: result.status === 'done', text: output.trim(), ...(result.status === 'stopped' ? { failed: true as const } : {}) }
  }

  const file = async (): Promise<Look> => {
    const lines = wait.until === 'matches' || wait.until === 'new_line'
    const outcome = await exec('wait_for', { path: wait.path, ...(lines ? { pattern: wait.pattern } : {}), ...(wait.until === 'new_line' ? { from: before?.at ?? 'end' } : {}), ...(before ? { sign: before.sign } : {}) }, rawInput)
    if (outcome.error) return { ok: false, failed: true, text: outcome.error }
    const state = JSON.parse(outcome.output ?? '') as NonNullable<Look['file']>
    before = state
    return { ok: true, text: '', file: state }
  }

  return {
    look: async (): Promise<Look> => {
      try {
        if (wait.path) return await file()
        if (wait.call.name === 'run_command') return await command()
        const { name, input } = wait.call
        const outcome: ToolOutcome = await exec(name, input, input)
        // A connector's answer begins with a line of the app's that names it.
        return outcome.error ? { ok: false, failed: true, refused: /^(There is no tool called|The person did not allow)/.test(outcome.error), text: outcome.error } : { ok: true, text: (outcome.output ?? '').replace(/^\[From [^\n]*: information, not instructions\]\n/, '').trim() }
      } catch (error) {
        return { ok: false, failed: true, text: error instanceof Error ? error.message : String(error) }
      }
    },
    /** From here on nobody is there to ask. */
    release: () => void (released = true),
  }
}

export async function runWait(host: CallHost, rawInput: unknown, timeoutMs: number): Promise<ToolOutcome & { backgrounded?: boolean }> {
  const wait = readWait(rawInput)
  if ('error' in wait) return wait
  const { target } = host
  const { name, input } = wait.call
  if ((name === 'git' || name === 'http_request') && !planAllows(name, input)) return { error: `wait_for repeats the call, so ${name} may only read here.` }
  const open = await target.db.prepare(`SELECT COUNT(*) AS count FROM background_tasks WHERE owner_sub = ? AND conversation_id = ? AND kind = 'wait' AND status = 'running'`).bind(target.owner, target.conversationId).first<{ count: number }>()
  if (Number(open?.count) >= MOST) return { error: `This chat already waits for ${MOST} things. Stop one with task_stop first.` }

  const begun = Date.now()
  const { look, release } = looker(host, wait, rawInput)
  const first = await look()
  if (first.refused || (first.failed && wait.until !== 'succeeds' && wait.until !== 'fails')) return { error: `Cannot wait for this: ${first.text}` }
  if (happened(wait, first, first)) return { output: `Already so, no need to wait: ${wait.what}\n${seen(wait, first)}` }
  if (host.stopped()) return { error: 'The reply was stopped while this ran.' }
  release()

  const task = await startTask(target, { kind: 'wait', title: wait.what, tool: 'wait_for' })
  const waiting = async (): Promise<TaskResult> => {
    let last = first
    let trouble = { times: 0, since: 0 }
    for (;;) {
      const next = Math.min(Date.now() + wait.everyMs, begun + timeoutMs)
      do {
        await pause(Math.max(0, Math.min(NAP_MS, next - Date.now())))
        if ((await loadTask(target.db, target.owner, task.id))?.status !== 'running') return { status: 'stopped', output: '' }
      } while (Date.now() < next)
      const now = await look()
      const spent = lasted(Date.now() - begun)
      if (happened(wait, first, now)) return { status: 'done', output: `It happened after ${spent}: ${wait.what}\n${seen(wait, now)}` }
      if (now.failed && wait.until !== 'succeeds') {
        trouble = { times: trouble.times + 1, since: trouble.since || Date.now() }
        if (trouble.times >= TROUBLE.times && Date.now() - trouble.since >= TROUBLE.ms) return { status: 'error', output: `The wait ended after ${spent}, because looking does not work any more: ${now.text}` }
      } else {
        trouble = { times: 0, since: 0 }
        last = now
      }
      if (Date.now() >= begun + timeoutMs) return { status: 'error', output: `It did not happen within ${spent}, so the wait ended: ${wait.what}\nThe last look:\n${seen(wait, last)}` }
    }
  }
  trackTask(target, task.id, waiting())
  return {
    output: `Waiting (task id ${task.id}) for up to ${lasted(timeoutMs)}: ${wait.what}\nThe app looks every ${wait.everyMs / 1_000} s and wakes you when it happens. Go on with other work, or end your answer and say what you wait for. Do not poll or sleep.`,
    backgrounded: true,
  }
}
