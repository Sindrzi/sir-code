// How much of an OpenCode Go plan is used. OpenCode reports it for the signed-in
// account, or for the built-in key when that key is OpenCode's.

import { OPENCODE_GO_API_URL } from '../shared/config'
import type { PlanLimit, PlanLimits } from '../shared/usageTypes'
import type { Env } from './env'
import { accountAccess, consoleUrl } from './opencodeAccount'
import { scoped } from './scope'

const USAGE_PATH = '/inference/go/v1/usage'
const OPENCODE = new URL(OPENCODE_GO_API_URL).origin
const KEEP_MS = 60_000
const LABELS: [PlanLimit['id'], string][] = [
  ['rolling', '5-hour limit'],
  ['weekly', 'Weekly limit'],
  ['monthly', 'Monthly limit'],
]

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})

export function readLimits(body: unknown): PlanLimit[] {
  const usage = record(record(body).usage)
  return LABELS.flatMap(([id, label]) => {
    const { percent, resetsAt } = record(usage[id])
    if (typeof percent !== 'number' || !Number.isFinite(percent)) return []
    const reset = typeof resetsAt === 'string' ? Date.parse(resetsAt) : NaN
    return [{ id, label, percent: Math.min(100, Math.max(0, percent)), resetsAt: Number.isFinite(reset) ? reset : null }]
  })
}

/** Where the built-in key's plan can be read, or null when the key belongs to another API. */
export function builtinUsageUrl(base: string | undefined): string | null {
  try {
    return new URL(base || OPENCODE_GO_API_URL).origin === OPENCODE ? `${OPENCODE}${USAGE_PATH}` : null
  } catch {
    return null
  }
}

const recent = scoped(() => new Map<string, { at: number; limits: PlanLimit[] }>())

async function ask(url: string, token: string, headers: Record<string, string> = {}): Promise<PlanLimit[]> {
  const key = `${url} ${token}`
  const known = recent.get(key)
  if (known && Date.now() - known.at < KEEP_MS) return known.limits
  // A redirect could carry the key to another host, so none is followed.
  const response = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'sir-code/1.0', ...headers, authorization: `Bearer ${token}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null)
  // 401 is a bad key and 403 a key without a Go plan: there is nothing to show.
  const limits = response?.ok ? readLimits(await response.json().catch(() => null)) : []
  recent.clear()
  recent.set(key, { at: Date.now(), limits })
  return limits
}

export async function planLimits(env: Env, owner: string): Promise<PlanLimits> {
  const access = await accountAccess(env, owner).catch(() => null)
  let limits = access ? await ask(`${new URL(consoleUrl(env.OPENCODE_CONSOLE_URL)).origin}${USAGE_PATH}`, access.token, access.headers) : []
  const url = builtinUsageUrl(env.OPENAI_BASE_URL)
  if (!limits.length && url && env.OPENAI_API_KEY) limits = await ask(url, env.OPENAI_API_KEY)
  return limits.length ? { plan: 'OpenCode Go', limits } : null
}
