// The desktop service's side of the system's key manager, with a stand-in for it.
import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop app
import { moveChatGptHint } from '../electron/chatgpt-auth.mjs'
import { cleanDatabase } from '../electron/cleanDatabase.mjs'
import { createKeyStore } from '../electron/keyStore.mjs'
import { createSearchApis } from '../electron/search-apis.mjs'
import { keysPlaceText } from '../src/app/components/KeysPlaceLine'
import { standInKeyring, windowsKeyring } from './keyStoreFixture'

const REF = 'OpenAI (1)'
const LONG = Array.from({ length: 900 }, (_, at) => `made-up-${at}`).join('')
const windows = (ring = windowsKeyring()) => ({ ring, store: createKeyStore({ platform: 'win32', load: async () => ring.module }) })
const on = (platform: string, ring = standInKeyring()) => ({ ring, store: createKeyStore({ platform, load: async () => ring.module }) })
const codeOf = (work: Promise<unknown>) => work.then(() => 'worked', (error) => error.code as string)
const folders: string[] = []
const folder = () => {
  folders.push(mkdtempSync(path.join(tmpdir(), 'sircode-keys-')))
  return folders.at(-1)!
}
afterEach(() => void setSystemTime())
afterEach(() => folders.splice(0).forEach((each) => rmSync(each, { recursive: true, force: true })))

test('a test never gets the real key manager', async () => {
  const store = createKeyStore({ platform: 'linux' })
  expect((await store.status()).kind).toBe('none')
  expect(await codeOf(store.set(REF, 'made-up'))).toBe('broken')
})

test('a short key is one entry with the name of its connection', async () => {
  const { ring, store } = windows()
  await store.set(REF, 'made-up-key')
  expect(ring.accounts()).toEqual([REF])
  expect(await store.get(REF)).toBe('made-up-key')
  expect(await store.get('Other (2)')).toBeNull()
  await store.remove(REF)
  expect(ring.accounts()).toEqual([])
  // Gone already is fine.
  await store.remove(REF)
})

test('a value over 2,560 bytes comes back whole on Windows', async () => {
  const { ring, store } = windows()
  for (const value of [LONG, `${'x'.repeat(1_199)}\u{1f511}${'y'.repeat(3_000)}`, 'z'.repeat(1_199), 'z'.repeat(1_200), 'z'.repeat(80_000)]) {
    await store.set(REF, value)
    expect((await store.get(REF)) === value).toBe(true)
  }
  await store.remove(REF)
  expect(ring.accounts()).toEqual([])
  // Elsewhere there is no such limit, and no need for more entries.
  const { ring: mac, store: keychain } = on('darwin')
  await keychain.set(REF, LONG)
  expect(mac.accounts()).toEqual([REF])
})

test('a half-written set never replaces a good one, and is cleared by the next', async () => {
  const { ring, store } = windows()
  const next = LONG.replaceAll('made-up', 'renewed')
  await store.set(REF, LONG)
  const parts = ring.accounts().length - 1
  for (let writes = 0; writes <= parts; writes++) {
    ring.writesLeft = writes
    expect([writes, await codeOf(store.set(REF, next))]).toEqual([writes, 'failed'])
    expect([writes, (await store.get(REF)) === LONG]).toEqual([writes, true])
  }
  ring.writesLeft = Infinity
  await store.set(REF, next)
  expect((await store.get(REF)) === next).toBe(true)
  expect(ring.accounts()).toHaveLength(parts + 1)
  await store.set(REF, 'made-up-short')
  expect(ring.accounts()).toEqual([REF])
})

test('a value that does not come back as written is no success', async () => {
  const { ring, store } = windows()
  await store.set(REF, 'made-up-key')
  ring.forgets = true
  expect(await codeOf(store.set(REF, 'made-up-new'))).toBe('failed')
  ring.forgets = false
  ring.entries.set(REF, 'x')
  expect(await codeOf(store.get(REF))).toBe('damaged')
  await store.set(REF, LONG)
  const part = ring.accounts().find((account) => account.includes('part 2'))!
  ring.entries.delete(part)
  expect(await codeOf(store.get(REF))).toBe('damaged')
})

