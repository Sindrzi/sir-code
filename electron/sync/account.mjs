// The account of this computer with the Sir Code service
// (src/worker/cloud/desk.ts, account.ts): signing in, and its chats as a place.

import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

import { sirCodeStore } from './sirCodeStore.mjs'
import { send } from './stores.mjs'

const WHERE = 'Sir Code'
const WAIT = 5 * 60_000

const SAID = {
  cancelled: 'The sign-in was cancelled.',
  invited: 'Sir Code accounts are invite-only for now. You can go on as a guest.',
  failed: 'The sign-in did not work. Try again.',
}

/** The address of the service, as it was given at build time; null when this copy has none. */
export function serviceAddress(value) {
  const text = String(value ?? '').trim()
  const url = URL.canParse(text) ? new URL(text) : null
  return url && (url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname)) ? url.origin : null
}

const page = (title, detail) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>${title}</title><body style="font:16px/1.6 system-ui;max-width:32rem;margin:15vh auto;padding:0 1.5rem"><h1 style="font-size:1.25rem">${title}</h1><p>${detail}</p></body></html>`

export function createAccount({ base, openExternal, device, wait = WAIT }) {
  const ask = async (path, method = 'GET', body, headers = {}) => {
    const response = await send(`${base}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) }, WHERE, { refusals: true })
    const said = await response.json().catch(() => null)
    if (!response.ok) throw Object.assign(new Error(said?.message ?? `${WHERE} answered ${response.status}.`), { code: said?.error, status: response.status })
    return said
  }
  const bearer = (token) => ({ authorization: `Bearer ${token}` })
  const proof = () => {
    const verifier = randomBytes(32).toString('base64url')
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
  }
  const enter = (code, verifier) => ask('/v1/auth/token', 'POST', { code, verifier, device })

  return {
    options: () => ask('/v1/auth/options'),

    /** With Google or Apple, in the system's browser. `{ token, key, account }` */
    async withProvider(provider, signal) {
      const { verifier, challenge } = proof()
      const state = randomBytes(24).toString('base64url')
      let server
      try {
        const code = await new Promise((resolve, reject) => {
          const late = setTimeout(() => reject(new Error('The sign-in took too long. Try again.')), wait)
          signal?.addEventListener('abort', () => reject(new Error(SAID.cancelled)), { once: true })
          server = createServer((request, response) => {
            const url = new URL(request.url, 'http://127.0.0.1')
            // Anything else may knock here; only the answer to this sign-in knows its state.
            if (url.pathname !== '/signed-in' || url.searchParams.get('state') !== state) return void response.writeHead(404).end()
            const given = url.searchParams.get('code')
            const why = SAID[url.searchParams.get('error')] ?? SAID.failed
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }).end(given ? page('You are signed in', 'You can close this page and go back to Sir Code.') : page('Not signed in', why))
            clearTimeout(late)
            if (given) resolve(given)
            else reject(Object.assign(new Error(why), { code: url.searchParams.get('error') }))
          })
          server.once('error', reject)
          server.listen(0, '127.0.0.1', () => {
            const start = `${base}/v1/auth/${provider}/start?challenge=${challenge}&state=${state}&port=${server.address().port}`
            Promise.resolve(openExternal(start)).catch(() => reject(new Error('The browser could not be opened.')))
          })
        })
        return await enter(code, verifier)
      } finally {
        server?.close()
      }
    },

    /** Sends the six digits; what it gives back goes to `withCode`. */
    async mailCode(email) {
      const { verifier, challenge } = proof()
      const { id } = await ask('/v1/auth/email', 'POST', { email, challenge })
      return { id, verifier, email }
    },
    async withCode({ id, verifier }, digits) {
      const { code } = await ask('/v1/auth/email/check', 'POST', { id, code: digits })
      return enter(code, verifier)
    },

    about: (token) => ask('/v1/account', 'GET', undefined, bearer(token)),
    signOut: (token, id = 'here') => ask(`/v1/account/devices/${encodeURIComponent(id)}`, 'DELETE', undefined, bearer(token)),
    remove: (token) => ask('/v1/account', 'DELETE', undefined, bearer(token)),

    /** The chats of the account as a place (stores.mjs). */
    store: (token) => sirCodeStore({ base: `${base}/v1`, where: WHERE, request: send, headersFor: () => bearer(token) }),
  }
}
