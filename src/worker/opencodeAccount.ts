// Sign in with OpenCode: the device flow OpenCode's own apps use. The app shows
// a code, the person approves it on opencode.ai, and the tokens that come back
// are kept as keyStore.ts says. They never reach the page.

import { isHeld, takeLock } from './dbLock'
import { now } from './db'
import type { Env } from './env'
import { KeyStoreError, WAIT_FOR_RENEWAL, deleteSignIn, dropWithRow, enterTokens, goneRefs, mustClean, readTokens, renewedTokens, storeRenewed, type Tokens } from './keyStore'

const CLIENT_ID = 'sir-code'
const DEFAULT_CONSOLE = 'https://opencode.ai/console'
/** Marks the connections that use the signed-in account instead of a key. */
export const OPENCODE_ACCOUNT = 'opencode'
const RENEW_BEFORE = 60_000

const isLocal = (url: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)

/** The console's address. Another one is only for a local test server or an https host. */
export function consoleUrl(value: string | undefined): string {
  try {
    const url = new URL(value ?? '')
    if (url.protocol === 'https:' || (url.protocol === 'http:' && isLocal(url))) return url.href.replace(/\/+$/, '')
  } catch {
    /* the default */
  }
  return DEFAULT_CONSOLE
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const seconds = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback)

export type Device = { deviceCode: string; userCode: string; url: string; expiresIn: number; interval: number }

/** The start of a sign-in, or null when the answer is not usable. */
export function readDevice(server: string, body: unknown): Device | null {
  const device = record(body)
  const deviceCode = text(device.device_code)
  const userCode = text(device.user_code)
  if (!deviceCode || !userCode) return null
  try {
    const url = new URL(text(device.verification_uri_complete), `${server}/`)
    // The browser is about to be sent there, so it has to be the console itself.
    if (url.origin !== new URL(server).origin) return null
    return { deviceCode, userCode, url: url.href, expiresIn: seconds(device.expires_in, 600), interval: seconds(device.interval, 5) }
  } catch {
    return null
  }
}

export type Token = { access: string; refresh: string; expiresAt: number; orgId: string }
export type Poll = { status: 'approved'; token: Token } | { status: 'pending' | 'slow_down' | 'denied' | 'expired' | 'error' }

export function readPoll(body: unknown, at: number): Poll {
  const answer = record(body)
  const access = text(answer.access_token)
  if (access) return { status: 'approved', token: { access, refresh: text(answer.refresh_token), expiresAt: at + seconds(answer.expires_in, 3_600) * 1_000, orgId: text(answer.org_id) } }
  switch (answer.error) {
    case 'authorization_pending':
      return { status: 'pending' }
    case 'slow_down':
      return { status: 'slow_down' }
    case 'access_denied':
      return { status: 'denied' }
    case 'expired_token':
    case 'invalid_grant':
      return { status: 'expired' }
    default:
      return { status: 'error' }
  }
}

export const expiresSoon = (expiresAt: number, at: number) => expiresAt - at <= RENEW_BEFORE

/** The models of a list that hold a conversation, sorted by id. OpenCode translates chat completions for those that speak another API. */
export function chatModelIds(body: unknown): string[] {
  const { data } = record(body)
  if (!Array.isArray(data)) return []
  return data
    .map(record)
    .filter((model) => text(model.id) && model.type === 'chat')
    .map((model) => text(model.id))
    .sort((a, b) => a.localeCompare(b))
}

const AGENT = { accept: 'application/json', 'user-agent': 'sir-code/1.0' }
const post = (url: string, json: unknown) =>
  fetch(url, { method: 'POST', headers: { ...AGENT, 'content-type': 'application/json' }, body: JSON.stringify(json), signal: AbortSignal.timeout(15_000) })
const readJson = (response: Response): Promise<unknown> => response.json().catch(() => null)

/** Starts a sign-in. The device code stays here; the page gets an id for it. */
export async function startSignIn(env: Env, db: D1Database, owner: string) {
  const server = consoleUrl(env.OPENCODE_CONSOLE_URL)
  const response = await post(`${server}/auth/device/code`, { client_id: CLIENT_ID, supports_org_scope: true })
  const device = response.ok ? readDevice(server, await readJson(response)) : null
  if (!device) throw new Error('OpenCode did not start the sign-in. Try again in a moment.')
  const id = crypto.randomUUID()
  await db.batch([
    db.prepare(`DELETE FROM opencode_logins WHERE owner_sub = ?`).bind(owner),
    db.prepare(`INSERT INTO opencode_logins (id, owner_sub, device_code, expires_at) VALUES (?, ?, ?, ?)`).bind(id, owner, device.deviceCode, now() + device.expiresIn * 1_000),
  ])
  return { id, userCode: device.userCode, url: device.url, interval: device.interval, expiresIn: device.expiresIn }
}