test('a missing, broken or locked key manager says so, and what forgets is not used', async () => {
  const { ring, store } = on('linux')
  expect(await store.status()).toEqual({ kind: 'linux' })
  // Without this the module would take the kernel's store, which is empty after a restart.
  await store.set(REF, 'made-up-key')
  expect(ring.options.every((options) => (options as any)?.linux?.store === 'secret-service')).toBe(true)
  ring.locked = true
  expect(await codeOf(store.get(REF))).toBe('closed')
  expect(await store.status()).toEqual({ kind: 'linux', reason: expect.stringContaining('locked') })
  expect(await codeOf(store.clear('mine'))).toBe('closed')
  ring.locked = false
  expect(await store.get(REF)).toBe('made-up-key')
  expect(await store.status()).toEqual({ kind: 'linux' })
  ring.missing = true
  expect(await store.status()).toEqual({ kind: 'none', reason: expect.stringContaining('GNOME Keyring or KWallet') })
  expect(await codeOf(store.set(REF, 'x'))).toBe('missing')
  const broken = createKeyStore({ platform: 'win32', load: () => Promise.reject(new Error('no such module')) })
  expect(await broken.status()).toEqual({ kind: 'none', reason: expect.stringContaining('could not load') })
  expect(await createKeyStore({ platform: 'sunos', load: async () => ring.module }).status()).toMatchObject({ kind: 'none' })
})

test('requests for one entry wait for each other', async () => {
  const { ring, store } = windows()
  let open = () => {}
  ring.gate = new Promise((resolve) => (open = resolve))
  const first = store.set(REF, LONG)
  const second = store.set(REF, 'made-up-new')
  const read = store.get(REF)
  open()
  await Promise.all([first, second])
  expect(await read).toBe('made-up-new')
  expect(ring.accounts()).toEqual([REF])
})

test('clear deletes every entry of one copy of the app, also those nobody names any more', async () => {
  const { ring, store } = windows()
  await store.set('OpenAI (mine-1)', LONG)
  await store.set('Work (mine-2) (mine-3)', 'made-up-key')
  for (const other of ['OpenAI (other-1)', 'OpenAI (mine-1) (other-2)', 'Brave Search (mine)']) await store.set(other, 'made-up-key')
  await store.clear('mine')
  expect(ring.accounts()).toEqual(['Brave Search (mine)', 'OpenAI (mine-1) (other-2)', 'OpenAI (other-1)'])
  // Never all of them because a name is missing.
  expect(await codeOf(store.clear(''))).toBe('failed')
  // One that is refused does not keep the others.
  await store.set('A (mine-1)', 'made-up-key')
  await store.set('B (mine-2)', 'made-up-key')
  ring.before = (what, account) => {
    if (what === 'delete' && account.startsWith('A')) throw Object.assign(new Error('no'), { code: 'PlatformFailure' })
  }
  expect(await codeOf(store.clear('mine'))).toBe('failed')
  expect(ring.accounts().filter((account) => account.includes('(mine-'))).toEqual(['A (mine-1)', 'OpenAI (mine-1) (other-2)'])
})

test('one request at a time, however many wait for the person to unlock', async () => {
  const { ring, store } = windows()
  let open = () => {}
  ring.gate = new Promise((resolve) => (open = resolve))
  const all = Array.from({ length: 8 }, (_, at) => store.get(`Key (${at})`))
  // Reading a file needs one of the threads that a request to the system holds.
  for (let turn = 0; turn < 20; turn++) await Bun.file(import.meta.path).text()
  expect(ring.most).toBe(1)
  open()
  expect(await Promise.all(all)).toEqual(Array(8).fill(null))
})

test('a keyring that forgets at the end of the session is none, and one that hangs is asked once', async () => {
  const ring = standInKeyring()
  let asked = 0
  const state = { is: 'session' as string }
  const store = createKeyStore({ platform: 'linux', load: async () => ring.module, look: async () => (asked++, state.is) })
  expect(await store.status()).toEqual({ kind: 'none', reason: expect.stringContaining('only until you sign out') })
  expect(await codeOf(store.set(REF, 'made-up-key'))).toBe('forgets')
  expect(ring.options).toEqual([])
  expect(asked).toBe(1)
  state.is = 'hangs'
  setSystemTime(Date.now() + 31_000)
  // The module is not even asked, because it would block the app.
  for (let turn = 0; turn < 5; turn++) expect((await store.status()).kind).toBe('none')
  expect([asked, ring.options]).toEqual([2, []])
  state.is = 'works'
  setSystemTime(Date.now() + 31_000)
  expect(await store.status()).toEqual({ kind: 'linux' })
  await store.set(REF, 'made-up-key')
  expect(asked).toBe(3)
})

