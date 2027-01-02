import { afterAll, beforeAll, expect, test } from 'bun:test'

import { bringChats, chatsIn, Halted } from '../src/app/remote/bring'
import type { Transport, TransportRequest } from '../src/shared/transport'
import { startCloud, type Cloud } from './cloudFixture'

// A guest's chats on their way into an account. Both sides are the real app;
// the guest's stands in an account of its own here instead of in a phone.

let cloud: Cloud
beforeAll(async () => {
  cloud = await startCloud({ KEYS_SECRET: 'the secret of the tests', INVITED: '*', TIMES: JSON.stringify({ beat: 300, away: 60_000, letGo: 90_000, draft: 300, sync: 60_000 }) }, async () => new Response('Not here.', { status: 404 }))
}, 60_000)
afterAll(() => cloud.stop())

let last = 0
/** One more account, its way in and what the tests ask of it. */
async function person() {
  const id = (++last).toString(16).padStart(32, '0')
  const { token } = (await (await fetch(`${cloud.origin}/enter/${id}`)).json()) as { token: string }
  const asked: string[] = []
  const go = (path: string, { method, headers, body }: TransportRequest = {}) => {
    asked.push(`${method ?? 'GET'} ${path}`)
    return fetch(`${cloud.origin}/v1/app${path}`, { method, body, keepalive: false, headers: { origin: 'https://localhost', authorization: `Bearer ${token}`, ...headers } })
  }
  const way: Transport = { kind: 'cloud', send: (path, init) => go(`/api${path}`, init), file: go }
  const json = async (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => (await way.send(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) })).json() as Promise<any>
  return {
    way,
    asked,
    json,
    sql: (text: string, ...values: unknown[]) => cloud.json(id, 'batch', [[text, values]]).then((said: any) => said[0].results as any[]),
    chats: async () => ((await json('/conversations')).items as any[]).map(({ title }) => title).sort(),
    words: async (chat: string) => ((await json(`/conversations/${chat}`)).messages as any[]).map(({ content }) => content),
    put: async (path: string, text: string) => expect((await go(`/files/${path}`, { method: 'PUT', body: text })).status).toBe(200),
    read: async (path: string) => {
      const answer = await go(`/files/${path}`)
      return answer.ok ? answer.text() : null
    },
    names: async (root: string) => ((await (await go(`/files/${root}`)).json()) as any).items.map(({ path }: any) => path),
  }
}
type Person = Awaited<ReturnType<typeof person>>

/** A chat as another device would write it. */
async function write(who: Person, id: string, title: string, lines: [id: string, text: string][], project: string | null = null, at = 1_700_000_000_000) {
  const more = { pinned: false, archived: false, project, importedAt: 0, importedFrom: '' }
  const messages = lines.map(([message, content], n) => ({ id: message, role: n % 2 ? 'assistant' : 'user', content, createdAt: at + n }))
  const file = { format: 'sir-code-chat', version: 1, chat: { id, title, createdAt: at, updatedAt: at + lines.length }, messages, helpers: [] }
  const answer = await who.way.send(`/sync/chats/${id}/bring`, { method: 'POST', body: `${JSON.stringify(more)}\n${JSON.stringify(file)}` })
  expect([answer.status, await answer.text()]).toEqual([200, expect.stringContaining('stamp')])
}
const a = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

test('every chat comes along with its project and its files, and stays with the guest', async () => {
  const [guest, ann] = [await person(), await person()]
  const { project } = await guest.json('/projects', { name: 'Garden', instructions: 'Use metres.' })
  await guest.put(`project/${project.id}/plan/beds.md`, 'four beds')
  await write(guest, a(1), 'Tomatoes', [[a(2), 'When?'], [a(3), 'In May.']], 'Garden')
  await write(guest, a(4), 'A joke', [[a(5), 'Tell one']])
  await guest.put(`chat/${a(4)}/joke & co.txt`, 'ha')

  const steps: string[] = []
  expect(await chatsIn(guest.way)).toBe(2)
  expect(await bringChats(guest.way, ann.way, { onStep: (done, of) => steps.push(`${done}/${of}`) })).toEqual({ chats: 2, left: [] })
  expect(steps).toEqual(['0/3', '1/3', '2/3', '3/3'])

  expect(await ann.chats()).toEqual(['A joke', 'Tomatoes'])
  expect(await ann.words(a(1))).toEqual(['When?', 'In May.'])
  const [garden] = (await ann.json('/projects')).items
  expect(garden).toMatchObject({ name: 'Garden', instructions: 'Use metres.', chats: 1 })
  expect(await ann.read(`project/${garden.id}/plan/beds.md`)).toBe('four beds')
  expect(await ann.read(`chat/${a(4)}/${encodeURIComponent('joke & co.txt')}`)).toBe('ha')
  expect(await guest.chats()).toEqual(['A joke', 'Tomatoes'])
}, 30_000)

