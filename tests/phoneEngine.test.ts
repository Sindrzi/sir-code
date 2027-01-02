import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm'

import { BLOCK, keepCopy, type CopyKeeper } from '../src/worker/phone/copy'
import { fromBase64, toBase64 } from '../src/worker/phone/base64'
import { DAILY_MESSAGE_LIMIT } from '../src/shared/config'
import type { FromEngine, ToEngine } from '../src/shared/phoneEngine'
import { runEngine } from '../src/worker/phone/engine'
import { runInScope } from '../src/worker/scope'
import { storageOver } from '../src/worker/phone/storage'
import { webThrough, type Tell } from '../src/worker/phone/web'

// The agent in the phone itself: its database, the second copy of it, its way
// out through the phone's own side, and the words between it and the page. The
// database is the real one of the phone, in memory; Android is played here.

let sqlite3: Awaited<ReturnType<typeof sqlite3InitModule>>
let DB: new (name: string) => Database
const realFetch = globalThis.fetch
beforeAll(async () => {
  sqlite3 = await sqlite3InitModule()
  DB = sqlite3.oo1.DB as never
})
/** What is on the disk when a worker is ended. */
function left(db: Database): Database {
  const { capi, wasm } = sqlite3
  const bytes = capi.sqlite3_js_db_export(db.pointer!)
  const twin = new DB(':memory:')
  twin.checkRc(capi.sqlite3_deserialize(twin.pointer!, 'main', wasm.allocFromTypedArray(bytes), bytes.length, bytes.length, capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE))
  return twin
}
/** As in a web view, where a page does not write this header itself. */
const RealRequest = globalThis.Request
class WebViewRequest extends RealRequest {
  constructor(input: RequestInfo | URL, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.delete('origin')
    super(input as string, { ...init, headers })
  }
}
beforeAll(() => void (globalThis.Request = WebViewRequest as never))
afterAll(() => {
  globalThis.fetch = realFetch
  globalThis.Request = RealRequest
})

