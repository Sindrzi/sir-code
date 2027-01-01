// One account of the cloud: a Durable Object with the whole app in it. The app
// is the computer's own; only its database, files and tools come from here.
//
// ANY /v1/app/api/...                 the app, as far as door.ts lets a phone in
// GET /v1/app/files/<root>/<path>     a file of a chat or project
// GET /v1/app/find?chat=&path=        what a path in a chat is, or {error}
//
// An object lives as long as something comes in. While a reply works, an alarm
// every ten seconds is that something, and it also renews what one call may
// use: 30 seconds of computing and 50 requests. When no phone has been there
// for a while, the work is let go as if the object had crashed, and the next
// request of a phone brings it back (goOn.ts). So there is one way back, for a
// pause, a crash and a new version of the service alike.

import { DurableObject } from 'cloudflare:workers'

import { mimeFor } from '../../shared/tools/mime.mjs'
import { ToolError } from '../../shared/tools/toolError.mjs'
import { bootId } from '../backgroundTasks'
import { CLOUD_TOOLS } from '../chatTools'
import type { Env } from '../env'
import app from '../index'
import { replies } from '../replyRegistry'
import { requireScopes, runInScope, type Scope } from '../scope'
import { say, signedOut, tokenOf, type Account } from './account'
import { createChatSync } from './chatSync'
import { dailyIn } from './daily'
import type { Desk } from './desk'
import { mayAsk } from './door'
import { filesIn } from './files'
import { keysIn } from './keys'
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
  /** Seals the keys of AI providers. Without it there is no agent in the cloud; after a change every key has to be entered again. */
  KEYS_SECRET?: string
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
/** The free plan has 28 hours a day for the objects of everyone together. */
const REPLIES_AT_ONCE = 3

/** Out of the 50 requests between two beats. The rest is for the other objects. */
const REQUESTS_A_BEAT = 40

const ORIGIN = 'https://brain.internal'

// Several accounts can share this process, so state kept outside every scope is a mistake here.
requireScopes()

export class Brain extends DurableObject<CloudEnv> {
  /** Whose state the app's modules see. */
  private readonly scope: Scope = { id: this.ctx.id.toString() }
  /** Without a phone no new step begins after `away`, and after `letGo` the work is let go. */
  protected times = { beat: 10_000, away: 2 * 60_000, letGo: 4 * 60_000, draft: 5_000, sync: 60_000 }
  /** Devices whose secret was right, while this object lives. */
  private readonly known = new Map<string, string>()
  /** When a phone last asked for something; 0 while none has in this life. */
  private seen = 0
  private beating = false
  /** Requests since the last beat, and those that wait for the next. */
  private sent = 0
  private waiting: (() => void)[] = []
  private closed = false

  protected inScope = <T>(work: () => T): T => runInScope(this.scope, work)

  /** Made with the first use, so that a wrong token leaves nothing behind. */
  protected get made() {
    return (this.parts ??= this.make())
  }
  private parts?: ReturnType<Brain['make']>
  protected get files() {
    return this.made.files
  }
  protected get app(): Env {
    return this.made.app
  }

  private make() {
    const { env } = this
    const { storage } = this.ctx
    const ownHosts = (env.OWN_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean)
    const wayOut = ({ secure = false, take }: { secure?: boolean; take?: () => void }): Outbound =>
      createOutbound({
        send,
        own: () => ownHosts,
        secure,
        before: async () => {
          take?.()
          await this.turn()
        },
      })
    this.inScope(() => setWayOut(wayOut({ secure: true })))

    const files = filesIn(storage)
    const daily = dailyIn(storage)
    storage.sql.exec('CREATE TABLE IF NOT EXISTS cloud_pause (one INTEGER PRIMARY KEY CHECK (one = 1)) WITHOUT ROWID')
    const paused = storage.sql.exec('DELETE FROM cloud_pause RETURNING one').toArray().length > 0
    const keys = keysIn(storage, env.KEYS_SECRET ?? '', this.scope.id)
    const service = cloudService({
      files,
      outbound: wayOut({
        take: () => {
          if (!daily.take('requests', REQUESTS_A_DAY)) throw new ToolError(`Today's ${REQUESTS_A_DAY} web requests of this account are used up. There are new ones after midnight UTC.`)
        },
      }),
      search: env.SEARCH_KEY && ['brave', 'exa'].includes(env.SEARCH_PROVIDER ?? '') ? { provider: env.SEARCH_PROVIDER!, key: env.SEARCH_KEY, take: () => daily.take('searches', SEARCHES_A_DAY) } : null,
      projectOf: async (chat) => (await DB.prepare('SELECT project_id FROM conversations WHERE id = ?').bind(chat).first<string>('project_id')) || null,
      fileUrl: (root, path) => `/files/${[...root.split('/'), ...path.split('/')].map(encodeURIComponent).join('/')}`,
    })
    const DB = d1Over(storage)
    /** What the app gets. The owner's own model key is never among it. */
    const app: Env = {
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Fetcher,
      DB,
      // New with each start and known only here, so that nothing but this object speaks to its app.
      SIRCODE_LOCAL_KEY: crypto.randomUUID() + crypto.randomUUID(),
      SERVICE: (path, request) => (path.startsWith('/keys/') ? keys(path.slice('/keys/'.length), request) : service(path, request)),
      TOOLS: CLOUD_TOOLS,
      CLOUD: { refuse: (address) => refusal(address, { own: ownHosts, secure: true }), paused: () => paused, draftEvery: this.times.draft },
    }
    return { files, service, app }
  }

