// Sign in with ChatGPT, for the desktop app.
//
// OpenAI's open-source sign-in flow registers the client during the first
// sign-in (client_id=dynamic_agent_client), sends the person to the system
// browser and returns the code to an HTTP loopback listener. This module runs
// that listener, exchanges the code with PKCE, checks the ID token and gives
// the tokens to the app. Nothing is logged. A file keeps what the next sign-in
// needs; its ID token is in the system's key manager where there is one.

import { createHash, createPublicKey, randomBytes, randomUUID, verify as verifySignature } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'

import { keyRef } from '../src/shared/keyStore.ts'
import { dropDrafts, writeWhole } from './wholeFile.mjs'

const AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize'
const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
const JWKS_URL = 'https://auth.openai.com/.well-known/jwks.json'
const ISSUER = 'https://auth.openai.com'
const RESOURCE = 'https://api.openai.com/v1'
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const REGISTRATION_CLIENT = 'dynamic_agent_client'
const TIMEOUT_MS = 5 * 60_000

const base64url = (buffer) => buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const decodeJwt = (token) => {
  const part = String(token || '').split('.')[1]
  if (!part) return null
  try {
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    const payload = JSON.parse(json)
    return payload && typeof payload === 'object' ? payload : null
  } catch {
    return null
  }
}

