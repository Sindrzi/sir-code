// The phone without a computer: its account with the Sir Code service, and the
// way to the agent that works there (src/worker/cloud/brain.ts).

import { setAccountDoor, type AccountDoor } from '../lib/accountDoor'
import type { AccountPage, SignInOptions, SyncStatus } from '../lib/desktop'
import { platform } from '../lib/platform'
import type { TransportRequest } from '../../shared/transport'
import { toBase64url } from './bytes'
import type { RemoteConnection, RemoteState } from './connection'
import { phoneName } from './phoneName'
import { forgetCloud, readCloud, readKey, writeCloud, type CloudSaved } from './store'

/** Where the service is, set when the app is built; '' when this copy has none. */
export const SERVICE: string = (import.meta.env.VITE_SIRCODE_SERVICE as string | undefined) ?? ''

const SIGNING_IN = 'signing-in'
const WAIT = 10 * 60_000
const AWAY = 'Sir Code’s service cannot be reached. Check the internet connection.'

// ------------------------------------------------------------------ the account

const SAID: Record<string, string> = {
  cancelled: 'The sign-in was cancelled.',
  invited: 'Sir Code accounts are invite-only for now. You can still connect to your computer.',
  failed: 'The sign-in did not work. Try again.',
}

/** What the app remembers while the person is in the browser. Android may end the app meanwhile. */
type Pending = { state: string; verifier: string; ends: number }

const random = (bytes: number) => toBase64url(crypto.getRandomValues(new Uint8Array(bytes)))
async function proof() {
  const verifier = random(32)
  return { verifier, challenge: toBase64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))) }
}