test('a second time brings what is new, and nothing twice', async () => {
  const [guest, ann] = [await person(), await person()]
  await guest.json('/projects', { name: 'Garden' })
  await write(guest, a(1), 'One', [[a(2), 'Hi']], 'Garden')
  await guest.put(`chat/${a(1)}/a.txt`, 'first')
  await bringChats(guest.way, ann.way)
  ann.asked.length = 0
  expect(await bringChats(guest.way, ann.way)).toEqual({ chats: 1, left: [] })
  expect(ann.asked.filter((line) => line.startsWith('PUT'))).toEqual([])

  await write(guest, a(1), 'One', [[a(2), 'Hi'], [a(3), 'Hello.']], 'Garden')
  await guest.put(`chat/${a(1)}/a.txt`, 'other')
  await bringChats(guest.way, ann.way)
  expect(await ann.words(a(1))).toEqual(['Hi', 'Hello.'])
  expect(await ann.read(`chat/${a(1)}/a.txt`)).toBe('other')
  expect([await ann.chats(), (await ann.json('/projects')).items.length]).toEqual([['One'], 1])
}, 30_000)

test('what the account went on with is never lost', async () => {
  const [guest, ann] = [await person(), await person()]
  for (const who of [guest, ann]) {
    await write(who, a(1), 'Further there', [[a(2), 'Hi']])
    await write(who, a(5), 'Further on both', [[a(6), 'Hi']])
  }
  await write(ann, a(1), 'Further there', [[a(2), 'Hi'], [a(3), 'Hello.']])
  await ann.put(`chat/${a(1)}/a.txt`, 'hers')
  await guest.put(`chat/${a(1)}/a.txt`, 'an older one')
  await write(ann, a(5), 'Further on both', [[a(6), 'Hi'], [a(7), 'Hers.']])
  await ann.put(`chat/${a(5)}/b.txt`, 'hers')
  await write(guest, a(5), 'Further on both', [[a(6), 'Hi'], [a(8), 'The guest’s.']])
  await guest.put(`chat/${a(5)}/b.txt`, 'the guest’s')
  // The same project name, and in it another file of the same name.
  const ids = []
  for (const [who, text] of [[guest, 'the guest’s'], [ann, 'hers']] as const) {
    const { project } = await who.json('/projects', { name: 'Notes' })
    ids.push(project.id)
    await who.put(`project/${project.id}/v1.2/todo.md`, text)
    await who.put(`project/${project.id}/LICENSE`, text)
  }

  expect(await bringChats(guest.way, ann.way)).toEqual({ chats: 2, left: [] })
  expect(await ann.words(a(1))).toEqual(['Hi', 'Hello.'])
  expect(await ann.read(`chat/${a(1)}/a.txt`)).toBe('hers')
  expect(await ann.chats()).toEqual(['Further on both', 'Further on both (from the cloud)', 'Further there'])
  expect(await ann.words(a(5))).toEqual(['Hi', 'The guest’s.'])
  expect(await ann.read(`chat/${a(5)}/b.txt`)).toBe('the guest’s')
  const copy = (await ann.json('/conversations')).items.find(({ title }: any) => title.endsWith('(from the cloud)')).id
  expect(await ann.words(copy)).toEqual(['Hi', 'Hers.'])
  expect(await ann.read(`chat/${copy}/b.txt`)).toBe('hers')
  expect(await ann.names(`project/${ids[1]}`)).toEqual(['LICENSE', 'LICENSE (from the phone)', 'v1.2/todo (from the phone).md', 'v1.2/todo.md'])
  expect(await ann.read(`project/${ids[1]}/LICENSE`)).toBe('hers')

  // And once more changes nothing.
  await bringChats(guest.way, ann.way)
  expect((await ann.chats()).length).toBe(3)
  expect((await ann.names(`project/${ids[1]}`)).length).toBe(4)
}, 30_000)

