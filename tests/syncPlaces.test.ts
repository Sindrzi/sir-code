// Every kind of place keeps the same promises, each against a stand-in of its server.
import { afterAll, expect, test } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop app
import { Changed, syncRound } from '../electron/sync/engine.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { cleanCode, createHost, findHost, keyOfCode, lanStore, newCode } from '../electron/sync/lan.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { sealWith } from '../electron/sync/seal.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { folderStore, placeAddress, s3Store, signS3, webdavStore } from '../electron/sync/stores.mjs'
import { computer, START } from './syncFixture'

const dir = mkdtempSync(path.join(tmpdir(), 'sync-places-'))
const closers: (() => unknown)[] = []
afterAll(async () => {
  for (const close of closers) await close()
  rmSync(dir, { recursive: true, force: true })
})
const folder = () => mkdtempSync(path.join(dir, 'f-'))
const ONE = 'a'.repeat(40)
const TWO = 'b'.repeat(40)
const etagOf = (bytes: Buffer) => `"${createHash('md5').update(bytes).digest('hex')}"`

async function server(answer: (request: IncomingMessage, body: Buffer, response: ServerResponse) => void) {
  const made = createServer((request, response) => {
    const parts: Buffer[] = []
    request.on('data', (part) => parts.push(part)).on('end', () => answer(request, Buffer.concat(parts), response))
  })
  await new Promise<void>((resolve) => made.listen(0, '127.0.0.1', resolve))
  closers.push(() => (made.closeAllConnections(), new Promise((resolve) => made.close(resolve))))
  return `http://127.0.0.1:${(made.address() as AddressInfo).port}`
}
/** Whether a write may go on, as both kinds of server decide it. */
const stale = (request: IncomingMessage, now: Buffer | undefined) => {
  const over = request.headers['if-match']
  return over !== undefined ? !now || etagOf(now) !== over : request.headers['if-none-match'] === '*' && now !== undefined
}

async function webdav() {
  const files = new Map<string, Buffer>()
  const folders = new Set(['/dav/me'])
  const auth = `Basic ${Buffer.from('me:pass word').toString('base64')}`
  const base = await server((request, body, response) => {
    const url = request.url!.replace(/\/$/, '')
    const end = (status: number, text: string | Buffer = '', headers = {}) => response.writeHead(status, headers).end(text)
    if (request.headers.authorization !== auth) return end(401)
    if (request.method === 'MKCOL') return folders.has(url) ? end(405) : folders.has(path.posix.dirname(url)) ? (folders.add(url), end(201)) : end(409)
    if (request.method === 'PROPFIND') {
      const inside = request.headers.depth === '1' ? [...files.keys()].filter((file) => path.posix.dirname(file) === url) : []
      if (!folders.has(url) && !files.has(url)) return end(404)
      const one = (href: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>${(files.has(href) ? etagOf(files.get(href)!) : '').replaceAll('"', '&quot;')}</d:getetag></d:prop></d:propstat></d:response>`
      return end(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${[url, ...inside].map(one).join('')}</d:multistatus>`)
    }
    if (request.method === 'GET') return files.has(url) ? end(200, files.get(url)) : end(404)
    if (request.method !== 'PUT') return end(405)
    if (!folders.has(path.posix.dirname(url))) return end(409)
    if (stale(request, files.get(url))) return end(412)
    files.set(url, body)
    return end(201)
  })
  return { files, base }
}

async function s3() {
  const files = new Map<string, Buffer>()
  const base = await server((request, body, response) => {
    const url = new URL(request.url!, base)
    const end = (status: number, text: string | Buffer = '', headers = {}) => response.writeHead(status, headers).end(text)
    const at = String(request.headers['x-amz-date'])
    const now = new Date(at.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, '$1-$2-$3T$4:$5:$6Z'))
    const signed = /SignedHeaders=([^,]+)/.exec(request.headers.authorization ?? '')?.[1]?.split(';') ?? []
    const headers = Object.fromEntries(signed.filter((name) => !['host', 'x-amz-date', 'x-amz-content-sha256'].includes(name)).map((name) => [name, request.headers[name]]))
    const right = signS3({ method: request.method, url: url.href, headers, body, region: 'auto', accessKey: 'AK', secretKey: 'SK', now })
    if (right.authorization !== request.headers.authorization) return end(403)
    if (!url.pathname.startsWith('/my-bucket')) return end(404)
    const key = decodeURIComponent(url.pathname.slice('/my-bucket/'.length))
    if (url.searchParams.get('list-type') === '2') {
      // Two at a time, so that the pages are followed.
      const all = [...files.keys()].filter((file) => file.startsWith(url.searchParams.get('prefix')!)).sort()
      const from = Number(url.searchParams.get('continuation-token')?.slice(3) ?? 0)
      const page = all.slice(from, from + 2)
      const next = from + 2 < all.length ? `<NextContinuationToken>at+${from + 2}</NextContinuationToken>` : ''
      return end(200, `<?xml version="1.0"?><ListBucketResult>${page.map((file) => `<Contents><Key>${file}</Key><ETag>&quot;${etagOf(files.get(file)!).slice(1, -1)}&quot;</ETag></Contents>`).join('')}${next}</ListBucketResult>`)
    }
    const known = files.get(key)
    if (request.method === 'GET') return known ? end(200, known, { etag: etagOf(known) }) : end(404)
    if (stale(request, known)) return end(412)
    files.set(key, body)
    return end(200, '', { etag: etagOf(body) })
  })
  return { files, base }
}

