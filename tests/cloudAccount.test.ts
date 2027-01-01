// Accounts: signing in with Google, Apple and a mailed code, and the chats in the cloud.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop app
import { createAccount } from '../electron/sync/account.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { serviceAddress } from '../electron/sync/service.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { syncRound } from '../electron/sync/engine.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { sealWith } from '../electron/sync/seal.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createSync } from '../electron/sync/sync.mjs'
import { startCloud, type Cloud } from './cloudFixture'
import { computer, START } from './syncFixture'

const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
/** Who the browser is signed in as, and what the stand-in of the providers does. */
let claims: Record<string, unknown> = {}
let appleUser: object | undefined
let broken = ''
const mails: { to: string[]; subject: string; text: string }[] = []
const asked: URLSearchParams[] = []
const nonces = new Map<string, { nonce: string; challenge: string | null }>()

const providers = createServer((request, response) => {
  let body = ''
  request.on('data', (part) => (body += part)).on('end', () => {
    const url = new URL(request.url!, 'http://x')
    const json = (value: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (url.pathname === '/accounts.google.com/o/oauth2/v2/auth' || url.pathname === '/appleid.apple.com/auth/authorize') {
      const code = crypto.randomUUID()
      nonces.set(code, { nonce: url.searchParams.get('nonce')!, challenge: url.searchParams.get('code_challenge') })
      return json({ redirect: url.searchParams.get('redirect_uri'), mode: url.searchParams.get('response_mode'), state: url.searchParams.get('state'), code })
    }
    if (url.pathname === '/oauth2.googleapis.com/token' || url.pathname === '/appleid.apple.com/auth/token') {
      const form = new URLSearchParams(body)
      asked.push(form)
      const google = url.pathname.includes('google')
      const known = nonces.get(form.get('code')!)
      if (!known || (google && createHash('sha256').update(form.get('code_verifier')!).digest('base64url') !== known.challenge)) return json({ error: 'invalid_grant' }, 400)
      const token = { iss: google ? 'https://accounts.google.com' : 'https://appleid.apple.com', aud: google ? 'google-id' : 'app.sircode.signin', exp: Date.now() / 1000 + 600, nonce: known.nonce, ...claims }
      return json({ id_token: `x.${Buffer.from(JSON.stringify(token)).toString('base64url')}.x` })
    }
    if (url.pathname === '/api.resend.com/emails') {
      if (broken === 'mail' || request.headers.authorization !== 'Bearer re_key') return json({ name: 'validation_error' }, 403)
      mails.push(JSON.parse(body))
      return json({ id: 'sent' })
    }
    return json({}, 404)
  })
})

const real = globalThis.fetch
let cloud: Cloud
let base: string
beforeAll(async () => {
  await new Promise<void>((resolve) => providers.listen(0, '127.0.0.1', resolve))
  cloud = await startCloud({
    PROVIDERS_AT: `http://127.0.0.1:${(providers.address() as AddressInfo).port}`,
    INVITED: '*',
    GOOGLE_CLIENT_ID: 'google-id',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    APPLE_SERVICES_ID: 'app.sircode.signin',
    APPLE_TEAM_ID: 'TEAM123456',
    APPLE_KEY_ID: 'KEY1234567',
    APPLE_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    MAIL_KEY: 're_key',
    MAIL_FROM: 'Sir Code <hello@sircode.test>',
  })
  base = cloud.origin
  // Every request from a place of its own, unless the test names one: the limits are for each.
  globalThis.fetch = ((input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (String(input).startsWith(base) && !headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', `10.2.0.${++visitor}`)
    return real(input, { ...init, headers })
  }) as typeof fetch
})
afterAll(async () => {
  globalThis.fetch = real
  await cloud.stop()
  providers.closeAllConnections()
  providers.close()
})
beforeEach(() => {
  claims = {}
  appleUser = undefined
  broken = ''
  mails.length = 0
  asked.length = 0
})

/** The person's browser: opens the page, signs in there and follows the way back. */
let visitor = 0
const browser = (change: (way: URL) => URL | null = (way) => way) => async (start: string) => {
  const ip = { 'cf-connecting-ip': `10.0.0.${++visitor}` }
  const first = await fetch(start, { redirect: 'manual', headers: ip })
  const { redirect, mode, state, code } = (await (await fetch(first.headers.get('location')!)).json()) as Record<string, string>
  const fields = new URLSearchParams({ state: state!, code: code!, ...(appleUser ? { user: JSON.stringify(appleUser) } : {}) })
  const back = await fetch(mode === 'form_post' ? redirect! : `${redirect}?${fields}`, { redirect: 'manual', headers: ip, ...(mode === 'form_post' ? { method: 'POST', body: fields } : {}) })
  const way = change(new URL(back.headers.get('location')!))
  if (way) await fetch(way)
}
const app = (device = 'Desk', openExternal: (url: string) => unknown = browser()) => createAccount({ base, device, openExternal, wait: 4_000 })
const google = (sub: string, email: string, more = {}) => (claims = { sub, email, email_verified: true, name: 'Ann Lee', ...more })
const post = async (path: string, body: object, ip = `10.1.0.${++visitor}`) => {
  const response = await fetch(`${base}/v1/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body) })
  return [response.status, (await response.json()) as Record<string, string>] as const
}
const digits = () => /\d{6}/.exec(mails.at(-1)!.subject)![0]

test('with Google, in the browser: a new account, and the same one the next time', async () => {
  google('g1', 'Ann@gmail.com')
  const one = await app('Laptop').withProvider('google')
  expect(one.account).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), email: 'ann@gmail.com', name: 'Ann Lee' })
  expect(asked[0]!.get('client_secret')).toBe('google-secret')
  google('g1', 'ann@gmail.com', { name: 'Other' })
  const two = await app('Desk').withProvider('google')
  expect([two.account.id, two.key, two.account.name]).toEqual([one.account.id, one.key, 'Ann Lee'])
  expect(two.token).not.toBe(one.token)
  const about = await app().about(two.token)
  expect(about).toMatchObject({ email: 'ann@gmail.com', used: 0, room: 100 * 1024 * 1024 })
  expect(about.devices.map((device: { name: string; here: boolean; way: string }) => [device.name, device.here, device.way]).sort()).toEqual([['Desk', true, 'google'], ['Laptop', false, 'google']])
})

test('with Apple: its name comes once, and its secret is signed with the key', async () => {
  claims = { sub: 'a1', email: 'x1@privaterelay.appleid.com', email_verified: 'true' }
  appleUser = { name: { firstName: 'Ann', lastName: 'Lee' } }
  const one = await app().withProvider('apple')
  expect(one.account).toMatchObject({ email: 'x1@privaterelay.appleid.com', name: 'Ann Lee' })
  const [head, body, sign] = asked[0]!.get('client_secret')!.split('.') as [string, string, string]
  expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567' })
  expect(JSON.parse(Buffer.from(body, 'base64url').toString())).toMatchObject({ iss: 'TEAM123456', aud: 'https://appleid.apple.com', sub: 'app.sircode.signin' })
  expect(verify('sha256', Buffer.from(`${head}.${body}`), { key: keys.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sign, 'base64url'))).toBe(true)
  appleUser = undefined
  expect((await app().withProvider('apple')).account).toEqual(one.account)
})

test('with a mailed code; wrong ones run out', async () => {
  const wait = await app().mailCode(' Bob@Example.com ')
  expect(mails[0]).toMatchObject({ from: 'Sir Code <hello@sircode.test>', to: ['bob@example.com'] })
  const right = digits()
  const no = right === '000000' ? '111111' : '000000'
  await expect(app().withCode(wait, no)).rejects.toThrow('not right')
  const made = await app().withCode(wait, `${right.slice(0, 3)} ${right.slice(3)}`)
  expect(made.account).toMatchObject({ email: 'bob@example.com', name: '' })
  await expect(app().withCode(wait, right)).rejects.toThrow('not right')

  const second = await app().mailCode('bob@example.com')
  for (let n = 0; n < 5; n++) await expect(app().withCode(second, digits() === no ? '222222' : no)).rejects.toThrow('not right')
  await expect(app().withCode(second, digits())).rejects.toThrow('not right')
  for (const bad of ['', 'x', 'a@b', 'a b@c.de', '<a@c.de>', `${'a'.repeat(65)}@c.de`]) await expect(app().mailCode(bad)).rejects.toThrow('not an e-mail address')
  broken = 'mail'
  await expect(app().mailCode('carl@example.com')).rejects.toThrow('could not be sent')
})

test('the same proven address is one account, and an address Google only saw once is not proof', async () => {
  const mailed = async (email: string) => app().withCode(await app().mailCode(email), digits())
  const byMail = await mailed('dora@gmail.com')
  google('g-dora', 'dora@gmail.com')
  expect((await app().withProvider('google')).account.id).toBe(byMail.account.id)
  claims = { sub: 'a-dora', email: 'dora@gmail.com', email_verified: 'true' }
  expect((await app().withProvider('apple')).account.id).toBe(byMail.account.id)

  const boss = await mailed('boss@firm.example')
  google('g-old', 'boss@firm.example')
  expect((await app().withProvider('google')).account.id).not.toBe(boss.account.id)
  google('g-firm', 'boss@firm.example', { hd: 'firm.example' })
  expect((await app().withProvider('google')).account.id).toBe(boss.account.id)
  google('g-none', 'boss@firm.example', { hd: 'firm.example', email_verified: false })
  expect((await app().withProvider('google')).account.id).not.toBe(boss.account.id)
})

test('an answer that is not for this sign-in, or not from the provider, lets nobody in', async () => {
  for (const wrong of [{ iss: 'https://evil.example' }, { aud: 'other' }, { exp: 1 }, { nonce: 'x' }, { sub: '' }]) {
    google('g9', 'ann@gmail.com', wrong)
    await expect(app().withProvider('google')).rejects.toThrow('did not work')
  }
  // The code went to another app: it is no use without what only the right one knows.
  google('g9', 'eve@gmail.com')
  let code = ''
  await expect(createAccount({ base, device: 'x', wait: 300, openExternal: browser((way) => ((code = way.searchParams.get('code')!), null)) }).withProvider('google')).rejects.toThrow('too long')
  expect(await post('token', { code, verifier: 'a'.repeat(43) })).toMatchObject([400, { error: 'over' }])
  // And it was used up by the try.
  expect(await post('token', { code, verifier: 'b'.repeat(43) })).toMatchObject([400, { error: 'over' }])

  // A page on this computer that calls the waiting app without its state is not heard.
  const knocks = browser((way) => (way.searchParams.set('state', 'wrong-state-wrong-state'), way))
  await expect(createAccount({ base, device: 'x', wait: 300, openExternal: knocks }).withProvider('google')).rejects.toThrow('too long')

  for (const query of ['', `challenge=${'a'.repeat(43)}&state=${'s'.repeat(20)}&port=80`, `challenge=x&state=${'s'.repeat(20)}&port=5000`, `challenge=${'a'.repeat(43)}&state=a%26b&port=5000`]) {
    expect((await fetch(`${base}/v1/auth/google/start?${query}`, { redirect: 'manual' })).status).toBe(400)
  }
  expect((await fetch(`${base}/v1/auth/google/finish?state=nobody&code=x`, { redirect: 'manual' })).status).toBe(400)
})

test('someone who tries all the time has to wait', async () => {
  const ip = '10.9.9.9'
  const mail = (to: string) => post('email', { email: to, challenge: 'c'.repeat(43) }, ip)
  const answers = []
  for (let n = 0; n < 11; n++) answers.push((await mail(`n${n}@example.com`))[0])
  expect(answers).toEqual([...Array(10).fill(200), 429])
  // One address is not filled with mails from many places either.
  const same = []
  for (let n = 0; n < 6; n++) same.push((await post('email', { email: 'full@example.com', challenge: 'c'.repeat(43) }))[0])
  expect(same).toEqual([200, 200, 200, 200, 200, 429])
  const codes = []
  for (let n = 0; n < 31; n++) codes.push((await post('email/check', { id: 'x', code: '1' }, ip))[0])
  expect(codes.at(-1)).toBe(429)
})

test('chats: kept sealed, only for a device that is signed in, and never written over unseen', async () => {
  const mailed = async (email: string) => app().withCode(await app().mailCode(email), digits())
  const one = await mailed('chats@example.com')
  const other = await mailed('other@example.com')
  const NAME = 'a'.repeat(40)
  const ask = async (token: string, path = '', init: RequestInit = {}) => fetch(`${base}/v1/chats${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as object) } })
  const put = (token: string, body: Uint8Array | string, headers: object) => ask(token, `/${NAME}`, { method: 'PUT', body: body as BodyInit, headers: headers as Record<string, string> })

  expect((await put(one.token, 'x', {})).status).toBe(428)
  const large = crypto.getRandomValues(new Uint8Array(65_536))
  const big = new Uint8Array(4_000_000).map((_, at) => large[at % large.length]!)
  const first = (await (await put(one.token, big, { 'if-none-match': '*' })).json()) as { etag: string }
  const back = await ask(one.token, `/${NAME}`)
  expect([back.headers.get('etag'), Buffer.from(await back.arrayBuffer()).equals(Buffer.from(big))]).toEqual([first.etag, true])
  expect((await put(one.token, 'x', { 'if-none-match': '*' })).status).toBe(412)
  expect((await put(one.token, 'x', { 'if-match': '"99"' })).status).toBe(412)
  const second = (await (await put(one.token, 'small', { 'if-match': first.etag })).json()) as { etag: string }
  expect(await (await ask(one.token, `/${NAME}`)).text()).toBe('small')

  const list = await ask(one.token)
  expect(await list.json()).toEqual({ items: [{ name: NAME, etag: second.etag }] })
  expect((await ask(one.token, '', { headers: { 'if-none-match': list.headers.get('etag')! } })).status).toBe(304)
  expect((await put(one.token, new Uint8Array(25 * 1024 * 1024 + 1), { 'if-match': second.etag })).status).toBe(413)

  // Another account sees none of it, and neither does a token that is not whole.
  expect(await (await ask(other.token)).json()).toEqual({ items: [] })
  expect((await ask(other.token, `/${NAME}`)).status).toBe(404)
  const [account, device, own] = one.token.split('.')
  for (const token of ['', 'x', `${account}.${device}.${'A'.repeat(43)}`, `${'0'.repeat(32)}.${device}.${own}`, `${other.account.id}.${device}.${own}`]) expect((await ask(token)).status).toBe(401)
})

