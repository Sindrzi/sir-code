// One account of the cloud: a Durable Object with the whole app in it. The app
// is the computer's own; only its database, files and tools come from here.

import { DurableObject } from 'cloudflare:workers'

import { ToolError } from '../../shared/tools/toolError.mjs'
import { ANYWHERE } from '../chatTools'
import type { Env } from '../env'
import app from '../index'
import { requireScopes, runInScope, type Scope } from '../scope'
import type { Account } from './account'
import { dailyIn, type Daily } from './daily'
import type { Desk } from './desk'
import { filesIn, type Files } from './files'
import { createOutbound, refusal, setWayOut, type Outbound } from './outbound'
import { send } from './realFetch'
import { d1Over } from './sqlite'
import { cloudService, SEARCHES_A_DAY } from './tools'

export interface CloudEnv {
  BRAIN: DurableObjectNamespace<Brain>
  DESK: DurableObjectNamespace<Desk>
  ACCOUNT: DurableObjectNamespace<Account>
  /** Who may have an account: nobody when it is empty, `*` for everyone, or mail addresses with spaces between. */
  INVITED?: string
  /** Each way to sign in is there once all of its own are set. */
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  APPLE_SERVICES_ID?: string
  APPLE_TEAM_ID?: string
  APPLE_KEY_ID?: string
  APPLE_PRIVATE_KEY?: string
  /** A key of Resend, and the sender: `Sir Code <hello@example.com>`. */
  MAIL_KEY?: string
  MAIL_FROM?: string
  /** Another address for Google, Apple and Resend, for testing the sign-in. */
  PROVIDERS_AT?: string
  /** Another address for the app's own models, for testing it. */
  OPENAI_BASE_URL?: string
  /** The service's own web search: the provider (brave or exa) and its key. Without them there is none. */
  SEARCH_PROVIDER?: string
  SEARCH_KEY?: string
  /** The hosts this service answers at, with commas between. No tool may open them. */
  OWN_HOSTS?: string
}

/** Requests of the agent's tools, for an account and a day. */
const REQUESTS_A_DAY = 500

const ORIGIN = 'https://brain.internal'

// Several accounts can share this process, so state kept outside every scope is a mistake here.
requireScopes()

export class Brain extends DurableObject<CloudEnv> {
  /** Whose state the app's modules see. */
  private readonly scope: Scope = { id: this.ctx.id.toString() }
  protected readonly files: Files = filesIn(this.ctx.storage)
  private readonly daily: Daily = dailyIn(this.ctx.storage)
  private readonly ownHosts = (this.env.OWN_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean)
  private readonly service = cloudService({
    files: this.files,
    outbound: this.outbound({
      before: () => {
        if (!this.daily.take('requests', REQUESTS_A_DAY)) throw new ToolError(`Today's ${REQUESTS_A_DAY} web requests of this account are used up. There are new ones after midnight UTC.`)
      },
    }),
    search: this.env.SEARCH_KEY && ['brave', 'exa'].includes(this.env.SEARCH_PROVIDER ?? '') ? { provider: this.env.SEARCH_PROVIDER!, key: this.env.SEARCH_KEY, take: () => this.daily.take('searches', SEARCHES_A_DAY) } : null,
    projectOf: async (chat) => (await this.app.DB!.prepare('SELECT project_id FROM conversations WHERE id = ?').bind(chat).first<string>('project_id')) || null,
    fileUrl: (root, path) => `/files/${[...root.split('/'), ...path.split('/')].map(encodeURIComponent).join('/')}`,
  })
  /** New with each start and known only here, so that nothing but this object speaks to its app. */
  private readonly key = crypto.randomUUID() + crypto.randomUUID()
  /** What the app gets. The owner's own model key is never among it. */
  protected readonly app: Env = {
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Fetcher,
    DB: d1Over(this.ctx.storage),
    SIRCODE_LOCAL_KEY: this.key,
    SERVICE: (path, request) => this.service(path, request),
    TOOLS: ANYWHERE,
    CLOUD: { refuse: (address) => refusal(address, { own: this.ownHosts, secure: true }) },
  }

  constructor(ctx: DurableObjectState, env: CloudEnv) {
    super(ctx, env)
    this.inScope(() => setWayOut(this.outbound({ secure: true })))
  }

  private outbound({ secure = false, before }: { secure?: boolean; before?: () => void }): Outbound {
    return createOutbound({ send, own: () => this.ownHosts, secure, before })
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
