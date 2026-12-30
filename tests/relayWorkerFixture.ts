// The relay's Worker with a short time to sign in and a way for the tests to see
// that its object woke with an empty memory. The main object serves any
// computer; the others, on host names of their own, only named ones or none.
import worker, { Relay as Real, type Env } from '../relay/worker'

const SIGN_IN_TIME = 700
type TestEnv = Env & { NAMED: Env['RELAY']; UNNAMED: Env['RELAY']; ONLY: string }

export class Relay extends Real {
  private born = crypto.randomUUID()
  constructor(ctx: DurableObjectState, env: Env) { super(ctx, env, { signInTime: SIGN_IN_TIME, computers: undefined }) }
  override async fetch(request: Request) {
    return new URL(request.url).pathname === '/born' ? new Response(this.born) : super.fetch(request)
  }
}

export class Named extends Real {
  constructor(ctx: DurableObjectState, env: TestEnv) { super(ctx, { ...env, COMPUTERS: env.ONLY }) }
}

export class Unnamed extends Real {}

export default {
  fetch: (request, env) => {
    const { hostname, pathname } = new URL(request.url)
    if (pathname === '/born') return env.RELAY.get(env.RELAY.idFromName('relay')).fetch(request)
    const RELAY = hostname === 'localhost' ? env.NAMED : hostname === 'nobody.localhost' ? env.UNNAMED : env.RELAY
    return worker.fetch(request, { ...env, RELAY })
  },
} satisfies ExportedHandler<TestEnv>