test('signing out, and deleting the account with everything in it', async () => {
  const mailed = async () => app().withCode(await app().mailCode('gone@example.com'), digits())
  const [one, two] = [await mailed(), await mailed()]
  const { devices } = await app().about(one.token)
  await app().signOut(one.token, devices.find((device: { here: boolean }) => !device.here).id)
  await expect(app().about(two.token)).rejects.toMatchObject({ status: 401 })
  await app().store(one.token).put('a'.repeat(40), Buffer.from('x'), null)
  await app().remove(one.token)
  await expect(app().about(one.token)).rejects.toMatchObject({ status: 401 })
  const again = await mailed()
  expect(again.account.id).not.toBe(one.account.id)
  expect(await app().store(again.token).list()).toEqual([])
  await app().signOut(again.token)
  await expect(app().about(again.token)).rejects.toMatchObject({ status: 401 })
})

test('two computers of one account have the same chats, also after the service started anew', async () => {
  const mailed = async () => app().withCode(await app().mailCode('sync@example.com'), digits())
  const signed = [await mailed(), await mailed()]
  const sides = await Promise.all(signed.map(async ({ token, key }) => ({ who: await computer(), store: app().store(token), seal: sealWith(Buffer.from(key, 'base64url')) })))
  const round = ({ who, store, seal }: (typeof sides)[number]) => syncRound({ chats: who.chats, store, seal, place: 'account' })
  const [a, b] = sides as [(typeof sides)[number], (typeof sides)[number]]
  await a.who.chat('c1')
  await a.who.say('c1', 'm1', 'hello')
  expect(await round(a)).toMatchObject({ sent: 1, problems: [] })
  expect(await round(b)).toMatchObject({ taken: 1, problems: [] })
  await b.who.say('c1', 'm2', 'answer', { created_at: START + 50_000 })
  await round(b)
  expect(await round(a)).toMatchObject({ taken: 1 })
  expect(await a.who.said('c1')).toEqual(['hello', 'answer'])
  await a.who.chats.remove('c1')
  await round(a)
  expect(await round(b)).toMatchObject({ removed: 1 })
  expect(await b.who.titles()).toEqual([])
})

