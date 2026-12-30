// Commands as tasks: started, watched, waited for and stopped by id. A command
// on the foreground is the same task with someone waiting for it, which is
// what lets it move to the background while it runs.

import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createWriteStream, readdirSync, readFileSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { wholeLetters } from './secretMask.mjs'

const TAIL = 4_000
/** How much of each stream is kept from the start, for the tool's answer. */
const HEAD = 24_000
/** A command that floods its output must not fill the disk. */
const MAX_LOG = 20_000_000
const MAX_FINISHED = 200

/** Kills a process and everything it started. */
export function killTree(child, sync = false) {
  if (!child.pid) return
  if (process.platform === 'win32') {
    const args = ['/pid', String(child.pid), '/T', '/F']
    if (sync) spawnSync('taskkill', args, { stdio: 'ignore', windowsHide: true })
    else spawn('taskkill', args, { stdio: 'ignore', windowsHide: true }).on('error', () => {})
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}

/** Every process below this one. One whose parent has ended already is not found. */
function below(pid) {
  if (!pid || process.platform === 'win32') return []
  const list = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 2_000 }).stdout ?? ''
  const pairs = list.split('\n').map((line) => line.trim().split(/\s+/).map(Number))
  const found = [pid]
  for (const at of found) for (const [child, parent] of pairs) if (parent === at && child !== at && !found.includes(child)) found.push(child)
  return found.slice(1)
}
/** Kills a task. With `whole` also what left its group, as a program started on its own does. */
function killTask({ children, whole }, sync = false) {
  for (const child of children) {
    const others = whole ? below(child.pid) : []
    killTree(child, sync)
    for (const pid of others) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* it ended with its group */
      }
    }
  }
}

/**
 * `dir` holds each kept task's record and, unless a start names another
 * folder, its log. `decode` turns a chunk of output into text. `mask` hides
 * the person's secrets in all that is kept of a command, see secretMask.mjs.
 */
