// Stand-in model providers: OpenCode's list and models.dev as they were on
// 23 December 2026, cut down, and a server that keeps every request it gets.
import { join } from 'node:path'

import type { Env } from '../src/worker/env'

const read = (name: string) => Bun.file(join(import.meta.dir, 'fixtures/models', name)).json()
export const GO = (await read('go.json')) as { data: Record<string, unknown>[] }
export const ZEN = (await read('zen.json')) as { data: Record<string, unknown>[] }
export const DEV = (await read('models-dev.json')) as Record<string, unknown>

type Sent = { path: string; headers: Headers; body: Record<string, any> }
export const sse = (...events: object[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })

/** Answers "Hello" on every kind of endpoint. `answer` may take a request over. */
export function modelServer(options: { list?: () => Response; catalog?: () => Response; answer?: (sent: Sent) => Response | undefined } = {}) {
  const sent: Sent[] = []
  const lists = { models: 0, catalog: 0 }
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname
      if (path === '/api.json') return lists.catalog++, options.catalog?.() ?? Response.json(DEV)
      // The addresses in the list point at the stand-in, like OpenCode's point at itself.
      if (request.method === 'GET') return lists.models++, options.list?.() ?? new Response(JSON.stringify(GO).replaceAll('https://opencode.ai', `http://127.0.0.1:${server.port}`))
      const entry = { path, headers: request.headers, body: (await request.json()) as Record<string, any> }
      sent.push(entry)
      const own = options.answer?.(entry)
      if (own) return own
      if (path.endsWith('/messages'))
        return sse(
          { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 1 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call_9', name: 'read_file', input: {} } },
          { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
          { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a.txt"}' } },
          { type: 'content_block_stop', index: 1 },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } },
          { type: 'message_stop' },
        )
      if (path.endsWith('/responses') && entry.body.stream)
        return sse(
          { type: 'response.output_text.delta', delta: 'Hello' },
          { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_9', name: 'read_file', arguments: '{"path":"a.txt"}' } },
          { type: 'response.completed', response: { usage: { input_tokens: 15, output_tokens: 7, input_tokens_details: { cached_tokens: 5 } } } },
        )
      if (path.endsWith('/responses')) return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }] })
      if (!entry.body.stream) return Response.json({ choices: [{ message: { content: 'Hello' } }] })
      return sse({ choices: [{ delta: { content: 'Hello' } }] })
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  return {
    sent,
    lists,
    origin,
    base: `${origin}/v1`,
    env: { OPENAI_API_KEY: 'stand-in', OPENAI_BASE_URL: `${origin}/v1`, MODELS_CATALOG_URL: `${origin}/api.json` } as unknown as Env,
    close: () => server.stop(true),
  }
}

/** Leads everything meant for OpenAI's own address to a stand-in; call the result to stop. */
export function asOpenAI(server: { origin: string }) {
  const real = globalThis.fetch
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    real(typeof input === 'string' ? input.replace('https://api.openai.com', server.origin) : input, init)) as typeof fetch
  return () => void (globalThis.fetch = real)
}
export const OPENAI = 'https://api.openai.com/v1'
