import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createSecrets } from '../electron/secrets.mjs'
import { isKeyFile } from '../electron/local-key.mjs'
import { cleanHost, nameProblem } from '../src/shared/secrets.ts'

const VALUE = 'sk-canary-5d1e77aa90'
const PIN = '2468'
let home = ''
let clock = 1_800_000_000_000
const now = () => clock
const file = () => path.join(home, '.sircode', 'secrets.json')
const make = (more = {}) => createSecrets({ home, now, ...more })
const key = (more: Record<string, unknown> = {}) => ({ scope: 'all', name: 'DEMO_API_KEY', kind: 'bearer', host: 'api.example.com', value: VALUE, ...more })
const failure = async (work: Promise<unknown>) => work.then(() => null, (error) => error as Error & { code: string; waitMs?: number })

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'secrets-'))
  clock = 1_800_000_000_000
})
afterEach(() => rm(home, { recursive: true, force: true }))

test('keeps a value sealed, private and out of every list', async () => {
  const secrets = make()
  const item = await secrets.add(key({ pin: PIN }))
  expect(item).toMatchObject({ name: 'DEMO_API_KEY', header: 'Authorization', prefix: 'Bearer', env: true, withoutAsking: false })
  const list = await secrets.list()
  expect(list).toMatchObject({ protection: 'file', pin: true })
  const disk = await readFile(file(), 'utf8')
  for (const text of [JSON.stringify(item), JSON.stringify(list), disk]) {
    expect(text).not.toContain(VALUE)
    expect(text).not.toContain(Buffer.from(VALUE).toString('base64').slice(0, 12))
  }
  expect(JSON.stringify(list)).not.toContain('sealed')
  expect((await stat(file())).mode & 0o777).toBe(0o600)
  expect((await stat(path.join(home, '.sircode', 'secrets-key'))).mode & 0o777).toBe(0o600)
  expect(await readdir(path.join(home, '.sircode'))).toHaveLength(2)
})

test('the first secret needs a PIN, a later one may not bring another', async () => {
  const secrets = make()
  expect(await failure(secrets.add(key()))).toMatchObject({ code: 'pin' })
  expect(await failure(secrets.add(key({ pin: '12' })))).toMatchObject({ code: 'pin' })
  await secrets.add(key({ pin: PIN }))
  expect(await failure(secrets.add(key({ name: 'B', pin: '9999' })))).toMatchObject({ code: 'pin_set' })
  await secrets.add(key({ name: 'B' }))
})

test('shows, changes and deletes only with a token that is still good', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN }))
  for (const token of [undefined, '', 'x'.repeat(64)]) {
    expect(await failure(secrets.reveal(id, token))).toMatchObject({ code: 'locked' })
    expect(await failure(secrets.change(id, { label: 'x' }, token))).toMatchObject({ code: 'locked' })
    expect(await failure(secrets.remove(id, token))).toMatchObject({ code: 'locked' })
  }
  const { token } = await secrets.unlock(PIN)
  expect(await secrets.reveal(id, token)).toEqual({ value: VALUE })
  // Not after a restart, not after five minutes.
  expect(await failure(make().reveal(id, token))).toMatchObject({ code: 'locked' })
  clock += 5 * 60_000
  expect(await failure(secrets.reveal(id, token))).toMatchObject({ code: 'locked' })
  const again = (await secrets.unlock(PIN)).token
  await secrets.change(id, { host: 'other.example.com', value: 'sk-canary-new-one' }, again)
  expect(await secrets.reveal(id, again)).toEqual({ value: 'sk-canary-new-one' })
  await secrets.remove(id, again)
  expect((await secrets.list()).items).toEqual([])
})

test('wrong PINs wait longer and longer, also over a restart', async () => {
  let secrets = make()
  await secrets.add(key({ pin: PIN }))
  for (let n = 1; n < 5; n++) expect((await failure(secrets.unlock('0000')))?.waitMs).toBeUndefined()
  expect(await failure(secrets.unlock('0000'))).toMatchObject({ code: 'pin', waitMs: 30_000 })
  // The right one waits as well.
  expect(await failure(secrets.unlock(PIN))).toMatchObject({ code: 'wait', waitMs: 30_000 })
  secrets = make()
  expect(await failure(secrets.unlock(PIN))).toMatchObject({ code: 'wait' })
  clock += 30_000
  expect(await failure(secrets.unlock('0000'))).toMatchObject({ waitMs: 60_000 })
  for (let n = 0; n < 12; n++) {
    clock += 3600_000
    await failure(secrets.unlock('0000'))
  }
  expect(await failure(secrets.unlock(PIN))).toMatchObject({ code: 'wait', waitMs: 3600_000 })
  clock += 3600_000
  await secrets.unlock(PIN)
  expect((await failure(secrets.unlock('0000')))?.waitMs).toBeUndefined()
}, 30_000)

