// A session in Claude's own cloud, started and written to by the person's
// Claude Code on this computer. Both are its documented commands:
//
//   claude --cloud "task"                   starts one; it wants a real terminal
//   claude -p "message" --cloud <session>   writes to it
//
// What the session answers is on Claude's page. Claude Code has no documented
// way to hand it to another program, so this app does not show it.

import { execFile } from 'node:child_process'

import { claudeEnv } from './claude-agent.mjs'

/** One argument of a program may be this long on Windows, with room for the rest of the line. */
const MOST = 30_000
const SESSION = /\b(?:session|cse)_[A-Za-z0-9_-]{6,}/
const pageOf = (id) => `https://claude.ai/code/${id.replace(/^cse_/, 'session_')}`

/** What a terminal shows of a text, without its colours and moves. */
export const plain = (text) =>
  text
    // A move to the right stands for spaces.
    .replace(/\x1b\[\d*C/g, ' ')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_()][0-9A-Za-z]?/g, '')
    .replace(/\r(?!\n)/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')

/** The session that the output tells of, or null. Only the line about a new one counts: the task may name another. */
export function startedIn(output) {
  const text = plain(output)
  const line = /Created cloud session[^\n]*/i.exec(text)
  if (!line) return null
  const after = text.slice(line.index)
  const id = SESSION.exec(after)?.[0]
  return id ? { id, url: pageOf(id) } : null
}

/** The last words of an output that ended without a session. */
export const lastWords = (output) =>
  plain(output)
    .split('\n')
    .map((line) => line.replace(/^[\s│╭╰─╮╯]+|[\s│╭╰─╮╯]+$/g, '').replace(/^Error:\s*/i, ''))
    .filter(Boolean)
    .slice(-4)
    .join('\n')
    .slice(-600)

/** A text that is no option and no address of another session. */
const asText = (text) => (/^(?:-|(?:session|cse)_|https?:\/\/\S+$)/.test(text.trim()) ? `Message: ${text}` : text)

/** @param options.open starts a program in a pseudo terminal, as node-pty's `spawn` does */
export function createClaudeCloud({ env = () => process.env, open = async (...args) => (await import('@lydell/node-pty')).default.spawn(...args), run = execFile, patience = 120_000 } = {}) {
  const tooLong = (text) => (text.length > MOST ? { error: `A message to Claude's cloud can have ${MOST.toLocaleString('en-US')} characters. Shorten it, or put the rest in a file of the repository.` } : null)
  const program = (file, args) => (/\.[cm]?js$/i.test(file) ? ['node', [file, ...args]] : [file, args])

  async function start({ file, cwd, task, signal }) {
    const long = tooLong(task)
    if (long) return long
    let terminal
    try {
      const [name, args] = program(file, [`--cloud=${asText(task)}`])
      // Wide, so that no address is cut over two lines.
      terminal = await open(name, args, { name: 'xterm-256color', cols: 1000, rows: 50, cwd, env: claudeEnv(env()) })
    } catch {
      return { error: 'Claude Code could not be started in a terminal on this computer.' }
    }
    return new Promise((resolve) => {
      let output = ''
      let over = false
      let linger = null
      const end = (answer, kill = true) => {
        if (over) return
        over = true
        clearTimeout(late)
        clearTimeout(linger)
        signal?.removeEventListener('abort', stopped)
        if (kill) {
          try {
            terminal.kill()
          } catch {
            /* it ended by itself */
          }
        }
        resolve(answer)
      }
      const stopped = () => end({ error: 'stopped' })
      const late = setTimeout(() => end({ error: `Claude Code did not start the session. It may be waiting for an answer: run "claude --cloud" once in a terminal in this folder.${lastWords(output) ? `\n\n${lastWords(output)}` : ''}` }), patience)
      signal?.addEventListener('abort', stopped)
      if (signal?.aborted) return stopped()
      terminal.onData((part) => {
        output = (output + part).slice(-200_000)
        // It ends by itself after this line; one that does not is not waited for.
        if (!linger && startedIn(output)) linger = setTimeout(() => end(startedIn(output)), 3_000)
      })
      terminal.onExit(() => end(startedIn(output) ?? { error: lastWords(output) || 'Claude Code ended without starting a session.' }, false))
    })
  }

  function send({ file, cwd, id, message, signal }) {
    const long = tooLong(message)
    if (long) return Promise.resolve(long)
    if (!new RegExp(`^${SESSION.source}$`).test(id)) return Promise.resolve({ error: 'This is no session of Claude.' })
    const [name, args] = program(file, ['-p', asText(message), `--cloud=${id}`, '--output-format', 'json'])
    return new Promise((resolve) => {
      const child = run(name, args, { cwd, env: claudeEnv(env()), timeout: patience, windowsHide: true, maxBuffer: 5_000_000, signal }, (error, stdout, stderr) => {
        let answer = null
        try {
          answer = JSON.parse(String(stdout).slice(String(stdout).indexOf('{')))
        } catch {
          /* said in words below */
        }
        if (answer?.ok === true) return resolve({ id, url: pageOf(id) })
        if (signal?.aborted) return resolve({ error: 'stopped' })
        resolve({ error: typeof answer?.error === 'string' ? answer.error : lastWords(`${stdout}\n${stderr}`) || (error?.killed ? 'Claude Code did not answer in time. Look on the page of the session whether the message is there.' : 'Claude Code could not send the message.') })
      })
      // Nothing more comes from here; without this it would wait for more.
      child?.stdin?.end()
    })
  }
  return { start, send }
}
