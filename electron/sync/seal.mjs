// What leaves this computer: a chat, packed and encrypted, under a name that
// says nothing. Whoever keeps it sees how many chats there are, how large they
// are and when they change, and no more.

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, scrypt } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'

const MAGIC = Buffer.from('SCS1')
const NONCE = 12
const TAG = 16
/** The most a chat can unpack to: a chat file is at most 200 MB. */
const MOST = 220 * 1024 * 1024

const pack = promisify(gzip)
const unpack = promisify(gunzip)
const derive = promisify(scrypt)

/** Said to the person: the password is wrong, or someone changed the file. */
export class SealError extends Error {}

/** A key of 32 bytes as the two it is used as: one for contents, one for names. `most` is how large a chat may be once it is open. */
export function sealWith(key, most = MOST) {
  const part = (use) => Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `sir-code-sync-1 ${use}`, 32))
  const content = part('content')
  const names = part('names')
  return {
    /** The name a chat has in every place of this key. */
    nameOf: (chat) => createHmac('sha256', names).update(`chat ${chat}`).digest('hex').slice(0, 40),
    /** A proof of knowing the key, for two computers that talk to each other. */
    prove: (text) => createHmac('sha256', names).update(`proof ${text}`).digest('hex'),
    /** The name is part of what is sealed, so that no file can be given for another. */
    async seal(name, text) {
      const nonce = randomBytes(NONCE)
      const cipher = createCipheriv('aes-256-gcm', content, nonce).setAAD(Buffer.from(name))
      return Buffer.concat([MAGIC, nonce, cipher.update(await pack(text)), cipher.final(), cipher.getAuthTag()])
    },
    async open(name, sealed) {
      const bytes = Buffer.from(sealed)
      if (bytes.length < MAGIC.length + NONCE + TAG || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) throw new SealError('A file there is not one of Sir Code’s, or it is damaged.')
      const at = MAGIC.length + NONCE
      const decipher = createDecipheriv('aes-256-gcm', content, bytes.subarray(MAGIC.length, at)).setAAD(Buffer.from(name)).setAuthTag(bytes.subarray(-TAG))
      let packed
      try {
        packed = Buffer.concat([decipher.update(bytes.subarray(at, -TAG)), decipher.final()])
      } catch {
        throw new SealError('A file there was made with another password, or it is damaged.')
      }
      return unpack(packed, { maxOutputLength: most })
    },
  }
}

const COST = { N: 2 ** 17, r: 8, p: 1 }
const keyOf = (password, { salt, N, r, p }) => derive(password.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, { N, r, p, maxmem: 256 * 1024 * 1024 })

/** The file that stands beside the chats in a place with a password: how the key comes from it, and whether it is the right one. */
export async function newLock(password) {
  const lock = { v: 1, id: randomBytes(16).toString('hex'), salt: randomBytes(16).toString('hex'), ...COST }
  const key = await keyOf(password, lock)
  return { key, id: lock.id, file: JSON.stringify({ ...lock, check: sealWith(key).prove(`lock ${lock.id}`) }) }
}

export async function openLock(password, text) {
  let lock
  try {
    lock = JSON.parse(text)
  } catch {
    lock = null
  }
  const hex = (value) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
  // A place must not be able to ask for a key that is easy to guess.
  if (lock?.v !== 1 || !hex(lock.id) || !hex(lock.salt) || lock.N !== COST.N || lock.r !== COST.r || lock.p !== COST.p) throw new SealError('This place has chats of another version of Sir Code, or its lock file is damaged.')
  const key = await keyOf(password, lock)
  if (sealWith(key).prove(`lock ${lock.id}`) !== lock.check) throw new SealError('That is not the password of the chats in this place.')
  return { key, id: lock.id }
}