test('one that cannot come is named, and the others come', async () => {
  const [guest, ann] = [await person(), await person()]
  await write(guest, a(1), 'Too big a file', [[a(2), 'Hi']])
  await guest.put(`chat/${a(1)}/big.bin`, 'x')
  await write(guest, a(3), 'Fine', [[a(4), 'Hi']])
  await write(guest, a(5), 'Broken', [[a(6), 'Hi']])
  const picky: Transport = {
    ...ann.way,
    send: (path, init) => (path.includes(a(5)) ? Promise.resolve(Response.json({ message: 'This chat is working now.' }, { status: 409 })) : ann.way.send(path, init)),
    file: (path, init) => (init?.method === 'PUT' ? Promise.resolve(Response.json({ message: 'There is no room for it.' }, { status: 400 })) : ann.way.file!(path, init)),
  }
  await write(guest, a(7), 'At work', [[a(8), 'Hi']])
  const working: Transport = { ...guest.way, send: async (path, init) => (path === '/sync/chats' ? Response.json({ items: ((await guest.json(path)) as any).items.map((chat: any) => ({ ...chat, busy: chat.id === a(7) })) }) : guest.way.send(path, init)) }
  const { chats, left } = await bringChats(working, picky)
  expect(chats).toBe(2)
  expect(left.sort((one, other) => one.name.localeCompare(other.name))).toEqual([
    { name: 'At work', why: 'It is still working. Bring it when it is done.' },
    { name: 'big.bin (Too big a file)', why: 'There is no room for it.' },
    { name: 'Broken', why: 'This chat is working now.' },
  ])
  expect(await ann.chats()).toEqual(['Fine', 'Too big a file'])
}, 30_000)

test('two projects of one name become one, and who leaves the page ends the work', async () => {
  const [guest, ann] = [await person(), await person()]
  for (const text of ['one', 'two']) {
    const { project } = await guest.json('/projects', { name: 'Twin' })
    await guest.put(`project/${project.id}/${text}.txt`, text)
  }
  await write(guest, a(1), 'One', [[a(2), 'Hi']], 'Twin')
  const leaving = new AbortController()
  const error = await bringChats(guest.way, ann.way, { signal: leaving.signal, onStep: (done) => done === 2 && leaving.abort() }).catch((reason) => reason)
  expect(error.name).toBe('AbortError')
  const [twin, ...others] = (await ann.json('/projects')).items
  expect([others, await ann.names(`project/${twin.id}`), await ann.chats()]).toEqual([[], ['one.txt', 'two.txt'], []])
}, 30_000)

test('when the service is gone it ends at once and says why', async () => {
  const [guest, ann] = [await person(), await person()]
  await write(guest, a(1), 'One', [[a(2), 'Hi']])
  const lost: Transport = { ...ann.way, send: (path, init) => (init?.method === 'POST' ? Promise.reject(new TypeError('Sir Code’s service cannot be reached.')) : ann.way.send(path, init)) }
  const error = await bringChats(guest.way, lost).catch((reason) => reason)
  expect(error).toBeInstanceOf(Halted)
  expect(error.message).toBe('Sir Code’s service cannot be reached.')
  const out: Transport = { ...ann.way, send: async () => Response.json({ error: 'signed-out', message: 'This device was signed out.' }, { status: 401 }) }
  expect(await bringChats(guest.way, out).catch((reason) => reason.message)).toBe('This device was signed out.')
}, 30_000)

test('files go only into a chat or project that is there, and never out of it', async () => {
  const ann = await person()
  await write(ann, a(1), 'One', [[a(2), 'Hi']])
  const put = async (path: string) => (await ann.way.file!(path, { method: 'PUT', body: 'x' })).status
  expect(await put(`/files/chat/${a(9)}/a.txt`)).toBe(404)
  expect(await put(`/files/chat/${a(1)}/..%2f..%2fa.txt`)).toBe(400)
  expect(await put(`/files/project/${a(1)}/a.txt`)).toBe(404)
  expect(await put(`/files/other/${a(1)}/a.txt`)).toBe(400)
  expect(await put(`/files/chat/${a(1)}`)).toBe(404)
  expect(await ann.names(`chat/${a(1)}`)).toEqual([])
}, 30_000)
