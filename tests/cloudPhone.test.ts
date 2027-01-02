import { afterAll, beforeAll, expect, test } from 'bun:test'

import { mentionToken } from '../src/shared/mentions'
import { startCloud, type Cloud } from './cloudFixture'

// @ts-expect-error plain ESM module of the desktop app
import { sealWith } from '../electron/sync/seal.mjs'

// A phone without a computer: what it reaches, and a reply that outlives its process.

const ANN = 'a'.repeat(32)
const BOB = 'b'.repeat(32)
const PROVIDER = 'https://models.example.com/v1'
const KEY = 'sk-very-secret-1234'

/** What the stand-in model answers, by the last thing the person wrote. */
let model: (messages: { role: string; content: unknown }[], request: Request) => Response | Promise<Response>
const asked: { url: string; auth: string | null; body: any }[] = []
const event = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const say = (text: string) => new Response(`${event({ role: 'assistant', content: text })}${event({}, 'stop')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const call = (name: string, input: object, id = 'call_1') => new Response(`${event({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(input) } }] })}${event({}, 'tool_calls')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
/** Says the beginning and then nothing more, like a model that thinks for long. */
const hang = (text: string) => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode(event({ role: 'assistant', content: text }))) }), { headers: { 'content-type': 'text/event-stream' } })

let cloud: Cloud
beforeAll(async () => {
  cloud = await startCloud({ KEYS_SECRET: 'the secret of the tests', INVITED: '*', TIMES: JSON.stringify({ beat: 300, away: 1_500, letGo: 2_500, draft: 300, sync: 500 }) }, async (request) => {
    const body = request.method === 'POST' ? await request.clone().json().catch(() => null) : null
    asked.push({ url: request.url, auth: request.headers.get('authorization'), body })
    if (request.url.endsWith('/chat/completions')) return model((body as any).messages, request)
    return new Response('Not here.', { status: 404 })
  })
}, 60_000)
afterAll(() => cloud.stop())

