// What the play buttons in a chat started. It is kept here and not in a card, so
// a backend goes on while another chat is on screen.

import { useSyncExternalStore } from 'react'

import { fileKind } from '../../shared/fileKinds'
import { desktop, type ServerPlan } from './desktop'
import { runCommand } from './runFile'

export type FileRun = {
  state: 'starting' | 'running' | 'ended'
  /** Null when it was stopped, or never started. */
  code: number | null
  stopped: boolean
  output: string
  /** The address of the server it printed. */
  url: string | null
}

const MOST = 200_000
const SERVER = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?(?:\/[^\s"'<>]*)?/i
// eslint-disable-next-line no-control-regex
const COLOURS = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g

/** The colour codes of a terminal mean nothing here, and \r writes over the line, as progress bars do. */
export const plainOutput = (text: string) =>
  text
    .replace(COLOURS, '')
    .replace(/\r\n/g, '\n')
    .replace(/[^\n]*\r(?!$)/g, '')

export const serverIn = (output: string): string | null => SERVER.exec(output.replace(COLOURS, ''))?.[0].replace(/0\.0\.0\.0|\[::1?\]/, 'localhost').replace(/[.,;:)]+$/, '') ?? null

const runs = new Map<string, FileRun & { id: string | null }>()
const listeners = new Set<() => void>()
let listening = false

const change = (path: string, changes: Partial<FileRun & { id: string | null }>) => {
  const before = runs.get(path)
  if (!before) return
  runs.set(path, { ...before, ...changes })
  for (const listener of listeners) listener()
}

/** What comes before the id of a new run is known. */
const early = new Map<string, { text: string; ended?: { code: number | null } | null }[]>()
function take(path: string, { text, ended }: { text: string; ended?: { code: number | null } | null }) {
  const run = runs.get(path)!
  const output = (run.output + text).slice(-MOST)
  change(path, { output, url: run.url ?? serverIn(output.slice(-8_000)), ...(ended ? { state: 'ended' as const, code: ended.code } : {}) })
}
function listen() {
  if (listening) return
  listening = true
  desktop()?.terminal?.onData((event) => {
    for (const [path, run] of runs) if (run.id === event.id) return take(path, event)
    if ([...runs.values()].some((run) => run.state === 'starting')) early.set(event.id, [...(early.get(event.id) ?? []), event])
  })
  // The window was loaded again while they went on.
  void desktop()
    ?.terminal?.runs?.()
    .then((all) => {
      for (const { id, file, output, ended } of all) {
        if (runs.has(file)) continue
        runs.set(file, { id, state: ended ? 'ended' : 'running', code: ended?.code ?? null, stopped: ended?.code === null, output, url: serverIn(output) })
      }
      for (const listener of listeners) listener()
    })
    .catch(() => {})
}

const windows = () => desktop()?.platform === 'win32'
const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '') || '/'

/** The command behind the play button of a file; null when it does not run. */
export function commandOf(path: string, plan: ServerPlan | null): { command: string; cwd: string } | null {
  if (plan) return { command: plan.command, cwd: plan.cwd }
  const command = fileKind(path) === 'page' ? null : runCommand(path, windows() ? 'cmd' : 'sh', windows())
  return command ? { command, cwd: /^[a-z]:$/i.test(folderOf(path)) ? `${folderOf(path)}\\` : folderOf(path) } : null
}

export async function startRun(path: string, { command, cwd }: { command: string; cwd: string }): Promise<void> {
  const terminal = desktop()?.terminal
  const before = runs.get(path)
  if (!terminal || (before && before.state !== 'ended')) return
  listen()
  if (before?.id) void terminal.close(before.id).catch(() => {})
  runs.set(path, { id: null, state: 'starting', code: null, stopped: false, output: '', url: null })
  change(path, {})
  try {
    const { id } = await terminal.run(cwd, command, path)
    change(path, { id, state: 'running' })
    for (const event of early.get(id) ?? []) take(path, event)
  } catch (cause) {
    change(path, { state: 'ended', output: cause instanceof Error ? cause.message : 'Could not start it.' })
  }
  if (![...runs.values()].some((run) => run.state === 'starting')) early.clear()
}

export async function stopRun(path: string): Promise<void> {
  const id = runs.get(path)?.id
  if (!id) return
  change(path, { stopped: true })
  await desktop()?.terminal?.stop(id)
}

/** A line for a program that asks something. */
export async function answerRun(path: string, line: string): Promise<void> {
  const id = runs.get(path)?.id
  if (!id) return
  change(path, { output: `${runs.get(path)!.output}${line}\n` })
  await desktop()?.terminal?.write(id, line)
}

export const useRun = (path: string): FileRun | null =>
  useSyncExternalStore(
    (listener) => {
      listen()
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => runs.get(path) ?? null,
    () => null,
  )
