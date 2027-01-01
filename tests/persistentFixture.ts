// A stand-in for OpenAI's Responses API in background mode, with persistent
// reasoning as its guide describes it: a response works on without a
// connection, its stream can be taken up again, and it refuses what the guide
// says it refuses.

/** What one response does: pieces of its text, pauses, tool calls, and how it ends. */
export type Step = {
  text?: string[]
  calls?: { id: string; name: string; input: object }[]
  /** Waits before its end until the returned promise settles. */
  hold?: Promise<unknown>
  /** The connection is lost after so many events; the work is not. */
  drop?: number
  end?: 'completed' | 'deadline' | 'failed'
  usage?: { input: number; output: number; cached?: number }
  /** When its time is over; told with the first response. */
  deadline?: string
}

type Event = { type: string; sequence_number: number; [key: string]: unknown }
type Kept = { id: string; events: Event[]; status: string; wake: (() => void)[]; body: Record<string, any> }

const refused = (message: string, status = 400, code = 'invalid_request_error') => Response.json({ error: { code, message } }, { status })

export function backgroundServer() {
  const steps: Step[] = []
  const asked: Record<string, any>[] = []
  const log: string[] = []
  const kept = new Map<string, Kept>()
  const state = { catalog: '' as string, down: false, refuse: null as null | (() => Response) }

  /** What the guide forbids. */
  const wrong = (body: Record<string, any>): string | null => {
    if (!body.reasoning?.experimental?.persistent) return null
    if (body.reasoning.experimental.persistent.deadline !== '24h') return "Invalid value: 'deadline'."
    if (body.reasoning.effort) return 'effort cannot be used with persistent reasoning.'
    if (!body.tools?.some((tool: any) => tool.type === 'clock')) return 'The clock tool is required.'
    if (body.truncation || body.conversation) return 'Not supported with persistent reasoning.'
    return null
  }

  const play = async (response: Kept, step: Step) => {
    const push = (type: string, more: object = {}) => {
      response.events.push({ type, sequence_number: response.events.length, ...more })
      response.wake.splice(0).forEach((wake) => wake())
    }
    const over = () => response.status === 'cancelled'
    push('response.created', { response: { id: response.id, status: 'queued' } })
    if (step.deadline) push('response.output_item.done', { item: { type: 'reasoning_deadline', id: 'rd_1', deadline: step.deadline, reason: 'activated' } })
    for (const delta of step.text ?? []) push('response.output_text.delta', { delta })
    await step.hold
    if (over()) return
    for (const call of step.calls ?? []) push('response.output_item.done', { item: { type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.input) } })
    const end = step.end ?? 'completed'
    const { input = 100, output = 10, cached = 0 } = step.usage ?? {}
    response.status = end === 'deadline' ? 'incomplete' : end
    push(`response.${response.status}`, {
      response: {
        id: response.id,
        status: response.status,
        service_tier: 'default',
        usage: { input_tokens: input, output_tokens: output, input_tokens_details: { cached_tokens: cached } },
        ...(end === 'deadline' ? { incomplete_details: { reason: 'reasoning_deadline_exceeded' } } : {}),
        ...(end === 'failed' ? { error: { message: 'Broken.' } } : {}),
      },
    })
  }
  const stream = (response: Kept, after: number, drop = Infinity) => {
    const words = async function* () {
      let sent = 0
      for (let at = after + 1; ; at++) {
        while (at >= response.events.length) {
          if (!['queued', 'in_progress'].includes(response.status)) return
          await new Promise<void>((resolve) => response.wake.push(resolve))
          if (response.status === 'cancelled') return
        }
        if (sent++ >= drop) throw new Error('The connection is lost')
        yield new TextEncoder().encode(`data: ${JSON.stringify(response.events[at])}\n\n`)
        await Bun.sleep(1)
      }
    }
    return new Response(words() as unknown as ReadableStream, { headers: { 'content-type': 'text/event-stream' } })
  }

  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    error: () => new Response('', { status: 500 }),
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/api.json') return Response.json(await Bun.file(`${import.meta.dir}/fixtures/models/models-dev.json`).json())
      if (url.pathname === '/v1/models') return Response.json({ data: [{ id: 'gpt-6.3-astra' }] })
      const [, id, action] = /^\/v1\/responses\/([^/]+)(?:\/(\w+))?$/.exec(url.pathname) ?? []
      if (id) {
        if (state.down) return new Response('', { status: 503 })
        log.push(`${request.method} ${id}${action ? `/${action}` : ''}${url.search}`)
        const response = kept.get(id)
        if (!response) return refused('Not found.', 404, 'not_found')
        if (request.method === 'DELETE') return kept.delete(id), Response.json({ id, deleted: true })
        if (action === 'cancel') {
          response.status = 'cancelled'
          response.wake.splice(0).forEach((wake) => wake())
          return Response.json({ id, status: 'cancelled', usage: { input_tokens: 70, output_tokens: 7 } })
        }
        return url.searchParams.get('stream') === 'true' ? stream(response, Number(url.searchParams.get('starting_after') ?? -1)) : Response.json({ id, status: response.status })
      }
      if (url.pathname === '/v1/responses') {
        const body = (await request.json()) as Record<string, any>
        // The name of a chat and the like.
        if (!body.background) return sseOf([{ type: 'response.output_text.delta', delta: 'Plain' }, { type: 'response.completed', response: { usage: { input_tokens: 5, output_tokens: 1 } } }])
        asked.push(body)
        const bad = wrong(body)
        if (bad) return refused(bad)
        if (state.refuse) return state.refuse()
        if (body.previous_response_id && !kept.has(body.previous_response_id)) return refused(`Previous response with id '${body.previous_response_id}' not found.`, 400, 'previous_response_not_found')
        const response: Kept = { id: `resp_${asked.length}`, events: [], status: 'in_progress', wake: [], body }
        kept.set(response.id, response)
        const step = steps.shift() ?? { text: ['Done.'] }
        void play(response, step)
        return stream(response, -1, step.drop)
      }
      return Response.json({ choices: [{ message: { content: 'A title' } }] })
    },
  })
  const sseOf = (events: object[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  return { origin: `http://127.0.0.1:${server.port}`, steps, asked, log, kept, state, close: () => server.stop(true) }
}
