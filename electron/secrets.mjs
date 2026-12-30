// The person's keys and passwords for chats and projects.
//
//   ~/.sircode/secrets.json   what each secret is, with its value sealed
//   ~/.sircode/secrets-key    seals them where the system has no key store
//
// A value that was replaced or deleted stays there sealed, without a name: it
// may still stand in a file and still open its account, so the mask goes on
// hiding it until the person forgets the old values.
//
// A value leaves this module in three ways: to the person who gave the PIN, to
// a program or a host it was saved for, and into the mask that hides it. The
// rest of the app sees names only. Texts of errors never quote what was sent.

import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { chmod, link, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { cleanSecret, cleanValue, MIN_PIN, secretVariables } from '../src/shared/secrets.ts'
import { createMask, formsOf } from './secretMask.mjs'

const derive = promisify(scrypt)
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const UNLOCKED = 5 * 60_000
const FREE_TRIES = 5
const FIRST_WAIT = 30_000
const LONGEST_WAIT = 3600_000
const MAX_ITEMS = 500
const MAX_RETIRED = 200
const OLD_MARK = '[old secret]'
const KEY_MARK = '[Sir Code key]'
/** How long a save waits for another Sir Code's, and when that one is taken for dead. */
const LOCK_WAIT = 5_000
const LOCK_STALE = 15_000
const FIELDS = ['scope', 'name', 'label', 'kind', 'host', 'header', 'prefix', 'username', 'env', 'withoutAsking', 'note']

/** What the app may show. `code` says which field or step it is about. */
export class SecretError extends Error {
  constructor(code, message, more = {}) {
    super(message)
    this.code = code
    Object.assign(this, more)
  }
}
const refuse = (code, message, more) => {
  throw new SecretError(code, message, more)
}

/**
 * What a value was saved for. It is sealed together with the value, so a file
 * changed from outside cannot send a key to another host or skip a question.
 */
const boundTo = (item) => JSON.stringify([item.id, item.scope, item.scopeId, item.name, item.kind, item.host, item.header, item.prefix, item.username, item.env, item.withoutAsking])

const seconds = (ms) => {
  const left = Math.ceil(ms / 1000)
  return left > 90 ? `${Math.ceil(left / 60)} minutes` : `${left} seconds`
}

/** Seals with a random key in a file of its own. Used where the system offers nothing better. */
function fileSeal(file) {
  let known = null
  const keyFrom = async (make) => {
    if (known) return known
    const text = await readFile(file, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (text !== null) {
      // A damaged key is left alone: the person may still have a whole copy.
      if (!/^[0-9a-f]{64}$/.test(text.trim())) throw new Error('the key file is damaged')
      await chmod(file, 0o600).catch(() => {})
      return (known = Buffer.from(text.trim(), 'hex'))
    }
    if (!make) throw new Error('the key file is gone')
    await mkdir(path.dirname(file), { recursive: true })
    const draft = `${file}.${randomBytes(6).toString('hex')}`
    await writeFile(draft, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' })
    try {
      // Whole at once, and never over a key another start just made.
      await link(draft, file).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
    } finally {
      await rm(draft, { force: true })
    }
    return keyFrom(false)
  }
  return {
    /** What the file holds, for the mask; null while there is none. */
    peek: async () => known?.toString('hex') ?? ((await readFile(file, 'utf8').catch(() => '')).trim() || null),
    async seal(text) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', await keyFrom(true), nonce)
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), body])
    },
    async open(bytes) {
      const cipher = createDecipheriv('aes-256-gcm', await keyFrom(false), bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
    },
  }
}

const isText = (value) => typeof value === 'string'
const isItem = (item) => item && typeof item === 'object' && ['id', 'scope', 'scopeId', 'name', 'kind', 'host', 'header', 'prefix', 'username', 'seal', 'sealed'].every((key) => isText(item[key])) && typeof item.env === 'boolean' && typeof item.withoutAsking === 'boolean'
const isRetired = (entry) => entry && typeof entry === 'object' && isText(entry.seal) && isText(entry.sealed)
const isPin = (pin) => pin === null || (pin && typeof pin === 'object' && /^[0-9a-f]{32}$/.test(pin.salt) && /^[0-9a-f]{64}$/.test(pin.hash) && Number.isInteger(pin.tries) && Number.isFinite(pin.until))