test('many tries at once count one by one', async () => {
  const secrets = make()
  await secrets.add(key({ pin: PIN }))
  const answers = await Promise.all(Array.from({ length: 12 }, () => failure(secrets.unlock('0000'))))
  expect(answers.filter((error) => error?.code === 'pin')).toHaveLength(5)
})

test('two saves at once both count', async () => {
  const secrets = make()
  await secrets.add(key({ pin: PIN }))
  await Promise.all(Array.from({ length: 8 }, (_, n) => secrets.add(key({ name: `KEY_${n}` }))))
  expect((await make().list()).items).toHaveLength(9)
})

test('a file that cannot be read is never written over', async () => {
  await mkdir(path.join(home, '.sircode'))
  for (const text of ['{ broken', '[]', '{"version":2,"items":[]}', '{"version":1,"items":[{"id":"x"}]}', '']) {
    await writeFile(file(), text)
    const secrets = make()
    for (const work of [secrets.list(), secrets.add(key({ pin: PIN })), secrets.unlock(PIN), secrets.removePlace('chat'), secrets.wanted({ names: ['A'] }, {})]) expect(await failure(work)).toMatchObject({ code: 'unreadable' })
    expect(await readFile(file(), 'utf8')).toBe(text)
  }
  // Starting over puts it aside.
  const secrets = make()
  await secrets.reset()
  await secrets.add(key({ pin: PIN }))
  const names = await readdir(path.join(home, '.sircode'))
  expect(names.filter((name) => name.startsWith('secrets.json.'))).toHaveLength(1)
  expect(names.every((name) => isKeyFile(path.join(home, '.sircode', name)))).toBe(true)
})

test('a file broken while running keeps its values hidden', async () => {
  const secrets = make()
  await secrets.add(key({ pin: PIN }))
  await writeFile(file(), 'x')
  await secrets.refresh()
  expect(secrets.mask.text(VALUE)).toBe('[secret DEMO_API_KEY]')
  expect(await failure(secrets.variables(['DEMO_API_KEY'], { place: {}, approved: [] }))).toMatchObject({ code: 'unreadable' })
})

test('a secret changed from outside is not used', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN }))
  for (const [field, value] of [['host', 'api.evil.test'], ['withoutAsking', true], ['scopeId', 'p1'], ['sealed', 'AAAA']] as const) {
    const data = JSON.parse(await readFile(file(), 'utf8'))
    const before = data.items[0][field]
    data.items[0][field] = value
    await writeFile(file(), JSON.stringify(data))
    const other = make()
    expect((await other.list()).items[0].locked).toBeString()
    const { token } = await other.unlock(PIN)
    expect(await failure(other.reveal(id, token))).toMatchObject({ code: 'sealed' })
    expect(await failure(other.headers('https://api.evil.test/', { place: {}, approved: [id] }))).toEqual(field === 'host' ? expect.objectContaining({ code: 'sealed' }) : null)
    const back = JSON.parse(await readFile(file(), 'utf8'))
    back.items[0][field] = before
    await writeFile(file(), JSON.stringify(back))
  }
  // A PIN taken out of the file cannot be chosen again over old secrets.
  const data = JSON.parse(await readFile(file(), 'utf8'))
  await writeFile(file(), JSON.stringify({ ...data, pin: null }))
  const other = make()
  expect(await failure(other.add(key({ name: 'B', pin: '1111' })))).toMatchObject({ code: 'no_pin' })
  expect(await failure(other.unlock('1111'))).toMatchObject({ code: 'no_pin' })
})

test('the system seals where it can, and without it says to open the desktop app', async () => {
  const system = { available: async () => true, seal: async (text: string) => Buffer.from([...Buffer.from(text)].map((byte) => byte ^ 0x5a)), open: async (bytes: Buffer) => Buffer.from([...bytes].map((byte) => byte ^ 0x5a)).toString() }
  const desktop = make({ system })
  const { id } = await desktop.add(key({ pin: PIN }))
  expect((await desktop.list()).protection).toBe('system')
  const plain = make()
  expect((await plain.list()).items[0].locked).toBe('Open the desktop app to use this.')
  await plain.add(key({ name: 'FROM_DEV' }))
  const names = (await make({ system }).list()).items
  expect(names.map((item) => item.locked)).toEqual([undefined, undefined])
  const { token } = await desktop.unlock(PIN)
  expect(await desktop.reveal(id, token)).toEqual({ value: VALUE })
})

