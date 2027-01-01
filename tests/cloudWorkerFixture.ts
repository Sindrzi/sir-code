// The cloud's Worker with ways in that only the tests have: to the database, the
// files and the app of an account, named in the path: /<account>/<what>.
import { Brain as Real, type CloudEnv } from '../src/worker/cloud/brain'
import { route } from '../src/worker/cloud/index'
import { ensureSchema } from '../src/worker/db'

export { Account } from '../src/worker/cloud/account'
export { Desk } from '../src/worker/cloud/desk'

export class Brain extends Real {
  constructor(ctx: DurableObjectState, env: CloudEnv) {
    super(ctx, env)
    const { TIMES } = env as { TIMES?: string }
    if (TIMES) Object.assign(this.times, JSON.parse(TIMES))
  }
  override async fetch(request: Request): Promise<Response> {
    const { pathname, search } = new URL(request.url)
    const [, first, what, ...rest] = pathname.split('/')
    if (first === 'v1') return super.fetch(request)
    // As when the service starts anew in the middle of work.
    if (what === 'crash') return this.ctx.abort('The test ends this object.')
    if (what === 'api') return this.ask(`/api/${rest.join('/')}${search}`, { method: request.method, body: request.body, headers: request.headers })
    try {
      if (what === 'schema') return void (await this.inScope(() => ensureSchema({ prepare: this.app.DB!.prepare, batch: this.app.DB!.batch } as D1Database))), Response.json('ok')
      const call = (await request.json()) as never
      if (what === 'batch') {
        const statements = (call as [string, unknown[]][]).map(([sql, args]) => this.app.DB!.prepare(sql).bind(...args))
        return Response.json(await this.app.DB!.batch(statements))
      }
      // A file's content goes as its length, filled with one letter.
      const [name, ...args] = call as [string, ...unknown[]]
      const given = args.map((arg) => (typeof arg === 'number' ? new Uint8Array(arg).fill(97) : arg))
      const found = (this.files as unknown as Record<string, (...args: unknown[]) => unknown>)[name](...given)
      return Response.json(found instanceof Uint8Array ? { length: found.length, whole: found.every((byte) => byte === 97) } : (found ?? null))
    } catch (error) {
      return Response.json({ error: (error as Error).message }, { status: 500 })
    }
  }
}

export default {
  async fetch(request, env) {
    const [, account, id] = new URL(request.url).pathname.split('/')
    // A signed-in device without the way through the mail; cloudAccount.test.ts goes that way.
    if (account === 'enter') return Response.json(await env.ACCOUNT.get(env.ACCOUNT.idFromName(id!)).enter({ account: id!, way: 'email', email: `${id!.slice(0, 4)}@example.com`, name: '', device: 'Phone' }))
    // The service as it is; an account of the tests is never called v1.
    return account === 'v1' ? route(request, env) : env.BRAIN.get(env.BRAIN.idFromName(account!)).fetch(request)
  },
} satisfies ExportedHandler<CloudEnv>