async function lan(key = randomBytes(32)) {
  const host = await createHost({ folder: folder(), key, name: 'Desk', port: 0, host: '127.0.0.1' })
  closers.push(() => host.close())
  return { key, host, known: { address: '127.0.0.1', port: host.port }, never: async () => null }
}

const places: Record<string, () => Promise<any>> = {
  folder: async () => folderStore(folder()),
  WebDAV: async () => webdavStore({ url: `${(await webdav()).base}/dav/me/`, user: 'me', password: 'pass word' }),
  S3: async () => s3Store({ endpoint: (await s3()).base, bucket: 'my-bucket', accessKey: 'AK', secretKey: 'SK' }),
  'Wi-Fi': async () => {
    const { key, known, never } = await lan()
    return lanStore({ key, known, find: never })
  },
}

for (const [name, make] of Object.entries(places)) {
  test(`${name}: lists, gives back what was put, and refuses to write over what it was not told of`, async () => {
    const store = await make()
    if (store.lock) {
      expect(await store.lock()).toBeNull()
      await store.lock('{"a":1}')
      expect(await store.lock()).toBe('{"a":1}')
      // Two that set the place up at once: the second must not replace the key of the first.
      await expect(store.lock('{"b":1}')).rejects.toThrow()
      expect(await store.lock()).toBe('{"a":1}')
    }
    expect(await store.list()).toEqual([])
    expect(await store.get(ONE)).toBeNull()
    const bytes = randomBytes(300_000)
    const first = await store.put(ONE, bytes, null)
    expect(await store.list()).toEqual([{ name: ONE, etag: first }])
    const got = await store.get(ONE)
    expect([got.etag, Buffer.from(got.bytes).equals(bytes)]).toEqual([first, true])
    await expect(store.put(ONE, Buffer.from('x'), null)).rejects.toBeInstanceOf(Changed)
    await expect(store.put(ONE, Buffer.from('x'), '"other"')).rejects.toBeInstanceOf(Changed)
    await expect(store.put(TWO, Buffer.from('x'), first)).rejects.toBeInstanceOf(Changed)
    const second = await store.put(ONE, Buffer.from('second'), first)
    expect(second).not.toBe(first)
    for (const sign of ['b', 'c', 'd', 'e']) await store.put(sign.repeat(40), Buffer.from(sign), null)
    expect((await store.list()).map((entry: { name: string }) => entry.name[0]).sort().join('')).toBe('abcde')
  })

  test(`${name}: two computers come to the same chats`, async () => {
    const store = await make()
    await store.lock?.('{}')
    const seal = sealWith(randomBytes(32))
    const [a, b] = [await computer(), await computer()]
    const round = (who: typeof a) => syncRound({ chats: who.chats, store, seal, place: 'p' })
    await a.chat('c1')
    await a.say('c1', 'm1', 'Grüße, 你好 😀')
    await b.chat('c2')
    await b.say('c2', 'm2', 'two')
    for (const who of [a, b, a]) expect((await round(who)).problems).toEqual([])
    expect([await a.titles(), await b.titles()]).toEqual([['c1', 'c2'], ['c1', 'c2']])
    await b.say('c1', 'm3', 'back', { created_at: START + 90_000 })
    for (const who of [b, a]) await round(who)
    expect(await a.said('c1')).toEqual(['Grüße, 你好 😀', 'back'])
    for (const who of [a, b]) expect(await round(who)).toMatchObject({ sent: 0, taken: 0, problems: [] })
  })
}

