// Two computers in the same network, without anyone between them. One keeps the
// chats and answers on a port; the others know its code. The code is the key:
// it is never sent, every request and every answer proves it, and what is sent
// is encrypted anyway (seal.mjs).

import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import os from 'node:os'
import { promisify } from 'node:util'

import { Changed } from './engine.mjs'
import { sealWith } from './seal.mjs'
import { sirCodeStore } from './sirCodeStore.mjs'
import { folderStore, send } from './stores.mjs'

export const PORT = 4321
const MOST_BODY = 220 * 1024 * 1024
const MOST_TALKS = 50

/** No letters that are taken for others. 12 of 32 signs are 60 bits, and each guess costs a scrypt. */
const SIGNS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const newCode = () => Array.from({ length: 12 }, (_, at) => (at && at % 4 === 0 ? '-' : '') + SIGNS[randomInt(SIGNS.length)]).join('')
/** The code as it was made, from how it was typed; null when it is none. */
export function cleanCode(typed) {
  const signs = String(typed ?? '').toUpperCase().replace(/[\s-]/g, '')
  return signs.length === 12 && [...signs].every((sign) => SIGNS.includes(sign)) ? signs.match(/.{4}/g).join('-') : null
}
export const keyOfCode = (code) => promisify(scrypt)(code, 'sir-code-wifi-1', 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 })

const sha = (value) => createHash('sha256').update(value ?? '').digest('hex')
const equal = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const conditionOf = (headers) => headers['if-match'] ?? headers['if-none-match'] ?? ''