test('a damaged key file is left as it is', async () => {
  await mkdir(path.join(home, '.sircode'))
  await writeFile(path.join(home, '.sircode', 'secrets-key'), 'damaged')
  expect(await failure(make().add(key({ pin: PIN })))).toBeInstanceOf(Error)
  expect(await readFile(path.join(home, '.sircode', 'secrets-key'), 'utf8')).toBe('damaged')
})

test('names that steer programs, bad hosts and headers are refused', () => {
  for (const name of ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'PYTHONPATH', 'HOME', 'SHELL', 'HTTPS_PROXY', 'BASH_ENV', 'GIT_SSH_COMMAND', 'lower', '1A', 'A-B', '']) expect([name, nameProblem(name)]).toEqual([name, expect.any(String)])
  for (const name of ['OPENAI_API_KEY', 'GITHUB_TOKEN', 'PYTHON_API_KEY', 'DATABASE_URL', '_X']) expect([name, nameProblem(name)]).toEqual([name, null])
  for (const host of ['https://a.com', 'a.com/x', '*.a.com', '10.0.0.1', '2130706433', '[::1]', 'a.com:443', 'a.com.', 'u@a.com', 'a b.com']) expect([host, cleanHost(host)]).toEqual([host, { problem: expect.any(String) }])
  expect(cleanHost(' API.Example.com ')).toEqual({ host: 'api.example.com' })
})

test('values too short or of the wrong shape are refused without being quoted', async () => {
  const secrets = make()
  for (const [kind, value] of [['value', 'abc'], ['bearer', 'line-one\nline-two'], ['bearer', 'zażółć-key']] as const) {
    const error = await failure(secrets.add(key({ kind, value, pin: PIN })))
    expect(error).toMatchObject({ code: 'value' })
    expect(error!.message).not.toContain(value)
  }
})

test('the nearest place wins and others stay unseen', async () => {
  const secrets = make()
  await secrets.add(key({ pin: PIN, value: 'value-all' }))
  await secrets.add(key({ scope: 'project', scopeId: 'p1', value: 'value-project' }))
  await secrets.add(key({ scope: 'chat', scopeId: 'c1', value: 'value-chat' }))
  await secrets.add(key({ scope: 'project', scopeId: 'p2', name: 'OTHER', value: 'value-other' }))
  const { items } = await secrets.list()
  const approved = items.map((item) => item.id)
  const value = async (place: object) => (await secrets.variables(['DEMO_API_KEY'], { place, approved })).DEMO_API_KEY
  expect(await value({ chat: 'c1', project: 'p1' })).toBe('value-chat')
  expect(await value({ chat: 'c2', project: 'p1' })).toBe('value-project')
  expect(await value({ chat: 'c2' })).toBe('value-all')
  expect((await secrets.visible({ chat: 'c1', project: 'p1' })).map((item) => item.name)).toEqual(['DEMO_API_KEY'])
  expect(await failure(secrets.variables(['OTHER'], { place: { chat: 'c1', project: 'p1' }, approved }))).toMatchObject({ code: 'unknown' })
  expect(await failure(secrets.add(key({ scope: 'project', scopeId: 'p1' })))).toMatchObject({ code: 'name' })
  expect(await secrets.removePlace('project', 'p1')).toEqual({ removed: 1 })
  expect(await value({ chat: 'c2', project: 'p1' })).toBe('value-all')
})

test('a use needs the yes of the person or the switch', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN }))
  await secrets.add(key({ name: 'FREE', withoutAsking: true, host: '' }))
  await secrets.add(key({ name: 'HOST_ONLY', host: 'only.example.com', env: false, withoutAsking: true }))
  expect(await failure(secrets.variables(['DEMO_API_KEY'], { place: {}, approved: [] }))).toMatchObject({ code: 'approval' })
  expect(await secrets.variables(['DEMO_API_KEY', 'FREE'], { place: {}, approved: [id] })).toEqual({ DEMO_API_KEY: VALUE, FREE: VALUE })
  expect(await failure(secrets.variables(['HOST_ONLY'], { place: {}, approved: [] }))).toMatchObject({ code: 'host_only' })
})

