// The places chats can be kept in. Each is the same four things:
//
//   list()                  [{ name, etag }]: every chat there; the etag changes with its content
//   get(name)               { etag, bytes }, or null
//   put(name, bytes, over)  the new etag. `over` is the etag it replaces, null for a new one;
//                           throws Changed when something else is there
//   lock(text?)             reads the lock file (seal.mjs), or writes it where there is none
//
// An error with `offline` means the place does not answer: the round ends.

import { createHash, createHmac, randomBytes } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { Changed, TooLarge } from './engine.mjs'

const NAME = /^[0-9a-f]{40}$/
const ENDING = '.chat'
const LOCK = 'lock.json'
const nameOf = (file) => (file.endsWith(ENDING) && NAME.test(file.slice(0, -ENDING.length)) ? file.slice(0, -ENDING.length) : null)
const fileOf = (name) => {
  if (!NAME.test(name)) throw new Error('This is not the name of a chat.')
  return `${name}${ENDING}`
}
const offline = (message, cause, status) => Object.assign(new Error(message, { cause }), { offline: true, status })

// ---------------------------------------------------------------------------
// A folder, also one that another program takes to a cloud

export function folderStore(folder) {
  const gone = (error) => {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  const etagOf = (info) => `${Math.round(info.mtimeMs)}-${info.size}`
  const at = (name) => path.join(folder, fileOf(name))
  const there = async () => {
    // A drive that is not connected must not look like an empty place.
    if (!(await stat(folder).catch(() => null))?.isDirectory()) throw offline('The folder for the chats is not there. Is the drive connected?')
  }
  return {
    async list() {
      await there()
      const found = []
      for (const file of await readdir(folder)) {
        const name = nameOf(file)
        const info = name && (await stat(path.join(folder, file)).catch(gone))
        if (info) found.push({ name, etag: etagOf(info) })
      }
      return found
    },
    async get(name) {
      const info = await stat(at(name)).catch(gone)
      const bytes = info && (await readFile(at(name)).catch(gone))
      return bytes ? { etag: etagOf(info), bytes } : null
    },
    async put(name, bytes, over) {
      await there()
      const before = await stat(at(name)).catch(gone)
      if ((before ? etagOf(before) : null) !== over) throw new Changed()
      // Written beside it first, so that nobody reads half a chat.
      const draft = path.join(folder, `.${name}.${randomBytes(4).toString('hex')}`)
      try {
        await writeFile(draft, bytes, { flag: 'wx' })
        await rename(draft, at(name))
      } finally {
        await rm(draft, { force: true })
      }
      return etagOf(await stat(at(name)))
    },
    async lock(text) {
      await mkdir(folder, { recursive: true })
      const file = path.join(folder, LOCK)
      if (text !== undefined) await writeFile(file, text, { flag: 'wx' })
      return readFile(file, 'utf8').catch(gone)
    },
  }
}

// ---------------------------------------------------------------------------
// Over the network

/** A minute, and more for a large chat on a slow line. */
const waitFor = (body) => 60_000 + (body?.length ?? 0) / 50
/** One request, where no answer at all means the place is offline. With `refusals` the caller reads what the place says no with. */
export async function send(url, init, where, { refusals = false } = {}) {
  let response
  try {
    response = await fetch(url, { redirect: 'manual', ...init, signal: AbortSignal.timeout(Math.round(waitFor(init.body))) })
  } catch (error) {
    throw offline(`${where} does not answer.`, error)
  }
  if (refusals && response.status >= 400) return response
  if (response.status === 401 || response.status === 403) throw offline(`${where} refused the sign-in. Check the user name and the password or key.`, undefined, response.status)
  if (response.status >= 300 && response.status < 400 && response.status !== 304) throw offline(`${where} sends to another address. Use that address here.`)
  if (response.status === 429 || response.status >= 500) throw offline(`${where} has a problem now (${response.status}).`)
  return response
}
const bytesOf = async (response) => Buffer.from(await response.arrayBuffer())
const drain = (response) => response.body?.cancel()

const isOwnNetwork = (host) => {
  if (host === 'localhost' || host === '[::1]' || host.endsWith('.local')) return true
  if (!isIPv4(host)) return false
  const [a, b] = host.split('.').map(Number)
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)
}
/** The address of a place as the person typed it. A password goes unencrypted only inside their own network. */
export function placeAddress(typed) {
  const text = String(typed ?? '').trim()
  const url = URL.canParse(text) ? new URL(text) : null
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('This is not a full address. It starts with https://.')
  if (url.protocol === 'http:' && !isOwnNetwork(url.hostname)) throw new Error('Use an address with https://. Without it your password would be readable on the way.')
  return url.href.replace(/\/+$/, '')
}

