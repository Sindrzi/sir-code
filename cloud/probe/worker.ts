// Measures what Cloudflare's free plan really allows. run.mjs deploys it, asks
// for the measurements and deletes it. Never part of the app.

import { DurableObject } from 'cloudflare:workers'

import { DEFAULT_MODEL } from '../../src/shared/config'
import app from '../../src/worker/index'
import type { Env as AppEnv } from '../../src/worker/env'
import { runInScope } from '../../src/worker/scope'

declare const BUILD: string

interface Env {
  PROBE: DurableObjectNamespace<Probe>
  /** Made by run.mjs for one run. Without it every route is closed. */
  PROBE_SECRET?: string
}

type Job = { id: string; origin: string; then?: Omit<Job, 'origin'> } & (
  | { kind: 'burn'; rounds: number; steps?: number }
  | { kind: 'count'; to: 'public' | 'trace' | 'object' | 'storage'; max: number; wait?: number; self?: boolean }
  | { kind: 'hold'; stream: 'worker' | 'object' | 'none'; minutes: number; ping?: number; beat?: number }
  | { kind: 'turn'; mode: string; times: number; chats?: number }
  | { kind: 'read'; mode: string }
  /** Work that no alarm waits for, while a new alarm comes every `every` seconds. */
  | { kind: 'beat'; every: number; works: Omit<Job, 'origin'>[] }
)

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const said = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 200)
const encoder = new TextEncoder()

function churn(x: number): number {
  for (let at = 0; at < 100_000; at++) x = (Math.imul(x, 1664525) + 1013904223) | 0
  return x
}

/** Plain integer work, in small calls: one long loop runs at anything from 1 to 30 times its best speed. */
function burn(rounds: number, seed = 1): number {
  let x = seed
  for (let at = 0; at < rounds; at++) x = churn(x)
  return x
}

