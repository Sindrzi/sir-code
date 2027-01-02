// The front desk: the one object that knows which Google, Apple or mail address
// belongs to which account, and lets people in. What an account has is in an
// object of its own (account.ts); nothing of a chat ever comes here.
//
// GET  /v1/auth/options                  which ways in are set up
// GET  /v1/auth/<provider>/start         to the provider's page; ?challenge&state of the app, and &port of a computer or &app=phone
// ANY  /v1/auth/<provider>/finish        back from it, and on to the app with a code for one use
// POST /v1/auth/email                    {email, challenge}: sends six digits
// POST /v1/auth/email/check              {id, code}: the same code for one use
// POST /v1/auth/token                    {code, verifier, device}: the token of this device

import { DurableObject } from 'cloudflare:workers'

import type { CloudEnv } from './brain'
import { dailyIn } from './daily'
import { isSetUp, personOf, secret, sha256, signInPage, type Person, type Provider } from './providers'
import { send } from './realFetch'

const MINUTE = 60_000
const SIGN_IN = 10 * MINUTE
const GRANT = 2 * MINUTE
/** Wrong codes for one mail. */
const TRIES = 5
/** Mails in a day for everyone together: Resend's free plan sends 100. */
const MAILS_A_DAY = 90

const CHALLENGE = /^[\w-]{43}$/
const STATE = /^[\w-]{16,100}$/
const MAIL = /^[^\s@<>"',;:()[\]\\]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/

/** Opens the phone's app (mobile/android/app/src/main/AndroidManifest.xml). */
const PHONE = 'sircode://signed-in'

const INVITE_ONLY = 'Sir Code accounts are invite-only for now. You can go on as a guest.'
const OVER = 'This sign-in has ended. Start it again in Sir Code.'
const LATER = 'Too many tries. Wait a few minutes and try again.'

const say = (status: number, error: string, message: string) => Response.json({ error, message }, { status })
const page = (title: string, detail: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>${title}</title><body style="font:16px/1.6 system-ui;max-width:32rem;margin:15vh auto;padding:0 1.5rem"><h1 style="font-size:1.25rem">${title}</h1><p>${detail}</p></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer' } },
  )

/** A browser follows a link to an app by itself only at times, so there is also a button. What is in `link` was checked or made here. */
const toPhone = (link: string, done: boolean) => {
  const href = link.replaceAll('&', '&amp;')
  return page(done ? 'You are signed in' : 'Not signed in', `<a href="${href}" style="display:inline-block;margin-top:.5rem;padding:.7rem 1.2rem;border-radius:.6rem;background:#1b1a17;color:#fff;text-decoration:none">Open Sir Code</a><meta http-equiv="refresh" content="0;url=${href}">`)
}

export class Desk extends DurableObject<CloudEnv> {
  private readonly sql = this.ctx.storage.sql
  private readonly daily = dailyIn(this.ctx.storage)

  constructor(ctx: DurableObjectState, env: CloudEnv) {
    super(ctx, env)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS identities (provider TEXT NOT NULL, subject TEXT NOT NULL, account TEXT NOT NULL, email TEXT NOT NULL, proven INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (provider, subject)) WITHOUT ROWID`)
    this.sql.exec(`CREATE INDEX IF NOT EXISTS identities_email ON identities (email) WHERE proven = 1`)
    this.sql.exec(`CREATE INDEX IF NOT EXISTS identities_account ON identities (account)`)
    // Secrets stand here only as their hashes, and for minutes.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sign_ins (id TEXT PRIMARY KEY, way TEXT NOT NULL, challenge TEXT NOT NULL, back TEXT NOT NULL, verifier TEXT NOT NULL, email TEXT NOT NULL, code TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, ends INTEGER NOT NULL) WITHOUT ROWID`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS grants (code TEXT PRIMARY KEY, account TEXT NOT NULL, challenge TEXT NOT NULL, person TEXT NOT NULL, ends INTEGER NOT NULL) WITHOUT ROWID`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS tries (who TEXT PRIMARY KEY, n INTEGER NOT NULL, ends INTEGER NOT NULL) WITHOUT ROWID`)
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const [, , , way, step] = url.pathname.split('/')
    const asked = `${request.method} ${way}${step ? `/${step}` : ''}`
    if (asked === 'GET options') return Response.json({ open: Boolean(this.invited), google: isSetUp(this.env, 'google'), apple: isSetUp(this.env, 'apple'), email: this.mails })
    const from = await sha256(`${request.headers.get('cf-connecting-ip') ?? ''} ${this.ctx.id}`)
    if (way === 'google' || way === 'apple') {
      if (!isSetUp(this.env, way)) return page('Not available', 'This way to sign in is not set up yet.', 404)
      if (asked === `GET ${way}/start`) return this.start(way, url, from)
      if (step === 'finish' && (request.method === 'GET' || request.method === 'POST')) return this.finish(way, url, request)
    }
    if (asked === 'POST email') return this.mail(await bodyOf(request), from)
    if (asked === 'POST email/check') return this.check(await bodyOf(request), from)
    if (asked === 'POST token') return this.token(await bodyOf(request), from)
    return say(404, 'not_found', 'There is nothing here.')
  }

  private get invited() {
    return (this.env.INVITED ?? '').trim()
  }
  private get mails() {
    return Boolean(this.env.MAIL_KEY && this.env.MAIL_FROM)
  }
  /** Only an address that is proven counts: the list is of people, not of what somebody types. */
  private mayEnter({ email, proven }: Pick<Person, 'email' | 'proven'>) {
    return this.invited === '*' || (proven && this.invited.toLowerCase().split(/[\s,]+/).includes(email))
  }

  /** One more try of someone, or false when there were too many. */
  private take(who: string, most: number, during: number): boolean {
    const now = Date.now()
    this.sql.exec('DELETE FROM tries WHERE ends < ?', now)
    const { n } = this.sql.exec<{ n: number }>('INSERT INTO tries (who, n, ends) VALUES (?, 1, ?) ON CONFLICT(who) DO UPDATE SET n = n + 1 RETURNING n', who, now + during).one()
    return n <= most
  }

  private begin(row: { id: string; way: string; challenge: string; back?: string; verifier?: string; email?: string; code?: string }) {
    const now = Date.now()
    this.sql.exec('DELETE FROM sign_ins WHERE ends < ?', now)
    this.sql.exec('DELETE FROM grants WHERE ends < ?', now)
    this.sql.exec('INSERT INTO sign_ins (id, way, challenge, back, verifier, email, code, ends) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', row.id, row.way, row.challenge, row.back ?? '', row.verifier ?? '', row.email ?? '', row.code ?? '', now + SIGN_IN)
  }

  private async start(way: Provider, url: URL, from: string): Promise<Response> {
    const challenge = url.searchParams.get('challenge') ?? ''
    const state = url.searchParams.get('state') ?? ''
    const port = Number(url.searchParams.get('port'))
    const phone = url.searchParams.get('app') === 'phone'
    if (!CHALLENGE.test(challenge) || !STATE.test(state) || (!phone && (!Number.isInteger(port) || port < 1024 || port > 65_535))) return page('This did not work', OVER, 400)
    if (!this.take(`start ${from}`, 30, 10 * MINUTE)) return page('One moment', LATER, 429)
    const [ticket, verifier] = [secret(), secret()]
    const id = await sha256(ticket)
    // Only ever this computer itself, or the app on this phone: nobody can have the
    // code sent elsewhere. Another app that takes the phone's link lacks the secret of the challenge.
    this.begin({ id, way, challenge, back: phone ? `${PHONE}?state=${state}` : `http://127.0.0.1:${port}/signed-in?state=${state}`, verifier })
    return Response.redirect(await signInPage(this.env, way, { redirect: `${url.origin}/v1/auth/${way}/finish`, state: ticket, nonce: id, verifier }), 302)
  }

  private async finish(way: Provider, url: URL, request: Request): Promise<Response> {
    const given = request.method === 'POST' ? new URLSearchParams((await request.text()).slice(0, 20_000)) : url.searchParams
    const id = await sha256(given.get('state') ?? '')
    // Taken away first, so that it can be used only once.
    const [row] = this.sql.exec<{ way: string; challenge: string; back: string; verifier: string; ends: number }>('DELETE FROM sign_ins WHERE id = ? AND way = ? RETURNING way, challenge, back, verifier, ends', id, way).toArray()
    if (!row || row.ends < Date.now()) return page('This did not work', OVER, 400)
    const back = (name: string, value: string) => (row.back.startsWith(PHONE) ? toPhone(`${row.back}&${name}=${value}`, name === 'code') : Response.redirect(`${row.back}&${name}=${value}`, 302))
    const code = given.get('code')
    if (given.get('error') || !code) return back('error', 'cancelled')
    let person: Person
    try {
      person = await personOf(this.env, way, { code, redirect: `${url.origin}/v1/auth/${way}/finish`, nonce: id, verifier: row.verifier, user: given.get('user') ?? undefined }, send)
    } catch {
      return back('error', 'failed')
    }
    return this.mayEnter(person) ? back('code', await this.grant(person, row.challenge)) : back('error', 'invited')
  }

  private async mail(body: Record<string, unknown>, from: string): Promise<Response> {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const challenge = String(body.challenge ?? '')
    if (!this.mails) return say(404, 'not_found', 'Signing in by e-mail is not set up yet.')
    if (email.length > 254 || !MAIL.test(email) || !CHALLENGE.test(challenge)) return say(400, 'email', 'This is not an e-mail address.')
    if (!this.mayEnter({ email, proven: true })) return say(403, 'invited', INVITE_ONLY)
    if (!this.take(`mail from ${from}`, 10, 60 * MINUTE) || !this.take(`mail to ${await sha256(email)}`, 5, 60 * MINUTE)) return say(429, 'later', LATER)
    if (!this.daily.take('mails', MAILS_A_DAY)) return say(429, 'later', 'No more sign-in mails can be sent today. Use Google or Apple, or try again tomorrow.')
    const id = secret()
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, '0')
    this.begin({ id: await sha256(id), way: 'email', challenge, email, code: await sha256(`${id} ${code}`) })
    const sent = await send(this.env.PROVIDERS_AT ? `${this.env.PROVIDERS_AT}/api.resend.com/emails` : 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.env.MAIL_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: this.env.MAIL_FROM,
        to: [email],
        subject: `${code} is your Sir Code code`,
        text: `Your code for signing in to Sir Code: ${code}\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this mail. Never give this code to anyone.`,
      }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null)
    await sent?.body?.cancel()
    return sent?.ok ? Response.json({ id }) : say(502, 'mail', 'The mail could not be sent. Try again in a moment.')
  }

  private async check(body: Record<string, unknown>, from: string): Promise<Response> {
    const id = String(body.id ?? '')
    const wrong = say(400, 'code', 'That code is not right, or it is too old.')
    if (!this.take(`check ${from}`, 30, 10 * MINUTE)) return say(429, 'later', LATER)
    const key = await sha256(id)
    const code = await sha256(`${id} ${String(body.code ?? '').replace(/\D/g, '')}`)
    // Counted before it is compared, so that many at once get no more tries.
    const [row] = this.sql.exec<{ challenge: string; email: string; code: string; tries: number; ends: number }>(`UPDATE sign_ins SET tries = tries + 1 WHERE id = ? AND way = 'email' RETURNING challenge, email, code, tries, ends`, key).toArray()
    if (!row || row.tries > TRIES || row.ends < Date.now() || row.code !== code) return wrong
    this.sql.exec('DELETE FROM sign_ins WHERE id = ?', key)
    return Response.json({ code: await this.grant({ provider: 'email', subject: row.email, email: row.email, proven: true, name: '' }, row.challenge) })
  }

  /** A code for one use, which only the app that began can turn into a token. */
  private async grant(person: Person, challenge: string): Promise<string> {
    const code = secret()
    const hash = await sha256(code)
    this.sql.exec('INSERT INTO grants (code, account, challenge, person, ends) VALUES (?, ?, ?, ?, ?)', hash, this.accountOf(person), challenge, JSON.stringify(person), Date.now() + GRANT)
    return code
  }

  /** The account of a person, a new one when there is none. The same proven address is the same person. */
  private accountOf({ provider, subject, email, proven }: Person): string {
    const known = this.sql.exec<{ account: string }>('SELECT account FROM identities WHERE provider = ? AND subject = ?', provider, subject).toArray()[0]
    const same = known ?? (proven ? this.sql.exec<{ account: string }>('SELECT account FROM identities WHERE email = ? AND proven = 1 ORDER BY created_at LIMIT 1', email).toArray()[0] : undefined)
    const account = same?.account ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
    this.sql.exec('INSERT INTO identities (provider, subject, account, email, proven, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(provider, subject) DO UPDATE SET email = excluded.email, proven = excluded.proven', provider, subject, account, email, proven ? 1 : 0, Date.now())
    return account
  }

  private async token(body: Record<string, unknown>, from: string): Promise<Response> {
    if (!this.take(`token ${from}`, 30, 10 * MINUTE)) return say(429, 'later', LATER)
    const code = await sha256(String(body.code ?? ''))
    const [row] = this.sql.exec<{ account: string; challenge: string; person: string; ends: number }>('DELETE FROM grants WHERE code = ? RETURNING account, challenge, person, ends', code).toArray()
    if (!row || row.ends < Date.now() || (await sha256(String(body.verifier ?? ''))) !== row.challenge) return say(400, 'over', OVER)
    const { provider, email, name } = JSON.parse(row.person) as Person
    const device = typeof body.device === 'string' ? body.device.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
    return Response.json(await this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(row.account)).enter({ account: row.account, way: provider, email, name, device: device || 'A computer' }))
  }

  /** The account is being deleted: nothing may lead to it any more. */
  async forget(account: string): Promise<void> {
    this.sql.exec('DELETE FROM identities WHERE account = ?', account)
    this.sql.exec('DELETE FROM grants WHERE account = ?', account)
  }
}

async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length') ?? 0) > 10_000) return {}
  const value = await request.json().catch(() => null)
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}
