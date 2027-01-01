import { Hono } from 'hono'

import { AI_PROVIDERS, normalizeProviderId, type ProviderId } from '../../shared/config'
import { CHATGPT_HINT } from '../../shared/keyStore'
import type { ChatGptStatus, ProviderConnection } from '../../shared/types'
import { aiConfigured, chatgptAtOnce, chatgptHasPlanUse, fetchChatgptModels } from '../ai'
import { privateJson } from '../auth'
import { savedChatgptModels } from '../chatgpt'
import { accountAccess, accountStatus, connectModels, endAtOpenCode, pollSignIn, signOut, startSignIn } from '../opencodeAccount'
import { checkOpenCodeKey, type KeyCheck } from '../opencodeApi'
import { claudeStatus } from '../claudeAgent'
import { now } from '../db'
import { whenFree } from '../dbLock'
import { askProvider, modelIds, storedModels } from '../modelList'
import { isCloudflare } from '../cloudflareAi'
import type { AppContext } from '../env'
import { callService } from '../service'
import { KeyStoreError, connectionRef, deleteSignIn, dropWithRow, enterTokens, goneRefs, keepKey, keyStore, keysPlace, moveKeys, mustClean, readKey, removeAllKeys } from '../keyStore'

export const providers = new Hono<AppContext>()

type Row = {
  id: string
  name: string
  kind: string
  provider: string
  base_url: string
  models: string
  key_hint: string
  created_at: number
  key_ref?: string
}

const MAX_KEY = 4_000

const toConnection = (row: Row, gone?: Set<string>): ProviderConnection => ({
  id: row.id,
  name: row.name,
  kind: row.kind === 'image' ? 'image' : row.kind === 'audio' ? 'audio' : row.kind === 'ocr' ? 'ocr' : 'chat',
  provider: normalizeProviderId(row.provider),
  baseUrl: row.base_url,
  models: storedModels(row.models),
  keyHint: row.key_hint,
  createdAt: Number(row.created_at) || 0,
  ...(row.key_ref && gone?.has(row.key_ref) ? { keyGone: true } : {}),
})

/** Accepts only an http(s) base URL, without a trailing slash. */
function cleanBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().replace(/\/+$/, '')
  if (!text) return null
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? text : null
  } catch {
    return null
  }
}

const presetOf = (value: unknown): ProviderId => normalizeProviderId(value)

const chatgptStatus = ({ account, list }: Awaited<ReturnType<typeof chatgptAtOnce>>, gone: Set<string>): ChatGptStatus =>
  account
    ? {
        connected: true,
        ...(account.email ? { email: account.email } : {}),
        models: account.models ?? [],
        list,
        ...(account.expiresAt ? { expiresAt: account.expiresAt } : {}),
        ...(gone.has(account.keyRef) ? { keyGone: true } : {}),
      }
    : { connected: false, models: [], list }

/** What the key manager says when it did not do its part, for the page. */
providers.onError((error, c) => {
  if (error instanceof KeyStoreError) return c.json({ error: error.message }, 503)
  throw error
})

providers.get('/', async (c) => {
  const owner = c.get('user').sub
  const rows = await c.get('db').prepare(`SELECT * FROM ai_connections WHERE owner_sub = ? ORDER BY created_at ASC`).bind(owner).all<Row>()
  const gone = await goneRefs(c.get('db'))
  const chatgpt = chatgptStatus(await chatgptAtOnce(c.env, owner, (work) => c.executionCtx.waitUntil(work)), gone)
  const opencode = await accountStatus(c.get('db'), owner)
  return privateJson(c, { items: rows.results.map((row) => toConnection(row, gone)), chatgpt, opencode, builtin: aiConfigured(c.env) })
})

/** Claude Agent: whether the person's Claude Code is there, signed in and new enough. */
providers.get('/claude', async (c) => privateJson(c, await claudeStatus(c.env, c.req.query('again') === '1')))
providers.put('/claude', async (c) => {
  const { path } = await c.req.json<{ path?: unknown }>().catch(() => ({ path: undefined }))
  if (typeof path !== 'string' || path.length > 1_000) return c.json({ error: 'Enter the path of the program.' }, 400)
  const response = await callService(c.env, '/claude-agent/settings', { json: { path } }).catch(() => null)
  if (!response?.ok) return c.json({ error: 'The Sir Code desktop app does not answer.' }, 503)
  return privateJson(c, await response.json())
})