test('the app signs in, keeps its chats in the account, and a guest can become one later', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'account-'))
  const seal = { available: async () => false }
  const make = (who: Awaited<ReturnType<typeof computer>>, device: string) =>
    createSync({ folder: path.join(dir, device), seal, request: who.request, base, device, openExternal: browser(), every: 3_600_000 })
  const [a, b] = [await computer(), await computer()]
  const [one, two] = [make(a, 'Desk'), make(b, 'Laptop')]
  await one.act('guest')
  await a.chat('c1')
  await a.say('c1', 'm1', 'made as a guest')
  expect(await one.act('options')).toEqual({ ready: true, open: true, google: true, apple: true, email: true })
  await one.act('mailCode', 'app@example.com')
  await expect(one.act('withCode', digits() === '000000' ? '111111' : '000000')).rejects.toThrow('not right')
  expect(await one.act('withCode', digits())).toMatchObject({ start: 'account', account: { email: 'app@example.com' }, place: { kind: 'account', label: 'app@example.com' } })
  await one.act('now')
  await expect(one.act('connect', { kind: 'host' })).rejects.toThrow('Sign out')

  google('g-app', 'app@example.com', { hd: 'example.com' })
  await two.act('signIn', 'google')
  expect(await two.act('now')).toMatchObject({ state: 'ok', account: { email: 'app@example.com', name: 'Ann Lee' } })
  expect(await b.said('c1')).toEqual(['made as a guest'])

  // Signed out from the other device: it says so, keeps its chats and sends nothing more.
  const { devices } = await two.act('about')
  await two.act('signOut', devices.find((device: { here: boolean }) => !device.here).id)
  expect(await one.act('now')).toMatchObject({ state: 'problem', message: 'You were signed out here. Sign in again to go on.' })
  expect(await a.titles()).toEqual(['c1'])
  expect(await one.act('signOut')).toMatchObject({ account: null, place: null, start: 'guest' })

  expect(await two.act('deleteAccount')).toMatchObject({ account: null, state: 'off' })
  expect(await b.titles()).toEqual(['c1'])
  for (const sync of [one, two]) await sync.close()
  rmSync(dir, { recursive: true, force: true })
})

test('a service that is not set up, or open only to some, says so', async () => {
  const closed = await startCloud({ PROVIDERS_AT: 'http://127.0.0.1:1', MAIL_KEY: 're_key', MAIL_FROM: 'x', INVITED: ' ann@example.com,Bob@Example.com' })
  const at = createAccount({ base: closed.origin, device: 'x', openExternal: () => {} })
  expect(await at.options()).toEqual({ open: true, google: false, apple: false, email: true })
  await expect(at.mailCode('eve@example.com')).rejects.toThrow('invite-only')
  await expect(at.mailCode('bob@example.com')).rejects.toThrow('could not be sent')
  expect((await fetch(`${closed.origin}/v1/auth/google/start`)).status).toBe(404)
  await closed.stop()
  expect([serviceAddress('https://cloud.example.com/x'), serviceAddress('http://evil.example'), serviceAddress(''), serviceAddress('http://127.0.0.1:8787')]).toEqual(['https://cloud.example.com', null, null, 'http://127.0.0.1:8787'])
})