const enter = async (account: string) => (await (await fetch(`${cloud.origin}/enter/${account}`)).json()) as { token: string; key: string }
const phone = (token: string) => {
  // Each request has a connection of its own: workerd may drop one whose last body nobody read, as with a refusal, and the next request on it would fail.
  const send = (path: string, init: RequestInit = {}) => fetch(`${cloud.origin}/v1/app${path}`, { keepalive: false, ...init, headers: { origin: 'https://localhost', authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } })
  const json = async (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => (await send(`/api${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json() as Promise<any>
  return {
    send,
    json,
    async connect() {
      const { connection, error } = await json('/providers', { provider: 'custom', name: 'Mine', baseUrl: PROVIDER, apiKey: KEY, models: ['m'] })
      expect(error).toBeUndefined()
      return `${connection.id}:m`
    },
    chat: (body: object) => send('/api/chat', { method: 'POST', body: JSON.stringify(body) }),
    messages: async (chat: string) => (await json(`/conversations/${chat}`)).messages as any[],
  }
}
const until = async <T>(look: () => Promise<T | false | undefined | null>, wait = 8_000): Promise<T> => {
  for (const end = Date.now() + wait; Date.now() < end; await Bun.sleep(150)) {
    const found = await look()
    if (found) return found
  }
  throw new Error('It did not come.')
}
/** What is written down of the reply that runs. */
const drafted = async (): Promise<string | undefined> => (await cloud.json(ANN, 'batch', [['SELECT text FROM reply_drafts', []]]))[0].results[0]?.text
const modelId = async (of: ReturnType<typeof phone>) => {
  await of.connect()
  const { items, models } = await of.json('/models')
  return (items ?? models).find((entry: { id: string }) => entry.id.endsWith('m'))!.id as string
}

test('a phone talks to its own account and to nobody else’s, also in a browser’s words', async () => {
  const [ann, bob] = [await enter(ANN), await enter(BOB)]
  const [annPhone, bobPhone] = [phone(ann.token), phone(bob.token)]
  const made = await annPhone.json('/projects', { name: 'Ann’s' })
  expect(made.error).toBeUndefined()
  expect((await annPhone.json('/projects')).items.map((project: any) => project.name)).toEqual(['Ann’s'])
  expect((await bobPhone.json('/projects')).items).toEqual([])

  // Her account with his device, a wrong secret, and nothing at all.
  const [, device, own] = bob.token.split('.')
  for (const token of [`${ANN}.${device}.${own}`, `${ann.token.slice(0, -4)}AAAA`, 'nothing']) {
    const answer = await phone(token).send('/api/projects')
    expect(answer.status).toBe(401)
    expect(await answer.json()).toMatchObject({ error: 'signed-out' })
  }

  const answer = await annPhone.send('/api/projects')
  expect(answer.headers.get('access-control-allow-origin')).toBe('https://localhost')
  const other = await fetch(`${cloud.origin}/v1/app/api/projects`, { headers: { origin: 'https://evil.example', authorization: `Bearer ${ann.token}` } })
  expect(other.headers.get('access-control-allow-origin')).toBeNull()
  const before = await fetch(`${cloud.origin}/v1/app/api/projects`, { method: 'OPTIONS', headers: { origin: 'https://localhost', 'access-control-request-method': 'POST' } })
  expect([before.status, before.headers.get('access-control-allow-headers')]).toEqual([204, expect.stringContaining('authorization')])
})

test('what needs a computer, and what only the service asks, is refused', async () => {
  const ann = phone((await enter(ANN)).token)
  for (const [method, path] of [['POST', '/shell'], ['GET', '/mcp'], ['POST', '/schedules'], ['GET', '/sync/state/account'], ['PUT', '/sync/chats/none'], ['PUT', '/providers/chatgpt'], ['GET', '/secrets'], ['GET', '/nothing']] as const) {
    const answer = await ann.send(`/api${path}`, { method, ...(method === 'GET' ? {} : { body: '{}' }) })
    expect([path, answer.status, ((await answer.json()) as any).error]).toEqual([path, 403, 'needs-computer'])
  }
  expect((await ann.send('/anything')).status).toBe(404)
})

test('a key is kept sealed, is used for the provider alone, and a chat answers', async () => {
  const ann = phone((await enter(ANN)).token)
  const id = await modelId(ann)
  const rows = await cloud.json(ANN, 'batch', [['SELECT api_key, key_ref, key_hint FROM ai_connections', []], ['SELECT ref, hex(sealed) AS sealed FROM cloud_keys', []]])
  expect(rows[0].results[0]).toMatchObject({ api_key: '', key_hint: '…1234' })
  expect(rows[1].results[0].ref).toBe(rows[0].results[0].key_ref)
  expect(Buffer.from(rows[1].results[0].sealed, 'hex').includes(Buffer.from(KEY))).toBe(false)
  expect((await ann.json('/providers/keys')).place).toMatchObject({ kind: 'cloud', kept: 1, left: 0 })

  model = () => say('Hello from the cloud.')
  const chat = crypto.randomUUID()
  const answer = await ann.chat({ draftId: chat, content: 'Hi', model: id, kind: 'chat' })
  expect(answer.status).toBe(200)
  await answer.text()
  expect((await ann.messages(chat)).map((message) => [message.role, message.content])).toEqual([['user', 'Hi'], ['assistant', 'Hello from the cloud.']])
  expect(asked.filter(({ url }) => url.startsWith(PROVIDER)).every(({ auth }) => auth === `Bearer ${KEY}`)).toBe(true)
}, 30_000)

test('a reply whose process ends goes on by itself when the phone asks again', async () => {
  const ann = phone((await enter(ANN)).token)
  const id = await modelId(ann)
  const chat = crypto.randomUUID()
  let tries = 0
  model = (messages) => {
    const last = String(messages.at(-1)?.content)
    if (last.includes('Write a file')) return messages.at(-1)?.role === 'tool' ? hang('x') : call('write_file', { path: 'note.txt', content: 'one' })
    if (messages.at(-1)?.role === 'tool') return hang('The file is written. Now the long')
    tries++
    expect(JSON.stringify(messages)).toContain('The file is written. Now the long')
    return say(' part. Done.')
  }
  void ann.chat({ draftId: chat, content: 'Write a file', model: id, kind: 'chat', approvals: 'auto' }).then((answer) => answer.text()).catch(() => {})
  await until(async () => (await ann.json('/chat/running'), await drafted())?.includes('Now the long'))
  await cloud.send(ANN, 'crash')
  const messages = await until(async () => {
    const all = await ann.messages(chat)
    return all.at(-1)?.content === ' part. Done.' && all
  })
  expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
  expect(messages[1]).toMatchObject({ content: 'The file is written. Now the long', interrupted: true })
  expect(messages[2]).toMatchObject({ kind: 'task', meta: { kind: 'resumed', title: 'Went on after an interruption' } })
  expect(tries).toBe(1)
}, 60_000)

test('a reply that is cut off again and again is left alone after the third time', async () => {
  const ann = phone((await enter(ANN)).token)
  const id = await modelId(ann)
  const chat = crypto.randomUUID()
  model = () => hang('Still at it')
  void ann.chat({ draftId: chat, content: 'Go', model: id, kind: 'chat' }).then((answer) => answer.text()).catch(() => {})
  for (let life = 0; life < 4; life++) {
    await until(async () => (await ann.json('/chat/running'), await drafted()) === 'Still at it')
    await cloud.send(ANN, 'crash')
    await ann.messages(chat)
  }
  await Bun.sleep(1_000)
  expect((await ann.json('/chat/running')).items).toEqual([])
  const messages = await ann.messages(chat)
  expect(messages.filter((message) => message.kind === 'task')).toHaveLength(3)
  expect(messages.at(-1)).toMatchObject({ role: 'assistant', interrupted: true })
}, 90_000)

test('without a phone the work waits, is let go, and goes on when a phone is back', async () => {
  const ann = phone((await enter(ANN)).token)
  const id = await modelId(ann)
  const chat = crypto.randomUUID()
  let rounds = 0
  model = async (messages) => {
    rounds++
    if (JSON.stringify(messages).includes('The person closed the app while you worked')) return say('Back, and done.')
    await Bun.sleep(200)
    return call('list_files', { path: `folder-${rounds}` }, `call_${rounds}`)
  }
  void ann.chat({ draftId: chat, content: 'Look around', model: id, kind: 'chat' }).then((answer) => answer.text()).catch(() => {})
  await until(async () => rounds > 2)
  // The phone is gone: nobody asks anything, and the tests' own looks do not count as one.
  await Bun.sleep(2_000)
  const then = rounds
  await Bun.sleep(2_500)
  expect(rounds - then).toBeLessThan(2)
  const messages = await until(async () => {
    const all = await ann.messages(chat)
    return all.at(-1)?.content === 'Back, and done.' && all
  })
  expect(messages.filter((message) => message.kind === 'task').map((message) => message.meta.title)).toEqual(['Went on after the app was closed'])
}, 60_000)

test('a reply may need more requests than one call has', async () => {
  const ann = phone((await enter(ANN)).token)
  const id = await modelId(ann)
  const chat = crypto.randomUUID()
  let rounds = 0
  model = () => (++rounds > 60 ? say('Sixty rounds.') : call('create_dir', { path: `f${rounds}` }, `call_${rounds}`))
  const answer = ann.chat({ draftId: chat, content: 'Make folders', model: id, kind: 'chat', approvals: 'auto' }).then((found) => found.text())
  const messages = await until(async () => {
    // None yet while the chat is being made.
    const all = await ann.messages(chat)
    return all?.at(-1)?.content === 'Sixty rounds.' && all
  }, 45_000)
  expect(messages).toHaveLength(2)
  await answer
}, 60_000)

const CAT = 'c'.repeat(32)
test('chats follow the account to the computers and back, newest first', async () => {
  const { token, key } = await enter(CAT)
  const cat = phone(token)
  const id = await modelId(cat)
  const seal = sealWith(Buffer.from(key, 'base64url'))
  const auth = { authorization: `Bearer ${token}` }
  const there = async () => ((await (await fetch(`${cloud.origin}/v1/chats`, { headers: auth })).json()) as { items: { name: string; etag: string }[] }).items
  const open = async (name: string) => {
    const found = await fetch(`${cloud.origin}/v1/chats/${name}`, { headers: auth })
    const text = (await seal.open(name, await found.arrayBuffer())).toString('utf8') as string
    return { etag: found.headers.get('etag')!, text }
  }

  model = () => say('From the phone.')
  const chat = crypto.randomUUID()
  await (await cat.chat({ draftId: chat, content: 'Written on the phone', model: id, kind: 'chat' })).text()
  const name = seal.nameOf(chat)
  await until(async () => (await cat.json('/chat/running'), (await there()).some((entry) => entry.name === name)))
  const sent = await open(name)
  expect(sent.text).toContain('From the phone.')

  // A computer goes on with it, and brings one of its own that works in a folder.
  const [more, file] = [sent.text.slice(0, sent.text.indexOf('\n')), JSON.parse(sent.text.slice(sent.text.indexOf('\n') + 1))]
  file.chat.updatedAt = Date.now()
  file.messages.push({ ...file.messages[0], id: crypto.randomUUID(), content: 'Written on the computer', createdAt: Date.now() })
  const put = async (of: string, text: string, over: string | null) => {
    const answer = await fetch(`${cloud.origin}/v1/chats/${of}`, { method: 'PUT', headers: { ...auth, ...(over ? { 'if-match': over } : { 'if-none-match': '*' }) }, body: await seal.seal(of, Buffer.from(text)) })
    expect(answer.status).toBe(200)
  }
  await put(name, `${more}\n${JSON.stringify(file)}`, sent.etag)
  const own = crypto.randomUUID()
  const other = structuredClone(file)
  Object.assign(other.chat, { id: own, title: 'From the desk', kind: 'code' })
  for (const message of other.messages) message.id = crypto.randomUUID()
  await put(seal.nameOf(own), `${more}\n${JSON.stringify(other)}`, null)

  await until(async () => (await cat.messages(chat)).some((message) => message.content === 'Written on the computer'))
  await until(async () => (await cat.json('/conversations')).items.some((entry: any) => entry.title === 'From the desk'))

  // Deleted on the phone, it is deleted for all.
  await cat.send(`/api/conversations/${chat}`, { method: 'DELETE' })
  await until(async () => (await cat.json('/chat/running'), (await open(name)).text.startsWith('{"gone":')))
}, 60_000)

test('a device that was signed out is out at once, and a deleted account leaves nothing', async () => {
  const [one, two] = [await enter(CAT), await enter(CAT)]
  const [first, second] = [phone(one.token), phone(two.token)]
  expect((await first.send('/api/projects')).status).toBe(200)
  expect((await second.send('/api/projects')).status).toBe(200)
  const device = two.token.split('.')[1]
  await fetch(`${cloud.origin}/v1/account/devices/${device}`, { method: 'DELETE', headers: { authorization: `Bearer ${one.token}` } })
  expect((await second.send('/api/projects')).status).toBe(401)
  expect((await first.json('/conversations')).items.length).toBeGreaterThan(0)

  model = () => hang('Still writing')
  void first.chat({ content: 'Go', model: await modelId(first), kind: 'chat' }).then((answer) => answer.text()).catch(() => {})
  await until(async () => (await first.json('/chat/running')).items.length > 0)
  const gone = await fetch(`${cloud.origin}/v1/account`, { method: 'DELETE', headers: { authorization: `Bearer ${one.token}` } })
  expect(gone.status).toBe(200)
  expect((await first.send('/api/projects')).status).toBe(401)
  await Bun.sleep(500)
  const again = phone((await enter(CAT)).token)
  expect((await again.json('/conversations')).items.map((entry: any) => entry.title)).not.toContain('From the desk')
  expect((await again.json('/providers')).items).toEqual([])
}, 60_000)

/** Starts a chat in which the model runs `code` once and then repeats what came back. */
const program = async (ann: ReturnType<typeof phone>, input: object) => {
  const id = await modelId(ann)
  const chat = crypto.randomUUID()
  const results: string[] = []
  const pictures: unknown[] = []
  model = (messages) => {
    const last = messages.at(-1)!
    if (last.role === 'user' && String(last.content).includes('Count')) return call('run_python', input)
    results.push(...messages.filter((message) => message.role === 'tool').map((message) => String(message.content)))
    pictures.push(...messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((part: any) => part.type === 'image_url'))
    return say('Done.')
  }
  const answer = ann.chat({ draftId: chat, content: 'Count', model: id, kind: 'chat' }).then((response) => response.text())
  const job = () => until(async () => (await ann.json('/chat/running')).jobs?.[0] as string | undefined)
  return { chat, answer, results, pictures, job }
}

test('a program goes to one phone, and what it printed and made comes back', async () => {
  const ann = phone((await enter(ANN)).token)
  const bob = phone((await enter(BOB)).token)
  const { chat, answer, results, job } = await program(ann, { code: 'print(open("in.txt").read())' })
  const id = await job()
  expect((await bob.json('/chat/running')).jobs).toEqual([])
  expect((await bob.send(`/api/phone-jobs/${id}/take`, { method: 'POST' })).status).toBe(409)
  const job1 = await ann.json(`/phone-jobs/${id}/take`, {})
  expect(job1).toMatchObject({ code: 'print(open("in.txt").read())', seconds: 120, files: [], left: 0 })
  // Another phone of hers comes too late.
  expect((await ann.send(`/api/phone-jobs/${id}/take`, { method: 'POST' })).status).toBe(409)
  expect((await ann.json('/chat/running')).jobs).toEqual([])
  const save = (path: string, body: string) => ann.send(`/api/phone-jobs/${id}/file?${new URLSearchParams({ path })}`, { method: 'PUT', body, headers: { 'content-type': 'application/octet-stream' } })
  expect((await save('out/a b.txt', 'made')).status).toBe(200)
  await save('../../other/x.txt', 'no')
  expect(await ann.json(`/phone-jobs/${id}/done`, { output: 'zażółć\n' })).toEqual({ ok: true })
  await answer
  expect(results[0]).toContain('zażółć\nSaved out/a b.txt (4 B)')
  expect(results[0]).toContain('../../other/x.txt was not saved')
  const found = await (await ann.send(`/find?${new URLSearchParams({ chat, path: 'out/a b.txt' })}`)).json() as any
  expect(await (await ann.send(found.url)).text()).toBe('made')
  // It is over.
  expect((await ann.send(`/api/phone-jobs/${id}/done`, { method: 'POST', body: '{}' })).status).toBe(410)

  // The next program finds the file.
  const next = await program(ann, { code: 'x' })
  const nextId = await next.job()
  await ann.json(`/phone-jobs/${nextId}/take`, {})
  await ann.json(`/phone-jobs/${nextId}/done`, { output: 'half', error: 'ValueError: no' })
  await next.answer
  expect(next.results[0]).toContain('ValueError: no\n\nBefore that:\nhalf')
}, 30_000)

test('a stopped reply takes its program back', async () => {
  const ann = phone((await enter(ANN)).token)
  const { chat, answer, job } = await program(ann, { code: 'x' })
  const id = await job()
  await ann.json(`/phone-jobs/${id}/take`, {})
  expect((await ann.send(`/api/phone-jobs/${id}/alive`, { method: 'POST' })).status).toBe(200)
  await ann.json('/chat/stop', { conversationId: chat })
  await answer.catch(() => {})
  await until(async () => (await ann.send(`/api/phone-jobs/${id}/alive`, { method: 'POST' })).status === 410)
}, 30_000)

test('a file sent with the first message is read, and the @ menu and a click on its name find it', async () => {
  const ann = phone((await enter(ANN)).token)
  const id = await modelId(ann)
  const chat = crypto.randomUUID()
  const sent = (await (await ann.send(`/api/mentions/upload?${new URLSearchParams({ kind: 'chat', chat, name: 'plan.txt' })}`, { method: 'POST', body: 'the sea is green', headers: { 'content-type': 'application/octet-stream' } })).json()) as any
  let heard = ''
  model = (messages) => {
    heard += JSON.stringify(messages.at(-1))
    return say('Read.')
  }
  await (await ann.chat({ draftId: chat, content: `What is in ${mentionToken({ kind: 'attachment', ref: sent.path, label: 'plan.txt' })}?`, model: id })).text()
  expect(heard).toContain('the sea is green')

  // Said nowhere what kind of chat it is: here every chat is one without commands.
  expect((await ann.json(`/conversations/${chat}`)).conversation.kind).toBe('chat')
  const place = { conversationId: chat }
  expect((await ann.json(`/mentions?${new URLSearchParams({ ...place, q: 'plan' })}`)).files.map((file: any) => file.ref)).toEqual(['attachments/plan.txt'])
  const open = (of: object) => ann.json(`/mentions/open?${new URLSearchParams({ ...place, ...of })}`)
  expect(await open({ kind: 'file', ref: 'attachments/plan.txt' })).toMatchObject({ type: 'text', content: 'the sea is green' })
  // From a chat of his there is no way to hers.
  const bob = phone((await enter(BOB)).token)
  expect((await bob.json(`/mentions/open?${new URLSearchParams({ kind: 'attachment', ref: sent.path, conversationId: crypto.randomUUID() })}`)).error).toBe('not_found')
}, 30_000)

test('an account starts empty and shows only what it has', async () => {
  const dan = phone((await enter('d'.repeat(32))).token)
  await dan.json('/me')
  expect((await dan.json('/conversations')).items).toEqual([])
  const groups = (await dan.json('/tool-catalog')).items.map((group: any) => group.name)
  expect(groups).toContain('More file tools')
  expect(groups).not.toContain('Computer use')
}, 30_000)