/** The computer that keeps the chats. */
export async function createHost({ folder, key, name = os.hostname(), port = PORT, host = '0.0.0.0' }) {
  const { prove } = sealWith(key)
  const files = folderStore(folder)
  let writing = Promise.resolve()
  const store = {
    ...files,
    // One after another, this computer's own too: between the look and the write nothing may come.
    put(...args) {
      const done = writing.then(() => files.put(...args))
      writing = done.catch(() => {})
      return done
    },
  }
  /** Talks that began with a proof, and the last request of each. */
  const talks = new Map()

  const bodyOf = async (request) => {
    const parts = []
    let size = 0
    for await (const part of request) {
      size += part.length
      if (size > MOST_BODY) throw new Error('too large')
      parts.push(part)
    }
    return Buffer.concat(parts)
  }

  async function answer(request, body) {
    const url = new URL(request.url, 'http://host')
    const [, chats, chat] = url.pathname.split('/')
    if (chats !== 'chats') return { status: 404 }
    if (!chat) return request.method === 'GET' ? { status: 200, body: Buffer.from(JSON.stringify({ items: await store.list() })) } : { status: 405 }
    if (!/^[0-9a-f]{40}$/.test(chat)) return { status: 404 }
    if (request.method === 'GET') {
      const found = await store.get(chat)
      return found ? { status: 200, etag: found.etag, body: found.bytes } : { status: 404 }
    }
    if (request.method !== 'PUT') return { status: 405 }
    return { status: 200, body: Buffer.from(JSON.stringify({ etag: await store.put(chat, body, request.headers['if-match'] ?? null) })) }
  }

  const server = createServer(async (request, response) => {
    const end = (status, body = Buffer.alloc(0), headers = {}) => response.writeHead(status, { 'content-length': body.length, ...headers }).end(body)
    try {
      const url = new URL(request.url, 'http://host')
      if (url.pathname === '/hello') {
        const nonce = url.searchParams.get('nonce') ?? ''
        if (!/^[0-9a-f]{32}$/.test(nonce) || !equal(url.searchParams.get('proof') ?? '', prove(`hi ${nonce}`))) return end(403)
        const talk = randomBytes(16).toString('hex')
        talks.set(talk, 0)
        if (talks.size > MOST_TALKS) talks.delete(talks.keys().next().value)
        return end(200, Buffer.from(JSON.stringify({ talk, proof: prove(`hello ${nonce} ${talk}`) })))
      }
      const [talk = '', count = '', hash = '', proof = ''] = String(request.headers['x-sync'] ?? '').split('.')
      const number = Number(count)
      // Before its body is read, so that a stranger cannot fill the memory.
      if (!talks.has(talk) || !(number > talks.get(talk)) || !equal(proof, prove(`${talk} ${count} ${request.method} ${request.url} ${conditionOf(request.headers)} ${hash}`))) return end(403)
      talks.set(talk, number)
      const body = await bodyOf(request)
      if (sha(body) !== hash) return end(403)
      const made = await answer(request, body).catch((error) => ({ status: error instanceof Changed ? 412 : error?.code === 'ENOSPC' ? 507 : 500 }))
      end(made.status, made.body, { ...(made.etag ? { etag: made.etag } : {}), 'x-sync-proof': prove(`answer ${talk} ${count} ${made.status} ${made.etag ?? ''} ${sha(made.body)}`) })
    } catch {
      if (!response.headersSent) end(400)
    }
  })
  await store.lock()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  const at = server.address().port

  // A question into the whole network, which only the owner of the code can answer.
  const ear = createSocket({ type: 'udp4', reuseAddr: true })
  ear.on('error', () => {})
  ear.on('message', (message, from) => {
    const nonce = /^sir-code-find ([0-9a-f]{32})$/.exec(message.toString('utf8', 0, 100))?.[1]
    if (nonce) ear.send(JSON.stringify({ port: at, name, proof: prove(`here ${nonce} ${at} ${name}`) }), from.port, from.address, () => {})
  })
  ear.bind(at, host)

  return {
    port: at,
    store,
    async close() {
      await new Promise((resolve) => ear.close(resolve)).catch(() => {})
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/** Where a question is sent: to everyone, and to each network this computer is in. */
const everyone = () => [
  '255.255.255.255',
  ...Object.values(os.networkInterfaces())
    .flat()
    .filter((entry) => entry && entry.family === 'IPv4' && !entry.internal)
    .map(({ address, netmask }) => {
      const mask = netmask.split('.').map(Number)
      return address.split('.').map((part, at) => (Number(part) & mask[at]) | (~mask[at] & 255)).join('.')
    }),
]

/** `{ address, port, name }` of the computer with this key, or null when none answers. */
export function findHost({ key, port = PORT, wait = 2_500, targets = everyone() }) {
  const { prove } = sealWith(key)
  const nonce = randomBytes(16).toString('hex')
  return new Promise((resolve) => {
    const mouth = createSocket('udp4')
    let timer
    const end = (found) => {
      clearTimeout(timer)
      mouth.close()
      resolve(found)
    }
    timer = setTimeout(() => end(null), wait)
    mouth.on('error', () => end(null))
    mouth.on('message', (message, from) => {
      try {
        const said = JSON.parse(message.toString('utf8', 0, 1_000))
        if (Number.isInteger(said.port) && equal(String(said.proof), prove(`here ${nonce} ${said.port} ${said.name}`))) end({ address: from.address, port: said.port, name: String(said.name).slice(0, 80) })
      } catch {
        /* not one of ours */
      }
    })
    mouth.bind(0, () => {
      mouth.setBroadcast(true)
      for (const target of targets) mouth.send(`sir-code-find ${nonce}`, port, target, () => {})
    })
  })
}

/** The place on the other computer. It is looked for again when it is no longer where it was. */
export function lanStore({ key, known = null, onFound = () => {}, find = findHost }) {
  const { prove } = sealWith(key)
  const where = 'The other computer'
  const away = (message = `${where} was not found. Both have to be on, in the same network, with Sir Code open.`) => Object.assign(new Error(message), { offline: true })
  let at = known
  let talk = null

  async function greet(place) {
    const nonce = randomBytes(16).toString('hex')
    const response = await fetch(`http://${place.address}:${place.port}/hello?nonce=${nonce}&proof=${prove(`hi ${nonce}`)}`, { signal: AbortSignal.timeout(4_000) }).catch(() => null)
    const said = response?.ok ? await response.json().catch(() => null) : null
    return said && equal(String(said.proof), prove(`hello ${nonce} ${said.talk}`)) ? { id: said.talk, count: 0 } : null
  }
  async function begin() {
    talk = at && (await greet(at))
    if (talk) return
    const found = await find({ key })
    talk = found && (await greet(found))
    if (!talk) throw away()
    at = found
    onFound(found)
  }

  const request = async (file, { method, headers, body }) => {
    for (let again = false; ; again = true) {
      if (!talk) await begin()
      const mine = talk
      const count = ++mine.count
      const hash = sha(body)
      const proof = prove(`${mine.id} ${count} ${method} ${file} ${conditionOf(headers)} ${hash}`)
      let response
      try {
        response = await send(`http://${at.address}:${at.port}${file}`, { method, headers: { ...headers, 'x-sync': `${mine.id}.${count}.${hash}.${proof}` }, body }, where)
      } catch (error) {
        talk = null
        // It may have been restarted, or have a new address.
        if (again) throw error?.offline ? away() : error
        continue
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (!equal(response.headers.get('x-sync-proof') ?? '', prove(`answer ${mine.id} ${count} ${response.status} ${response.headers.get('etag') ?? ''} ${sha(bytes)}`))) {
        talk = null
        throw away('An answer came from someone else than the other computer.')
      }
      return new Response([204, 304].includes(response.status) ? null : bytes, { status: response.status, headers: response.headers })
    }
  }
  return sirCodeStore({ base: '', where, request })
}
