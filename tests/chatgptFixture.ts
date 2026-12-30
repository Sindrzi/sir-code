// A stand-in for OpenAI as an app with a ChatGPT sign-in meets it. It refuses
// what the documentation says is refused (developers.openai.com/siwc,
// token-sharing-open-source), so a request that passes here follows the rules.
import { DEV, sse } from './modelFixture'

export type Listed = { slug: string; display_name?: string; visibility?: string }
/** What a Plus account may list. The last two are not to be offered. */
export const PLUS: Listed[] = [
  { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', visibility: 'list' },
  { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna (Plus)', visibility: 'list' },
  { slug: 'codex-unheard-of', display_name: 'Codex Unheard Of', visibility: 'list' },
  { slug: 'gpt-internal', display_name: 'Internal', visibility: 'hide' },
  { slug: 'gpt-unsaid', display_name: 'Unsaid' },
]
export const notSupported = (model: string) => Response.json({ detail: `The '${model}' model is not supported when using Codex with a ChatGPT account.` }, { status: 400 })
export const refusal = (code: string, status: number, more: object = {}) => Response.json({ error: { code: `subscription_sharing_${code}`, message: 'Said by OpenAI.', ...more } }, { status })

/** Every field the app has a use for; anything else is refused, the documented exclusions among it. */
const TAKEN = new Set(['model', 'input', 'instructions', 'stream', 'store', 'tools', 'tool_choice', 'reasoning'])
const CONTENT: Record<string, string[]> = { user: ['input_text', 'input_image'], developer: ['input_text'], assistant: ['output_text'] }

/** The documented rule a request breaks, or null. */
export function broken(body: Record<string, any>): string | null {
  if (body.store !== false) return 'store'
  if (body.stream !== true) return 'stream'
  if (!Array.isArray(body.input) || !body.input.length) return 'input'
  for (const key of Object.keys(body)) if (!TAKEN.has(key)) return key
  for (const [at, item] of body.input.entries()) {
    if (item.type === 'function_call' || item.type === 'function_call_output') continue
    if ((item.type ?? 'message') !== 'message' || !CONTENT[item.role]) return `input[${at}]`
    if (typeof item.content !== 'string' && !item.content.every((part: { type: string }) => CONTENT[item.role].includes(part.type))) return `input[${at}].content`
  }
  for (const [at, tool] of (body.tools ?? []).entries()) if (tool.type !== 'function') return `tools[${at}].type`
  return null
}

type Sent = { path: string; key: string; body: Record<string, any> }

export function chatgptServer() {
  const state = {
    models: PLUS as Listed[],
    /** Takes the place of the list. */
    list: null as (() => Response | Promise<Response>) | null,
    /** Takes over a request that keeps the rules. */
    answer: null as ((sent: Sent) => Response | undefined) | null,
    /** The token OpenAI takes, and the one a renewal gives. */
    token: 'made-up-token',
    renewed: null as string | null,
    /** Whether an answer calls the first tool it was given. */
    calls: false,
    /** The levels it takes. */
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  }
  const sent: Sent[] = []
  const counts = { lists: 0, renewals: 0 }
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { pathname: path } = new URL(request.url)
      if (path === '/api.json') return Response.json(DEV)
      if (path.endsWith('/oauth/token')) {
        counts.renewals++
        if (!state.renewed) return new Response('no', { status: 400 })
        state.token = state.renewed
        return Response.json({ access_token: state.renewed, refresh_token: 'made-up-refresh-2', expires_in: 3600 })
      }
      const key = request.headers.get('authorization')?.replace('Bearer ', '') ?? ''
      if (path === '/v1/models') counts.lists++
      if (key !== state.token) return refusal('invalid_user', 401)
      if (path === '/v1/models') return (await state.list?.()) ?? Response.json({ models: state.models })
      if (path !== '/v1/responses') return new Response('no', { status: 404 })
      const entry = { path, key, body: (await request.json()) as Record<string, any> }
      sent.push(entry)
      const wrong = broken(entry.body)
      if (wrong) return refusal('unsupported_capability', 400, { param: wrong })
      const own = state.answer?.(entry)
      if (own) return own
      if (!state.models.some((model) => model.slug === entry.body.model && model.visibility === 'list')) return notSupported(entry.body.model)
      if (entry.body.reasoning?.effort && !state.efforts.includes(entry.body.reasoning.effort)) return refusal('unsupported_capability', 400, { param: 'reasoning.effort' })
      return sse(
        { type: 'response.created', response: {} },
        { type: 'response.output_text.delta', delta: 'Hel' },
        { type: 'response.output_text.delta', delta: 'lo' },
        ...(state.calls && entry.body.tools ? [{ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_1', name: entry.body.tools[0].name, arguments: '{}' } }] : []),
        { type: 'response.completed', response: { usage: { input_tokens: 9, output_tokens: 2 } } },
      )
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const real = globalThis.fetch
  // Nothing meant for OpenAI leaves this computer.
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    real(typeof input === 'string' ? input.replace(/^https:\/\/(?:api|auth)\.openai\.com/, origin) : input, init)) as typeof fetch
  return {
    state,
    sent,
    counts,
    origin,
    close: () => {
      globalThis.fetch = real
      server.stop(true)
    },
  }
}
