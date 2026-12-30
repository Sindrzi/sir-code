// A real MCP server over stdio. MCP_LOG gets a line for every start, with the
// pids of the server and of a helper it starts, as npx-like wrappers do.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { testServer } from './mcpTools.mjs'

if (process.env.MCP_LOG) {
  const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', process.env.MCP_HOLD ? 'inherit' : 'ignore', 'ignore'] })
  appendFileSync(process.env.MCP_LOG, `${process.pid} ${helper.pid}\n`)
}
if (process.env.MCP_SILENT) setInterval(() => {}, 1_000)
const server = testServer((name) => {
  if (name === 'list' && process.env.MCP_BRIEF) setTimeout(() => process.exit(0), Number(process.env.MCP_BRIEF))
  if (name !== 'list' || !process.env.MCP_LISTS) return
  appendFileSync(process.env.MCP_LISTS, '.')
  setTimeout(() => server.notification({ method: 'notifications/tools/list_changed' }), 20)
})
if (!process.env.MCP_SILENT) await server.connect(new StdioServerTransport())
