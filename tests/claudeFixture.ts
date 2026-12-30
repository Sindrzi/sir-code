// A list of models as Anthropic's Models API sends it (platform.claude.com/docs/en/api/models/list).
const yes = { supported: true }
const no = { supported: false }
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

type Kind = { name: string; at: string; context?: number; output?: number; levels: string[]; ways: string[] }
const KINDS: Record<string, Kind> = {
  'claude-opus-5-6': { name: 'Claude Opus 5.6', at: '2026-11-20', levels: LEVELS, ways: ['adaptive'] },
  'claude-sonnet-5-5': { name: 'Claude Sonnet 5.5', at: '2026-09-01', levels: LEVELS, ways: ['adaptive', 'between_tools'] },
  'claude-haiku-5-5': { name: 'Claude Haiku 5.5', at: '2026-10-01', levels: LEVELS, ways: ['adaptive', 'disabled'] },
  'claude-sonnet-5': { name: 'Claude Sonnet 5', at: '2026-06-01', levels: LEVELS, ways: ['adaptive', 'disabled'] },
  'claude-opus-4-5-20251101': { name: 'Claude Opus 4.5', at: '2025-11-01', context: 200_000, output: 64_000, levels: ['low', 'medium', 'high'], ways: ['enabled', 'disabled'] },
  'claude-haiku-4-5-20251001': { name: 'Claude Haiku 4.5', at: '2025-10-01', context: 200_000, output: 64_000, levels: [], ways: ['enabled', 'disabled'] },
}

export const listing = (ids = Object.keys(KINDS)) => ({
  data: ids.map((id) => {
    const { name, at, context = 1_000_000, output = 128_000, levels, ways } = KINDS[id]
    const has = (names: string[], all: string[]) => Object.fromEntries(all.map((entry) => [entry, names.includes(entry) ? yes : no]))
    return {
      type: 'model',
      id,
      display_name: name,
      created_at: `${at}T00:00:00Z`,
      deprecated_at: null,
      retires_at: null,
      lifecycle: 'active',
      max_input_tokens: context,
      max_tokens: output,
      capabilities: {
        image_input: yes,
        effort: { supported: levels.length > 0, ...has(levels, LEVELS) },
        thinking: { supported: true, types: has(ways, ['adaptive', 'between_tools', 'disabled', 'enabled']) },
      },
    }
  }),
  has_more: false,
  first_id: ids[0],
  last_id: ids.at(-1),
})

export const CLAUDE = 'https://api.anthropic.com'
export const CLAUDE_KEY = 'made-up-claude-key-0042'

type Usage = { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number; thinking_tokens?: number }
/** A finished block of an answer. The parts of a text, a thought or an input are sent one by one. */
export type Part = { text: string[] } | { thinking: string[]; signature?: string } | { tool: string; id: string; input: string[] } | { redacted: string }
type End = { stop?: string; details?: object; usage?: Usage; error?: { type: string; message: string }; cut?: boolean; drop?: boolean; every?: number; wait?: Promise<unknown> }

/** The events of one answer, in the shape of platform.claude.com/docs/en/build-with-claude/streaming and the SDK's types. */
export function events(parts: Part[], { stop = 'end_turn', details, usage = {}, error, cut, drop }: End = {}): { type: string; [key: string]: unknown }[] {
  const { input_tokens = 10, cache_read_input_tokens = 0, cache_creation_input_tokens = 0, output_tokens = 20, thinking_tokens } = usage
  const start = {
    type: 'message_start',
    message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: 'claude', stop_reason: null, stop_sequence: null, usage: { input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens: 1 } },
  }
  const blocks = parts.flatMap((part, index) => {
    const [block, deltas] =
      'text' in part
        ? [{ type: 'text', text: '' }, part.text.map((text) => ({ type: 'text_delta', text }))]
        : 'thinking' in part
          ? [{ type: 'thinking', thinking: '', signature: '' }, [...part.thinking.map((thinking) => ({ type: 'thinking_delta', thinking })), { type: 'signature_delta', signature: part.signature ?? `sig-${index}` }]]
          : 'tool' in part
            ? [{ type: 'tool_use', id: part.id, name: part.tool, input: {} }, part.input.map((partial_json) => ({ type: 'input_json_delta', partial_json }))]
            : [{ type: 'redacted_thinking', data: part.redacted }, []]
    return [{ type: 'content_block_start', index, content_block: block }, ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index }]
  })
  if (error) return [start, ...blocks, { type: 'error', error }]
  if (cut || drop) return [start, ...blocks]
  // The last counts are totals and may leave out what the start said.
  const last = { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null, ...(details ? { stop_details: details } : {}) }, usage: { output_tokens, ...(thinking_tokens === undefined ? {} : { output_tokens_details: { thinking_tokens } }) } }
  return [start, { type: 'ping' }, ...blocks, last, { type: 'message_stop' }]
}

