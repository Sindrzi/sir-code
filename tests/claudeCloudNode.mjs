// Runs electron/claude-cloud.mjs in Node, as the app does: under Bun the pseudo
// terminal hangs up on every program but the first.
import { createClaudeCloud } from '../electron/claude-cloud.mjs'

const { action, call, patience, stopAfter } = JSON.parse(process.argv[2])
const stop = new AbortController()
if (stopAfter) setTimeout(() => stop.abort(), stopAfter)
console.log(JSON.stringify(await createClaudeCloud({ patience })[action]({ ...call, signal: stop.signal })))
process.exit(0)
