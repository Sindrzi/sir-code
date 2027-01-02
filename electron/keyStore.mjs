// Keys of AI providers in the system's own key manager: Credential Manager on
// Windows, Keychain on macOS, the Secret Service (GNOME Keyring, KWallet) on
// Linux. Only the desktop app makes one of these; whoever has none keeps the
// keys where they were.
//
// Every entry has the service "Sir Code" and an account that names its
// connection. What it holds begins with a sign: `=` and the value, or, for a
// value too long for one entry, `#` with the set of parts to join, their number
// and a hash of the whole. The parts are entries of their own and are written
// first, in the set that is not in use, so the one that is stays whole until
// its successor is.
//
// No error, log line or answer here quotes a value or what the system said.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'

import { isGone, storeReason } from '../src/shared/keyStore.ts'

export const SERVICE = 'Sir Code'
const KINDS = { win32: 'windows', darwin: 'macos', linux: 'linux' }
/** Credential Manager takes 2,560 bytes, and a sign has two. Some room is left. */
const WINDOWS_SIGNS = 1_200
const MOST_PARTS = 100
/** The Secret Service or nothing: the kernel's own store forgets at a restart. */
const OPTIONS = { linux: { store: 'secret-service' } }

export class KeyStoreError extends Error {
  constructor(code, kind) {
    super(storeReason(code, kind))
    this.code = code
  }
}

/** How long what was seen of the Secret Service counts. */
const LOOK_EVERY = 30_000

const inTest = () => process.env.NODE_ENV === 'test' && process.env.SIRCODE_REAL_KEY_STORE !== '1'
/** The system's store. A test gets it only when it was started for that. */
async function loadKeyring() {
  if (inTest()) throw new Error('Not in a test.')
  return import('@napi-rs/keyring')
}

const SECRETS = ['org.freedesktop.secrets', '/org/freedesktop/secrets', 'org.freedesktop.Secret.Service']
const ASKS = [
  ['busctl', '--user', '--timeout=2', 'call', ...SECRETS, 'ReadAlias', 's', 'default'],
  ['dbus-send', '--session', '--print-reply=literal', '--reply-timeout=2000', `--dest=${SECRETS[0]}`, SECRETS[1], `${SECRETS[2]}.ReadAlias`, 'string:default'],
  ['gdbus', 'call', '--session', '--timeout', '2', '-d', SECRETS[0], '-o', SECRETS[1], '-m', `${SECRETS[2]}.ReadAlias`, 'default'],
]
/**
 * What the module cannot say of the Secret Service: whether its default keyring
 * is the one that ends with the session, and, without blocking the app, whether
 * it answers at all. 'unknown' where the system has no program that asks, or
 * where nothing runs, which the module finds out at once.
 */
export async function lookAtSecretService() {
  if (inTest()) return 'unknown'
  for (const [program, ...args] of ASKS) {
    const answer = await new Promise((resolve) =>
      execFile(program, args, { timeout: 2_500, env: { ...process.env, LC_ALL: 'C' } }, (error, out, err) =>
        resolve(!error ? (/\/collection\/session\b/.test(out) ? 'session' : 'works') : error.killed || /timed out|NoReply|Timeout/i.test(err) ? 'hangs' : 'unknown'),
      ),
    )
    if (answer !== 'unknown') return answer
  }
  return 'unknown'
}

const hashOf = (text) => createHash('sha256').update(text).digest('hex')
const isRef = (ref) => typeof ref === 'string' && ref.length > 0 && ref.length <= 200 && !/\p{Cc}/u.test(ref)

function cut(value, size) {
  const parts = []
  for (let at = 0; at < value.length; ) {
    let end = Math.min(value.length, at + size)
    // Two halves of one sign stay together.
    if (end < value.length && /[\ud800-\udbff]/.test(value[end - 1])) end--
    parts.push(value.slice(at, end))
    at = end
  }
  return parts
}

