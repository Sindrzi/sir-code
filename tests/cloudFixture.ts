// The cloud's Worker as Cloudflare would run it, for the tests of it.
import path from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

// @ts-expect-error a plain build script
import { pageless } from '../scripts/pageless.mjs'

let code: Promise<string> | undefined
const build = async () => {
  const built = await Bun.build({
    entrypoints: [path.join(import.meta.dir, 'cloudWorkerFixture.ts')],
    external: ['cloudflare:workers', 'node:*'],
    plugins: [{ name: 'pageless', setup: (on) => void on.onResolve({ filter: new RegExp(`^(${Object.keys(pageless).join('|')})$`) }, ({ path }) => ({ path: pageless[path] })) }],
  })
  return built.outputs[0].text()
}

/** `outbound` answers what the service asks of the internet. */
export async function startCloud(bindings: Record<string, string> = {}, outbound?: (request: Request) => Response | Promise<Response>) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: 'cloud',
    modules: true,
    script: await (code ??= build()),
    compatibilityDate: '2026-09-29',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { BRAIN: { className: 'Brain', useSQLite: true }, DESK: { className: 'Desk', useSQLite: true }, ACCOUNT: { className: 'Account', useSQLite: true } },
    bindings,
    ...(outbound ? { outboundService: outbound as never } : {}),
    port: 0,
  }))
  const origin = (await mf.ready).origin
  const send = (account: string, what: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
    fetch(`${origin}/${account}/${what}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) })
  return {
    origin,
    send,
    json: async (account: string, what: string, body?: unknown, method?: string) => (await send(account, what, body, method)).json() as Promise<any>,
    /** Ends the object, with all that it has in memory. */
    restart: (account: string) => mf.unsafeEvictDurableObject('cloud', 'Brain', { name: account }),
    stop: () => mf.dispose(),
  }
}

export type Cloud = Awaited<ReturnType<typeof startCloud>>
