// One account of the cloud: a Durable Object with the whole app in it. The app
// is the computer's own; only its database, files and tools come from here.

import { DurableObject } from 'cloudflare:workers'

import type { Env } from '../env'
import app from '../index'
import { requireScopes, runInScope, type Scope } from '../scope'
import { filesIn, type Files } from './files'
import { d1Over } from './sqlite'

export interface CloudEnv {
  BRAIN: DurableObjectNamespace<Brain>
  /** Another address for the app's own models, for testing it. */
  OPENAI_BASE_URL?: string
}

const ORIGIN = 'https://brain.internal'

// Several accounts can share this process, so state kept outside every scope is a mistake here.
requireScopes()

export class Brain extends DurableObject<CloudEnv> {
  /** Whose state the app's modules see. */
  private readonly scope: Scope = { id: this.ctx.id.toString() }
  protected readonly files: Files = filesIn(this.ctx.storage)
  /** New with each start and known only here, so that nothing but this object speaks to its app. */
  private readonly key = crypto.randomUUID() + crypto.randomUUID()
  /** What the app gets. The owner's own model key is never among it. */
  protected readonly app: Env = {
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Fetcher,
    DB: d1Over(this.ctx.storage),
    SIRCODE_LOCAL_KEY: this.key,
    SERVICE: async () => Response.json({ error: 'Not available in the cloud yet.' }, { status: 404 }),
  }

  protected inScope = <T>(work: () => T): T => runInScope(this.scope, work)

  /** One request to the account's app, from this object itself. */
  protected ask(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('x-sircode-key', this.key)
    headers.set('origin', ORIGIN)
    return this.inScope(() => app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), this.app, this.ctx as unknown as ExecutionContext))
  }
}