export function createPhoneAccount({ service = SERVICE, request = (url: string, init?: RequestInit) => fetch(url, init) } = {}) {
  const listeners = new Set<(status: SyncStatus) => void>()
  let saved: CloudSaved | null = null
  let mail: { id: string; verifier: string } | null = null
  let cancel = () => {}

  async function ask<T>(path: string, method = 'GET', body?: unknown, token = ''): Promise<T> {
    let response: Response
    try {
      response = await request(`${saved?.service ?? service}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) })
    } catch {
      throw new Error(AWAY)
    }
    const said = (await response.json().catch(() => null)) as (T & { message?: string }) | null
    if (!response.ok || !said) throw Object.assign(new Error(said?.message ?? 'Sir Code’s service did not answer as expected. Try again in a moment.'), { status: response.status })
    return said
  }
  const status = (): SyncStatus => ({ service: Boolean(service), device: phoneName(navigator.userAgent), start: saved ? 'account' : 'guest', account: saved?.account ?? null, place: null, paused: false, state: 'off', message: '', last: 0, problems: [], waiting: 0, changes: 0 })
  const tell = () => {
    for (const listener of [...listeners]) listener(status())
  }

  async function enter(code: string, verifier: string): Promise<SyncStatus> {
    const { token } = await ask<{ token: string }>('/v1/auth/token', 'POST', { code, verifier, device: phoneName(navigator.userAgent) })
    const { id, email, name } = await ask<AccountPage>('/v1/account', 'GET', undefined, token)
    const next: CloudSaved = { v: 1, service, token, account: { id, email, name } }
    await writeCloud(next)
    saved = next
    tell()
    return status()
  }

  /** The browser came back to the app. Null when the link is not the answer to a sign-in of this phone. */
  async function back(link: string): Promise<{ code: string; verifier: string } | null> {
    const url = URL.canParse(link) ? new URL(link) : null
    // "signed-in" is the host in some web views and part of the path in others.
    if (url?.protocol !== 'sircode:' || !/^\/*signed-in\/?$/.test(`${url.host}${url.pathname}`)) return null
    const pending = await readKey<Pending>(SIGNING_IN)
    if (!pending || pending.ends < Date.now() || url.searchParams.get('state') !== pending.state) return null
    await platform().keys.remove(SIGNING_IN)
    const code = url.searchParams.get('code')
    if (!code) throw new Error(SAID[url.searchParams.get('error') ?? ''] ?? SAID.failed)
    return { code, verifier: pending.verifier }
  }

  async function signIn(provider: unknown): Promise<SyncStatus> {
    if (provider !== 'google' && provider !== 'apple') throw new Error(SAID.failed)
    cancel()
    const { verifier, challenge } = await proof()
    const state = random(24)
    await platform().keys.set(SIGNING_IN, JSON.stringify({ state, verifier, ends: Date.now() + WAIT } satisfies Pending))
    const answer = await new Promise<{ code: string; verifier: string }>((resolve, reject) => {
      const stop = platform().onLink((link) => void back(link).then((found) => found && resolve(found), reject))
      const late = setTimeout(() => reject(new Error('The sign-in took too long. Try again.')), WAIT)
      cancel = () => {
        stop()
        clearTimeout(late)
        reject(new Error(SAID.cancelled))
      }
      platform().openOutside(`${service}/v1/auth/${provider}/start?challenge=${challenge}&state=${state}&app=phone`)
    }).finally(() => cancel())
    return enter(answer.code, answer.verifier)
  }

  const acts: Record<string, (value?: unknown) => Promise<unknown>> = {
    status: async () => status(),
    options: async () => {
      if (!service) return { ready: true, open: false, google: false, apple: false, email: false } satisfies SignInOptions
      return { ready: true, ...(await ask<Omit<SignInOptions, 'ready'>>('/v1/auth/options')) }
    },
    signIn,
    cancelSignIn: async () => {
      cancel()
      await platform().keys.remove(SIGNING_IN)
    },
    mailCode: async (email) => {
      const { verifier, challenge } = await proof()
      mail = { ...(await ask<{ id: string }>('/v1/auth/email', 'POST', { email, challenge })), verifier }
      return status()
    },
    withCode: async (digits) => {
      if (!mail) throw new Error(SAID.failed)
      const { code } = await ask<{ code: string }>('/v1/auth/email/check', 'POST', { id: mail.id, code: digits })
      return enter(code, mail.verifier)
    },
    about: () => ask('/v1/account', 'GET', undefined, saved?.token),
    signOut: async (device) => {
      // This phone forgets its account also when the service cannot be told.
      await ask(`/v1/account/devices/${encodeURIComponent(typeof device === 'string' ? device : 'here')}`, 'DELETE', undefined, saved?.token).catch((error) => {
        if (typeof device === 'string') throw error
      })
      if (typeof device !== 'string') await leave()
      return status()
    },
    deleteAccount: async () => {
      await ask('/v1/account', 'DELETE', undefined, saved?.token)
      await leave()
      return status()
    },
  }
  async function leave() {
    await forgetCloud()
    saved = null
    tell()
  }

  return {
    act: <Answer = SyncStatus>(action: string, value?: unknown) => (acts[action]?.(value) ?? Promise.reject(new Error('This is not possible on a phone.'))) as Promise<Answer>,
    onChange: (listener: (status: SyncStatus) => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Reads what is kept. An answer of the browser that this start of the app got counts too. */
    async open(): Promise<CloudSaved | null> {
      saved = await readCloud()
      const link = saved ? null : await platform().firstLink()
      const answer = link ? await back(link).catch(() => null) : null
      if (answer) await enter(answer.code, answer.verifier).catch(() => {})
      return saved
    },
  } satisfies AccountDoor & { open(): Promise<CloudSaved | null> }
}

/** The one of this app. */
export function phoneAccount() {
  const account = createPhoneAccount()
  setAccountDoor(account)
  return account
}

// ------------------------------------------------------------------ the way to the agent

const only = ({ method, headers, body, signal }: TransportRequest): RequestInit => ({ method, headers, body, signal })

/** Says what is wrong with an answer that did not come from the agent. */
const isOut = async (response: Response) => response.status === 401 && ((await response.clone().json().catch(() => null)) as { error?: string } | null)?.error === 'signed-out'

export const CLOUD_TIMES = { retry: [1_000, 2_000, 5_000, 10_000, 20_000], away: 5_000 }

/** The same shape as the connection to a computer, so that the screens need to know no other. */
export function connectCloud({ service, token }: CloudSaved, { request = (url: string, init?: RequestInit) => fetch(url, init), times = CLOUD_TIMES } = {}): RemoteConnection {
  const listeners = new Set<() => void>()
  let state: RemoteState = 'connecting'
  let attempt = 0
  let closed = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let away: ReturnType<typeof setTimeout> | undefined

  const set = (next: RemoteState) => {
    clearTimeout(away)
    if (next === 'connecting') away = setTimeout(() => set('computer-away'), times.away)
    if (next === state || state === 'removed') return
    state = next
    for (const listener of [...listeners]) listener()
  }
  const wrong = () => {
    if (closed || state === 'removed') return
    if (state === 'online') set('connecting')
    clearTimeout(retry)
    retry = setTimeout(look, times.retry[Math.min(attempt++, times.retry.length - 1)])
  }
  const fine = () => {
    attempt = 0
    clearTimeout(retry)
    set('online')
  }

  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const { signal } = init
    signal?.throwIfAborted()
    if (state === 'removed') throw new TypeError('This phone was signed out.')
    let response: Response
    try {
      response = await request(`${service}/v1/app${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` }, credentials: 'omit' })
    } catch (error) {
      if (signal?.aborted) throw error
      wrong()
      throw new TypeError(AWAY)
    }
    if (await isOut(response)) {
      clearTimeout(retry)
      set('removed')
    } else if (response.status === 502) wrong()
    else fine()
    return response
  }
  const look = () => void send('/api/me').then((response) => response.body?.cancel(), () => {})

  set(state)
  look()
  return {
    transport: {
      kind: 'cloud',
      file: (path, init) => send(path, init && only(init)),
      send: (path, init) => send(`/api${path}`, init && only(init)),
      ready: (signal) =>
        new Promise((resolve) => {
          const now = () => {
            if (state !== 'online' && state !== 'removed' && !closed && !signal?.aborted) return
            listeners.delete(now)
            signal?.removeEventListener('abort', now)
            resolve(state === 'online' && !signal?.aborted)
          }
          listeners.add(now)
          signal?.addEventListener('abort', now)
          now()
        }),
    },
    get state() {
      return state
    },
    computer: 'the cloud',
    allowShell: false,
    neverAuto: false,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    wake() {
      if (closed || state === 'removed') return
      attempt = 0
      clearTimeout(retry)
      look()
    },
    close() {
      closed = true
      clearTimeout(retry)
      clearTimeout(away)
      for (const listener of [...listeners]) listener()
    },
  }
}