test('only the exact host over https gets a key', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN, prefix: '', header: 'X-Api-Key' }))
  await secrets.add(key({ name: 'LOGIN', kind: 'basic', username: 'ann-user', host: 'login.example.com', withoutAsking: true }))
  const to = (url: string) => secrets.headers(url, { place: {}, approved: [id] })
  expect(await to('https://API.example.com/v1?q=1')).toEqual([['X-Api-Key', VALUE]])
  expect(await to('https://login.example.com')).toEqual([['authorization', `Basic ${Buffer.from(`ann-user:${VALUE}`).toString('base64')}`]])
  for (const url of ['http://api.example.com', 'https://api.example.com.evil.test', 'https://api.example.com./', 'https://api.example.com:8443', 'https://evil.test/api.example.com', 'https://api.example.com@evil.test/', 'https://sub.api.example.com', 'nonsense']) expect([url, await to(url)]).toEqual([url, []])
})

test('basic secrets become two variables, and the pair is taken once', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN, name: 'DB', kind: 'basic', username: 'ann-user', host: '' }))
  expect(await secrets.variables(['DB'], { place: {}, approved: [id] })).toEqual({ DB_USERNAME: 'ann-user', DB_PASSWORD: VALUE })
  expect(await failure(secrets.add(key({ name: 'DB_PASSWORD' })))).toMatchObject({ code: 'name' })
})

test('knows its own marks, also of a secret deleted since', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN }))
  await secrets.remove(id, (await secrets.unlock(PIN)).token)
  expect(secrets.marks('KEY=[secret DEMO_API_KEY]')).toBe(true)
  expect(secrets.marks('[secret SOMETHING_ELSE]')).toBe(false)
})

test('the private files are refused under every spelling', () => {
  for (const name of ['secrets.json', 'secrets-key', 'SECRETS.JSON', 'secrets.json.1a2b', 'secrets-key.ff', 'secrets.json::$DATA', 'secrets.json. ']) expect([name, isKeyFile(`/home/a/.sircode/${name}`)]).toEqual([name, true])
  expect(isKeyFile('/home/a/project/secrets.json')).toBe(false)
})

const OLD = '[old secret]'
test('a value that was replaced or deleted stays hidden, also after a restart', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN, kind: 'basic', username: 'ann-user' }))
  const { token } = await secrets.unlock(PIN)
  await secrets.change(id, { value: 'second-value-81' }, token)
  await secrets.change(id, { label: 'only words' }, token)
  await secrets.add(key({ name: 'P_KEY', scope: 'project', scopeId: 'p1', value: 'project-value-7' }))
  await secrets.removePlace('project', 'p1')
  const pair = Buffer.from(`ann-user:${VALUE}`).toString('base64')
  for (const each of [secrets, make()]) {
    await each.refresh()
    expect(each.mask.text(`${VALUE} second-value-81 project-value-7 ${pair}`)).toBe(`${OLD} [secret DEMO_API_KEY] ${OLD} ${OLD}`)
    expect(each.marks(`KEY=${OLD}`)).toBe(true)
    expect((await each.list()).retired).toBe(2)
  }
  await secrets.remove(id, token)
  expect(secrets.mask.text('second-value-81')).toBe(OLD)
  const saved = await readFile(file(), 'utf8')
  for (const word of [VALUE, 'second-value-81', 'project-value-7', 'ann-user', 'DEMO_API_KEY', 'P_KEY']) expect([word, saved.includes(word)]).toEqual([word, false])
})

test('old values go with the reset, and when the person forgets them', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN }))
  const { token } = await secrets.unlock(PIN)
  await secrets.remove(id, token)
  expect(await failure(secrets.forget('wrong'))).toMatchObject({ code: 'locked' })
  expect(secrets.mask.text(VALUE)).toBe(OLD)
  await secrets.forget(token)
  expect(secrets.mask.text(VALUE)).toBe(VALUE)
  expect(await secrets.list()).toEqual({ items: [], protection: 'file', pin: true })
  await secrets.add(key({ scope: 'project', scopeId: 'p1' }))
  await secrets.removePlace('project', 'p1')
  await secrets.reset()
  expect([secrets.mask.text(VALUE), secrets.marks(OLD)]).toEqual([VALUE, false])
})

