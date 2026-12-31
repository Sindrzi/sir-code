// Whether what answers on the app's port is Sir Code's own server. The window
// gives the page it loads the local key and this computer's files and shell, so
// a web server that only happens to have the port must never be loaded.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { connect } from 'node:net'

/** Both places the browser may look for `localhost`. */
const LOOPBACK = ['127.0.0.1', '::1']

const isTaken = (host, port) =>
  new Promise((resolve) => {
    const socket = connect({ host, port })
    const finish = (taken) => {
      socket.destroy()
      resolve(taken)
    }
    socket.setTimeout(2_000, () => finish(true))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })

/** The server shows that it knows the local key, without either side saying it. */
async function isOurs(host, port, key, timeout) {
  const challenge = randomBytes(32).toString('hex')
  try {
    const response = await fetch(`http://${host.includes(':') ? `[${host}]` : host}:${port}/api/health?challenge=${challenge}`, { redirect: 'error', signal: AbortSignal.timeout(timeout) })
    const { proof } = await response.json()
    const wanted = createHmac('sha256', key).update(`sircode-app:${challenge}`).digest('hex')
    return typeof proof === 'string' && proof.length === wanted.length && timingSafeEqual(Buffer.from(proof), Buffer.from(wanted))
  } catch {
    return false
  }
}

/** Who has the port: 'ours', 'other' as soon as any other program has it, or 'free'. */
export async function whoHas(port, key, { timeout = 5_000 } = {}) {
  const found = await Promise.all(LOOPBACK.map(async (host) => ((await isTaken(host, port)) ? ((await isOurs(host, port, key, timeout)) ? 'ours' : 'other') : 'free')))
  return found.includes('other') ? 'other' : found.includes('ours') ? 'ours' : 'free'
}

export const portTaken = (port) => new Error(`Another program uses port ${port}. Close it, or restart the computer, then start Sir Code again.`)

/**
 * Waits until the server that `child` starts answers. Fails with a sentence for
 * the person when it cannot be started, stops, or takes too long.
 */
export async function serverStarted(child, port, key, { patience = 90_000, pause = 500 } = {}) {
  let failed = null
  let said = ''
  child.stderr?.on('data', (chunk) => (said = (said + chunk).slice(-1_000)))
  child.once('error', (error) => {
    failed ??= new Error(error.code === 'ENOENT' ? 'The program "bun" was not found, and Sir Code needs it to run from its source folder. Install it from https://bun.sh, then start Sir Code again.' : `The app server could not be started: ${error.message}`)
  })
  child.once('exit', (code) => {
    const stopped = () => (failed ??= new Error(`The app server stopped before it was ready (exit ${code ?? 'unknown'}).${said.trim() ? `\n\n${said.trim()}` : ''}`))
    // Its last words come after its end; something it started may keep the line open.
    child.once('close', stopped)
    setTimeout(stopped, 500)
  })
  for (const end = Date.now() + patience; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, pause))) {
    if (failed) throw failed
    // While it starts, it has the port but does not answer yet.
    if ((await whoHas(port, key)) === 'ours') return
  }
  throw failed ?? new Error(`The app server did not start in ${Math.round(patience / 1000)} seconds.`)
}