const text = (xml) => xml.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, sign) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[sign.toLowerCase()] ?? String.fromCodePoint(sign[1].toLowerCase() === 'x' ? Number.parseInt(sign.slice(2), 16) : Number(sign.slice(1))))
const tagged = (xml, tag) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'gi'))].map((found) => found[1])

/** WebDAV: Nextcloud, ownCloud, many storage boxes. `url` is the folder the person chose; ours is below it. */
export function webdavStore({ url, user, password }) {
  const base = `${placeAddress(url)}/sir-code-sync`
  const where = new URL(base).host
  const auth = { authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` }
  const ask = (file, method, headers = {}, body) => send(`${base}/${file}`, { method, headers: { ...auth, ...headers }, body }, where)
  const properties = async (file, depth) => {
    const response = await ask(file, 'PROPFIND', { depth: String(depth), 'content-type': 'application/xml' }, '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><getetag/></prop></propfind>')
    if (response.status === 404) return (await drain(response), null)
    if (response.status !== 207) throw offline(`${where} does not speak WebDAV at this address (${response.status}).`)
    return tagged(await response.text(), 'response').map((entry) => ({
      file: decodeURIComponent(text(tagged(entry, 'href')[0] ?? '').replace(/\/+$/, '').split('/').pop() ?? ''),
      etag: text(tagged(entry, 'getetag')[0] ?? '').trim(),
    }))
  }
  const etagAt = async (file) => (await properties(file, 0))?.[0]?.etag || null
  const write = async (file, bytes, over) => {
    const response = await ask(file, 'PUT', { 'content-type': 'application/octet-stream', ...(over ? { 'if-match': over } : { 'if-none-match': '*' }) }, bytes)
    await drain(response)
    if (response.status === 412 || response.status === 409) throw new Changed()
    if (response.status === 413 || response.status === 507) throw new TooLarge(response.status === 507 ? `There is no room left at ${where}.` : `This chat is too large for ${where}.`)
    if (!response.ok) throw new Error(`${where} did not take a chat (${response.status}).`)
    // Not every server says it, and some say a weaker one than they list.
    return (await etagAt(file)) ?? response.headers.get('etag') ?? ''
  }
  const read = async (file) => {
    const response = await ask(file, 'GET')
    if (response.status === 404) return (await drain(response), null)
    if (!response.ok) throw new Error(`${where} did not give a chat (${response.status}).`)
    return bytesOf(response)
  }
  return {
    async list() {
      const all = await properties('', 1)
      if (!all) throw offline(`The folder sir-code-sync is gone from ${where}. Connect the place again.`)
      return all.flatMap(({ file, etag }) => (nameOf(file) && etag ? [{ name: nameOf(file), etag }] : []))
    },
    async get(name) {
      // The etag from before: whatever was written while it was read is a change for the next round.
      const etag = await etagAt(fileOf(name))
      const bytes = etag && (await read(fileOf(name)))
      return bytes ? { etag, bytes } : null
    },
    put: (name, bytes, over) => write(fileOf(name), bytes, over),
    async lock(content) {
      if (content === undefined) return (await read(LOCK))?.toString('utf8') ?? null
      const made = await send(base, { method: 'MKCOL', headers: auth }, where)
      await drain(made)
      // 405: it is there already.
      if (!made.ok && made.status !== 405) throw new Error(made.status === 409 ? `There is no such folder at ${where}.` : `${where} did not make a folder (${made.status}).`)
      await write(LOCK, Buffer.from(content), null)
      return content
    },
  }
}

const sha = (value) => createHash('sha256').update(value).digest('hex')
const hmac = (key, value) => createHmac('sha256', key).update(value).digest()
const strict = (value) => encodeURIComponent(value).replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`)

/** The headers of an S3 request (AWS Signature Version 4). */
export function signS3({ method, url, headers = {}, body = '', region, accessKey, secretKey, now = new Date() }) {
  const at = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const day = at.slice(0, 8)
  const { host, pathname, searchParams } = new URL(url)
  const all = { ...headers, host, 'x-amz-content-sha256': sha(body), 'x-amz-date': at }
  const names = Object.keys(all).map((name) => name.toLowerCase()).sort()
  const query = [...searchParams].map(([key, value]) => `${strict(key)}=${strict(value)}`).sort().join('&')
  const request = [method, pathname, query, ...names.map((name) => `${name}:${String(all[name]).trim()}`), '', names.join(';'), all['x-amz-content-sha256']].join('\n')
  const scope = `${day}/${region}/s3/aws4_request`
  const key = ['aws4_request', 's3', region, day].reduceRight((before, part) => hmac(before, part), `AWS4${secretKey}`)
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', at, scope, sha(request)].join('\n')).digest('hex')
  const { host: _, ...sent } = all
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` }
}

/** S3 and what speaks like it: Cloudflare R2, MinIO, Backblaze B2. */
export function s3Store({ endpoint, bucket, region = 'auto', accessKey, secretKey }) {
  const base = `${placeAddress(endpoint)}/${strict(bucket)}`
  const where = new URL(base).host
  const prefix = 'sir-code-sync/'
  const ask = (file, method, { headers = {}, body, query = '' } = {}) => {
    const url = `${base}${file ? `/${prefix}${file}` : ''}${query}`
    return send(url, { method, headers: signS3({ method, url, headers, body, region, accessKey, secretKey }), body }, where)
  }
  const write = async (file, bytes, over) => {
    const response = await ask(file, 'PUT', { body: bytes, headers: over ? { 'if-match': over } : { 'if-none-match': '*' } })
    await drain(response)
    if (response.status === 412 || response.status === 409 || (response.status === 404 && over)) throw new Changed()
    if (!response.ok) throw new Error(response.status === 404 ? `There is no bucket “${bucket}” at ${where}.` : `${where} did not take a chat (${response.status}).`)
    return response.headers.get('etag') ?? ''
  }
  const read = async (file) => {
    const response = await ask(file, 'GET')
    if (response.status === 404) return (await drain(response), null)
    if (!response.ok) throw new Error(`${where} did not give a chat (${response.status}).`)
    return { etag: response.headers.get('etag') ?? '', bytes: await bytesOf(response) }
  }
  return {
    async list() {
      const found = []
      for (let next = ''; ; ) {
        const response = await ask('', 'GET', { query: `?list-type=2&prefix=${strict(prefix)}${next ? `&continuation-token=${strict(next)}` : ''}` })
        if (!response.ok) throw offline(response.status === 404 ? `There is no bucket “${bucket}” at ${where}.` : `${where} did not list the chats (${response.status}).`)
        const xml = await response.text()
        for (const entry of tagged(xml, 'Contents')) {
          const name = nameOf(text(tagged(entry, 'Key')[0] ?? '').slice(prefix.length))
          if (name) found.push({ name, etag: text(tagged(entry, 'ETag')[0] ?? '') })
        }
        next = text(tagged(xml, 'NextContinuationToken')[0] ?? '')
        if (!next) return found
      }
    },
    get: (name) => read(fileOf(name)),
    put: (name, bytes, over) => write(fileOf(name), bytes, over),
    async lock(content) {
      if (content === undefined) return (await read(LOCK))?.bytes.toString('utf8') ?? null
      await write(LOCK, Buffer.from(content), null)
      return content
    },
  }
}

/** Another Sir Code: the service of an account, or a computer in the same network (lan.mjs). `headersFor` signs each request. */
export function sirCodeStore({ base, where, headersFor, request = send }) {
  const ask = async (file, method, headers = {}, body) => request(`${base}${file}`, { method, headers: { ...headers, ...(await headersFor(method, file, headers, body)) }, body }, where)
  let last = { etag: '', items: [] }
  return {
    async list() {
      const response = await ask('/chats', 'GET', last.etag ? { 'if-none-match': last.etag } : {})
      if (response.status === 304) return last.items
      if (!response.ok) throw offline(`${where} did not list the chats (${response.status}).`)
      const items = (await response.json()).items.filter((entry) => NAME.test(entry?.name) && typeof entry.etag === 'string')
      last = { etag: response.headers.get('etag') ?? '', items }
      return items
    },
    async get(name) {
      const response = await ask(`/chats/${name}`, 'GET')
      if (response.status === 404) return (await drain(response), null)
      if (!response.ok) throw new Error(`${where} did not give a chat (${response.status}).`)
      return { etag: response.headers.get('etag') ?? '', bytes: await bytesOf(response) }
    },
    async put(name, bytes, over) {
      fileOf(name)
      const response = await ask(`/chats/${name}`, 'PUT', { 'content-type': 'application/octet-stream', ...(over ? { 'if-match': over } : { 'if-none-match': '*' }) }, bytes)
      const said = await response.json().catch(() => null)
      if (response.status === 412) throw new Changed()
      if (response.status === 413 || response.status === 507) throw new TooLarge(said?.message ?? `This chat is too large for ${where}.`)
      if (!response.ok) throw new Error(said?.message ?? `${where} did not take a chat (${response.status}).`)
      return said.etag
    },
  }
}