/**
 * @param options.system `{ available(), seal(text), open(bytes) }` of the system's key store, or none.
 * @param options.keys the app's own keys, hidden like a value also while there is no secret.
 */
export function createSecrets({ home = os.homedir(), system = null, log = () => {}, now = Date.now, keys = [] } = {}) {
  const folder = path.join(home, '.sircode')
  const file = path.join(folder, 'secrets.json')
  const local = fileSeal(path.join(folder, 'secrets-key'))
  const EMPTY = { version: 1, pin: null, items: [], retired: [] }
  let data = EMPTY
  /** Why the file cannot be used, or null. Then nothing is written over it. */
  let broken = null
  let seen = ''
  /** The opened values by id: `{ sealed, value }` or `{ sealed, locked }`. */
  let values = new Map()
  /** The opened old values by what they are sealed as: `{ value, username }`. */
  let old = new Map()
  /** Values whose file disappeared: known until the app ends. */
  let lost = []
  let keyForms = []
  let keysSeen = null
  let secretForms = []
  let forms = []
  /** The names a value was hidden under since the start; a mark with one is no real text. */
  const marked = new Set()
  const tokens = new Map()

  // One change at a time, so two saves at once both count.
  let last = Promise.resolve()
  const inTurn = (work) => {
    const next = last.then(work)
    last = next.catch(() => {})
    return next
  }

  // --- Sealing ------------------------------------------------------------

  const systemReady = async () => Boolean(system) && Boolean(await Promise.resolve(system.available()).catch(() => false))

  async function sealText(text) {
    if (await systemReady()) return { seal: 'system', sealed: Buffer.from(await system.seal(text)).toString('base64') }
    const bytes = await local.seal(text).catch(() => refuse('store', 'The file ~/.sircode/secrets-key is damaged or cannot be written, so nothing was saved.'))
    return { seal: 'file', sealed: bytes.toString('base64') }
  }
  const openText = ({ seal, sealed }) => (seal === 'system' ? system.open(Buffer.from(sealed, 'base64')) : local.open(Buffer.from(sealed, 'base64')))
  const seal = async (item, value) => ({ ...item, ...(await sealText(JSON.stringify({ value, bound: boundTo(item) }))) })

  async function unseal(item) {
    let text
    try {
      if (item.seal === 'system' && !(await systemReady())) return { locked: 'Open the desktop app to use this.' }
      text = await openText(item)
    } catch {
      return { locked: 'This computer cannot open it any more. Replace the value.' }
    }
    try {
      const { value, bound } = JSON.parse(text)
      if (isText(value) && bound === boundTo(item)) return { value }
    } catch {
      /* the same answer as for a changed one */
    }
    return { locked: 'It was changed outside Sir Code, so it is not used. Replace the value.' }
  }

  // --- The file -----------------------------------------------------------

  async function openAll() {
    const next = new Map()
    for (const item of data.items) {
      const known = values.get(item.id)
      // What was sealed for the same purpose is open already.
      if (known && 'value' in known && known.sealed === item.sealed && known.bound === boundTo(item)) next.set(item.id, known)
      else next.set(item.id, { sealed: item.sealed, bound: boundTo(item), ...(await unseal(item)) })
    }
    values = next
    const opened = new Map()
    for (const entry of data.retired ?? []) {
      const known = old.get(entry.sealed) ?? (await openOld(entry))
      if (known) opened.set(entry.sealed, known)
    }
    old = opened
    remember()
  }

  /** What was sealed for an item, without asking what it was for: it is only hidden now. */
  async function openOld(entry) {
    try {
      const { value, bound } = JSON.parse(await openText(entry))
      return isText(value) ? { value, username: JSON.parse(bound)[8] ?? '' } : null
    } catch {
      return null
    }
  }

  /** The forms of a value. Long ones take a while, so those already made are kept. */
  let made = new Map()
  /** Makes the mask from all that is known. A value that is still in use goes by its name. */
  function remember() {
    const before = made
    made = new Map()
    const formsFor = (value) => {
      const key = JSON.stringify(value)
      made.set(key, before.get(key) ?? formsOf(value))
      return made.get(key)
    }
    secretForms = data.items.flatMap((item) => {
      const { value } = values.get(item.id) ?? {}
      if (value === undefined) return []
      marked.add(item.name)
      return formsFor({ name: item.name, value, username: item.username })
    })
    const taken = new Set(secretForms.map((form) => form.text))
    for (const { value, username } of [...old.values(), ...lost]) {
      for (const form of formsFor({ name: '', value, username, mark: OLD_MARK })) if (!taken.has(form.text) && taken.add(form.text)) secretForms.push(form)
    }
    forms = [...secretForms, ...keyForms]
  }

  /** The app's own keys open everything here, so no tool shows them either. */
  async function hideKeys() {
    const own = await local.peek()
    if (own === keysSeen && keyForms.length) return
    keysSeen = own
    keyForms = [...keys, own].filter((key) => isText(key) && key.length >= 8).flatMap((value) => formsOf({ name: '', value, mark: KEY_MARK }))
    forms = [...secretForms, ...keyForms]
  }

  /** The state with the values of these put aside. Those with the oldest date go first when there are too many. */
  const retire = (items) => [...(data.retired ?? []), ...items.map(({ seal, sealed }) => ({ seal, sealed, at: now() }))].slice(-MAX_RETIRED)

  /** Reads the file again when it changed since. */
  async function load() {
    await hideKeys()
    const info = await stat(file, { bigint: true }).catch((error) => {
      if (error.code === 'ENOENT') return null
      return { mtimeNs: `unreadable ${error.code}`, size: 0, ino: 0 }
    })
    const stamp = info ? `${info.mtimeNs}-${info.size}-${info.ino}` : 'none'
    if (stamp === seen) return
    try {
      let read = EMPTY
      if (info) {
        read = JSON.parse(await readFile(file, 'utf8'))
        if (read?.version !== 1 || !Array.isArray(read.items) || !read.items.every(isItem) || !isPin(read.pin ?? null) || !Array.isArray(read.retired ?? []) || !(read.retired ?? []).every(isRetired)) throw new Error('shape')
        read.pin ??= null
        read.retired ??= []
      } else {
        // The file is gone, the values are not: they may be in other files and still work.
        lost.push(...data.items.flatMap((item) => (values.get(item.id)?.value === undefined ? [] : [{ value: values.get(item.id).value, username: item.username }])), ...old.values())
      }
      data = read
      broken = null
      await openAll()
    } catch {
      // The values known so far stay hidden in what the tools give back.
      if (!broken) log('secrets: secrets.json cannot be read; nothing is written to it')
      broken = 'The file ~/.sircode/secrets.json cannot be read, so it was left as it is.'
    }
    // Looked at again each time while it is broken: a repair may only change its permissions.
    seen = broken ? '' : stamp
  }

  async function store(next) {
    await mkdir(folder, { recursive: true })
    const draft = `${file}.${randomBytes(6).toString('hex')}`
    try {
      const handle = await open(draft, 'wx', 0o600)
      try {
        await handle.writeFile(`${JSON.stringify(next, null, 2)}\n`)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(draft, file)
    } catch (error) {
      await rm(draft, { force: true }).catch(() => {})
      refuse('store', `The secrets could not be saved (${error?.code ?? 'unknown error'}).`)
    }
    data = next
    await hideKeys()
    const info = await stat(file, { bigint: true }).catch(() => null)
    seen = info ? `${info.mtimeNs}-${info.size}-${info.ino}` : ''
  }

  const ready = async () => {
    await load()
    if (broken) refuse('unreadable', broken)
  }
  /** Looks at the newest state, one after another. */
  const look = (work) =>
    inTurn(async () => {
      await ready()
      return work()
    })

  /** Two Sir Codes on one home would write over each other's secrets, so one waits for the other. */
  async function alone(work) {
    const lock = `${file}.lock`
    await mkdir(folder, { recursive: true }).catch(() => {})
    for (const until = Date.now() + LOCK_WAIT; ; await new Promise((resolve) => setTimeout(resolve, 15))) {
      const error = await writeFile(lock, '', { flag: 'wx', mode: 0o600 }).then(() => null, (cause) => cause)
      if (!error) break
      if (error.code !== 'EEXIST') refuse('store', `The secrets could not be saved (${error.code ?? 'unknown error'}).`)
      const { mtimeMs } = await stat(lock).catch(() => ({ mtimeMs: Date.now() }))
      if (Date.now() - mtimeMs > LOCK_STALE) await rm(lock, { force: true }).catch(() => {})
      else if (Date.now() > until) refuse('store', 'Another Sir Code is saving secrets. Try again.')
    }
    try {
      return await work()
    } finally {
      await rm(lock, { force: true }).catch(() => {})
    }
  }
  /** Work that may save. */
  const change = (work) =>
    inTurn(() =>
      alone(async () => {
        await ready()
        return work()
      }),
    )

  // --- The PIN ------------------------------------------------------------

  const hashOf = async (pin, salt) => derive(pin.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, COST)

  async function newPin(pin) {
    if (!isText(pin) || pin.trim().length < MIN_PIN) refuse('pin', `Choose a PIN of at least ${MIN_PIN} characters.`)
    if (pin.length > 200) refuse('pin', 'That PIN is too long.')
    const salt = randomBytes(16).toString('hex')
    return sealPin({ salt, hash: (await hashOf(pin, salt)).toString('hex'), tries: 0, until: 0 })
  }

  // Sealed beside the values, so a PIN put into the file from outside opens nothing.
  const sealPin = async (pin) => ({ ...pin, ...(await sealText(JSON.stringify({ pin: [pin.salt, pin.hash] }))) })
  async function checkPin() {
    const { salt, hash, seal: how } = data.pin
    if (how === 'system' && !(await systemReady())) refuse('sealed', 'Open the desktop app to use the secrets.')
    const text = how === undefined || (how !== 'system' && data.items.some((item) => item.seal === 'system')) ? '' : await openText(data.pin).catch(() => '')
    if (text !== JSON.stringify({ pin: [salt, hash] })) refuse('no_pin', 'The PIN was changed outside Sir Code, so it is not used. Delete all secrets and start over.')
  }
  /** The PIN as it goes beside a newly sealed value: as well protected as that one. */
  async function pinFor(item) {
    if (item.seal !== 'system' || data.pin.seal === 'system') return data.pin
    await checkPin()
    return sealPin(data.pin)
  }

  /** Throws unless the token of an unlock is still good. */
  const check = (token) => {
    const until = isText(token) ? tokens.get(token) : undefined
    if (until && until > now()) return
    tokens.delete(token)
    refuse('locked', 'Give your PIN first.')
  }

  // --- Records ------------------------------------------------------------

  const view = (item) => {
    const { locked } = values.get(item.id) ?? {}
    return {
      ...Object.fromEntries(['id', 'scopeId', ...FIELDS].map((key) => [key, item[key] ?? ''])),
      createdAt: Number(item.createdAt) || 0,
      updatedAt: Number(item.updatedAt) || 0,
      usedAt: Number(item.usedAt) || null,
      ...(locked ? { locked } : {}),
    }
  }

  const find = (id) => data.items.find((item) => item.id === id) ?? refuse('gone', 'That secret is not here any more.')

  /** A name, and the variables it becomes, are taken once in each place. */
  function free(item) {
    const wanted = secretVariables(item)
    const taken = data.items.find((other) => other.id !== item.id && other.scope === item.scope && other.scopeId === item.scopeId && (other.name === item.name || secretVariables(other).some((name) => wanted.includes(name))))
    if (taken) refuse('name', `${taken.name} is saved there already. Choose another name, or replace its value under Secrets.`)
  }

  const fieldsOf = (input) => {
    const cleaned = cleanSecret(input)
    return 'problem' in cleaned ? refuse(cleaned.field, cleaned.problem) : cleaned.fields
  }
  const valueOf = (input, kind) => {
    const cleaned = cleanValue(input, kind)
    return 'problem' in cleaned ? refuse('value', cleaned.problem) : cleaned.value
  }
  /** These are shown to everybody, the agent too. */
  const notRepeated = ({ name, label, note }, value) => {
    for (const [field, text] of Object.entries({ name, label, note })) if (text.includes(value.trim())) refuse(field, 'The value itself is written here. Everybody sees this field.')
  }
  const placeOf = (scope, scopeId) => (scope === 'all' ? '' : isText(scopeId) && /^[\w-]{1,200}$/.test(scopeId) ? scopeId : refuse('scope', 'Choose where it belongs.'))

  /** Whether a chat sees a secret, and how near it is: its own first, then its project's. */
  const nearness = (item, place) => (!place ? -1 : item.scope === 'chat' ? (place?.chat && item.scopeId === place.chat ? 0 : -1) : item.scope === 'project' ? (place?.project && item.scopeId === place.project ? 1 : -1) : 2)
  const seenFrom = (place) =>
    data.items
      .map((item) => ({ item, near: nearness(item, place) }))
      .filter(({ near }) => near >= 0)
      .sort((a, b) => a.near - b.near || b.item.updatedAt - a.item.updatedAt)
      .map(({ item }) => item)

  /** The secrets a host gets: one per header, the nearest first. */
  function forAddress(raw, place) {
    let url
    try {
      url = new URL(String(raw ?? '').trim())
    } catch {
      return []
    }
    // The exact host and only over TLS on its usual port.
    if (url.protocol !== 'https:' || url.port) return []
    const headers = new Set()
    return seenFrom(place).filter((item) => {
      if (!item.host || item.host !== url.hostname) return false
      const header = (item.header || 'authorization').toLowerCase()
      return !headers.has(header) && Boolean(headers.add(header))
    })
  }

  const named = (names, place) => {
    const list = isText(names) ? [names] : names
    if (!Array.isArray(list) || !list.every(isText)) refuse('names', 'Give the names of secrets as a list of texts.')
    const visible = seenFrom(place)
    return [...new Set(list)].map(
      (name) => visible.find((item) => item.name === name) ?? refuse('unknown', `There is no secret called ${name.slice(0, 80)} here. list_secrets shows them; request_secret asks the person for a new one.`),
    )
  }

  const opened = (item) => {
    const { value, locked } = values.get(item.id) ?? {}
    return value ?? refuse('sealed', `${item.name} cannot be used: ${locked}`)
  }

  /** The header a secret is sent in, as `[name, value]`. */
  const headerOf = (item) => {
    const value = opened(item)
    if (item.kind === 'basic') return ['authorization', `Basic ${Buffer.from(`${item.username}:${value}`, 'utf8').toString('base64')}`]
    return [item.header, item.prefix ? `${item.prefix} ${value}` : value]
  }

  /** Whether the person's yes covers these, or none is needed. */
  const agreed = (items, approved, always = false) => {
    const missing = items.filter((item) => (always || !item.withoutAsking) && !(Array.isArray(approved) && approved.includes(item.id)))
    if (missing.length) refuse('approval', `Using ${missing.map((item) => item.name).join(', ')} needs the person's permission, and nobody was asked.`)
  }

  /** Notes the use; a full disk is no reason to stop the work. */
  const used = (items) => {
    const at = now()
    const ids = items.filter((item) => at - (item.usedAt ?? 0) > 60_000).map((item) => item.id)
    if (!ids.length) return
    void change(() => store({ ...data, items: data.items.map((item) => (ids.includes(item.id) ? { ...item, usedAt: at } : item)) })).catch(() => {})
  }

  const mask = createMask(() => forms)

  return {
    mask,
    /** Whether a text holds the mark of a hidden value, so writing it would put the mark over the real one. */
    marks: (text) => isText(text) && ([...text.matchAll(/\[secret ([A-Z0-9_]+)\]/g)].some(([, name]) => marked.has(name)) || (old.size + lost.length > 0 && text.includes(OLD_MARK))),
    /** Takes in what another program changed. Never fails: the tools go on without secrets. */
    refresh: () => inTurn(load).catch(() => {}),

    async list({ scope, scopeId } = {}) {
      return look(async () => ({
        items: data.items.filter((item) => !scope || (item.scope === scope && (scope === 'all' || item.scopeId === scopeId))).map(view).sort((a, b) => a.name.localeCompare(b.name)),
        protection: (await systemReady()) ? 'system' : 'file',
        pin: data.pin !== null,
        ...(data.retired.length + lost.length ? { retired: data.retired.length + lost.length } : {}),
      }))
    },

    /** The names one chat can use. */
    visible: (place) => look(() => {
      const names = new Set()
      return seenFrom(place).filter((item) => !names.has(item.name) && names.add(item.name)).map(view)
    }),

    async add(input) {
      return change(async () => {
        const fields = fieldsOf(input)
        const at = now()
        const item = { id: randomUUID(), scopeId: placeOf(fields.scope, input.scopeId), ...fields, createdAt: at, updatedAt: at, usedAt: null }
        const value = valueOf(input.value, fields.kind)
        notRepeated(fields, value)
        free(item)
        if (data.items.length >= MAX_ITEMS) refuse('full', 'There are too many secrets. Delete one first.')
        if (data.pin && input.pin !== undefined) refuse('pin_set', 'A PIN was chosen in the meantime. Save again; that PIN counts.')
        // Without its PIN a file may have been tampered with; a new PIN would open the old values.
        if (!data.pin && data.items.length) refuse('no_pin', 'The PIN is missing from the file. Delete all secrets and start over.')
        const fresh = data.pin ? null : await newPin(input.pin)
        const kept = await seal(item, value)
        await store({ ...data, pin: fresh ?? (await pinFor(kept)), items: [...data.items, kept] })
        await openAll()
        return view(find(item.id))
      })
    },

    async unlock(pin) {
      return change(async () => {
        if (!data.pin) refuse('no_pin', data.items.length ? 'The PIN is missing from the file. Delete all secrets and start over.' : 'There is no PIN yet.')
        // A clock set back must not lock the person out for longer than the longest wait.
        const wait = Math.min(LONGEST_WAIT, data.pin.until - now())
        await checkPin()
        if (wait > 0) refuse('wait', `Too many wrong tries. Wait ${seconds(wait)}.`, { waitMs: wait })
        // Counted before it is looked at: ending the app does not give a try back.
        const tries = data.pin.tries + 1
        const pause = tries < FREE_TRIES ? 0 : Math.min(LONGEST_WAIT, FIRST_WAIT * 2 ** Math.min(20, tries - FREE_TRIES))
        await store({ ...data, pin: { ...data.pin, tries, until: pause ? now() + pause : 0 } })
        const right = isText(pin) && pin.length <= 200 && timingSafeEqual(await hashOf(pin, data.pin.salt), Buffer.from(data.pin.hash, 'hex'))
        if (!right) refuse('pin', pause ? `That is not the PIN. Wait ${seconds(pause)} before the next try.` : 'That is not the PIN.', pause ? { waitMs: pause } : {})
        await store({ ...data, pin: { ...data.pin, tries: 0, until: 0 } })
        for (const [token, until] of tokens) if (until <= now()) tokens.delete(token)
        const token = randomBytes(32).toString('hex')
        const until = now() + UNLOCKED
        tokens.set(token, until)
        return { token, until }
      })
    },

    reveal: (id, token) =>
      look(() => {
        check(token)
        const item = find(id)
        const { value, locked } = values.get(item.id)
        return { value: value ?? refuse('sealed', locked) }
      }),

    /** Changes what is given; `value` replaces the value. */
    change: (id, changes, token) =>
      change(async () => {
        check(token)
        const item = find(id)
        const given = Object.fromEntries(FIELDS.filter((key) => changes[key] !== undefined).map((key) => [key, changes[key]]))
        const fields = fieldsOf({ ...item, ...given })
        const next = { ...item, ...fields, scopeId: placeOf(fields.scope, changes.scope === undefined ? item.scopeId : changes.scopeId), updatedAt: now() }
        free(next)
        const known = values.get(item.id)
        if (changes.value === undefined && known.value === undefined) refuse('value', known.locked)
        // The old value under another kind has to fit that kind too.
        const value = valueOf(changes.value ?? known.value, fields.kind)
        notRepeated(fields, value)
        const kept = await seal(next, value)
        await store({ ...data, pin: data.pin && (await pinFor(kept)), items: data.items.map((other) => (other.id === id ? kept : other)), ...(value === known.value ? {} : { retired: retire([item]) }) })
        await openAll()
        return view(find(id))
      }),

    remove: (id, token) =>
      change(async () => {
        check(token)
        const item = find(id)
        await store({ ...data, items: data.items.filter((other) => other.id !== id), retired: retire([item]) })
        await openAll()
      }),

    /** Lets go of the values that were replaced or deleted; tools show them again. */
    forget: (token) =>
      change(async () => {
        check(token)
        await store({ ...data, retired: [] })
        lost = []
        await openAll()
      }),

    /** Those of a chat or project that was deleted; without an id, of every one of that kind. */
    removePlace: (scope, scopeId) =>
      change(async () => {
        if (scope !== 'chat' && scope !== 'project') refuse('scope', 'Say whose secrets to delete.')
        const items = data.items.filter((item) => item.scope !== scope || (scopeId !== undefined && item.scopeId !== scopeId))
        const removed = data.items.length - items.length
        if (removed) {
          await store({ ...data, items, retired: retire(data.items.filter((item) => !items.includes(item))) })
          await openAll()
        }
        return { removed }
      }),

    /** All secrets and the PIN. A file that cannot be read is put aside, not destroyed. */
    reset: () =>
      inTurn(() => alone(async () => {
        await load()
        tokens.clear()
        if (broken) await rename(file, `${file}.${now()}`).catch((error) => refuse('store', `The secrets could not be deleted (${error?.code ?? 'unknown error'}).`))
        await store(EMPTY)
        broken = null
        lost = []
        await openAll()
      })),

    /**
     * Which secrets a call would use, for the question to the person. Names
     * that are given must exist; an address brings its own.
     */
    wanted: ({ names, url }, place) =>
      look(() => {
        const items = names === undefined ? forAddress(url, place) : named(names, place)
        return items.map(({ id, name, withoutAsking, host }) => ({ id, name, withoutAsking, host }))
      }),

    /** The same for what a terminal got when it was started. One that was deleted since still has its old value there. */
    again: (items) => look(() => items.map(({ id, name }) => ({ id, name, host: '', withoutAsking: data.items.find((item) => item.id === id)?.withoutAsking === true }))),

    /** The variables for a program. `always` wants the person's yes even for those used without asking. */
    variables: (names, { place, approved, always = false }) =>
      look(() => {
        const items = named(names, place)
        const closed = items.find((item) => !item.env)
        if (closed) refuse('host_only', `${closed.name} is only sent to ${closed.host}; programs do not get it. The person can change that under Secrets.`)
        agreed(items, approved, always)
        const found = {}
        for (const item of items) {
          const value = opened(item)
          // The nearer one was listed first and wins where two become one variable.
          const pairs = item.kind === 'basic' ? { [`${item.name}_USERNAME`]: item.username, [`${item.name}_PASSWORD`]: value } : { [item.name]: value }
          for (const [name, text] of Object.entries(pairs)) found[name] ??= text
        }
        used(items)
        return found
      }),

    /** The headers for one address, as `[name, value]` pairs. */
    headers: (url, { place, approved, always = false }) =>
      look(() => {
        const items = forAddress(url, place)
        agreed(items, approved, always)
        const pairs = items.map(headerOf)
        used(items)
        return pairs
      }),

    /** The header of the one secret an own tool names, for the address the person allowed it for. */
    toolHeader: (name, address, { place, approved, always = false }) =>
      look(() => {
        const [item] = named([name], place)
        const url = new URL(address)
        if (url.protocol !== 'https:') refuse('address', 'A secret is only sent over https://.')
        if (item.kind === 'value') refuse('kind', `${item.name} is a text for programs, not a key that goes into a header.`)
        if (item.host && (item.host !== url.hostname || url.port)) refuse('host', `${item.name} is only sent to ${item.host}, and this tool's address is ${url.host}.`)
        agreed([item], approved, always)
        const pair = headerOf(item)
        used([item])
        return pair
      }),
  }
}
