// An app started from the Dock or a menu gets a short PATH, without Homebrew,
// nvm or ~/.local/bin, so the agent would find no node there. A terminal has the
// person's own; their shell is asked for it once, at the start.

import { spawn } from 'node:child_process'

const MARK = '__SIRCODE_PATH__'

/** The PATH between the marks: a shell's start-up files may print things of their own. */
export const pathIn = (output) => new RegExp(`${MARK}\\n([^\\n]*)\\n${MARK}`).exec(output)?.[1] ?? ''

/** The shell's folders first, then those only this program has. */
export const joinPaths = (...paths) => [...new Set(paths.flatMap((value) => String(value ?? '').split(':')).filter(Boolean))].join(':')

export function shellPath({ env = process.env, platform = process.platform, timeoutMs = 5_000 } = {}) {
  if (platform === 'win32') return Promise.resolve('')
  const shell = env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
  return new Promise((resolve) => {
    let output = ''
    // In a group of its own, so an interactive shell cannot reach for a terminal of ours.
    const child = spawn(shell, ['-ilc', `echo ${MARK}; /usr/bin/printenv PATH; echo ${MARK}`], { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    const done = () => {
      clearTimeout(timer)
      resolve(pathIn(output))
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        /* it has just ended */
      }
      done()
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      output += chunk
      if (pathIn(output)) done()
    })
    child.on('error', done)
    child.on('close', done)
  })
}