const soon = (work: () => void) => void setTimeout(work)
const until = async <T>(look: () => T | undefined | null | false, ms = 5_000): Promise<T> => {
  for (const end = Date.now() + ms; ; await pause(5)) {
    const found = look()
    if (found) return found
    if (Date.now() > end) throw new Error('It never came.')
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('the database', () => {
  const make = () => {
    const db = new DB(':memory:')
    const problems: unknown[] = []
    const ends: (() => void)[] = []
    const storage = storageOver(db, { later: (work) => void ends.push(work), failed: (error) => void problems.push(error) })
    storage.sql.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, text TEXT, data BLOB)')
    return { db, storage, problems, ends }
  }

  test('answers as an object of the cloud does', () => {
    const { storage } = make()
    storage.sql.exec('INSERT INTO t (text, data) VALUES (?, ?)', 'ż', new Uint8Array([1, 2]).buffer)
    const row = storage.sql.exec('SELECT * FROM t').one()
    expect(row.text).toBe('ż')
    expect(row.data).toBeInstanceOf(ArrayBuffer)
    expect([...new Uint8Array(row.data as ArrayBuffer)]).toEqual([1, 2])
    expect([...storage.sql.exec('SELECT id, text FROM t').raw()]).toEqual([[1, 'ż']])
    expect(storage.sql.exec('SELECT 9007199254740993 AS big').one().big).toBe(9007199254740992)
    expect(() => storage.sql.exec('SELECT * FROM t WHERE id = 5').one()).toThrow('got 0')
  })

  test('what is written in one go is kept in one go, and a part that fails takes only itself back', () => {
    const { storage, ends, problems } = make()
    storage.sql.exec("INSERT INTO t (text) VALUES ('one')")
    expect(() =>
      storage.transactionSync(() => {
        storage.sql.exec("INSERT INTO t (text) VALUES ('two')")
        throw new Error('no')
      }),
    ).toThrow('no')
    expect(storage.transactionSync(() => storage.sql.exec("INSERT INTO t (text) VALUES ('three') RETURNING text").one().text)).toBe('three')
    expect(ends).toHaveLength(1)
    ends[0]!()
    storage.settle()
    expect(storage.sql.exec('SELECT text FROM t').toArray().map(({ text }) => text)).toEqual(['one', 'three'])
    expect(problems).toEqual([])
  })

  test('says when changes could not be kept', () => {
    const { db, storage, problems } = make()
    storage.settle()
    db.exec('PRAGMA foreign_keys = 1; CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (p INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)')
    storage.settle()
    storage.sql.exec('INSERT INTO child VALUES (7)')
    storage.settle()
    expect(problems).toHaveLength(1)
    storage.sql.exec("INSERT INTO t (text) VALUES ('after')")
    storage.settle()
    expect(storage.sql.exec('SELECT count(*) AS n FROM child').one().n).toBe(0)
    expect(storage.sql.exec('SELECT count(*) AS n FROM t').one().n).toBe(1)
  })
})

describe('the second copy', () => {
  /** A file of blocks that says what is written, and the phone's side with its rule: all of a moment or nothing. */
  const make = (file: Uint8Array, copy = new Uint8Array()) => {
    const at = { file, copy, puts: [] as number[][], fail: 0, onPut: async () => {} }
    let coming: { at: number; data: Uint8Array }[] = []
    const keeper: CopyKeeper = {
      start: async () => ({ size: at.copy.length, head: at.copy.slice(0, 100) }),
      sums: async () => Uint8Array.from(Array.from({ length: Math.ceil(at.copy.length / BLOCK) }, (_, block) => [...createHash('sha256').update(at.copy.subarray(block * BLOCK, (block + 1) * BLOCK)).digest().subarray(0, 16)]).flat()),
      async put(blocks, { fresh, size }) {
        if (at.fail > 0 && at.fail--) throw new Error('full')
        if (fresh) coming = []
        at.puts.push(blocks.map((block) => block.at / BLOCK))
        coming.push(...blocks.map(({ at: place, data }) => ({ at: place, data: data.slice() })))
        await at.onPut()
        if (size === undefined) return
        const next = new Uint8Array(size)
        next.set(at.copy.subarray(0, size))
        for (const { at: place, data } of coming) next.set(data.subarray(0, Math.max(0, size - place)), place)
        at.copy = next
        coming = []
      },
    }
    const blocks = { size: () => at.file.length, read: (block: number) => at.file.slice(block * BLOCK, (block + 1) * BLOCK) }
    const keep = async () => keepCopy({ blocks, keeper, settle: () => {}, had: await keeper.start() })
    return { at, keep }
  }
  const filled = (blocks: number, count = 1) => {
    const file = new Uint8Array(blocks * BLOCK).map((_, at) => (at * 7 + (at >> 16)) & 255)
    new DataView(file.buffer).setUint32(24, count)
    return file
  }
  const write = (copy: ReturnType<typeof keepCopy>, file: Uint8Array, block: number, value: number, count: number) => {
    file.fill(value, block * BLOCK + 200, block * BLOCK + 300)
    new DataView(file.buffer).setUint32(24, count)
    copy.wrote(block * BLOCK + 200, 100)
    copy.wrote(0, 100)
  }

  test('begins whole and then takes only what changed', async () => {
    const { at, keep } = make(filled(40))
    const copy = await keep()
    await copy.run()
    expect(at.copy).toEqual(at.file)
    at.puts.length = 0
    write(copy, at.file, 30, 1, 2)
    await copy.run()
    expect(at.copy).toEqual(at.file)
    expect(at.puts.map((put) => put.sort((a, b) => a - b))).toEqual([[0, 30]])
    copy.stop()
  })

  test('a block that changes while the others are on their way is in it as it was at the end', async () => {
    const { at, keep } = make(filled(40))
    const copy = await keep()
    let once = true
    at.onPut = async () => {
      if (!once) return
      once = false
      expect(at.copy.length).toBe(0)
      write(copy, at.file, 3, 9, 2)
    }
    await copy.run()
    expect(at.copy).toEqual(at.file)
    copy.stop()
  })

  test('after a start it asks for the differences, unless the file is the same', async () => {
    const file = filled(20, 5)
    const { at, keep } = make(file, file.slice())
    const same = await keep()
    await same.run()
    expect(at.puts).toEqual([])
    same.stop()
    at.file.fill(1, 7 * BLOCK, 7 * BLOCK + 10)
    new DataView(at.file.buffer).setUint32(24, 6)
    const other = await keep()
    await other.run()
    expect(at.puts).toEqual([[0, 7]])
    expect(at.copy).toEqual(at.file)
    other.stop()
  })

  test('what did not get there goes with the next one, and a smaller file makes a smaller copy', async () => {
    const { at, keep } = make(filled(3))
    const copy = await keep()
    at.fail = 1
    await expect(copy.run()).rejects.toThrow('full')
    await copy.run()
    expect(at.copy).toEqual(at.file)
    write(copy, at.file, 2, 4, 2)
    at.file = at.file.slice(0, BLOCK + 10)
    await copy.run()
    expect(at.copy).toEqual(at.file)
    copy.stop()
  })
})

/** Android's side of the way out. `answer` gives the parts of each answer. */
function phone(answer: (asked: { url: string; method: string; headers: Record<string, string>; body: string }, signal: { closed: boolean }) => Response | { failed: string } | Promise<Response | { failed: string }>) {
  const open = new Map<string, ReadableStreamDefaultReader<Uint8Array>>()
  const signals = new Map<string, { closed: boolean }>()
  const calls: string[] = []
  const tell = (async (what: string, options: any = {}) => {
    calls.push(what)
    if (what === 'webOpen') {
      const signal = { closed: false }
      signals.set(options.id, signal)
      const response = await answer({ ...options, body: options.body === undefined ? '' : new TextDecoder().decode(fromBase64(options.body)) }, signal)
      if (!(response instanceof Response)) return response
      if (response.body) open.set(options.id, response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>)
      return { status: response.status, headers: [...response.headers] }
    }
    if (what === 'webRead') {
      const piece = await open.get(options.id)?.read().catch(() => null)
      return !piece ? { failed: 'lost' } : piece.done ? { done: true } : { data: toBase64(piece.value) }
    }
    if (what === 'webClose') for (const [id, signal] of signals) if (!options.id || options.id === id) signal.closed = true
    return {}
  }) as Tell
  return { tell, calls }
}

describe('the way out', () => {
  test('carries any kind of body, and the headers that are the caller’s', async () => {
    const seen: any[] = []
    const { tell } = phone((asked) => (seen.push(asked), new Response('{"a":1}', { status: 201, headers: { 'content-type': 'application/json', 'x-left': '3' } })))
    const send = webThrough(tell)
    const response = await send('https://api.example.com/v1', { method: 'post', headers: { authorization: 'Bearer k', host: 'evil', 'user-agent': 'x' }, body: '{"ż":1}' })
    expect([response.status, response.url, response.headers.get('x-left'), await response.json()]).toEqual([201, 'https://api.example.com/v1', '3', { a: 1 }])
    expect(seen[0]).toMatchObject({ url: 'https://api.example.com/v1', method: 'POST', body: '{"ż":1}', headers: { authorization: 'Bearer k', 'user-agent': 'x' } })
    expect(seen[0].headers.host).toBeUndefined()
    const form = new FormData()
    form.append('file', new Blob(['abc'], { type: 'audio/wav' }), 'a.wav')
    await send('https://api.example.com/v1', { method: 'POST', body: form })
    const boundary = /^multipart\/form-data; boundary="?([^"]+)/.exec(seen[1].headers['content-type'])![1]
    expect(seen[1].body).toContain(`--${boundary}`)
    expect(seen[1].body).toContain('abc')
  })

  test('an answer is read while it is written, and ends with the one who asked', async () => {
    let write!: ReadableStreamDefaultController<Uint8Array>
    let line!: { closed: boolean }
    const { tell } = phone((_, signal) => ((line = signal), new Response(new ReadableStream({ start: (controller) => void (write = controller) }))))
    const over = new AbortController()
    const response = await webThrough(tell)('https://api.example.com/', { signal: over.signal })
    const reader = response.body!.getReader()
    write.enqueue(new TextEncoder().encode('one'))
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('one')
    const next = reader.read()
    over.abort(new Error('enough'))
    await expect(next).rejects.toThrow('enough')
    expect(line.closed).toBe(true)
  })

  test('says why nothing came, without the address', async () => {
    const ask = (failed: string) => webThrough(phone(() => ({ failed })).tell)('https://api.example.com/?key=secret').catch((error) => error)
    expect((await ask('private')).name).toBe('RefusedAddress')
    for (const why of ['unknown', 'secure', 'time', 'lost', 'wrong']) {
      const error = await ask(why)
      expect(error).toBeInstanceOf(TypeError)
      expect(error.message).not.toContain('secret')
    }
  })
})

