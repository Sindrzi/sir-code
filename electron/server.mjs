// The app server of an installed Sir Code: the built Worker in workerd, the way
// `bun run dev` runs the one from the source folder, without bun or Vite.

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { parseEnv } from 'node:util'

const OURS = /^(OPENAI|OPENCODE)_|^SIRCODE_FILES_URL$/i

/** Settings a person may keep in `.env` in the data folder, as beside the source. */
function envOf(folder) {
  const file = path.join(folder, '.env')
  if (!existsSync(file)) return {}
  return Object.fromEntries(Object.entries(parseEnv(readFileSync(file, 'utf8'))).filter(([name]) => OURS.test(name)))
}

/**
 * Starts the server and resolves once it answers.
 * @param dist the build: `ai_chat` (the Worker) and `client` (the page)
 * @param stateFolder holds `state/v3`, laid out as `bun run dev` keeps it, so a copied database just works
 */
export async function startServer({ dist, stateFolder, port, key, envFolder, log = () => {} }) {
  const { Log, LogLevel, Miniflare, convertV4MiniflareOptions } = await import('miniflare')
  const worker = path.join(dist, 'ai_chat')
  const config = JSON.parse(readFileSync(path.join(worker, 'wrangler.json'), 'utf8'))
  const main = path.join(worker, config.main)
  // The one it starts with goes first.
  const modules = readdirSync(worker, { recursive: true })
    .map((name) => path.join(worker, name))
    .filter((file) => /\.m?js$/.test(file))
    .sort((a, b) => Number(b === main) - Number(a === main))
    .map((file) => ({ type: 'ESModule', path: file }))
  await mkdir(stateFolder, { recursive: true })
  class Quiet extends Log {
    log(message) {
      log(message)
    }
  }
  const server = new Miniflare(convertV4MiniflareOptions({
    log: new Quiet(LogLevel.WARN),
    telemetry: { enabled: false },
    host: '127.0.0.1',
    port,
    // Where the network thinks this computer is; kept so a start without a network has it too.
    cf: path.join(stateFolder, 'cf.json'),
    resourcePersistencePath: path.join(stateFolder, 'state', 'v3'),
    workers: [
      {
        name: config.name,
        rootPath: worker,
        modulesRoot: worker,
        modules,
        compatibilityDate: config.compatibility_date,
        compatibilityFlags: config.compatibility_flags,
        bindings: { ...envOf(envFolder), SIRCODE_LOCAL_KEY: key },
        d1Databases: Object.fromEntries(config.d1_databases.map((database) => [database.binding, database.database_id])),
        assets: {
          directory: path.join(dist, 'client'),
          binding: config.assets.binding,
          routerConfig: { invoke_user_worker_ahead_of_assets: true, has_user_worker: true },
          assetConfig: { not_found_handling: config.assets.not_found_handling },
        },
      },
    ],
  }))
  try {
    await server.ready
  } catch (error) {
    await server.dispose().catch(() => {})
    throw error
  }
  return { close: () => server.dispose() }
}
