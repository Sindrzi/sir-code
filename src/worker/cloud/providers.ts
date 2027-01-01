// Who a person is, as Google or Apple tells it: the address of their sign-in
// page, and what comes back from it. Both are asked from here with this
// service's own secret, over a connection of their own, so what they answer
// needs no check of its signature (Google says so in its guide).

import type { CloudEnv } from './brain'
import type { Outbound } from './outbound'

export type Provider = 'google' | 'apple'
/** `proven`: whoever signs in this way reads the mail of that address today. */
export type Person = { provider: Provider | 'email'; subject: string; email: string; proven: boolean; name: string }

const bytes = (text: string) => new TextEncoder().encode(text)
export const base64url = (data: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(data as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromBase64 = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (sign) => sign.charCodeAt(0))
export const sha256 = async (text: string) => base64url(await crypto.subtle.digest('SHA-256', bytes(text)))
export const secret = (length = 32) => base64url(crypto.getRandomValues(new Uint8Array(length)))

export const isSetUp = (env: CloudEnv, provider: Provider) =>
  provider === 'google' ? Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) : Boolean(env.APPLE_SERVICES_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY)

/** The tests answer for the providers at an address of their own. */
const at = (env: CloudEnv, address: string) => (env.PROVIDERS_AT ? `${env.PROVIDERS_AT}/${address.slice('https://'.length)}` : address)

export async function signInPage(env: CloudEnv, provider: Provider, { redirect, state, nonce, verifier }: { redirect: string; state: string; nonce: string; verifier: string }): Promise<string> {
  const page = new URL(at(env, provider === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://appleid.apple.com/auth/authorize'))
  const asked =
    provider === 'google'
      ? { client_id: env.GOOGLE_CLIENT_ID!, scope: 'openid email profile', code_challenge: await sha256(verifier), code_challenge_method: 'S256', prompt: 'select_account' }
      : { client_id: env.APPLE_SERVICES_ID!, scope: 'name email', response_mode: 'form_post' }
  for (const [name, value] of Object.entries({ ...asked, redirect_uri: redirect, response_type: 'code', state, nonce })) page.searchParams.set(name, value)
  return page.href
}

/** Apple takes no fixed secret, but a short-lived one signed with the key from its developer page. */
async function appleSecret(env: CloudEnv): Promise<string> {
  const pem = env.APPLE_PRIVATE_KEY!.replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const key = await crypto.subtle.importKey('pkcs8', fromBase64(pem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const now = Math.floor(Date.now() / 1000)
  const part = (value: object) => base64url(bytes(JSON.stringify(value)))
  const text = `${part({ alg: 'ES256', kid: env.APPLE_KEY_ID })}.${part({ iss: env.APPLE_TEAM_ID, iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: env.APPLE_SERVICES_ID })}`
  return `${text}.${base64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, bytes(text)))}`
}

const ISSUERS = { google: ['https://accounts.google.com', 'accounts.google.com'], apple: ['https://appleid.apple.com'] }
const yes = (value: unknown) => value === true || value === 'true'
const text = (value: unknown, most: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '')

/** The person a code of the provider stands for. Throws when anything about the answer is not as it has to be. */
export async function personOf(env: CloudEnv, provider: Provider, { code, redirect, nonce, verifier, user }: { code: string; redirect: string; nonce: string; verifier: string; user?: string }, send: Outbound): Promise<Person> {
  const asked: Record<string, string> =
    provider === 'google'
      ? { client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, code_verifier: verifier }
      : { client_id: env.APPLE_SERVICES_ID!, client_secret: await appleSecret(env) }
  const response = await send(at(env, provider === 'google' ? 'https://oauth2.googleapis.com/token' : 'https://appleid.apple.com/auth/token'), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ ...asked, code, redirect_uri: redirect, grant_type: 'authorization_code' }).toString(),
    // Not followed: an answer that leads elsewhere is not ok below.
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error('refused')
  const { id_token: token } = (await response.json()) as { id_token?: unknown }
  const claims = JSON.parse(new TextDecoder().decode(fromBase64(String(token).split('.')[1] ?? ''))) as Record<string, unknown>
  const right = ISSUERS[provider].includes(String(claims.iss)) && claims.aud === asked.client_id && Number(claims.exp) * 1000 > Date.now() && claims.nonce === nonce
  if (!right || typeof claims.sub !== 'string' || !claims.sub) throw new Error('not ours')
  const email = text(claims.email, 254).toLowerCase()
  const verified = email !== '' && yes(claims.email_verified)
  // Google speaks for an address of its own or of a company it runs the mail of. Any other it only saw once.
  const proven = verified && (provider === 'apple' || /@(?:gmail|googlemail)\.com$/.test(email) || typeof claims.hd === 'string')
  return { provider, subject: claims.sub, email, proven, name: provider === 'google' ? text(claims.name, 80) : nameFromApple(user) }
}

/** Apple tells the name only the first time, beside the code. */
function nameFromApple(user: string | undefined): string {
  try {
    const { name } = JSON.parse(user ?? '') as { name?: { firstName?: unknown; lastName?: unknown } }
    return text(`${text(name?.firstName, 40)} ${text(name?.lastName, 40)}`, 80)
  } catch {
    return ''
  }
}