export function createTaskManager({ dir, decode = (chunk) => chunk.toString('utf8'), mask = null }) {
  const tasks = new Map()
  /** Phones removed since the start. */
  const barred = new Set()

  const save = (task) => {
    if (!task.keep) return Promise.resolve()
    const { id, command, cwd, where, state, exitCode, logPath, tail } = task
    const record = JSON.stringify({ id, command: mask ? mask.text(command) : command, cwd, where, state, exitCode, logPath, tail })
    // One write after another, so the last state is the one that stays.
    task.saving = Promise.resolve(task.saving)
      .then(() => mkdir(dir, { recursive: true }))
      .then(() => writeFile(path.join(dir, `${id}.json`), record))
      .catch(() => {})
    return task.saving
  }

  // Records of an earlier run. One still marked running lost its process when
  // the app closed.
  let files = []
  try {
    files = readdirSync(dir).filter((name) => name.endsWith('.json'))
  } catch {
    /* no task was ever kept */
  }
  for (const name of files) {
    try {
      const saved = JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
      if (typeof saved?.id !== 'string') continue
      const task = { tail: '', stdout: '', stderr: '', exitCode: null, ...saved, keep: true, waiters: new Set() }
      if (task.state === 'running') {
        task.state = 'killed'
        void save(task)
      }
      tasks.set(task.id, task)
    } catch {
      /* a half-written record is not worth failing over */
    }
  }

  process.once('exit', () => {
    for (const task of tasks.values()) if (task.children && task.state === 'running') killTask(task, true)
  })

  const view = (task) => ({
    id: task.id,
    command: task.command,
    cwd: task.cwd,
    where: task.where,
    state: task.state,
    exitCode: task.exitCode,
    error: task.error,
    timeoutMs: task.timeoutMs,
    stdout: task.stdout,
    stderr: task.stderr,
    tail: task.tail,
    logPath: task.logPath,
    head: task.head,
    parts: task.parts,
  })

  /** Adds what was held back of an output because more might have followed. */
  const flush = (part) => {
    for (const rest of part.flush.splice(0)) rest()
  }

  const finish = (task, state, exitCode, error) => {
    if (task.state !== 'running') return
    for (const part of task.parts ?? [task]) {
      flush(part)
      if (part !== task && part.state === 'running') part.state = state
    }
    task.state = state
    task.exitCode = exitCode
    task.error = error
    clearTimeout(task.timer)
    let settled = false
    const settle = async () => {
      if (settled) return
      settled = true
      if (task.watch) {
        // A killed program may write until it is gone; one that left its group is not waited for long.
        for (let turn = 0; task.children.size && turn < 50; turn++) await new Promise((resolve) => setTimeout(resolve, 20))
        await task.watch.end()
      }
      if (task.keep) await save(task)
      else await rm(task.logPath, { force: true }).catch(() => {})
      task.done = true
      for (const wake of task.waiters) wake()
      task.waiters.clear()
      const finished = [...tasks.values()].filter((other) => other.done)
      for (const old of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED))) tasks.delete(old.id)
    }
    task.log.once('error', settle)
    task.log.end(settle)
  }

  const arm = (task, timeoutMs) => {
    clearTimeout(task.timer)
    task.timeoutMs = timeoutMs
    task.timer = setTimeout(
      () => {
        killTask(task)
        finish(task, 'timeout', null)
      },
      Math.max(0, task.startedAt + timeoutMs - Date.now()),
    )
  }

  const stop = (id) => {
    const task = tasks.get(id)
    if (!task || task.state !== 'running') return false
    killTask(task)
    finish(task, 'killed', null)
    return true
  }

  return {
    /** `run` starts `{ file, args, env, input }` without a shell, with only that environment and `input` on its stdin; `command` then only names it. `head` is how much of each stream the answer may hold. `env` adds variables. `keep` leaves the log and a record on disk after the command ends. `startedBy` lets `bar` end it. `whole` ends all it started with it. `watch` notes what the command does to files, see checkpoints.mjs: its `end` is awaited before the task counts as done. `commands` runs a list as one task, in a shell each, the way `mode` says; `command` then only names it. */
    async start({ command, commands = null, mode = 'stop_on_error', cwd, where = cwd, timeoutMs, keep = false, logDir = dir, head = HEAD, startedBy = '', env = {}, run = null, whole = false, watch = null }) {
      const id = `cmd-${randomBytes(6).toString('hex')}`
      await mkdir(logDir, { recursive: true })
      if (barred.has(startedBy)) throw new Error('The phone that sent this command was removed.')
      const logPath = path.join(logDir, `${id}.log`)
      const log = createWriteStream(logPath)
      log.on('error', () => {})
      const how = { cwd, windowsHide: true, detached: process.platform !== 'win32' }
      const shell = (line) => spawn(line, { ...how, shell: true, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
      const parts = commands?.map((line) => ({ command: line, state: 'waiting', exitCode: null, stdout: '', stderr: '', flush: [] }))
      const child = parts ? null : run ? spawn(run.file, run.args, { ...how, env: run.env, stdio: ['pipe', 'pipe', 'pipe'] }) : shell(command)
      // A program may end without reading its input.
      child?.stdin?.on('error', () => {})
      child?.stdin?.end(run.input)
      const task = { id, command, cwd, where, state: 'running', exitCode: null, stdout: '', stderr: '', tail: '', logPath, log, parts, children: new Set(), keep, startedAt: Date.now(), startedBy, head, whole, watch, waiters: new Set(), flush: [] }
      tasks.set(id, task)
      let logged = 0
      const note = (text) => {
        if (!text) return
        task.tail = (task.tail + text).slice(-TAIL)
        if (logged >= MAX_LOG || task.state !== 'running') return
        logged += text.length
        log.write(logged >= MAX_LOG ? `${text}\n… [log cut at ${MAX_LOG / 1_000_000} MB]\n` : text)
      }
      // Commands of a list share the log, so each change of who writes is marked there.
      let writer = null
      const noteFrom = (part, text, mark = `[${parts?.indexOf(part) + 1}] …\n`) => {
        if (parts && writer !== part) note(`${task.tail && !task.tail.endsWith('\n') ? '\n' : ''}${mark}`)
        writer = part
        note(text)
      }
      /** Keeps what a program prints in `part`, the task itself or one command of its list. */
      const follow = (part, child, ended) => {
        task.children.add(child)
        const take = (stream, text) => {
          if (!text) return
          if (part[stream].length < head) part[stream] += text
          noteFrom(part, text)
        }
        for (const stream of ['stdout', 'stderr']) {
          const letters = wholeLetters()
          const hidden = mask?.stream()
          const pass = (bytes) => (hidden ? hidden.push(decode(bytes)) : decode(bytes))
          child[stream].on('data', (chunk) => take(stream, pass(letters.push(chunk))))
          part.flush.push(() => take(stream, pass(letters.end()) + (hidden?.end() ?? '')))
        }
        child.on('error', (error) => ended(1, `could not start: ${error.message}`))
        child.on('close', (code) => {
          task.children.delete(child)
          ended(code)
        })
      }
      if (child) follow(task, child, (code, error) => finish(task, 'exited', code, error))
      if (whole) {
        child.on('exit', (code) => {
          if (task.state !== 'running') return
          if (process.platform !== 'win32') killTree(child)
          // One that left the group may still hold the output open.
          setTimeout(() => finish(task, 'exited', code), 1_000)
        })
      }
      arm(task, timeoutMs)
      if (parts) {
        const runPart = (part, index) =>
          new Promise((resolve) => {
            // Stopped or out of time: what has not started does not start.
            if (task.state !== 'running') return
            const ended = (code, error) => {
              if (part.state !== 'running') return
              flush(part)
              Object.assign(part, { state: 'exited', exitCode: code, error })
              resolve()
            }
            part.state = 'running'
            noteFrom(part, '', `[${index + 1}] $ ${mask ? mask.text(part.command) : part.command}\n`)
            try {
              follow(part, shell(part.command), ended)
            } catch (error) {
              ended(1, `could not start: ${error.message}`)
            }
          })
        const runAll = async () => {
          if (mode === 'parallel') await Promise.all(parts.map(runPart))
          else
            for (const [index, part] of parts.entries()) {
              await runPart(part, index)
              if (mode === 'stop_on_error' && part.exitCode !== 0) break
            }
          const failed = parts.find((part) => part.state === 'exited' && part.exitCode !== 0)
          finish(task, 'exited', failed ? failed.exitCode : 0)
        }
        void runAll()
      }
      void save(task)
      return { id, logPath }
    },

    status(id) {
      const task = tasks.get(id)
      return task ? view(task) : null
    },

    stop,

    /** Ends what one phone started and takes nothing more from it. */
    bar(startedBy) {
      barred.add(startedBy)
      for (const task of tasks.values()) if (task.startedBy === startedBy) stop(task.id)
    },

    /** Moves the deadline and keeps the task's log: it is in the background now. */
    extend(id, timeoutMs) {
      const task = tasks.get(id)
      if (!task || task.state !== 'running') return false
      task.keep = true
      arm(task, timeoutMs)
      void save(task)
      return true
    },

    /** The task's status once it ends, or as it stands after `ms`. */
    async wait(id, ms) {
      const task = tasks.get(id)
      if (!task) return null
      if (task.children && !task.done) {
        await new Promise((resolve) => {
          const timer = setTimeout(done, ms)
          function done() {
            clearTimeout(timer)
            task.waiters.delete(done)
            resolve()
          }
          task.waiters.add(done)
        })
      }
      return view(task)
    },
  }
}