test('cleaning the database never holds the app up, and gives way to who writes', async () => {
  const state = folder()
  const at = path.join(state, 'state/v3/d1/miniflare-D1DatabaseObject')
  mkdirSync(at, { recursive: true })
  const database = new Database(path.join(at, 'a.sqlite'))
  database.exec(`PRAGMA journal_mode = WAL; CREATE TABLE ai_connections (id TEXT); INSERT INTO ai_connections VALUES ('made-up-old'); DELETE FROM ai_connections; BEGIN IMMEDIATE; INSERT INTO ai_connections VALUES ('x')`)
  const bytes = () => readdirSync(at).map((name) => readFileSync(path.join(at, name), 'latin1')).join('')
  let longest = 0
  let last = performance.now()
  const beat = setInterval(() => {
    longest = Math.max(longest, performance.now() - last)
    last = performance.now()
  }, 10)
  const started = performance.now()
  expect(await cleanDatabase(state).catch(() => false)).toBe(false)
  const took = performance.now() - started
  await Bun.sleep(20)
  clearInterval(beat)
  expect([longest < 500, took < 5_000]).toEqual([true, true])
  database.exec('COMMIT')
  expect(bytes()).toContain('made-up-old')
  expect(await cleanDatabase(state)).toBe(true)
  expect(bytes()).not.toContain('made-up-old')
  database.close()
})

test('a draft that a stop left behind is deleted at the start', async () => {
  const userData = folder()
  const { store } = windows()
  const search = path.join(userData, 'search-apis.json')
  const id = crypto.randomUUID()
  for (const name of ['search-apis.json', 'chatgpt-auth.json']) writeFileSync(path.join(userData, `${name}.${id}`), 'made-up-key')
  for (const name of ['search-apis.json.bak', `notes.json.${id}`]) writeFileSync(path.join(userData, name), 'mine')
  await searches(search, store).moveKeys()
  await moveChatGptHint({ userData, keys: store })
  expect(readdirSync(userData).sort()).toEqual([`notes.json.${id}`, 'search-apis.json.bak'])
})

test('errors quote neither a value nor what the system said', async () => {
  const { ring, store } = windows()
  ring.locked = true
  const error = await store.set(REF, 'made-up-key').catch((reason) => reason)
  expect(`${error.stack} ${JSON.stringify(error)}`).not.toMatch(/made-up-key|the system said/)
})

const entry = (more: object) => ({ provider: 'brave', label: '', cx: '', enabled: true, ...more })
const searches = (file: string, keys: unknown, seen: string[] = []) =>
  createSearchApis({
    filePath: file,
    fallback: async () => 'built in',
    keys: keys as null,
    fetchImpl: (async (_url: string, init: RequestInit) => {
      seen.push(JSON.stringify(init?.headers))
      return Response.json({ web: { results: [{ title: 'A', url: 'https://a.example', description: 'x' }] } })
    }) as unknown as typeof fetch,
  })

