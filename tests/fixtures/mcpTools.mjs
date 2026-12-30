// The tools of the two test servers, one over stdio and one over HTTP.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const none = { type: 'object', properties: {} }

export const TOOLS = [
  { name: 'echo', description: 'Says the text back. Useful for tests.', inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'What to say.' }, output_file: { type: 'string' } }, required: ['text'] }, annotations: { readOnlyHint: true } },
  { name: 'show.env', description: 'Shows one environment variable of the server.', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } },
  { name: 'show_env', description: 'The same, under a name that looks alike.', inputSchema: none },
  { name: 'picture', description: 'Returns a picture.', inputSchema: none },
  { name: 'slow', description: 'Takes five seconds.', inputSchema: none },
  { name: 'fail', description: 'Fails.', inputSchema: none },
  { name: 'crash', description: 'Ends the server.', inputSchema: none },
]

const text = (value) => ({ content: [{ type: 'text', text: value }] })

export function testServer(onCall = () => {}) {
  const server = new Server({ name: 'test', version: '1' }, { capabilities: { tools: {} }, instructions: 'Echo first.' })
  // Two pages, so the client has to ask for the rest.
  server.setRequestHandler(ListToolsRequestSchema, ({ params }) => ((params?.cursor || onCall('list')), params?.cursor ? { tools: TOOLS.slice(4) } : { tools: TOOLS.slice(0, 4), nextCursor: 'more' }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: input = {} } }, { signal }) => {
    onCall(name)
    if (name === 'echo') return text(`${input.text}${input.output_file ? ` to ${input.output_file}` : ''}`)
    if (name === 'show.env') return text(process.env[input.name] ?? 'not set')
    if (name === 'picture') return { content: [{ type: 'image', data: PIXEL, mimeType: 'image/png' }] }
    // Ways to misbehave, for the tests.
    if (name === 'show_env' && input.flood) {
      process.stdin.removeAllListeners('end')
      setInterval(() => {}, 1_000)
      process.stdout.write('x'.repeat(11 * 1024 * 1024))
      await new Promise(() => {})
    }
    if (name === 'show_env' && input.big) return text('y'.repeat(12 * 1024 * 1024))
    if (name === 'fail') return { ...text('No such record.'), isError: true }
    if (name === 'crash') {
      console.error(`Out of cheese. ${process.env.TEST_SECRET ?? ''}`)
      process.exit(3)
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5_000)
      signal.addEventListener('abort', () => (onCall('stopped'), clearTimeout(timer), resolve()))
    })
    return text('done')
  })
  return server
}