describe('the engine', () => {
  const made: { stop(): void }[] = []
  afterEach(() => made.splice(0).forEach(({ stop }) => stop()))
  let db: Database
  beforeEach(() => void (db = new DB(':memory:')))

  /** The page's side. */
  function page(model: Parameters<typeof phone>[0] = () => ({ failed: 'lost' }), { now = Date.now, secret = 'secret' }: { now?: () => number; secret?: string } = {}) {
    const android = phone(model)
    const said: FromEngine[] = []
    const answers = new Map<number, { head?: { status: number; headers: [string, string][] }; text: string; over?: 'end' | 'broken' }>()
    const counts = { copies: 0, cleared: 0 }
    let last = 0
    let gone = false
    let hear: (message: ToEngine) => void = () => {}
    const post = (message: FromEngine) => {
      if (gone) return
      said.push(message)
      if ('tell' in message) void android.tell(message.what, message.options).then((value) => !gone && hear({ told: message.tell, value }))
      if ('head' in message) answers.get(message.head)!.head = message
      if ('part' in message) answers.get(message.part)!.text += new TextDecoder().decode(message.data)
      if ('end' in message) answers.get(message.end)!.over = 'end'
      if ('broken' in message) answers.get(message.broken)!.over = 'broken'
    }
    const open = async () => ({
      storage: storageOver(db, { later: soon, failed: (error) => void console.error(error) }),
      copy: async () => void counts.copies++,
    })
    const clear = async () => void counts.cleared++
    // A worker of its own each, as on the phone.
    const scope = { id: 'phone' }
    const listen = runInScope(scope, () => runEngine({ post, open, clear, now, beat: 20 }))
    hear = (message) => runInScope(scope, () => listen(message))
    hear({ start: { secret } })
    made.push({ stop: () => void (gone = true) })
    const start = (method: string, path: string, json?: object) => {
      const id = ++last
      answers.set(id, { text: '' })
      hear({ ask: id, path, method, headers: json ? { 'content-type': 'application/json' } : {}, body: json && JSON.stringify(json) })
      return { id, answer: answers.get(id)! }
    }
    const ask = async (method: string, path: string, json?: object) => {
      const { answer } = start(method, path, json)
      await until(() => answer.over)
      return { status: answer.head?.status, over: answer.over, json: () => JSON.parse(answer.text), text: answer.text }
    }
    return { hear: (message: ToEngine) => hear(message), ask, start, said, counts, android, leave: () => void (gone = true) }
  }

  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  const say = (text: string) => new Response(`${chunk({ role: 'assistant', content: text })}${chunk({}, 'stop')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  const connect = async (phone: ReturnType<typeof page>) => {
    const added = await phone.ask('POST', '/api/providers', { provider: 'custom', baseUrl: 'https://models.example.com/v1', apiKey: 'sk-private-key', label: 'Mine' })
    expect([added.status, added.text]).toEqual([200, added.text])
    return added.json()
  }

  test('is the whole app, with the person’s key sealed and used for the provider alone', async () => {
    const asked: { url: string; headers: Record<string, string>; body: string }[] = []
    const app = page((request) => {
      asked.push(request)
      if (request.url.endsWith('/models')) return Response.json({ object: 'list', data: [{ id: 'm', object: 'model' }] })
      return say('Hello from the phone.')
    })
    expect((await app.ask('GET', '/api/me')).status).toBe(200)
    await connect(app)
    const before = asked.length
    const model = (await app.ask('GET', '/api/models')).json()
    const id = (model.items ?? model.models).find((each: { id: string }) => each.id.endsWith('m')).id
    const reply = await app.ask('POST', '/api/chat', { content: 'Hi', model: id, kind: 'chat' })
    expect(reply.text).toContain('Hello from the phone.')
    // The other request names the chat.
    const requests = asked.slice(before).filter(({ url, body }) => url.endsWith('/chat/completions') && !body.includes('You name conversations'))
    expect(requests.length).toBeGreaterThan(0)
    for (const { url, headers } of asked) expect([new URL(url).host, headers.authorization]).toEqual(['models.example.com', 'Bearer sk-private-key'])
    const kept = db.selectArrays('SELECT hex(sealed) FROM cloud_keys').flat().join()
    expect(kept.length).toBeGreaterThan(20)
    expect(kept).not.toContain(Buffer.from('sk-private-key').toString('hex').toUpperCase())
    // What the model is told about where it is.
    const system = JSON.stringify(JSON.parse(requests.at(-1)!.body).messages)
    expect(system).toContain("on the person's phone")
    expect(system).not.toContain("Sir Code's cloud")
  })

  test('a guest pays their own provider, so replies have no limit a day', async () => {
    const app = page(({ url }) => (url.endsWith('/models') ? Response.json({ object: 'list', data: [{ id: 'm', object: 'model' }] }) : say('One more.')))
    const me = (await app.ask('GET', '/api/me')).json()
    await connect(app)
    const model = (await app.ask('GET', '/api/models')).json()
    const id = (model.items ?? model.models).find((each: { id: string }) => each.id.endsWith('m')).id
    for (let one = 0; one < DAILY_MESSAGE_LIMIT; one++) db.exec({ sql: 'INSERT INTO generations (id, owner_sub, created_at, scheduled) VALUES (?, ?, ?, 0)', bind: [`g${one}`, me.user.sub, Date.now()] })
    expect((await app.ask('GET', '/api/me')).json().usage).toMatchObject({ used: DAILY_MESSAGE_LIMIT, limit: null })
    const reply = await app.ask('POST', '/api/chat', { content: 'Hi', model: id, kind: 'chat' })
    expect([reply.status, reply.text.includes('One more.')]).toEqual([200, true])
  })

  test('only what a phone may ask is answered', async () => {
    const app = page()
    expect((await app.ask('GET', '/api/conversations')).status).toBe(200)
    expect((await app.ask('GET', '/api/sync/state/account')).status).toBe(403)
    expect((await app.ask('GET', '/else')).status).toBe(404)
  })

  test('a search without a key goes to the free one, and the person’s own comes first', async () => {
    const asked: string[] = []
    const app = page(({ url }) => {
      asked.push(new URL(url).host)
      if (url.includes('brave')) return Response.json({ web: { results: [{ title: 'Brave', url: 'https://example.com/b', description: 'From Brave' }] } })
      return new Response('', { status: 500 })
    })
    const saved = await app.ask('PUT', '/api/search-apis', { entries: [{ provider: 'brave', key: 'BSA-private-key', enabled: true }] })
    expect(saved.status).toBe(200)
    const listed = (await app.ask('GET', '/api/search-apis')).json()
    expect(listed.entries).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain('BSA-private-key')
    const tested = (await app.ask('POST', `/api/search-apis/${listed.entries[0].id}/test`)).json()
    expect(tested.ok).toBe(true)
    expect(asked).toEqual(['api.search.brave.com'])
  })

  test('a reply goes on with a new engine when the phone slept in the middle of it', async () => {
    let time = Date.now()
    let calls = 0
    const model = ({ url, body }: { url: string; body: string }) => {
      if (body?.includes('You name conversations')) return say('A name')
      if (url.endsWith('/models')) return Response.json({ object: 'list', data: [{ id: 'm', object: 'model' }] })
      calls++
      if (calls > 1) return say('And the rest.')
      return new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode(chunk({ role: 'assistant', content: 'The first half' }))) }), { headers: { 'content-type': 'text/event-stream' } })
    }
    const first = page(model, { now: () => time })
    await connect(first)
    const id = (await first.ask('GET', '/api/models')).json()
    const chosen = (id.items ?? id.models).find((each: { id: string }) => each.id.endsWith('m')).id
    const { answer } = first.start('POST', '/api/chat', { content: 'Write', model: chosen, kind: 'chat' })
    await until(() => answer.text.includes('The first half'))
    const chat = (await first.ask('GET', '/api/conversations')).json().items.find((item: { title: string }) => item.title !== 'Welcome').id
    await until(() => db.selectValue("SELECT count(*) FROM reply_drafts WHERE text LIKE '%first half%'"))
    expect(first.said.some((message) => 'again' in message)).toBe(false)
    time += 120_000
    await until(() => first.said.some((message) => 'again' in message))
    first.leave()

    db = left(db)
    const second = page(model)
    await second.ask('GET', '/api/me')
    const messages = async () => (await second.ask('GET', `/api/conversations/${chat}`)).json().messages as { role: string; content: string }[]
    for (let look = 0; look < 100 && !(await messages()).some(({ content }) => content.includes('And the rest.')); look++) await pause(50)
    const all = await messages()
    expect(all.map(({ content }) => content).join('\n')).toContain('The first half')
    expect(all.at(-1)!.content).toContain('And the rest.')
  }, 30_000)

  test('the copy is made when the app is left, and everything can be deleted', async () => {
    const app = page()
    await app.ask('GET', '/api/me')
    app.hear({ shown: false })
    await until(() => app.counts.copies)
    expect(db.selectValue('SELECT count(*) FROM cloud_pause')).toBe(1)
    app.hear({ shown: true })
    await until(() => db.selectValue('SELECT count(*) FROM cloud_pause') === 0)
    app.hear({ clear: true })
    await until(() => app.said.some((message) => 'cleared' in message))
    expect(app.counts.cleared).toBe(1)
  })

  test('a database that does not open is said once, and every question ends', async () => {
    const said: FromEngine[] = []
    const hear = runEngine({
      post: (message) => void (said.push(message), 'tell' in message && hear({ told: message.tell })),
      open: () => Promise.reject(new Error('no space')),
      clear: async () => {},
    })
    hear({ ask: 1, path: '/api/me' })
    hear({ start: { secret: 's' } })
    await until(() => said.some((message) => 'broken' in message))
    expect(said.filter((message) => 'failed' in message)).toHaveLength(1)
  })
})