/** Lists a provider's models before anything is saved, so the form can offer them. */
providers.post('/catalog', async (c) => {
  const input = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const provider = presetOf(input.provider)
  const preset = AI_PROVIDERS.find((entry) => entry.id === provider)
  const baseUrl = cleanBaseUrl(input.baseUrl) ?? cleanBaseUrl(preset?.baseUrl)
  if (!baseUrl) return c.json({ error: 'Enter the API base URL.' }, 400)
  const refused = c.env.CLOUD?.refuse(baseUrl)
  if (refused) return c.json({ error: refused }, 400)
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
  try {
    const known = await checkOpenCodeKey(provider, baseUrl, apiKey)
    return privateJson(c, { models: (await askProvider(provider, baseUrl, apiKey, input.kind === 'image' || input.kind === 'audio' ? input.kind : 'chat')).models, ...known })
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : 'Could not read that API.' }, 400)
  }
})

providers.post('/', async (c) => {
  const owner = c.get('user').sub
  const input = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const provider = presetOf(input.provider)
  // Claude makes neither pictures nor sound. One Cloudflare connection does all,
  // and is kept with the chat ones; OCR.space only reads.
  const kind = provider === 'ocrspace' ? 'ocr' : provider === 'anthropic' || isCloudflare(provider) ? 'chat' : input.kind === 'image' ? 'image' : input.kind === 'audio' ? 'audio' : 'chat'
  const preset = AI_PROVIDERS.find((entry) => entry.id === provider)
  const baseUrl = cleanBaseUrl(input.baseUrl) ?? cleanBaseUrl(preset?.baseUrl)
  if (!baseUrl) return c.json({ error: 'Enter the API base URL.' }, 400)
  const refused = c.env.CLOUD?.refuse(baseUrl)
  if (refused) return c.json({ error: refused }, 400)
  if (baseUrl.includes('ACCOUNT_ID')) return c.json({ error: 'Enter your Cloudflare Account ID.' }, 400)
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
  if (apiKey.length > MAX_KEY || /\s/.test(apiKey)) return c.json({ error: 'That API key is not valid.' }, 400)
  const localHost = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(`${baseUrl}/`)
  if (!apiKey && !(provider === 'custom' && localHost)) return c.json({ error: 'Enter the API key.' }, 400)
  const name =
    typeof input.name === 'string' && input.name.trim()
      ? input.name.trim().slice(0, 60)
      : `${preset?.name ?? 'Custom'}${kind === 'image' ? ' images' : kind === 'audio' ? ' audio' : ''}`

  let known: KeyCheck
  try {
    known = await checkOpenCodeKey(provider, baseUrl, apiKey)
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : 'The API key was refused.' }, 400)
  }

  let models = modelIds(input.models)
  // Named one by one, they stay as they are; otherwise the list is kept new.
  const picked = models.length > 0
  let details = ''
  // The list of Claude's models also checks the key and says what they can do.
  if (!picked || provider === 'anthropic') {
    try {
      const asked = await askProvider(provider, baseUrl, apiKey, kind)
      if (!picked) models = asked.models
      details = asked.details
    } catch (error) {
      // Image and audio APIs may list no catalogue; a chat one must.
      if (kind === 'chat') return c.json({ error: error instanceof Error ? error.message : 'Could not read that API.' }, 400)
    }
  }

  const row: Row = {
    id: crypto.randomUUID(),
    name,
    kind,
    provider,
    base_url: baseUrl,
    models: JSON.stringify(models),
    key_hint: apiKey ? `…${apiKey.slice(-4)}` : 'no key',
    created_at: now(),
  }
  const kept = await keepKey(c.env, await connectionRef(c.get('db'), row.name, row.id), apiKey)
  await c
    .get('db')
    .prepare(
      `INSERT INTO ai_connections (id, owner_sub, name, kind, provider, base_url, api_key, key_ref, models, key_hint, created_at, models_at, picked, details)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(row.id, owner, row.name, row.kind, row.provider, row.base_url, kept.stored, kept.ref, row.models, row.key_hint, row.created_at, row.created_at, picked ? 1 : 0, details)
    .run()
  return privateJson(c, { connection: toConnection(row), ...known })
})

/** Sign in with OpenCode: start, then ask until the person has approved the code. */
providers.post('/opencode/start', async (c) => {
  try {
    return privateJson(c, await startSignIn(c.env, c.get('db'), c.get('user').sub))
  } catch (error) {
    console.error('OpenCode sign-in did not start', error)
    return c.json({ error: 'Could not reach OpenCode. Check the connection and try again.' }, 502)
  }
})

providers.post('/opencode/poll', async (c) => {
  const { id } = await c.req.json<{ id?: unknown }>().catch(() => ({}) as { id?: unknown })
  if (typeof id !== 'string' || !id) return c.json({ error: 'Start the sign-in again.' }, 400)
  try {
    return privateJson(c, await pollSignIn(c.env, c.get('db'), c.get('user').sub, id))
  } catch (error) {
    // The console did not answer this time; the page asks again.
    console.error('OpenCode sign-in check failed', error)
    return privateJson(c, { status: 'error' })
  }
})

providers.delete('/opencode', async (c) => {
  await signOut(c.env, c.get('db'), c.get('user').sub)
  return privateJson(c, { ok: true })
})

// Where the keys are, a new try to move those that are left, and an end to all
// of them. None of these gives out a key or the name of an entry.
providers.get('/keys', async (c) => privateJson(c, { place: await keysPlace(c.env, c.get('db'), c.get('user').sub) }))

providers.post('/keys/move', async (c) => {
  // This very request may have started the cleaning of the database file.
  return privateJson(c, {
    place: await whenFree(async () => {
      await moveKeys(c.env, c.get('db'), c.get('user').sub, { force: true })
      return keysPlace(c.env, c.get('db'), c.get('user').sub)
    }),
  })
})

providers.delete('/keys', async (c) => {
  const end = await whenFree(() => endAtOpenCode(c.env, c.get('db'), c.get('user').sub))
  const note = await whenFree(() => removeAllKeys(c.env, c.get('db'), c.get('user').sub)).finally(end)
  return privateJson(c, { ok: true, ...(note ? { note } : {}) })
})

providers.post('/:id/test', async (c) => {
  const row = await c
    .get('db')
    .prepare(`SELECT * FROM ai_connections WHERE owner_sub = ? AND id = ?`)
    .bind(c.get('user').sub, c.req.param('id'))
    .first<Row & { account: string; api_key: string; key_ref: string }>()
  if (!row) return c.json({ error: 'Not found.' }, 404)
  try {
    if (row.account) {
      if (!(await accountAccess(c.env, c.get('user').sub))) throw new Error('Your OpenCode sign-in has ended. Sign in again.')
      await connectModels(c.env, c.get('db'), c.get('user').sub)
    }
    const key = await readKey(c.env, row.api_key, row.key_ref)
    // The list alone says nothing of an OpenCode key. That of a sign-in was used just now.
    const known = row.account ? {} : await checkOpenCodeKey(normalizeProviderId(row.provider), row.base_url, key)
    const { models } = await askProvider(normalizeProviderId(row.provider), row.base_url, key, row.kind)
    return privateJson(c, { ok: true, models: models.length, ...(known.unchecked ? { unchecked: true } : {}) })
  } catch (error) {
    return c.json({ ok: false, error: error instanceof Error ? error.message : 'Could not reach that API.' }, 400)
  }
})

// Before `/:id`, which would take this for a connection.
providers.delete('/chatgpt', async (c) => {
  const owner = c.get('user').sub
  const db = c.get('db')
  const row = await db.prepare(`SELECT access_token, key_ref, updated_at FROM chatgpt_accounts WHERE owner_sub = ?`).bind(owner).first<{ access_token: string; key_ref: string; updated_at: number }>()
  await dropWithRow(c.env, db, row?.key_ref ?? '', () => db.batch([...(row?.access_token ? [mustClean(db, owner)] : []), deleteSignIn(db, 'chatgpt_accounts', owner, row)]))
  // Only the desktop app has one; what it cannot delete now it deletes at its next start.
  await keyStore(c.env).remove(CHATGPT_HINT).catch(() => {})
  return privateJson(c, { ok: true })
})

providers.delete('/:id', async (c) => {
  const owner = c.get('user').sub
  const id = c.req.param('id')
  const db = c.get('db')
  const row = await db.prepare(`SELECT api_key, key_ref FROM ai_connections WHERE owner_sub = ? AND id = ?`).bind(owner, id).first<{ api_key: string; key_ref: string }>()
  // Its key goes first: without the row nobody would know the entry any more.
  if (row) await dropWithRow(c.env, db, row.key_ref, () => db.batch([...(row.api_key ? [mustClean(db, owner)] : []), db.prepare(`DELETE FROM ai_connections WHERE owner_sub = ? AND id = ?`).bind(owner, id)]))
  // Chats that used one of its models fall back to the built-in default on their
  // next reply; the old model id simply resolves to nothing now.
  return privateJson(c, { ok: true })
})

providers.get('/chatgpt', async (c) => {
  return privateJson(c, chatgptStatus(await chatgptAtOnce(c.env, c.get('user').sub, (work) => c.executionCtx.waitUntil(work)), await goneRefs(c.get('db'))))
})

/**
 * Saves what the desktop app's OAuth flow returned. The tokens are used by the
 * Worker for inference and are never sent back to the page.
 */
providers.put('/chatgpt', async (c) => {
  const owner = c.get('user').sub
  const input = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const text = (key: string, max: number) => (typeof input[key] === 'string' ? (input[key] as string).trim().slice(0, max) : '')
  const accessToken = text('accessToken', 20_000)
  const refreshToken = text('refreshToken', 20_000)
  const clientId = text('clientId', 300)
  const hostId = text('hostId', 300)
  const idToken = text('idToken', 40_000)
  const scopes = text('scopes', 1_000)
  const email = text('email', 300)
  const expiresAt = typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) ? Math.round(input.expiresAt) : 0
  if (!accessToken || !clientId || !hostId) return c.json({ error: 'The ChatGPT sign-in did not return usable credentials.' }, 400)

  if (!chatgptHasPlanUse({ scopes }) && !scopes.includes('chatgpt.tokens.use.direct')) {
    return c.json({ error: 'ChatGPT plan use was not granted. Approve "use your ChatGPT plan" during sign-in, or connect an OpenAI API key instead.' }, 400)
  }

  // The account's own list. One that cannot be read now is asked for again.
  const { models } = await fetchChatgptModels(accessToken).catch(() => ({ models: null }))

  const db = c.get('db')
  const before = await db.prepare(`SELECT access_token FROM chatgpt_accounts WHERE owner_sub = ?`).bind(owner).first<{ access_token: string }>()
  await enterTokens(c.env, db, owner, 'chatgpt_accounts', { access: accessToken, refresh: refreshToken, id: idToken }, (kept) => [
    db
      .prepare(
        `INSERT INTO chatgpt_accounts (owner_sub, email, client_id, host_id, access_token, refresh_token, id_token, key_ref, scopes, models, expires_at, updated_at, models_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_sub) DO UPDATE SET email = excluded.email, client_id = excluded.client_id, host_id = excluded.host_id,
           access_token = excluded.access_token, refresh_token = excluded.refresh_token, id_token = excluded.id_token, key_ref = excluded.key_ref,
           scopes = excluded.scopes, models = excluded.models, expires_at = excluded.expires_at, updated_at = MAX(excluded.updated_at, chatgpt_accounts.updated_at + 1), models_at = excluded.models_at`,
      )
      .bind(owner, email, clientId, hostId, kept.access, kept.refresh, kept.id, kept.ref, scopes, savedChatgptModels(models), expiresAt, now(), now()),
    ...(before?.access_token ? [mustClean(db, owner)] : []),
  ])
  return privateJson(c, { ok: true, models: models ?? [] })
})