/** @param options.load gives the module `@napi-rs/keyring`, or a stand-in for it; `look` what lookAtSecretService says. */
export function createKeyStore({ platform = process.platform, load = loadKeyring, look = load === loadKeyring ? lookAtSecretService : async () => 'unknown' } = {}) {
  const kind = KINDS[platform] ?? 'none'
  const size = platform === 'win32' ? WINDOWS_SIGNS : Infinity
  /** Why the last request failed, until one works. */
  let trouble = null
  let loaded = null

  const keyring = async () => {
    if (kind === 'none') throw new KeyStoreError('missing', kind)
    loaded ??= Promise.resolve().then(load)
    try {
      const found = await loaded
      return found.AsyncEntry ? found : found.default
    } catch {
      throw new KeyStoreError('broken', kind)
    }
  }
  let seen = null
  /** Throws while the Secret Service is not one to use. A service that hangs would block the app each time the module asks it. */
  const usable = async () => {
    if (platform !== 'linux') return
    if (!seen || Date.now() - seen.at >= LOOK_EVERY) seen = { at: Date.now(), is: look() }
    const is = await seen.is
    if (is === 'session') throw new KeyStoreError('forgets', kind)
    if (is === 'hangs') throw new KeyStoreError('missing', kind)
  }
  const entry = async (account) => {
    await usable()
    const { AsyncEntry } = await keyring()
    try {
      return new AsyncEntry(SERVICE, account, OPTIONS)
    } catch {
      // On Linux it looks for the Secret Service here.
      throw new KeyStoreError(platform === 'linux' ? 'missing' : 'failed', kind)
    }
  }
  /** One request to the system, its error turned into one of ours. */
  const ask = async (work) => {
    try {
      return await work()
    } catch (error) {
      if (error instanceof KeyStoreError) throw error
      throw new KeyStoreError(error?.code === 'NoStorageAccess' ? 'closed' : 'failed', kind)
    }
  }
  const read = async (account) => (await ask(async () => (await entry(account)).getPassword())) ?? null
  const drop = (account) => ask(async () => (await entry(account)).deletePassword())
  const write = async (account, text) => {
    await ask(async () => (await entry(account)).setPassword(text))
    if ((await read(account)) !== text) throw new KeyStoreError('failed', kind)
  }

  // One request at a time for the whole store. While the system asks the person
  // to unlock it, a request holds one of the few threads that also read files.
  // And nobody reads an entry that is half written, nor can a late answer to
  // the prompt undo a newer key.
  let last = Promise.resolve()
  const inTurn = (work) => {
    const next = last.then(work).then(
      (result) => {
        trouble = null
        return result
      },
      (error) => {
        if (error.code !== 'damaged') trouble = error.code
        throw error
      },
    )
    last = next.catch(() => {})
    return next
  }
  const forEntry = (ref, work) => (isRef(ref) ? inTurn(work) : Promise.reject(new KeyStoreError('failed', kind)))

  const partOf = (ref, set, number) => `${ref} part ${number}${set}`
  /** From the last to the first: after a stop in between, what is left is still found from the first on. */
  const dropParts = async (ref, set) => {
    if (size === Infinity) return
    let count = 0
    while (count < MOST_PARTS && (await read(partOf(ref, set, count + 1))) !== null) count++
    for (; count > 0; count--) await drop(partOf(ref, set, count))
  }
  const setIn = (head) => /^#([ab]):(\d+):([0-9a-f]{64})$/.exec(head ?? '') ?? []

  async function open(ref) {
    const head = await read(ref)
    if (head === null) return null
    if (head.startsWith('=')) return head.slice(1)
    const [, set, count, hash] = setIn(head)
    const parts = []
    for (let number = 1; number <= Number(count ?? 0); number++) parts.push(await read(partOf(ref, set, number)))
    const value = parts.join('')
    if (!set || parts.includes(null) || hashOf(value) !== hash) throw new KeyStoreError('damaged', kind)
    return value
  }

  async function save(ref, value) {
    const before = await read(ref)
    const used = setIn(before)[1]
    let head = `=${value}`
    let set = null
    if (head.length > size) {
      const parts = cut(value, size)
      if (parts.length > MOST_PARTS) throw new KeyStoreError('failed', kind)
      set = used === 'a' ? 'b' : 'a'
      await dropParts(ref, set)
      for (const [index, part] of parts.entries()) await write(partOf(ref, set, index + 1), part)
      head = `#${set}:${parts.length}:${hashOf(value)}`
    }
    try {
      await write(ref, head)
      if ((await open(ref)) !== value) throw new KeyStoreError('failed', kind)
    } catch (error) {
      if (before !== null) await write(ref, before).catch(() => {})
      throw error
    }
    // The new value stands; parts that stay behind are cleared with the next one.
    for (const old of ['a', 'b']) if (old !== set) await dropParts(ref, old).catch(() => {})
  }

  return {
    /** Where keys go, and what is in the way. It writes nothing and opens no prompt. */
    async status() {
      try {
        await entry('status')
        if (isGone(trouble)) trouble = null
      } catch (error) {
        return { kind: isGone(error.code) ? 'none' : kind, reason: error.message }
      }
      return { kind, ...(trouble ? { reason: storeReason(trouble, kind) } : {}) }
    },
    /** The value, or null when there is none. */
    get: (ref) => forEntry(ref, () => open(ref)),
    /** Resolves once the value was read back. */
    set: (ref, value) => forEntry(ref, () => save(ref, String(value))),
    /** The entry that names the parts goes last, so a stop in between can be made good. */
    remove: (ref) =>
      forEntry(ref, async () => {
        for (const set of ['a', 'b']) await dropParts(ref, set)
        await drop(ref)
      }),
    /** Every entry of one copy of the app, also those no connection knows any more. `place` is its id (keyRef). */
    clear: (place) =>
      inTurn(async () => {
        if (typeof place !== 'string' || !/^\w+$/.test(place)) throw new KeyStoreError('failed', kind)
        const { findCredentialsAsync } = await keyring()
        await entry('status')
        const found = await findCredentialsAsync(SERVICE).catch(() => {
          throw new KeyStoreError('closed', kind)
        })
        const own = new RegExp(`\\(${place}-[^()]*\\)(?: part \\d+[ab])?$`)
        let refused = null
        for (const { account } of found) if (own.test(account)) await drop(account).catch((error) => (refused ??= error))
        if (refused) throw refused
      }),
    /** Every entry of the app, when it is uninstalled and the person wants none kept. */
    clearAll: () =>
      inTurn(async () => {
        // One that hangs would keep the uninstalling from ending.
        await usable()
        const { findCredentialsAsync } = await keyring()
        for (const { account } of await findCredentialsAsync(SERVICE)) await drop(account)
      }),
  }
}