/** Asks once whether the person has approved; saves the account when they have. */
export async function pollSignIn(env: Env, db: D1Database, owner: string, id: string): Promise<{ status: Poll['status'] }> {
  const login = await db.prepare(`SELECT device_code, expires_at FROM opencode_logins WHERE owner_sub = ? AND id = ?`).bind(owner, id).first<{ device_code: string; expires_at: number }>()
  if (!login || login.expires_at < now()) return { status: 'expired' }
  const server = consoleUrl(env.OPENCODE_CONSOLE_URL)
  const response = await post(`${server}/auth/device/token`, {
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    device_code: login.device_code,
    client_id: CLIENT_ID,
  })
  const poll = readPoll(await readJson(response), now())
  if (poll.status !== 'approved') {
    if (poll.status === 'denied' || poll.status === 'expired') await db.prepare(`DELETE FROM opencode_logins WHERE id = ?`).bind(id).run()
    return { status: poll.status }
  }
  // The code works once, so the tokens are saved before anything else can fail.
  const before = await loadAccount(db, owner)
  await enterTokens(env, db, owner, 'opencode_accounts', { access: poll.token.access, refresh: poll.token.refresh }, (kept) => [
    db.prepare(`DELETE FROM opencode_logins WHERE id = ?`).bind(id),
    db
      .prepare(
        `INSERT INTO opencode_accounts (owner_sub, access_token, refresh_token, key_ref, expires_at, org_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_sub) DO UPDATE SET access_token = excluded.access_token, refresh_token = excluded.refresh_token, key_ref = excluded.key_ref, expires_at = excluded.expires_at,
           org_id = excluded.org_id, org_name = '', email = '', renewing_at = 0, updated_at = MAX(excluded.updated_at, opencode_accounts.updated_at + 1)`,
      )
      .bind(owner, kept.access, kept.refresh, kept.ref, poll.token.expiresAt, poll.token.orgId, now()),
    ...(before?.access_token ? [mustClean(db, owner)] : []),
  ])
  await describeAccount(server, db, owner, poll.token)
  await connectModels(env, db, owner)
  return { status: 'approved' }
}

/** Who signed in and for which workspace. Without an answer the account still works. */
async function describeAccount(server: string, db: D1Database, owner: string, token: Token) {
  const get = (path: string) =>
    fetch(`${server}${path}`, { headers: { ...AGENT, authorization: `Bearer ${token.access}` }, signal: AbortSignal.timeout(10_000) })
      .then((response) => (response.ok ? readJson(response) : null))
      .catch(() => null)
  const [user, list] = await Promise.all([get('/api/user'), get('/api/orgs')])
  const orgs = (Array.isArray(list) ? list : []).map(record).sort((a, b) => text(a.name).localeCompare(text(b.name)))
  const org = token.orgId ? orgs.find((entry) => entry.id === token.orgId) : orgs[0]
  await db
    .prepare(`UPDATE opencode_accounts SET email = ?, org_id = ?, org_name = ? WHERE owner_sub = ?`)
    .bind(text(record(user).email), token.orgId || text(org?.id), text(org?.name), owner)
    .run()
}

/** Lists the account's models as connections: the Go plan when there is one, and the pay-as-you-go ones. */
export async function connectModels(env: Env, db: D1Database, owner: string): Promise<void> {
  const access = await accountAccess(env, owner)
  if (!access) return
  const root = `${new URL(consoleUrl(env.OPENCODE_CONSOLE_URL)).origin}/inference`
  const read = (url: string) => fetch(url, { headers: { ...AGENT, ...access.headers, authorization: `Bearer ${access.token}` }, signal: AbortSignal.timeout(15_000) }).catch(() => null)
  // The usage of a Go plan only answers for someone who has one.
  const usage = await read(`${root}/go/v1/usage`)
  const bases = [...(usage?.ok ? [{ name: 'OpenCode Go', base: `${root}/go/openai/v1` }] : []), { name: 'OpenCode', base: `${root}/openai/v1` }]
  for (const { name, base } of bases) {
    const response = await read(`${base}/models`)
    const models = response?.ok ? chatModelIds(await readJson(response)) : []
    if (!models.length) continue
    // The id stays through a new sign-in, so chats keep their model.
    const known = await db.prepare(`SELECT id FROM ai_connections WHERE owner_sub = ? AND account = ? AND base_url = ?`).bind(owner, OPENCODE_ACCOUNT, base).first<{ id: string }>()
    await (known
      ? db.prepare(`UPDATE ai_connections SET models = ?, models_at = ? WHERE id = ?`).bind(JSON.stringify(models), now(), known.id)
      : db
          .prepare(
            `INSERT INTO ai_connections (id, owner_sub, name, kind, provider, base_url, api_key, models, key_hint, account, created_at, models_at)
             VALUES (?, ?, ?, 'chat', 'opencode', ?, '', ?, 'signed in', ?, ?, ?)`,
          )
          .bind(crypto.randomUUID(), owner, name, base, JSON.stringify(models), OPENCODE_ACCOUNT, now(), now())
    ).run()
  }
}

type AccountRow = { access_token: string; refresh_token: string; key_ref: string; expires_at: number; org_id: string; org_name: string; email: string; renewing_at: number; updated_at: number }
const loadAccount = (db: D1Database, owner: string) =>
  db.prepare(`SELECT access_token, refresh_token, key_ref, expires_at, org_id, org_name, email, renewing_at, updated_at FROM opencode_accounts WHERE owner_sub = ?`).bind(owner).first<AccountRow>()