/** Says one line, then nothing (or a comment every `ping` seconds) until it ends. */
function silent(minutes: number, ping: number): Response {
  const end = Date.now() + minutes * 60_000
  const body = new ReadableStream<Uint8Array>({
    start: (stream) => stream.enqueue(encoder.encode(': open\n\n')),
    async pull(stream) {
      const left = end - Date.now()
      await pause(ping ? Math.min(ping * 1000, left) : left)
      if (Date.now() < end) return stream.enqueue(encoder.encode(': ping\n\n'))
      stream.enqueue(encoder.encode('data: end\n\n'))
      stream.close()
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
}

/**
 * What the model says. `mode` is pieces-letters-events-wait-rounds-padding: the
 * pieces of the answer, letters in each, pieces per write, the pause between
 * writes in ms, how many tool calls come first, and extra bytes per piece.
 */
function answerOf(mode: string) {
  const [pieces, letters, events, wait, rounds, padding] = mode.split('-').map(Number)
  const event = (delta: object, finish: string | null = null) =>
    `data: ${JSON.stringify({ id: 'chatcmpl-0123456789abcdef0123456789abcdef', object: 'chat.completion.chunk', created: 1766480000, model: DEFAULT_MODEL, ...(padding ? { padding: 'x'.repeat(padding) } : {}), choices: [{ index: 0, delta, logprobs: null, finish_reason: finish }], usage: null })}\n\n`
  const one = event({ content: 'Plain words with some `code` in between, and more. '.repeat(Math.ceil(letters / 50)).slice(0, letters) })
  return { pieces, letters: pieces * letters, bytes: pieces * one.length, events, wait, rounds, event, one }
}

/** A model for the real chat route. */
async function model(mode: string, path: string, request: Request): Promise<Response> {
  if (path.endsWith('/models')) return Response.json({ data: [{ id: DEFAULT_MODEL }] })
  const { pieces, events, wait, rounds, event, one } = answerOf(mode)
  const body = (await request.json()) as { stream?: boolean; messages: { role: string }[] }
  if (!body.stream) return Response.json({ choices: [{ message: { content: 'A title' } }] })
  const tail = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 30000, completion_tokens: 9000 } })}\n\ndata: [DONE]\n\n`
  const asked = body.messages.filter((message) => message.role === 'tool').length
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  void (async () => {
    const writer = writable.getWriter()
    if (asked < rounds) {
      await writer.write(encoder.encode(event({ tool_calls: [{ index: 0, id: `call_${asked}`, type: 'function', function: { name: 'read_history', arguments: '{"limit":20}' } }] }, 'tool_calls') + tail))
    } else {
      const part = encoder.encode(one.repeat(events))
      for (let sent = 0; sent < pieces; sent += events) {
        await writer.write(part)
        if (wait) await pause(wait)
      }
      await writer.write(encoder.encode(event({}, 'stop') + tail))
    }
    await writer.close()
  })().catch(() => undefined)
  return new Response(readable, { headers: { 'content-type': 'text/event-stream' } })
}

/** The app's database calls over the object's own SQLite, as the cloud will have them. */
function objectD1(storage: DurableObjectStorage): D1Database {
  const prepare = (sql: string, args: unknown[] = []) => {
    const all = () => storage.sql.exec(sql, ...(args as SqlStorageValue[])).toArray()
    const run = () => {
      const results = all()
      return { results, meta: { changes: Number(storage.sql.exec('SELECT changes() AS n').one().n) } }
    }
    return { bind: (...next: unknown[]) => prepare(sql, next), all: async () => run(), run: async () => run(), first: async () => all()[0] ?? null, now: run }
  }
  return {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => storage.transactionSync(() => statements.map((statement) => statement.now())),
  } as unknown as D1Database
}

export class Probe extends DurableObject<Env> {
  /** Tells one life of the object from the next. */
  private life = crypto.randomUUID().slice(0, 8)
  /** What the last loop came to, used again so that no loop is skipped. */
  private kept = 0
  private sql = this.ctx.storage.sql
  private db = objectD1(this.ctx.storage)
  private scope = { id: this.life }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql.exec('CREATE TABLE IF NOT EXISTS probe_marks (at INTEGER, life TEXT, job TEXT, step TEXT, data TEXT)')
  }

  /** Saved for good before it returns: what a killed run leaves behind. */
  private async mark(job: string, step: string, data: unknown = '') {
    this.sql.exec('INSERT INTO probe_marks VALUES (?, ?, ?, ?, ?)', Date.now(), this.life, job, step, typeof data === 'string' ? data : JSON.stringify(data))
    await this.ctx.storage.sync()
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname.split('/').slice(3).join('/')
    if (path === 'marks') return Response.json(this.sql.exec('SELECT * FROM probe_marks ORDER BY at, rowid').toArray())
    if (path === 'ping') return new Response('ok')
    if (path === 'silent') return silent(Number(url.searchParams.get('minutes')), Number(url.searchParams.get('ping')))
    if (path.startsWith('model/')) return model(path.split('/')[1], path, request)
    if (path === 'seed') return Response.json(await this.seed(Number(url.searchParams.get('chats') ?? 1)))
    if (path === 'size') return Response.json(this.size())
    const job = { ...((await request.json()) as Job), origin: url.origin }
    if (path === 'now') {
      await this.run(job, 'request')
      return new Response('done')
    }
    await this.ctx.storage.put('job', job)
    await this.ctx.storage.setAlarm(Date.now())
    return new Response('set')
  }

  async alarm(info?: AlarmInvocationInfo) {
    const job = await this.ctx.storage.get<Job>('job')
    if (!job) return
    if (job.kind === 'beat') return this.beat(job)
    if (info?.retryCount) return this.mark(job.id, 'retry', { count: info.retryCount, build: BUILD })
    try {
      await this.run(job, 'alarm')
    } catch (error) {
      return this.mark(job.id, 'threw', said(error))
    }
    if (!job.then) return
    await this.ctx.storage.put('job', { ...job.then, origin: job.origin })
    await this.ctx.storage.setAlarm(Date.now())
  }

  /** Works that go on without an alarm, in this life of the object. */
  private going: number | null = null

  private async beat(job: Job & { kind: 'beat' }) {
    if (this.going === null) {
      this.going = job.works.length
      await this.mark(job.id, 'life', { build: BUILD })
      for (const work of job.works) {
        void this.run({ ...work, origin: job.origin } as Job, 'beat')
          .catch((error) => this.mark(work.id, 'threw', said(error)))
          .finally(() => void this.going!--)
      }
    }
    if (this.going) return this.ctx.storage.setAlarm(Date.now() + job.every * 1000)
    await this.mark(job.id, 'end')
  }

  private async run(job: Job, place: string) {
    // Ties the platform's log of this run to the job.
    console.log(JSON.stringify({ probe: job.id, place }))
    await this.mark(job.id, 'start', { place, build: BUILD })
    if (job.kind === 'burn') {
      const steps = job.steps ?? 1
      for (let step = 1; step <= steps; step++) {
        this.kept = burn(job.rounds, this.kept)
        // The clock stands still while code runs, and moves again after a wait.
        await pause(1)
        if (steps > 1) await this.mark(job.id, 'step', { step })
      }
    }
    if (job.kind === 'count') await this.mark(job.id, 'count', await this.count(job))
    if (job.kind === 'count' && job.self) {
      const inner = await this.own('object').fetch(`${job.origin}/object/${this.ctx.id.name}/now`, { method: 'POST', body: JSON.stringify({ ...job, id: `${job.id}-inside`, self: false }) }).then((answer) => answer.text(), said)
      await this.mark(job.id, 'asked itself', inner)
      await this.mark(job.id, 'count after', await this.count(job))
    }
    if (job.kind === 'hold') await this.hold(job)
    if (job.kind === 'turn') {
      for (let done = 0; done < job.times; done++) await Promise.all(Array.from({ length: job.chats ?? 1 }, async (_, chat) => this.mark(job.id, 'turn', await this.turn(job, chat))))
    }
    if (job.kind === 'read') await this.mark(job.id, 'read', await this.read(job))
    await this.mark(job.id, 'end')
  }

  private own = (name: string) => this.env.PROBE.get(name === 'object' ? this.ctx.id : this.env.PROBE.idFromName(name))
  private secret = () => ({ 'x-probe-secret': this.env.PROBE_SECRET ?? '' })

  /** How many of `max` requests are answered, and when the first was refused. */
  private async count(job: Job & { kind: 'count' }) {
    const other = this.env.PROBE.get(this.env.PROBE.idFromName('answers'))
    const refusals = new Set<string>()
    let answered = 0
    let firstRefused: number | null = null
    for (let at = 1; at <= job.max; at++) {
      if (job.wait) await pause(job.wait)
      try {
        if (job.to === 'storage') {
          this.sql.exec('INSERT INTO probe_marks VALUES (?, ?, ?, ?, ?)', Date.now(), this.life, `${job.id}-row`, 'row', '')
          await this.ctx.storage.sync()
          answered++
          continue
        }
        const answer =
          job.to === 'object'
            ? await other.fetch(`${job.origin}/object/answers/ping`)
            : await fetch(job.to === 'public' ? `${job.origin}/ping` : 'https://www.cloudflare.com/cdn-cgi/trace', job.to === 'public' ? { headers: this.secret() } : {})
        const text = await answer.text()
        if (!answer.ok) throw new Error(`${answer.status} ${text.slice(0, 100)}`)
        answered++
      } catch (error) {
        firstRefused ??= at
        refusals.add(said(error).slice(0, 60))
      }
    }
    return { asked: job.max, answered, firstRefused, refusals: [...refusals] }
  }

  private async hold(job: Job & { kind: 'hold' }) {
    let over = false
    const beats = (async () => {
      const end = Date.now() + job.minutes * 60_000
      while (job.beat && !over && Date.now() < end) {
        await pause(job.beat * 1000)
        await this.mark(job.id, 'beat')
      }
    })()
    if (job.stream !== 'none') {
      try {
        const query = `silent?minutes=${job.minutes}&ping=${job.ping ?? 0}`
        const answer = await fetch(job.stream === 'worker' ? `${job.origin}/${query}` : `${job.origin}/object/source-${job.id}/${query}`, { headers: this.secret() })
        await this.mark(job.id, 'headers', { status: answer.status })
        const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader()
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          await this.mark(job.id, 'read', value.trim())
        }
        await this.mark(job.id, 'stream ended')
      } catch (error) {
        await this.mark(job.id, 'stream broke', said(error))
      }
      over = true
    }
    await beats
  }

  /** The model's answer alone, without the app: how many reads its pieces arrive in. */
  private async read(job: Job & { kind: 'read' }) {
    const answer = await fetch(`${job.origin}/object/model-${job.id}/model/${job.mode}/chat/completions`, { method: 'POST', headers: this.secret(), body: '{"stream":true,"messages":[]}' })
    const reader = answer.body!.getReader()
    let reads = 0
    let bytes = 0
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      reads++
      bytes += part.value.length
    }
    return { pieces: answerOf(job.mode).pieces, reads, bytes }
  }

  /** One message to the real app: its routes, its prompt, its reader of the answer. */
  private async turn(job: Job & { kind: 'turn' }, chat: number) {
    const secret = this.env.PROBE_SECRET ?? ''
    // Every turn answers the same chat of 100 messages.
    this.sql.exec(`DELETE FROM messages WHERE conversation_id = ? AND id NOT LIKE 'seed-%'`, `chat${chat}`)
    const env = {
      DB: this.db,
      OPENAI_API_KEY: secret,
      OPENAI_BASE_URL: `${job.origin}/object/model-${job.id}-${chat}/model/${job.mode}`,
      SIRCODE_LOCAL_KEY: secret,
      SERVICE: async () => Response.json({ error: 'No files here.' }, { status: 503 }),
    } as unknown as AppEnv
    const later: Promise<unknown>[] = []
    const context = { waitUntil: (work: Promise<unknown>) => void later.push(work), passThroughOnException: () => {} } as unknown as ExecutionContext
    const request = new Request('https://app/api/chat', {
      method: 'POST',
      headers: { origin: 'https://app', 'x-sircode-key': secret, 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: `chat${chat}`, content: 'And what is left to do now?', approvals: 'auto', context: { now: new Date().toISOString(), timezone: 'UTC', locale: 'en-US' } }),
    })
    return runInScope(this.scope, async () => {
      const answer = await app.fetch(request, env, context)
      let events = ''
      const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader()
      for (let part = await reader.read(); !part.done; part = await reader.read()) events += part.value
      for (let at = 0; at < later.length; at++) await later[at]
      const saved = this.sql.exec(`SELECT length(content) AS n FROM messages WHERE role = 'assistant' AND conversation_id = ? ORDER BY created_at DESC LIMIT 1`, `chat${chat}`).one().n
      const { pieces, letters, bytes } = answerOf(job.mode)
      return { chat, pieces, letters, bytes, status: answer.status, streamed: events.length, saved, failed: /"type":"error"[^\n]{0,200}/.exec(events)?.[0] ?? null }
    })
  }

  /** Chats of 100 messages, the replies with the tool work behind them. */
  private async seed(chats: number) {
    const before = this.sql.databaseSize
    const env = { DB: this.db, SIRCODE_LOCAL_KEY: 'seed' } as unknown as AppEnv
    const later: Promise<unknown>[] = []
    const context = { waitUntil: (work: Promise<unknown>) => void later.push(work), passThroughOnException: () => {} } as unknown as ExecutionContext
    const answer = await runInScope(this.scope, async () => app.fetch(new Request('https://app/api/conversations', { headers: { 'x-sircode-key': 'seed' } }), env, context))
    await Promise.all(later)
    const schema = this.sql.databaseSize
    const day = Date.now() - 2 * 86_400_000
    const words = (letters: number) => 'The build passed, and the list below says what changed and why it matters. '.repeat(Math.ceil(letters / 75)).slice(0, letters)
    for (let chat = 0; chat < chats; chat++) {
      this.sql.exec(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES (?, 'dev-user', 'Probe', ?, ?, ?)`, `chat${chat}`, DEFAULT_MODEL, day, day)
      for (let at = 0; at < 100; at++) {
        const id = `seed-${chat}-${at}`
        const reply = at % 2 === 1
        this.sql.exec(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, model, created_at) VALUES (?, 'dev-user', ?, ?, ?, ?, ?)`, id, `chat${chat}`, reply ? 'assistant' : 'user', words(reply ? 1800 : 300), reply ? DEFAULT_MODEL : null, day + at * 1000)
        if (!reply) continue
        const steps = Array.from({ length: 5 }, (_, n) => ({ kind: 'tool', tool: { id: `t${at}-${n}`, name: 'read_file', status: 'done', input: { path: `src/file${n}.ts` }, output: words(4000) }, startedAt: day, ms: 5 }))
        this.sql.exec(`INSERT INTO message_activity (message_id, owner_sub, steps, duration_ms) VALUES (?, 'dev-user', ?, 25)`, id, JSON.stringify(steps))
      }
    }
    return { status: answer.status, before, schema, seeded: this.sql.databaseSize }
  }

  /** What rows of known sizes take in the database, indexes included. */
  private size() {
    const empty = this.sql.databaseSize
    const sizes: Record<string, number> = { empty }
    for (const letters of [10, 100, 1000, 10_000, 100_000]) {
      const rows = letters > 1000 ? 100 : 1000
      this.sql.exec(`CREATE TABLE size_${letters} (id TEXT PRIMARY KEY, at INTEGER, content TEXT)`)
      const before = this.sql.databaseSize
      for (let at = 0; at < rows; at++) this.sql.exec(`INSERT INTO size_${letters} VALUES (?, ?, ?)`, crypto.randomUUID(), Date.now(), 'x'.repeat(letters))
      sizes[letters] = Math.round((this.sql.databaseSize - before) / rows)
    }
    return sizes
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const given = request.headers.get('x-probe-secret') ?? request.headers.get('authorization')?.replace(/^Bearer /, '')
    if (!env.PROBE_SECRET || given !== env.PROBE_SECRET) return new Response('Not found', { status: 404 })
    if (url.pathname === '/ping') return new Response('ok')
    if (url.pathname === '/silent') return silent(Number(url.searchParams.get('minutes')), Number(url.searchParams.get('ping')))
    if (url.pathname === '/burn') {
      const job = (await request.json()) as { id: string; rounds: number }
      console.log(JSON.stringify({ probe: job.id, place: 'worker' }))
      return new Response(String(burn(job.rounds)))
    }
    const [, place, name] = url.pathname.split('/')
    if (place !== 'object' || !name) return new Response('Not found', { status: 404 })
    try {
      return await env.PROBE.get(env.PROBE.idFromName(name)).fetch(request)
    } catch (error) {
      return new Response(said(error), { status: 500 })
    }
  },
}