/** Checks the ID token's signature, issuer, audience, expiry and nonce. */
async function verifyIdToken(token, clientId, nonce) {
  const parts = String(token || '').split('.')
  if (parts.length !== 3) throw new Error('The sign-in token was not readable.')
  const header = JSON.parse(Buffer.from(parts[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
  const payload = decodeJwt(token)
  if (!payload || typeof payload !== 'object') throw new Error('The sign-in token was not readable.')
  if (payload.iss !== ISSUER) throw new Error('The sign-in came from an unexpected issuer.')
  const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (!audience.includes(clientId)) throw new Error('The sign-in token belongs to a different client.')
  if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) throw new Error('The sign-in token has expired.')
  if (payload.nonce !== nonce) throw new Error('The sign-in response did not match this request.')

  const jwks = await fetch(JWKS_URL, { signal: AbortSignal.timeout(15_000) })
  if (!jwks.ok) throw new Error('Could not check the sign-in token.')
  const keys = (await jwks.json())?.keys
  const jwk = Array.isArray(keys) ? keys.find((key) => key.kid === header.kid) ?? keys[0] : null
  if (!jwk) throw new Error('Could not check the sign-in token.')
  const key = createPublicKey({ key: jwk, format: 'jwk' })
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`)
  const signature = Buffer.from(parts[2].replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  if (!verifySignature('RSA-SHA256', signed, key, signature)) throw new Error('The sign-in token was not signed by OpenAI.')
  return payload
}

const storePath = (userData) => path.join(userData, 'chatgpt-auth.json')

/** What was saved from an earlier sign-in: the issued client, host id and hints. */
async function readStore(userData) {
  try {
    const parsed = JSON.parse(await readFile(storePath(userData), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const writeStore = (userData, value) => writeWhole(storePath(userData), `${JSON.stringify(value, null, 2)}\n`)

/** What to save, with the ID token in the key manager when that takes it. */
async function withHint(keys, value) {
  if (!value.idToken || !keys || (await keys.status()).kind === 'none') return value
  try {
    // The host id is of this data folder, so two copies of the app have two entries.
    const idRef = keyRef('ChatGPT sign-in page', String(value.hostId ?? '').slice(-12))
    await keys.set(idRef, value.idToken)
    return { ...value, idToken: '', idRef }
  } catch {
    return value
  }
}

/** Moves the ID token of an earlier sign-in out of the file, at the start of the app. */
export async function moveChatGptHint({ userData, keys }) {
  await dropDrafts(storePath(userData))
  const saved = await readStore(userData)
  if (saved.forgotten) return void (await forgetChatGptHint({ userData, keys }))
  if (typeof saved.idToken !== 'string' || !saved.idToken) return
  const next = await withHint(keys, saved)
  if (next !== saved) await writeStore(userData, next)
}

/** One browser sign-in, from opening the page to the tokens coming back. */
export async function connectChatGpt({ userData, openExternal, keys = null, appName = 'Sir Code' }) {
  const saved = await readStore(userData)
  // Only a hint: without it the page asks who signs in.
  if (!saved.idToken && saved.idRef && !saved.forgotten) saved.idToken = (await keys?.get(saved.idRef).catch(() => null)) ?? ''
  const hostId = typeof saved.hostId === 'string' && saved.hostId ? saved.hostId : `urn:uuid:${randomUUID()}`
  const knownClient = typeof saved.clientId === 'string' && saved.clientId ? saved.clientId : ''
  const state = base64url(randomBytes(32))
  const nonce = base64url(randomBytes(32))
  const verifier = base64url(randomBytes(64))
  const challenge = base64url(createHash('sha256').update(verifier).digest())

  const result = await new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      server.close(() => undefined)
      resolve(value)
    }
    const server = createServer((request, response) => {
      const url = new URL(request.url || '/', `http://127.0.0.1:${server.address()?.port ?? 0}`)
      if (url.pathname !== '/auth/callback') {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('Not found')
        return
      }
      const page = (title, detail) =>
        `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
        `<body style="font:15px system-ui;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1a1916;background:#f8f7f3">` +
        `<h1 style="font-size:1.2rem">${title}</h1><p style="line-height:1.6;color:#5f5b54">${detail}</p></body>`
      const error = url.searchParams.get('error')
      const returnedState = url.searchParams.get('state')
      if (error) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        response.end(page('Sign-in cancelled', 'Nothing was changed. You can close this window and try again.'))
        finish({ ok: false, error: error === 'access_denied' ? 'Sign-in was cancelled.' : `OpenAI returned: ${error}` })
        return
      }
      if (returnedState !== state) {
        response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
        response.end(page('Sign-in failed', 'This response did not match the request. Close this window and try again.'))
        finish({ ok: false, error: 'The sign-in response did not match this request.' })
        return
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(page('Signed in', 'You can close this window and return to Sir Code.'))
      finish({
        ok: true,
        code: url.searchParams.get('code') || '',
        clientId: url.searchParams.get('client_id') || knownClient,
        redirectUri: `http://127.0.0.1:${server.address()?.port}/auth/callback`,
        scope: url.searchParams.get('scope') || '',
      })
    })

    timer = setTimeout(() => {
      finish({ ok: false, error: 'The sign-in timed out. Try again, or connect an OpenAI API key instead.' })
    }, TIMEOUT_MS)

    server.on('error', (error) => {
      finish({ ok: false, error: error?.code === 'EADDRINUSE' ? 'Port 1455 is busy. Close the other sign-in and try again.' : 'Could not start the local sign-in listener.' })
    })

    server.listen(1455, '127.0.0.1', () => {
      const address = server.address()
      const redirectUri = `http://127.0.0.1:${address.port}/auth/callback`
      const params = new URLSearchParams({
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: SCOPES,
        resource: RESOURCE,
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        ext_agent_host_id: hostId,
      })
      if (knownClient) {
        params.set('client_id', knownClient)
        if (typeof saved.idToken === 'string' && saved.idToken) params.set('id_token_hint', saved.idToken)
        if (typeof saved.email === 'string' && saved.email) params.set('login_hint', saved.email)
      } else {
        params.set('client_id', REGISTRATION_CLIENT)
        params.set('agent_name_hint', appName)
      }
      openExternal(`${AUTHORIZE_URL}?${params.toString()}`).catch(() => {
        finish({ ok: false, error: 'Could not open the browser for ChatGPT sign-in.' })
      })
    })
  })

  if (!result.ok) return result
  if (!result.code) return { ok: false, error: 'OpenAI did not return a sign-in code.' }
  const clientId = result.clientId
  if (!clientId) return { ok: false, error: 'OpenAI did not finish registering this app. Try again.' }

  try {
    const tokenResponse = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: result.code,
        code_verifier: verifier,
        redirect_uri: result.redirectUri,
        client_id: clientId,
        resource: RESOURCE,
      }),
      signal: AbortSignal.timeout(30_000),
    })
    const body = await tokenResponse.json().catch(() => ({}))
    if (!tokenResponse.ok || !body.access_token) {
      const detail = typeof body.error_description === 'string' ? body.error_description : typeof body.error === 'string' ? body.error : `HTTP ${tokenResponse.status}`
      return { ok: false, error: `OpenAI refused the sign-in: ${detail}` }
    }

    const payload = await verifyIdToken(body.id_token, clientId, nonce)
    const scopes = String(body.scope || result.scope || '')
    const email = typeof payload.email === 'string' ? payload.email : ''
    const expiresAt = Date.now() + (Number(body.expires_in) || 3600) * 1000

    await writeStore(userData, await withHint(keys, {
      hostId,
      clientId,
      idToken: typeof body.id_token === 'string' ? body.id_token : '',
      email,
      subject: typeof payload.sub === 'string' ? payload.sub : '',
      updatedAt: new Date().toISOString(),
    }))

    return {
      ok: true,
      email,
      clientId,
      hostId,
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : '',
      idToken: typeof body.id_token === 'string' ? body.id_token : '',
      scopes,
      expiresAt,
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The ChatGPT sign-in could not be completed.' }
  }
}

/** Forgets the ID token. 1 while it is still in the key manager; the next start tries again. */
export async function forgetChatGptHint({ userData, keys }) {
  const { idRef, forgotten, ...saved } = await readStore(userData)
  // The file first, whatever the key manager says.
  if (saved.idToken || (idRef && !forgotten)) await writeStore(userData, { ...saved, idToken: '', ...(idRef ? { idRef, forgotten: true } : {}) })
  if (!idRef) return 0
  try {
    await keys.remove(idRef)
  } catch {
    return 1
  }
  await writeStore(userData, { ...saved, idToken: '' })
  return 0
}
