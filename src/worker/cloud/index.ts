// The cloud's Worker. It only passes connections on to the account they are for:
// it has 10 ms of computing for each. Which account that is comes from the token
// alone, and the account's own object checks it.

import { TOKEN } from './account'
import type { CloudEnv } from './brain'

export { Account } from './account'
export { Brain } from './brain'
export { Desk } from './desk'

const passed = async (answer: Promise<Response>) => {
  const response = new Response((await answer).body, await answer)
  response.headers.set('cache-control', 'no-store')
  response.headers.set('x-content-type-options', 'nosniff')
  return response
}

export const route = async (request: Request, env: CloudEnv): Promise<Response> => {
  const { pathname } = new URL(request.url)
  if (pathname.startsWith('/v1/auth/')) return passed(env.DESK.get(env.DESK.idFromName('desk')).fetch(request))
  if (/^\/v1\/(?:account|chats)(?:\/|$)/.test(pathname)) {
    const account = TOKEN.exec((request.headers.get('authorization') ?? '').replace(/^Bearer /, ''))?.[1]
    if (!account) return Response.json({ error: 'signed-out', message: 'This device is signed out.' }, { status: 401 })
    return passed(env.ACCOUNT.get(env.ACCOUNT.idFromName(account)).fetch(request))
  }
  return new Response('Not found.', { status: 404 })
}

export default { fetch: route } satisfies ExportedHandler<CloudEnv>