/** The answer as a stream. `every`: a wait before each event, in ms. `wait`: held after the first text until then. */
export function answer(parts: Part[], end: End = {}): Response {
  const encoder = new TextEncoder()
  const all = events(parts, end)
  const body = async function* () {
    for (const event of all) {
      if (end.every) await Bun.sleep(end.every)
      yield encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      if ((event.delta as { type?: string } | undefined)?.type === 'text_delta') await end.wait
    }
  }
  return new Response(body() as unknown as ReadableStream, { headers: { 'content-type': 'text/event-stream', 'request-id': 'req_1', ...(end.drop ? { 'x-drop': '1' } : {}) } })
}
/** The connection breaks after what was sent. */
const broken = (response: Response) => {
  const body = async function* () {
    yield* response.body as unknown as AsyncIterable<Uint8Array>
    throw new TypeError('terminated')
  }
  return new Response(body() as unknown as ReadableStream, response)
}
export const refused = (status: number, type: string, message: string, { details, headers = {} }: { details?: object; headers?: Record<string, string> } = {}) =>
  Response.json({ type: 'error', error: { type, message, ...(details ? { details } : {}) }, request_id: 'req_1' }, { status, headers })

const NAMES = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_LOG', 'ANTHROPIC_CUSTOM_HEADERS'] as const
export type Asked = { body: any; headers: Headers; signal: AbortSignal }

/**
 * A stand-in for api.anthropic.com. The real SDK asks it; a request to any
 * other host fails, and nothing this computer has for Claude is used.
 */
export function claudeServer() {
  const asked: Asked[] = []
  /** Asked without tools for something beside the reply, such as a name; `aside` then answers. */
  const state = { asked, answers: [] as ((asked: Asked) => Response | Promise<Response>)[], aside: undefined as undefined | ((asked: Asked) => Response), beside: [] as Asked[], close: () => {}, origin: '' }
  const server = Bun.serve({
    port: 0,
    idleTimeout: 60,
    fetch: async (request) => {
      if (new URL(request.url).pathname === '/v1/models') return Response.json(listing())
      const entry: Asked = { body: await request.json(), headers: request.headers, signal: request.signal }
      if (state.aside && !entry.body.tools) {
        state.beside.push(entry)
        return state.aside(entry)
      }
      asked.push(entry)
      const next = state.answers.shift()
      return next ? next(entry) : refused(500, 'api_error', 'The test has no more answers.', { headers: { 'x-should-retry': 'false' } })
    },
  })
  state.origin = `http://127.0.0.1:${server.port}`
  const before = NAMES.map((name) => process.env[name])
  for (const name of NAMES) delete process.env[name]
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith(CLAUDE) && !url.startsWith('http://127.0.0.1:')) throw new Error(`A test asked ${new URL(url).host}`)
    const response = await real(url.replace(CLAUDE, state.origin), input instanceof Request ? input : init)
    return response.headers.has('x-drop') ? broken(response) : response
  }) as typeof fetch
  state.close = () => {
    globalThis.fetch = real
    server.stop(true)
    NAMES.forEach((name, at) => (before[at] === undefined ? delete process.env[name] : (process.env[name] = before[at])))
  }
  return state
}
