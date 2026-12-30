// OpenCode's inference API beyond chat: decision models, speech and
// transcription. Used with the signed-in account or the built-in key, whichever
// is there, and only ever sent to OpenCode.

import { OPENCODE_GO_API_URL, isOpenCode, type ProviderId } from '../shared/config'
import type { Env } from './env'
import { accountAccess, consoleUrl } from './opencodeAccount'
import { reasonOf } from './providerReason'

/** One way in: the API's root, and what to sign requests with. */
export type OpenCodeAccess = { url: string; token: string; headers: Record<string, string> }

const OPENCODE = new URL(OPENCODE_GO_API_URL).origin

/** The API's address for the built-in key, or null when that key is another provider's. */
export function builtinInference(env: Pick<Env, 'OPENAI_BASE_URL' | 'OPENCODE_INFERENCE_URL'>): string | null {
  try {
    if (env.OPENCODE_INFERENCE_URL) {
      const url = new URL(env.OPENCODE_INFERENCE_URL)
      return url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname) ? url.href.replace(/\/+$/, '') : null
    }
    return new URL(env.OPENAI_BASE_URL || OPENCODE_GO_API_URL).origin === OPENCODE ? `${OPENCODE}/inference` : null
  } catch {
    return null
  }
}

/** The account first, then the built-in key. Empty when neither belongs to OpenCode. */
export async function openCodeKeys(env: Env, owner: string): Promise<OpenCodeAccess[]> {
  const found: OpenCodeAccess[] = []
  const account = env.DB ? await accountAccess(env, owner).catch(() => null) : null
  if (account) found.push({ url: `${new URL(consoleUrl(env.OPENCODE_CONSOLE_URL)).origin}/inference`, token: account.token, headers: account.headers })
  const url = env.OPENAI_API_KEY ? builtinInference(env) : null
  if (url && env.OPENAI_API_KEY) found.push({ url, token: env.OPENAI_API_KEY, headers: {} })
  return found
}

/** Each key on the Go plan first, then on the prepaid balance. */
export const withGo = (keys: OpenCodeAccess[]): OpenCodeAccess[] => keys.flatMap((key) => [{ ...key, url: `${key.url}/go` }, key])

/** What is known of a key that was not refused. `unchecked`: OpenCode did not say whether it works. */
export type KeyCheck = { note?: string; unchecked?: true }

/**
 * Checks that a key is entered for the way of paying it has. OpenCode's keys
 * all look alike and its lists of models are public, so only the usage of a Go
 * plan tells them apart: 401 is no key, and a 403 names the missing plan
 * (opencode.ai/docs, Go, Usage). Throws when the key cannot work there. The
 * keys of other providers are not looked at.
 */
export async function checkOpenCodeKey(provider: ProviderId, baseUrl: string, key: string): Promise<KeyCheck> {
  if (!isOpenCode(provider)) return {}
  const [, root, go] = /^(.+\/inference)(\/go)?\/openai\/v1$/.exec(baseUrl) ?? []
  if (!root || !key) return { unchecked: true }
  // A redirect could carry the key to another host, so none is followed.
  const response = await fetch(`${root}/go/v1/usage`, {
    headers: { accept: 'application/json', 'user-agent': 'sir-code/1.0', authorization: `Bearer ${key}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null)
  const body = (await response?.json().catch(() => null)) as { error?: { type?: unknown } } | null
  if (response?.status === 401) throw new Error('The API key was refused.')
  if (response?.ok) return go ? {} : { note: 'This key belongs to an OpenCode Go plan. Here its replies are paid from your balance. To use the plan, choose OpenCode Go instead.' }
  if (response?.status !== 403) return { unchecked: true }
  const reason = reasonOf(body, { key })
  const noPlan = body?.error?.type === 'EntitlementError' || /subscription required/i.test(reason)
  if (!go) return noPlan ? {} : { unchecked: true }
  throw new Error(
    noPlan ? 'OpenCode Go does not cover this key. It belongs to OpenCode pay-as-you-go: choose that provider instead.' : `OpenCode refused this key for Go${reason ? `: ${reason}` : ' and gave no reason.'}`,
  )
}
