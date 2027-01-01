// Starting the app again. On Linux Electron's own way starts it forbidden to
// gain rights ("no new privileges"), for itself and everything it starts: the
// system could not ask for a password, and sudo would fail in the agent's
// terminal. An AppImage also has to start from its file, not from the folder
// it was unpacked to, which goes with the app.

import { spawn } from 'node:child_process'

// $1 pid of the app that ends; the rest is the program with its arguments.
const AFTER = 'pid=$1; shift; n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 300 ]; do n=$((n+1)); sleep 0.1; done; exec "$@"'

/** The next start, once this one has quit. Quit it yourself. */
export function startAgain(app, args, { platform = process.platform, program = process.env.APPIMAGE || process.execPath, start = spawn } = {}) {
  if (platform !== 'linux') return app.relaunch(args ? { args } : {})
  app.once('quit', () => start('/bin/sh', ['-c', AFTER, 'sir-code-again', String(process.pid), program, ...(args ?? process.argv.slice(1))], { detached: true, stdio: 'ignore' }).unref())
}
