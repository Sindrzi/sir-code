// What the phone connection keeps on disk: who this computer is, sealed by the
// system, and the phones that may connect. Neither a token nor a pairing
// secret is ever written.

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const DEFAULT_OPTIONS = {
  /** `network`: this computer opens the relay itself; `relay`: a relay at `relay`. */
  way: 'network',
  relay: '',
  /** Which of this computer's addresses the phone uses; empty means the first. */
  address: '',
  allowShell: false,
  neverAuto: false,
}

/** The address of a relay as the person typed it, or null when it is not one. */
export function relayAddress(text) {
  const typed = String(text ?? '').trim()
  if (!typed) return null
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `wss://${typed}`
  if (!URL.canParse(full)) return null
  const url = new URL(full)
  const scheme = { 'wss:': 'wss', 'https:': 'wss', 'ws:': 'ws', 'http:': 'ws' }[url.protocol]
  if (!scheme || !url.hostname || url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '/v1/connect') return null
  return `${scheme}://${url.host}`
}

/** The options after a change; throws a sentence for the person when one is wrong. */
export function changedOptions(current, changes = {}) {
  const next = { ...current }
  if (changes.way !== undefined) {
    if (changes.way !== 'network' && changes.way !== 'relay') throw new Error('Choose how the phone connects.')
    next.way = changes.way
  }
  if (changes.relay !== undefined) {
    const relay = relayAddress(changes.relay)
    if (!relay && String(changes.relay).trim()) throw new Error('This is not the address of a relay. It looks like wss://relay.example.com.')
    next.relay = relay ?? ''
  }
  if (changes.address !== undefined) next.address = String(changes.address).slice(0, 100)
  for (const name of ['allowShell', 'neverAuto']) if (typeof changes[name] === 'boolean') next[name] = changes[name]
  return next
}

const isDevice = (value) => value && ['id', 'name', 'key', 'tokenHash'].every((name) => typeof value[name] === 'string' && value[name])

/**
 * Keeps everything in `folder`. `seal` turns text into bytes only this person's
 * account can read, and `open` turns them back; without a window another
 * program can bring its own pair.
 */
export function createStore({ folder, seal, open }) {
  const settingsFile = path.join(folder, 'devices.json')
  const identityFile = path.join(folder, 'identity')
  let writing = Promise.resolve()

  async function write(file, content) {
    await mkdir(folder, { recursive: true })
    const draft = `${file}.${randomBytes(6).toString('hex')}`
    try {
      await writeFile(draft, content, { mode: 0o600, flag: 'wx' })
      await rename(draft, file)
    } finally {
      await rm(draft, { force: true })
    }
  }
  const existing = (file, encoding) =>
    readFile(file, encoding).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })

  return {
    /** `{ enabled, options, devices }`. A file that cannot be read means: off, and no phones. */
    async load() {
      let saved = null
      try {
        saved = JSON.parse((await existing(settingsFile, 'utf8')) ?? 'null')
      } catch {
        /* damaged */
      }
      let options = DEFAULT_OPTIONS
      try {
        options = changedOptions(DEFAULT_OPTIONS, saved?.options ?? {})
      } catch {
        /* damaged */
      }
      return { enabled: saved?.enabled === true, options, devices: Array.isArray(saved?.devices) ? saved.devices.filter(isDevice) : [] }
    },
    /** Written one after another, so the newest state is what stays. */
    save(state) {
      const text = `${JSON.stringify(state, null, 2)}\n`
      const done = writing.then(() => write(settingsFile, text))
      writing = done.catch(() => {})
      return done
    },
    /** `{ secret, publicKey, secretKey }` as bytes, or null before the first start. Throws when it cannot be opened. */
    async identity() {
      const sealed = await existing(identityFile)
      if (!sealed) return null
      const saved = JSON.parse(await open(sealed))
      const parts = ['secret', 'publicKey', 'secretKey'].map((name) => [name, new Uint8Array(Buffer.from(String(saved[name]), 'base64url'))])
      if (parts.some(([, bytes]) => bytes.length !== 32)) throw new Error('The saved key is damaged')
      return Object.fromEntries(parts)
    },
    async saveIdentity(identity) {
      const text = JSON.stringify(Object.fromEntries(Object.entries(identity).map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64url')])))
      await write(identityFile, await seal(text))
    },
  }
}
