// What keeps the chats of this computer the same as in one other place: the
// place the person chose, its key, and a round every minute (engine.mjs).
// It also holds the account, because signing in is choosing that place.

import { createHash } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'

import { writeWhole } from '../wholeFile.mjs'
import { createAccount } from './account.mjs'
import { localChats } from './chats.mjs'
import { syncRound } from './engine.mjs'
import { cleanCode, createHost, findHost, keyOfCode, lanStore, newCode, PORT } from './lan.mjs'
import { newLock, openLock, sealWith } from './seal.mjs'
import { folderStore, placeAddress, s3Store, webdavStore } from './stores.mjs'

const EVERY = 60_000
const EVERY_AWAY = 5 * 60_000
/** Looking at the window again starts a round, but not each time. */
const SOON = 15_000
const SHORTEST_PASSWORD = 8
const FOLDER = 'sir-code-sync'

const text = (value, most = 500) => String(value ?? '').trim().slice(0, most)
const needed = (value, what) => {
  const given = text(value)
  if (!given) throw new Error(`Enter ${what}.`)
  return given
}

/**
 * `seal`/`open` are the system's own encryption for what is secret here; where
 * the system has none, the file is only closed to other users, like the chats.
 */
export function createSync({ folder, seal, request, openExternal = () => {}, base = null, device = 'A computer', onChange = () => {}, port = PORT, hostAddress = '0.0.0.0', find = findHost, every = EVERY }) {
  const settingsFile = path.join(folder, 'sync.json')
  const secretFile = path.join(folder, 'sync-secret')
  const chats = localChats(request)
  const service = base ? createAccount({ base, openExternal, device }) : null

  let settings = { start: null, place: null, account: null, paused: false }
  let secret = {}
  /** The open place: its store, its seal and what has to be closed. */
  let open = null
  let status = { state: 'off', message: '', last: 0, problems: [], waiting: 0 }
  /** Counts up when a round changed chats here, so that the window reads them again. */
  let changes = 0
  let round = null
  let timer = null
  let away = false
  let closed = false
  let signing = null
  let mailing = null

  // ---------------------------------------------------------------- keeping

  async function load() {
    const read = (file) => readFile(file, 'utf8').then(JSON.parse, () => null)
    settings = { ...settings, ...(await read(settingsFile)) }
    const kept = await read(secretFile)
    if (kept) {
      try {
        secret = JSON.parse(kept.sealed ? await seal.open(Buffer.from(kept.data, 'base64')) : Buffer.from(kept.data, 'base64').toString('utf8'))
      } catch {
        // The system's key store was emptied or belongs to someone else.
        if (settings.place) status = { ...status, state: 'problem', message: settings.account ? 'Sign in again: this computer no longer has the key of your account.' : 'Connect the place again: this computer no longer has its key.' }
      }
    }
    if (settings.place && secret.key) await begin().catch((error) => problem(error))
  }
  async function save() {
    await mkdir(folder, { recursive: true })
    const sealed = await seal.available().catch(() => false)
    const plain = JSON.stringify(secret)
    await writeWhole(secretFile, JSON.stringify({ sealed, data: Buffer.from(sealed ? await seal.seal(plain) : plain).toString('base64') }))
    await writeWhole(settingsFile, `${JSON.stringify(settings, null, 2)}\n`)
  }

  const report = () => ({
    service: Boolean(service),
    device,
    start: settings.start,
    account: settings.account,
    place: settings.place && { kind: settings.place.kind, label: labelOf(settings.place), ...(settings.place.kind === 'host' ? { code: secret.code, port: open?.host?.port ?? port } : {}) },
    paused: settings.paused,
    ...status,
    changes,
  })
  const tell = () => onChange(report())
  const problem = (error) => {
    status = { ...status, state: 'problem', message: error instanceof Error ? error.message : 'The chats could not be synchronised.' }
  }
  const labelOf = (place) =>
    ({ folder: place.folder, webdav: place.url, s3: `${place.bucket} at ${place.endpoint}`, host: 'This computer', join: place.known?.name ?? 'The other computer', account: settings.account?.email || 'Your account' })[place.kind]

  // ---------------------------------------------------------------- the place

  function storeOf(place, secrets) {
    if (place.kind === 'folder') return folderStore(path.join(place.folder, FOLDER))
    if (place.kind === 'webdav') return webdavStore({ url: place.url, user: place.user, password: secrets.password })
    if (place.kind === 's3') return s3Store({ endpoint: place.endpoint, bucket: place.bucket, region: place.region, accessKey: place.accessKey, secretKey: secrets.password })
    if (place.kind === 'account') return service?.store(secrets.token)
    return lanStore({
      key: Buffer.from(secrets.key, 'base64url'),
      known: place.known,
      find,
      onFound: (known) => {
        place.known = known
        if (settings.place === place) void save().catch(() => {})
      },
    })
  }
  const hostFolder = path.join(folder, 'wifi')

  async function begin() {
    const { place } = settings
    const key = Buffer.from(secret.key, 'base64url')
    if (place.kind === 'account' && !service) throw new Error('This copy of Sir Code does not know where accounts are kept.')
    const host = place.kind === 'host' ? await createHost({ folder: hostFolder, key, name: device, port, host: hostAddress }).catch((error) => {
      throw error?.code === 'EADDRINUSE' ? new Error(`Another program uses port ${port}, which the other computers need.`) : error
    }) : null
    open = { place: place.id, seal: sealWith(key), store: host?.store ?? storeOf(place, secret), host }
    if (!settings.paused) status = { ...status, state: 'ok', message: '' }
    again(0)
  }
  async function end() {
    clearTimeout(timer)
    const before = open
    open = null
    round?.stop.abort()
    await round?.done.catch(() => {})
    await before?.host?.close()
  }

  /** From now on this place. What was the same with an older one is forgotten: nothing missing here counts as deleted. */
  async function use(place, secrets, account = null) {
    await end()
    if (settings.place) await chats.forget(settings.place.id)
    await chats.forget(place.id)
    settings = { ...settings, place, account, paused: false }
    secret = secrets
    status = { state: 'working', message: '', last: 0, problems: [], waiting: 0 }
    await save()
    await begin().catch((error) => {
      problem(error)
      throw error
    })
  }

  /** The key of a place with a password: from the lock that is there, or a new one. */
  async function unlock(store, password) {
    const there = await store.lock()
    if (there) return openLock(password, there)
    if (password.length < SHORTEST_PASSWORD) throw new Error(`Choose a longer password, of ${SHORTEST_PASSWORD} letters or more.`)
    const made = await newLock(password)
    await store.lock(made.file)
    return made
  }
  const idOf = (kind, value) => `${kind}-${createHash('sha256').update(value).digest('hex').slice(0, 24)}`

  // ---------------------------------------------------------------- rounds

  function again(wait) {
    clearTimeout(timer)
    if (closed || !open || settings.paused) return
    timer = setTimeout(() => void run(), wait)
    timer.unref?.()
  }

  async function run() {
    if (!open || settings.paused) return
    // One at a time; who asks meanwhile gets the one that runs.
    if (round) return round.done
    const mine = open
    const stop = new AbortController()
    const done = (async () => {
      status = { ...status, state: 'working' }
      tell()
      try {
        const made = await syncRound({ chats, store: mine.store, seal: mine.seal, place: mine.place, device, signal: stop.signal })
        if (made.taken + made.removed + made.copied > 0) changes++
        status = { state: made.problems.length ? 'problem' : 'ok', message: made.problems[0]?.message ?? '', last: Date.now(), problems: made.problems, waiting: made.waiting }
      } catch (error) {
        if (open !== mine) return
        // What was done before the place went away is done.
        changes++
        problem(error)
        if (error?.status === 401 && settings.place?.kind === 'account') status.message = 'You were signed out here. Sign in again to go on.'
      }
    })()
    round = { done, stop }
    try {
      await done
    } finally {
      round = null
      if (open === mine) again(away ? Math.max(every, EVERY_AWAY) : every)
      tell()
    }
  }

  // ---------------------------------------------------------------- what the window can ask

  async function entered({ token, key, account }) {
    settings.start = 'account'
    await use({ kind: 'account', id: idOf('account', account.id) }, { key, token }, account)
  }
  const needService = () => {
    if (!service) throw new Error('Accounts are not open yet.')
    return service
  }

  const connects = {
    async folder({ folder: chosen, password }) {
      const place = { kind: 'folder', folder: path.resolve(needed(chosen, 'the folder')) }
      const lock = await unlock(storeOf(place, {}), needed(password, 'a password'))
      await use({ ...place, id: idOf('folder', lock.id) }, { key: lock.key.toString('base64url') })
    },
    async webdav({ url, user, login, password }) {
      const place = { kind: 'webdav', url: placeAddress(url), user: needed(user, 'the user name') }
      const secrets = { password: needed(login, 'the password of the storage') }
      const lock = await unlock(storeOf(place, secrets), needed(password, 'a password for the chats'))
      await use({ ...place, id: idOf('webdav', lock.id) }, { ...secrets, key: lock.key.toString('base64url') })
    },
    async s3({ endpoint, bucket, region, accessKey, secretKey, password }) {
      const place = { kind: 's3', endpoint: placeAddress(endpoint), bucket: needed(bucket, 'the bucket'), region: text(region) || 'auto', accessKey: needed(accessKey, 'the access key') }
      const secrets = { password: needed(secretKey, 'the secret key') }
      const lock = await unlock(storeOf(place, secrets), needed(password, 'a password for the chats'))
      await use({ ...place, id: idOf('s3', lock.id) }, { ...secrets, key: lock.key.toString('base64url') })
    },
    async host() {
      const code = newCode()
      const key = await keyOfCode(code)
      await use({ kind: 'host', id: idOf('wifi', key) }, { key: key.toString('base64url'), code })
    },
    async join({ code: typed, address }) {
      const code = cleanCode(typed)
      if (!code) throw new Error('This code is not right. It has 12 letters and digits, like ABCD-EFGH-2345.')
      const key = await keyOfCode(code)
      const typedAddress = text(address)
      const at = typedAddress && URL.canParse(`http://${typedAddress}`) ? new URL(`http://${typedAddress}`) : null
      if (typedAddress && !at) throw new Error('This address is not right. It looks like 192.168.1.20.')
      const place = { kind: 'join', id: idOf('wifi', key), known: at && { address: at.hostname, port: Number(at.port) || port, name: '' } }
      const secrets = { key: key.toString('base64url') }
      // Nothing is changed here before the other computer has answered.
      await storeOf(place, secrets).list()
      await use(place, secrets)
    },
  }

  const actions = {
    status: async () => report(),
    guest: async () => void ((settings.start = 'guest'), await save()),
    options: async () => (service ? { ...(await service.options()), ready: true } : { ready: false, open: false, google: false, apple: false, email: false }),
    async signIn(provider) {
      if (provider !== 'google' && provider !== 'apple') throw new Error('Unknown way to sign in')
      signing?.abort()
      signing = new AbortController()
      await entered(await needService().withProvider(provider, signing.signal))
    },
    cancelSignIn: async () => signing?.abort(),
    mailCode: async (email) => void (mailing = await needService().mailCode(needed(email, 'your e-mail address'))),
    async withCode(digits) {
      if (!mailing) throw new Error('Ask for a new code first.')
      await entered(await needService().withCode(mailing, needed(digits, 'the code from the mail')))
      mailing = null
    },
    about: async () => needService().about(secret.token),
    /** Another device by its id, or this one. The chats stay on the computer. */
    async signOut(id) {
      if (id) return void (await needService().signOut(secret.token, String(id)))
      // Without an answer the person is signed out here all the same.
      await service?.signOut(secret.token).catch(() => {})
      await actions.disconnect()
    },
    async deleteAccount() {
      await needService().remove(secret.token)
      await actions.disconnect()
    },
    async connect({ kind, ...given } = {}) {
      if (!Object.hasOwn(connects, kind)) throw new Error('Unknown place')
      if (settings.account) throw new Error('Your account already keeps your chats the same everywhere. Sign out to use another place.')
      await connects[kind](given)
    },
    async disconnect() {
      const { place } = settings
      await end()
      if (place) await chats.forget(place.id)
      if (place?.kind === 'host') await rm(hostFolder, { recursive: true, force: true })
      settings = { ...settings, place: null, account: null, paused: false, ...(settings.account ? { start: 'guest' } : {}) }
      secret = {}
      status = { state: 'off', message: '', last: 0, problems: [], waiting: 0 }
      await save()
    },
    async pause(value) {
      settings.paused = value === true
      if (settings.paused) {
        round?.stop.abort()
        await round?.done.catch(() => {})
        status = { ...status, state: 'off', message: '' }
      } else if (open) again(0)
      await save()
    },
    async now() {
      if (settings.place && !open && secret.key) await begin()
      await run()
    },
  }

  const loaded = load().catch(problem)
  let queue = loaded
  return {
    loaded,
    /** Runs one of `actions`; those that change something come one after another. Answers with its own result, or the state. */
    async act(name, value) {
      if (!Object.hasOwn(actions, name)) throw new Error('Unknown action')
      await loaded
      const free = ['status', 'options', 'about', 'cancelSignIn', 'signIn', 'now'].includes(name)
      const done = free ? actions[name](value) : queue.catch(() => {}).then(() => actions[name](value))
      if (!free) queue = done
      try {
        const result = await done
        return result === undefined ? report() : result
      } finally {
        if (name !== 'status') tell()
      }
    },
    /** The window came to the front, or went away: both are good moments for a round. */
    seen(front) {
      away = !front
      if (Date.now() - status.last > SOON) again(0)
    },
    async close() {
      closed = true
      await end()
    },
  }
}