export async function accountStatus(db: D1Database, owner: string) {
  const row = await loadAccount(db, owner)
  return row ? { connected: true, email: row.email, organization: row.org_name, ...((await goneRefs(db)).has(row.key_ref) ? { keyGone: true } : {}) } : { connected: false, email: '', organization: '' }
}

/**
 * The account's token and headers, renewed when it is about to run out; null
 * when the person has to sign in again. Throws when the key manager does not
 * give the tokens out.
 */
export async function accountAccess(env: Env, owner: string): Promise<{ token: string; headers: Record<string, string> } | null> {
  const db = env.DB
  if (!db) return null
  const deadline = now() + WAIT_FOR_RENEWAL
  const access = (row: AccountRow, { access: token }: Tokens) => ({ token, headers: (row.org_id ? { 'x-org-id': row.org_id } : {}) as Record<string, string> })
  for (;;) {
    const row = await loadAccount(db, owner)
    if (!row) return null
    if (!expiresSoon(row.expires_at, now())) return access(row, await readTokens(env, row))
    // A refresh token works once. Replies running side by side take turns, and
    // the ones that waited read what the first one saved. The tokens are read
    // before, because the system may first ask the person to unlock; the lock
    // is only for a row that is still the same then.
    const tokens = isHeld(row.renewing_at) ? null : await readTokens(env, row, { fresh: true })
    const release = tokens && (await takeLock(db, { table: 'opencode_accounts', column: 'renewing_at', owner, seen: row.updated_at }))
    if (!release) {
      if (now() > deadline) throw new KeyStoreError('busy')
      await new Promise((resolve) => setTimeout(resolve, 200))
      continue
    }
    const renewed = await renew(env, db, owner, row, tokens).finally(release)
    if (renewed === 'saved') continue
    // A console that is briefly away does not end a token that still works.
    return renewed === 'away' && row.expires_at > now() ? access(row, tokens) : null
  }
}

/** With the lock held, for the row and tokens as they are. */
async function renew(env: Env, db: D1Database, owner: string, row: AccountRow, tokens: Tokens): Promise<'saved' | 'away' | 'ended'> {
  const response = await post(`${consoleUrl(env.OPENCODE_CONSOLE_URL)}/auth/device/token`, { grant_type: 'refresh_token', refresh_token: tokens.refresh, client_id: CLIENT_ID }).catch(() => null)
  const poll: Poll = response ? readPoll(await readJson(response), now()) : { status: 'error' }
  if (poll.status !== 'approved') return poll.status === 'error' ? 'away' : 'ended'
  const next = await renewedTokens(env, row, { access: poll.token.access, refresh: poll.token.refresh || tokens.refresh })
  await storeRenewed(env, db, owner, row, next, (at) =>
    db
      .prepare(`UPDATE opencode_accounts SET access_token = ?, refresh_token = ?, expires_at = ?, updated_at = ? WHERE owner_sub = ? AND updated_at = ?`)
      .bind(next.access, next.refresh, poll.token.expiresAt, at, owner, row.updated_at),
  )
  return 'saved'
}

const forgetAccount = (db: D1Database, owner: string, row: AccountRow | null) =>
  db.batch([
    ...(row?.access_token ? [mustClean(db, owner)] : []),
    deleteSignIn(db, 'opencode_accounts', owner, row),
    db.prepare(`DELETE FROM opencode_logins WHERE owner_sub = ?`).bind(owner),
    // Those of a sign-in that came meanwhile stay.
    db.prepare(`DELETE FROM ai_connections WHERE owner_sub = ?1 AND account = ?2 AND NOT EXISTS (SELECT 1 FROM opencode_accounts WHERE owner_sub = ?1)`).bind(owner, OPENCODE_ACCOUNT),
  ])

/** What ends the sign-in at OpenCode, when it can be reached. The tokens are read now, before anything deletes them. */
export async function endAtOpenCode(env: Env, db: D1Database, owner: string): Promise<() => Promise<void>> {
  const row = await loadAccount(db, owner)
  const tokens = row && (await readTokens(env, row).catch(() => null))
  return async () => {
    if (!tokens?.refresh) return
    await fetch(`${consoleUrl(env.OPENCODE_CONSOLE_URL)}/auth/oauth/revoke`, {
      method: 'POST',
      headers: AGENT,
      body: new URLSearchParams({ token: tokens.refresh, token_type_hint: 'refresh_token', client_id: CLIENT_ID }),
      signal: AbortSignal.timeout(5_000),
    }).catch(() => null)
  }
}

/** Ends the sign-in here and at OpenCode. Throws while its tokens cannot be deleted. */
export async function signOut(env: Env, db: D1Database, owner: string): Promise<void> {
  const row = await loadAccount(db, owner)
  const end = await endAtOpenCode(env, db, owner)
  await dropWithRow(env, db, row?.key_ref ?? '', () => forgetAccount(db, owner, row))
  await end()
}
