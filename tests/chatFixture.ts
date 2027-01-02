// The chat routes over a database in memory, and a model that says "one two"
// and can be held between the two words. `names` is the model's other job, which
// has no tools and comes whole: naming the chat. The model is a server of the
// person's own unless it is `away`, and may take one request at a time.
import { Hono } from 'hono'

import { DEFAULT_MODEL, SUMMARY_MODEL } from '../src/shared/config'
import type { ChatEvent } from '../src/shared/types'
import type { AppContext, Env } from '../src/worker/env'
import { replies } from '../src/worker/replyRegistry'
import { chat } from '../src/worker/routes/chat'
import { conversations } from '../src/worker/routes/conversations'
import { queue } from '../src/worker/routes/queue'
import { memoryD1 } from './d1'

/** A name that is nowhere: requests to it are led to the stand-in. */
const AWAY = 'model.example.com'

export function chatFixture({ away = false, single = false, files = '', efforts = undefined as string[] | undefined } = {}) {
  let held = Promise.resolve()
  let failing = false
  /** What it was asked for a name, and its answer: a name, or the status of a failure. */
  const names = { asked: [] as string[], answer: async (): Promise<string | number> => 'A title' }
  /** The requests to sum the chat up, whole, and what the model writes then. */
  const summaries = { asked: [] as { model: string; messages: { role: string; content: unknown }[]; tools?: unknown[] }[], answer: async (): Promise<string | number> => 'RECAP' }
  /** What the model answers next, before its usual "one two": a delta, or the message of a refusal. */
  const script: (object | string)[] = []
  /** What the app asked it for, in the order it sent that: two connections may arrive the other way round. */
  const order: ('reply' | 'name')[] = []
  /** The model and the effort each reply was asked with. */
  const asked: { model: string; effort: string | undefined }[] = []
  /** The messages it was sent for each reply. */
  const prompts: { role: string; content: unknown }[][] = []
  let free = Promise.resolve()
  /** Waits for the request before, when only one is taken at a time. */
  const turn = async (request: Request): Promise<() => void> => {
    if (!single) return () => {}
    const before = free
    let release = () => {}
    free = new Promise<void>((resolve) => (release = resolve))
    request.signal.addEventListener('abort', () => release())
    await before
    return release
  }
  const modalities = { input: ['text', 'image/png'] }
  const line = (delta: object) => new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`)
  const model = Bun.serve({
    port: 0,
    fetch: async (request) => {
      if (request.method === 'GET') return Response.json({ data: [{ id: DEFAULT_MODEL, modalities, ...(efforts ? { capabilities: { reasoning: { effort: efforts } } } : {}) }, { id: SUMMARY_MODEL, modalities, capabilities: { streaming: false } }] })
      const body = (await request.json()) as { model: string; reasoning_effort?: string; stream?: boolean; messages: { role: string; content: unknown }[] }
      if (body.stream && String(body.messages.at(-1)?.content).startsWith('# Compact this conversation')) {
        summaries.asked.push(body)
        const written = await summaries.answer()
        if (typeof written === 'number') return Response.json({ error: { message: 'no' } }, { status: written })
        return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: written } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 50 } })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      }
      if (body.stream) prompts.push(body.messages)
      if (body.stream) asked.push({ model: body.model, effort: body.reasoning_effort })
      if (body.stream && script.length) {
        const next = script.shift()!
        if (typeof next === 'string') return Response.json({ error: { message: next } }, { status: 400 })
        return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: next }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      }
      const release = await turn(request)
      if (!body.stream) {
        names.asked.push(JSON.stringify(body.messages.at(-1)!.content))
        const content = await names.answer()
        release()
        return typeof content === 'number' ? Response.json({ error: { message: 'no' } }, { status: content }) : Response.json({ choices: [{ message: { content } }] })
      }
      if (failing) release()
      if (failing) return Response.json({ error: { message: 'no' } }, { status: 400 })
      const words = async function* () {
        yield line({ content: 'one ' })
        await held
        yield line({ content: 'two' })
        release()
        yield new TextEncoder().encode('data: [DONE]\n\n')
      }
      return new Response(words() as unknown as ReadableStream, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  const { fetch } = globalThis
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input.replace(AWAY, '127.0.0.1') : input
    if (String(url).startsWith(`http://127.0.0.1:${model.port}/`) && typeof init?.body === 'string') order.push(JSON.parse(init.body).stream ? 'reply' : 'name')
    return fetch(url, init)
  }) as typeof fetch
  const db = memoryD1()
  const work: Promise<unknown>[] = []
  const app = new Hono<AppContext>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  app.route('/chat', chat)
  app.route('/conversations', conversations)
  app.route('/queue', queue)
  const env = { OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://${away ? AWAY : '127.0.0.1'}:${model.port}/v1`, ...(files ? { SIRCODE_FILES_URL: files } : {}) } as Env
  const context = { waitUntil: (promise: Promise<unknown>) => void work.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext

  return {
    db,
    env,
    names,
    summaries,
    script,
    order,
    prompts,
    asked,
    request: async (path: string, init?: RequestInit) => app.request(path, init, env, context),
    /** Holds the model after its first word until the returned function is called. */
    hold(): () => void {
      let goOn = () => {}
      held = new Promise<void>((resolve) => (goOn = resolve))
      return goOn
    },
    /** Whether the model refuses to reply; names are not replies. */
    fail: (now: boolean) => void (failing = now),
    settled: async () => void (await Promise.all(work.splice(0))),
    async speaking() {
      for (let at = 0; at < 200; at++) {
        const [entry] = replies.running()
        if (entry?.events.some((event) => event.type === 'delta')) return entry
        await Bun.sleep(10)
      }
      throw new Error('No reply started')
    },
    rows: async (role: string) =>
      (await db.prepare(`SELECT conversation_id, content FROM messages WHERE role = ? ORDER BY created_at`).bind(role).all<{ conversation_id: string; content: string }>()).results,
    close: () => {
      globalThis.fetch = fetch
      model.stop(true)
    },
  }
}

export const eventsOf = (text: string) =>
  text
    .split('\n\n')
    .filter(Boolean)
    .map((part) => JSON.parse(part.replace(/^data: ?/, '')) as ChatEvent)

export const textOf = (events: ChatEvent[]) => events.reduce((text, event) => (event.type === 'delta' ? text + event.text : text), '')
