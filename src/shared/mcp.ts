// MCP servers as the app shows them. Secrets in the settings are masked.

/** 'ask': a project's server the person has not allowed. 'idle': starts when it is needed. */
export type McpState = 'off' | 'ask' | 'idle' | 'starting' | 'ready' | 'error'

export type McpSettings = { command?: string; args?: string[]; env?: Record<string, string>; cwd?: string; url?: string; headers?: Record<string, string> }

export type McpToolInfo = { name: string; title: string; description: string; readOnly: boolean }

export type McpServer = {
  id: string
  name: string
  source: 'user' | 'project'
  state: McpState
  error?: string
  settings?: McpSettings
  /** Names these exact settings, for allowing them. */
  digest?: string
  /** A project's server that was allowed before its settings changed. */
  changed?: boolean
  /** Plan mode may use the tools the server calls read-only. */
  trusted: boolean
  tools: McpToolInfo[]
}

export type McpList = {
  file: string
  problems: string[]
  servers: McpServer[]
  /** The project's folder has not been opened in the desktop app. */
  notOpen?: boolean
}

const PREFIX = 'mcp__'
export const isMcpTool = (name: string) => name.startsWith(PREFIX)

/** The server and tool in a name like mcp__github__create_issue. */
export function mcpNames(name: string): { server: string; tool: string } | null {
  if (!isMcpTool(name)) return null
  const [server, ...tool] = name.slice(PREFIX.length).split('__')
  return { server, tool: tool.join('__') }
}