test('search keys go from their file into the key manager and still search', async () => {
  const file = path.join(folder(), 'search-apis.json')
  // As an earlier version wrote it.
  writeFileSync(file, JSON.stringify({ version: 1, entries: [entry({ id: 'first-id', key: 'made-up-brave-1111' }), entry({ id: 'second-id', label: 'spare', key: 'made-up-brave-2222' })] }))
  const { ring, store } = windows()
  ring.locked = true
  const seen: string[] = []
  const apis = searches(file, store, seen)
  await apis.moveKeys()
  expect(readFileSync(file, 'utf8')).toContain('made-up-brave-1111')
  expect((await apis.test('first-id')).ok).toBe(true)
  ring.locked = false
  await apis.moveKeys()
  expect(readFileSync(file, 'utf8')).not.toContain('made-up')
  expect(ring.accounts()).toEqual(['Brave Search (first-id)', 'Brave Search spare (second-id)'])
  expect((await apis.test('second-id')).ok).toBe(true)
  expect(seen.at(-1)).toContain('made-up-brave-2222')
  const { entries } = await apis.list()
  expect(entries.map(({ hasKey, keyHint }: any) => [hasKey, keyHint])).toEqual([[true, '1111'], [true, '2222']])
  // Saved without typing the keys again, with one replaced, and one taken away.
  await apis.save([entry({ id: 'first-id', label: 'main' }), entry({ id: 'second-id', label: 'spare', key: 'made-up-brave-3333' })])
  await expect(apis.save([entry({ id: 'first-id' }), entry({ id: 'second-id' }), entry({ key: 'made-up-brave-3333' })])).rejects.toThrow('already in the list')
  await apis.test('first-id')
  expect(seen.at(-1)).toContain('made-up-brave-1111')
  await apis.save([entry({ id: 'second-id', label: 'spare' })])
  expect(ring.accounts()).toHaveLength(1)
  expect(await store.get(ring.accounts()[0])).toBe('made-up-brave-3333')
  // What cannot be deleted now is named and goes at the next start.
  ring.locked = true
  expect(await apis.forgetAll()).toBe(1)
  expect((await apis.list()).entries).toEqual([])
  ring.locked = false
  await apis.moveKeys()
  expect(ring.accounts()).toEqual([])
})

test('without a key manager search keys stay in their file', async () => {
  const file = path.join(folder(), 'search-apis.json')
  const apis = searches(file, null)
  await apis.save([entry({ id: 'first-id', key: 'made-up-brave-1111' })])
  await apis.moveKeys()
  expect(readFileSync(file, 'utf8')).toContain('made-up-brave-1111')
  expect((await apis.test('first-id')).ok).toBe(true)
})

test('the ID token of the ChatGPT sign-in leaves its file', async () => {
  const userData = folder()
  const file = path.join(userData, 'chatgpt-auth.json')
  writeFileSync(file, JSON.stringify({ hostId: 'h', clientId: 'c', idToken: LONG, email: 'a@example.com' }))
  const { ring, store } = windows()
  ring.locked = true
  await moveChatGptHint({ userData, keys: store })
  expect(JSON.parse(readFileSync(file, 'utf8')).idToken).toBe(LONG)
  ring.locked = false
  await moveChatGptHint({ userData, keys: store })
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ hostId: 'h', clientId: 'c', idToken: '', idRef: 'ChatGPT sign-in page (h)', email: 'a@example.com' })
  const [ref] = ring.accounts().filter((account) => !account.includes(' part '))
  expect(ref).toStartWith('ChatGPT')
  expect((await store.get(ref)) === LONG).toBe(true)
})

test('Settings says what is gone or could not be deleted, and the way out', () => {
  const lost = keysPlaceText({ kind: 'windows', left: 0, kept: 1, gone: 2 }, true)
  expect(lost.problem).toMatch(/2 keys and sign-ins are no longer in Credential Manager.*(add|sign in).*again/i)
  expect(lost.text).not.toContain('That keeps them')
  expect(keysPlaceText({ kind: 'linux', left: 0, kept: 0, gone: 1 }, true).problem).toContain('1 key or sign-in is no longer')
  const leaving = keysPlaceText({ kind: 'none', left: 0, kept: 0, leaving: 2, reason: 'None runs.' }, true)
  expect(leaving.problem).toMatch(/None runs\..*2 deleted entries are still in/)
})

test('Settings never says keys are safe while one is not', () => {
  const text = (place: Parameters<typeof keysPlaceText>[0], inApp = true) => Object.values(keysPlaceText(place, inApp)).join(' ')
  expect(text({ kind: 'windows', left: 0, kept: 2 })).toContain('under your account can still ask Windows')
  expect(text({ kind: 'macos', left: 0, kept: 2 })).toContain('macOS asks you before another program')
  expect(text({ kind: 'linux', left: 1, kept: 2, reason: 'Locked.' })).toMatch(/1 key or sign-in stays.* as plain text\. Locked\./)
  expect(text({ kind: 'none', left: 2, kept: 0, reason: 'None runs.' })).toMatch(/plain text\. None runs\./)
  expect(text({ kind: 'none', left: 2, kept: 0, reason: 'x' }, false)).toMatch(/^The browser version keeps keys in .* as plain text\./)
})
