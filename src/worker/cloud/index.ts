// The cloud's Worker. It only passes connections on to the account they are for:
// it has 10 ms of computing for each. Which account that is comes from the token
// alone, and the account's own object checks it.

import { say, signedOut, tokenOf } from './account'
import type { CloudEnv } from './brain'

export { Account } from './account'
export { Brain } from './brain'
export { Desk } from './desk'

/** The phone's app, which is a page of its own there. Nothing else in a browser may read an answer. */
const PHONE = 'https://localhost'

/** An object that is let go, or a plan that is used up, answers with an error of its own. */
const broken = (error: unknown) => {
  const full = /exceeded|free tier|limit/i.test(error instanceof Error ? error.message : '')
  return full ? say(503, 'full', 'Sir Code’s service has used up what it may do today. It goes on after midnight UTC.') : say(502, 'again', 'The service did not answer. Try again in a moment.')
}

const passed = async (answer: Response | Promise<Response>, request: Request) => {
  const from = await Promise.resolve(answer).catch(broken)
  const response = new Response(from.body, from)
  response.headers.set('cache-control', 'no-store')
  response.headers.set('x-content-type-options', 'nosniff')
  if (request.headers.get('origin') === PHONE) {
    response.headers.set('access-control-allow-origin', PHONE)
    response.headers.set('access-control-expose-headers', 'etag, content-disposition, x-sircode-missing-pictures')
  }
  return response
}

export const route = async (request: Request, env: CloudEnv): Promise<Response> => {
  const { pathname } = new URL(request.url)
  if (request.method === 'OPTIONS' && request.headers.get('origin') === PHONE) {
    return new Response(null, {
      status: 204,
      headers: { 'access-control-allow-origin': PHONE, 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE', 'access-control-allow-headers': 'authorization, content-type, if-match, if-none-match', 'access-control-max-age': '86400' },
    })
  }
  if (pathname.startsWith('/v1/auth/')) return passed(env.DESK.get(env.DESK.idFromName('desk')).fetch(request), request)
  const what = /^\/v1\/(account|chats|app)(?:\/|$)/.exec(pathname)?.[1]
  if (!what) return new Response('Not found.', { status: 404 })
  const token = tokenOf(request)
  if (!token) return passed(signedOut(), request)
  if (what !== 'app') return passed(env.ACCOUNT.get(env.ACCOUNT.idFromName(token.account)).fetch(request), request)
  // Without it the keys of people could not be kept safely.
  if (!env.KEYS_SECRET) return passed(say(503, 'closed', 'The agent in the cloud is not open yet.'), request)
  return passed(env.BRAIN.get(env.BRAIN.idFromName(token.account)).fetch(request), request)
}

export default { fetch: route } satisfies ExportedHandler<CloudEnv>
