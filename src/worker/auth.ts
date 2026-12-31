import type { Context, MiddlewareHandler } from 'hono'

import type { AppContext, AppUser } from './env'
import { isInternal } from './wake'

/**
 * Sir Code is a single-user app. Its data belongs to this local identity; there is
 * no sign-in step and no account to configure. The sub stays `dev-user` so
 * chats created before this change keep their owner.
 */
export const LOCAL_USER: AppUser = {
  sub: 'dev-user',
  name: 'You',
  email: '',
  email_verified: true,
}

export function currentUser(): AppUser {
  return LOCAL_USER
}

export function appOrigin(request: Request): string {
  return new URL(request.url).origin
}

function isSameOriginRequest(request: Request): boolean {
  return request.headers.get('origin') === appOrigin(request)
}

/** Compared in constant time, so the answer's speed tells nothing about the key. */
function sameKey(given: string, key: string): boolean {
  let difference = given.length ^ key.length
  for (let index = 0; index < key.length; index++) difference |= given.charCodeAt(index) ^ key.charCodeAt(index)
  return difference === 0
}

/** Shows that this server knows the local key; electron/ourServer.mjs checks it. */
export async function proofFor(key: string, challenge: string): Promise<string> {
  const bytes = new TextEncoder()
  const secret = await crypto.subtle.importKey('raw', bytes.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signed = await crypto.subtle.sign('HMAC', secret, bytes.encode(`sircode-app:${challenge}`))
  return [...new Uint8Array(signed)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Lets in only Sir Code itself: a caller with the local key, or this Worker
 * waking a chat. Mutations must also come from the app's own page.
 */
export const requireUser: MiddlewareHandler<AppContext> = async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  const request = c.req.raw
  if (!isInternal(request.headers)) {
    const key = c.env.SIRCODE_LOCAL_KEY
    if (!key) return c.json({ error: 'no-key', message: 'This server was started without its local key, so it stays closed.' }, 503)
    if (!sameKey(request.headers.get('x-sircode-key') ?? '', key)) return c.json({ error: 'locked', message: 'Only Sir Code itself can use this server.' }, 401)
  }
  if (request.method !== 'GET' && request.method !== 'HEAD' && !isSameOriginRequest(request)) {
    return c.json({ error: 'Cross-origin request refused.' }, 403)
  }
  c.set('user', currentUser())
  await next()
}

export function privateJson<T>(c: Context<AppContext>, body: T, status = 200) {
  c.header('Cache-Control', 'private, no-store')
  return c.json(body as never, status as never)
}