  /** One request to the account's app, from this object itself. */
  protected ask(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('x-sircode-key', this.app.SIRCODE_LOCAL_KEY!)
    headers.set('origin', ORIGIN)
    return this.inScope(async () => app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), this.app, this.ctx as unknown as ExecutionContext))
  }

  // ---------------------------------------------------------------- beats

  private away = (after: number) => this.seen > 0 && Date.now() - this.seen > after

  /** Waits until one more request may go out. */
  private async turn(): Promise<void> {
    while (this.sent >= REQUESTS_A_BEAT || this.away(this.times.away)) {
      await this.beat()
      await new Promise<void>((go) => this.waiting.push(go))
    }
    this.sent++
    await this.beat()
  }
  private async beat(): Promise<void> {
    if (this.beating) return
    this.beating = true
    await this.ctx.storage.setAlarm(Date.now() + this.times.beat)
  }
  private free(): void {
    for (const go of this.waiting.splice(0)) go()
  }

  private works(): boolean {
    return this.inScope(() => replies.running().length > 0 || this.ctx.storage.sql.exec(`SELECT 1 FROM background_tasks WHERE status = 'running' AND boot = ? LIMIT 1`, bootId()).toArray().length > 0)
  }

  override async alarm(): Promise<void> {
    // A new life: what the last one left goes on when a phone asks.
    if (!this.seen || this.closed) return
    this.sent = 0
    const works = this.works()
    if (works && this.away(this.times.letGo)) return this.letGo()
    if (works || this.waiting.length) await this.ctx.storage.setAlarm(Date.now() + this.times.beat)
    else this.beating = false
    if (!works) this.ctx.waitUntil(this.sync.run())
    this.free()
  }

  private async letGo(): Promise<void> {
    this.ctx.storage.sql.exec('INSERT OR IGNORE INTO cloud_pause (one) VALUES (1)')
    await this.ctx.storage.sync()
    this.ctx.abort('Paused until a phone is there again.')
  }

  // ---------------------------------------------------------------- the account

  /** The chats here and those of the account, which are on the person's computers. */
  private readonly sync = createChatSync({
    account: () => this.account(),
    ask: (path, init) => this.ask(path, init),
    every: () => this.times.sync,
  })

  private name = ''
  private account() {
    return this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(this.name))
  }

  /** Whether a request comes from a device of this very account. */
  private async knows(request: Request): Promise<boolean> {
    const { account = '', device = '', own = '' } = tokenOf(request) ?? {}
    if (!account || this.closed || !this.env.BRAIN.idFromName(account).equals(this.ctx.id)) return false
    this.name = account
    if (this.known.has(device)) return this.known.get(device) === own
    if (!(await this.account().knows(device, own)) || this.closed) return false
    this.known.set(device, own)
    return true
  }
  /** The account signed a device out. */
  async leave(device: string): Promise<void> {
    this.known.delete(device)
  }
  /** The account is deleted, and with it all that is here. */
  async clear(): Promise<void> {
    this.closed = true
    this.known.clear()
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    // What still runs here has nothing to write to any more; it ends with the object, once this is answered.
    setTimeout(() => this.ctx.abort('The account was deleted.'), 100)
  }

  override async fetch(request: Request): Promise<Response> {
    if (!(await this.knows(request))) return signedOut()
    const { pathname, search, searchParams } = new URL(request.url)
    const [what, ...rest] = pathname.slice('/v1/app/'.length).split('/')
    this.seen = Date.now()
    this.free()
    if (this.sync.due()) this.ctx.waitUntil(this.sync.run())
    if (what === 'api') return this.toApp(request, `/${rest.join('/')}`, search)
    if (request.method !== 'GET') return say(404, 'not_found', 'There is nothing here.')
    if (what === 'files') return this.file(rest.map(decodeURIComponent))
    if (what === 'find') return this.made.service('/attach', { json: { chat: searchParams.get('chat'), path: searchParams.get('path') } })
    return say(404, 'not_found', 'There is nothing here.')
  }

  private async toApp(request: Request, path: string, search: string): Promise<Response> {
    const { method } = request
    if (!mayAsk(method, path)) return say(403, 'needs-computer', 'This needs a computer. It is not available in the cloud yet.')
    if (method === 'POST' && path === '/chat' && this.inScope(() => replies.running().length) >= REPLIES_AT_ONCE) {
      return say(429, 'limit', `${REPLIES_AT_ONCE} replies are running. Wait until one of them has ended.`)
    }
    if (method !== 'GET') this.sync.changed()
    const headers = new Headers()
    for (const name of ['content-type', 'accept', 'if-none-match']) if (request.headers.has(name)) headers.set(name, request.headers.get(name)!)
    return this.ask(`/api${path}${search}`, { method, headers, ...(method === 'GET' ? {} : { body: request.body }) })
  }

  private file([kind = '', owner = '', ...path]: string[]): Response {
    const bytes = this.files.read(`${kind}/${owner}`, path.join('/'))
    return bytes ? new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': mimeFor(path.at(-1) ?? '') } }) : say(404, 'not_found', 'This file is not here any more.')
  }
}