test('the S3 signature is the one Amazon gives as an example', () => {
  const keys = { region: 'us-east-1', accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', now: new Date('2013-05-24T00:00:00Z'), method: 'GET' }
  const signature = (more: object) => signS3({ ...keys, ...more }).authorization.split('Signature=')[1]
  expect(signature({ url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' } })).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
  expect(signature({ url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J' })).toBe('34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7')
})

test('a place that refuses, is not there or answers wrongly ends the round and says why', async () => {
  const dav = await webdav()
  const wrong = webdavStore({ url: `${dav.base}/dav/me`, user: 'me', password: 'no' })
  await expect(wrong.list()).rejects.toMatchObject({ offline: true, message: expect.stringContaining('refused the sign-in') })
  const right = webdavStore({ url: `${dav.base}/dav/me`, user: 'me', password: 'pass word' })
  // Connected once, and the folder was removed since: no chat may be taken for a deleted one.
  await expect(right.list()).rejects.toMatchObject({ offline: true })
  await expect(webdavStore({ url: `${dav.base}/dav/nobody`, user: 'me', password: 'pass word' }).lock('{}')).rejects.toThrow('no such folder')
  const bucket = s3Store({ endpoint: (await s3()).base, bucket: 'other', accessKey: 'AK', secretKey: 'SK' })
  await expect(bucket.list()).rejects.toMatchObject({ offline: true, message: expect.stringContaining('no bucket') })
  const moved = await server((_, __, response) => response.writeHead(302, { location: 'https://elsewhere.example/' }).end())
  await expect(webdavStore({ url: moved, user: 'me', password: 'x' }).list()).rejects.toThrow('another address')
  await expect(webdavStore({ url: 'http://127.0.0.1:9', user: 'me', password: 'x' }).list()).rejects.toMatchObject({ offline: true })
})

test('a password goes unencrypted only inside their own network', () => {
  expect(placeAddress(' https://cloud.example.com/dav/ ')).toBe('https://cloud.example.com/dav')
  for (const own of ['http://192.168.1.5/dav', 'http://10.0.0.2', 'http://nas.local/dav', 'http://localhost:8080', 'http://172.20.1.1', 'http://100.100.1.1', 'http://[::1]:80']) expect(placeAddress(own)).toStartWith('http://')
  for (const no of ['http://cloud.example.com', 'http://10.evil.com', 'http://192.168.evil.com', 'ftp://x', 'cloud.example.com', 'https://me:pass@x.com', '', null]) expect(() => placeAddress(no)).toThrow()
})

test('the computer that keeps the chats answers only who knows the code', async () => {
  const { key, host, known, never } = await lan()
  const base = `http://127.0.0.1:${host.port}`
  const stranger = lanStore({ key: randomBytes(32), known, find: never })
  await expect(stranger.list()).rejects.toMatchObject({ offline: true })
  expect((await fetch(`${base}/chats`)).status).toBe(403)
  expect((await fetch(`${base}/hello`)).status).toBe(403)

  // What was heard on the way cannot be sent again, or changed.
  const { prove } = sealWith(key)
  const nonce = 'ab'.repeat(16)
  const { talk } = (await (await fetch(`${base}/hello?nonce=${nonce}&proof=${prove(`hi ${nonce}`)}`)).json()) as { talk: string }
  const none = createHash('sha256').digest('hex')
  const sign = (count: number, method: string, url: string) => `${talk}.${count}.${none}.${prove(`${talk} ${count} ${method} ${url}  ${none}`)}`
  const ask = async (signed: string, url = '/chats', method = 'GET') => (await fetch(base + url, { method, headers: { 'x-sync': signed } })).status
  const good = sign(1, 'GET', '/chats')
  expect([await ask(good), await ask(good), await ask(sign(2, 'GET', '/chats'), `/chats/${ONE}`), await ask(sign(2, 'GET', `/chats/${ONE}`), `/chats/${ONE}`, 'PUT'), await ask(sign(3, 'GET', '/../secret'), '/../secret')]).toEqual([200, 403, 403, 403, 403])
})

test('an answer that is not from that computer is not believed', async () => {
  const key = randomBytes(32)
  const fake = await server((request, _, response) => {
    const nonce = new URL(request.url!, 'http://x').searchParams.get('nonce')
    response.end(JSON.stringify(nonce ? { talk: 'x', proof: '0'.repeat(64) } : { items: [] }))
  })
  await expect(lanStore({ key, known: { address: '127.0.0.1', port: Number(new URL(fake).port) }, find: async () => null }).list()).rejects.toMatchObject({ offline: true })
})

test('the other computer is found again at a new address, and only the one with the same code', async () => {
  const key = await keyOfCode('ABCD-EFGH-2345')
  const { host } = await lan(key)
  const near = { port: host.port, targets: ['127.0.0.1'], wait: 1_500 }
  expect(await findHost({ key, ...near })).toEqual({ address: '127.0.0.1', port: host.port, name: 'Desk' })
  expect(await findHost({ key: randomBytes(32), ...near, wait: 300 })).toBeNull()
  let found: unknown
  const store = lanStore({ key, known: { address: '127.0.0.1', port: 9 }, onFound: (place: unknown) => (found = place), find: ({ key }: { key: Buffer }) => findHost({ key, ...near }) })
  expect(await store.list()).toEqual([])
  expect(found).toMatchObject({ port: host.port })
  // It was restarted: the talk from before is gone.
  await host.close()
  const again = await createHost({ folder: folder(), key, port: 0, host: '127.0.0.1' })
  closers.push(() => again.close())
  near.port = again.port
  expect(await store.list()).toEqual([])
})

test('a code is read as people type it', () => {
  for (let n = 0; n < 50; n++) expect(newCode()).toMatch(/^([A-HJ-NP-Z2-9]{4})-([A-HJ-NP-Z2-9]{4})-([A-HJ-NP-Z2-9]{4})$/)
  expect(cleanCode(' abcd efgh-2345 ')).toBe('ABCD-EFGH-2345')
  for (const no of ['', 'ABCD-EFGH', 'ABCD-EFGH-2340', null]) expect(cleanCode(no)).toBeNull()
})
