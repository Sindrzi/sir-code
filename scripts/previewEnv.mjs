// `vite preview` runs the built Worker, and a build contains neither the local
// key nor what is in .env. Wrangler can hand a built Worker the variables of
// this process instead, so they reach it without being written anywhere.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'

const OURS = /^(OPENAI|OPENCODE)_|^SIRCODE_FILES_URL$/i

/** Gives this process the variables that `bun run dev` would give the Worker. */
export function openPreview(key, folder, env = process.env) {
  // A key in the shell is meant for another program; `dev` ignores it too.
  for (const name of Object.keys(env)) if (OURS.test(name)) delete env[name]
  for (const file of ['.env', '.env.local'].map((name) => path.join(folder, name))) {
    if (!existsSync(file)) continue
    for (const [name, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) if (OURS.test(name)) env[name] = value
  }
  env.SIRCODE_LOCAL_KEY = key
  env.CLOUDFLARE_INCLUDE_PROCESS_ENV = 'true'
}