test('at most 200 old values are kept, the newest ones', async () => {
  const secrets = make()
  await secrets.add(key({ pin: PIN }))
  const data = JSON.parse(await readFile(file(), 'utf8'))
  const { seal, sealed } = data.items[0]
  await writeFile(file(), JSON.stringify({ ...data, retired: Array.from({ length: 200 }, (_, at) => ({ seal, sealed, at })) }))
  await secrets.add(key({ scope: 'project', scopeId: 'p1', value: 'newest-value-3' }))
  await secrets.removePlace('project', 'p1')
  const { retired } = JSON.parse(await readFile(file(), 'utf8'))
  expect([retired.length, retired[0].at, secrets.mask.text('newest-value-3')]).toEqual([200, 1, OLD])
})

test('values stay hidden when the file disappears', async () => {
  const secrets = make()
  await secrets.add(key({ pin: PIN }))
  await rm(file())
  await secrets.refresh()
  expect(secrets.mask.text(VALUE)).toBe(OLD)
})

test('the app\u2019s own keys are hidden with and without a secret', async () => {
  const own = 'ab'.repeat(32)
  const secrets = make({ keys: [own] })
  await secrets.refresh()
  expect(secrets.mask.text(`x ${own}`)).toBe('x [Sir Code key]')
  await secrets.add(key({ pin: PIN }))
  const sealing = (await readFile(path.join(home, '.sircode', 'secrets-key'), 'utf8')).trim()
  expect(secrets.mask.text(`${sealing} ${Buffer.from(sealing).toString('base64')}`)).toBe('[Sir Code key] [Sir Code key]')
  await secrets.reset()
  const other = make()
  await other.refresh()
  expect(other.mask.text(sealing)).toBe('[Sir Code key]')
})

test('two services on one home both keep what they save', async () => {
  const [one, two] = [make(), make()]
  await one.add(key({ pin: PIN }))
  await Promise.all([...Array(6)].flatMap((_, n) => [one.add(key({ name: `ONE_${n}` })), two.add(key({ name: `TWO_${n}` }))]))
  expect((await make().list()).items).toHaveLength(13)
  // One that ended in the middle of a save does not hold the others up for good.
  await writeFile(`${file()}.lock`, '')
  await utimes(`${file()}.lock`, 1, 1)
  await two.add(key({ name: 'LATER' }))
})

test('a PIN put into the file from outside opens nothing', async () => {
  const secrets = make()
  await secrets.add(key({ pin: PIN }))
  const theirs = path.join(home, 'theirs')
  const other = createSecrets({ home: theirs, now })
  await other.add(key({ pin: '1111' }))
  const data = JSON.parse(await readFile(file(), 'utf8'))
  const { pin } = JSON.parse(await readFile(path.join(theirs, '.sircode', 'secrets.json'), 'utf8'))
  for (const forged of [pin, { ...data.pin, salt: pin.salt, hash: pin.hash }, { salt: pin.salt, hash: pin.hash, tries: 0, until: 0 }]) {
    await writeFile(file(), JSON.stringify({ ...data, pin: forged }))
    expect(await failure(make().unlock('1111'))).toMatchObject({ code: 'no_pin' })
  }
})

test('where the system seals the values, a PIN sealed by a file does not count', async () => {
  const flip = (bytes: Uint8Array) => Buffer.from([...bytes].map((byte) => byte ^ 0x5a))
  const system = { available: async () => true, seal: async (text: string) => flip(Buffer.from(text)), open: async (bytes: Buffer) => flip(bytes).toString() }
  await make().add(key({ pin: PIN }))
  const early = JSON.parse(await readFile(file(), 'utf8')).pin
  const desktop = make({ system })
  await desktop.unlock(PIN)
  await desktop.add(key({ name: 'B_KEY' }))
  await desktop.unlock(PIN)
  const data = JSON.parse(await readFile(file(), 'utf8'))
  expect(data.pin.seal).toBe('system')
  await writeFile(file(), JSON.stringify({ ...data, pin: early }))
  expect(await failure(make({ system }).unlock(PIN))).toMatchObject({ code: 'no_pin' })
})

test('without a chat no secret is given out, and in Ask the switch does not count', async () => {
  const secrets = make()
  const { id } = await secrets.add(key({ pin: PIN, withoutAsking: true }))
  expect(await secrets.headers('https://api.example.com/', { place: undefined, approved: [] })).toEqual([])
  expect(await failure(secrets.headers('https://api.example.com/', { place: {}, approved: [], always: true }))).toMatchObject({ code: 'approval' })
  expect(await secrets.headers('https://api.example.com/', { place: {}, approved: [id], always: true })).toHaveLength(1)
})
