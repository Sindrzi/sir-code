// A real MCP server over streamable HTTP, with sessions and a key in a header.
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { testServer } from './mcpTools.mjs'

export async function startHttpServer(key: string) {
  const sessions = new Map<string, StreamableHTTPServerTransport>()
  const calls: string[] = []
  const server = createServer(async (req, res) => {
    if (req.url === '/moved') return void res.writeHead(307, { location: '/mcp' }).end()
    if (req.url === '/elsewhere') return void res.writeHead(307, { location: 'http://localhost:9/mcp' }).end()
    if (req.headers['x-key'] !== key) return void res.writeHead(401).end('no')
    const id = req.headers['mcp-session-id']
    let transport = typeof id === 'string' ? sessions.get(id) : undefined
    if (id && !transport) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}')
    if (!transport) {
      transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: (made) => void sessions.set(made, transport!) })
      await testServer((name: string) => name !== 'list' && calls.push(name)).connect(transport)
    }
    await transport.handleRequest(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    calls,
    /** What a restart of the server does to its clients. */
    forget: () => sessions.clear(),
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
