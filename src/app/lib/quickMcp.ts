// Connectors that are one MCP server each: the command their maker documents,
// and what has to be done in that program first.

import type { McpSettings } from '../../shared/mcp'

export type Os = 'windows' | 'mac' | 'linux'
export const computerOs = (agent: string): Os => (/Windows/i.test(agent) ? 'windows' : /Mac OS|Macintosh/i.test(agent) ? 'mac' : 'linux')

export type QuickMcp = {
  /** Values only the person has, asked for before connecting and kept as the server's variables. */
  fields?: { env: string; label: string; secret?: boolean; initial?: string; optional?: boolean }[]
  /** Null where the program does not run. */
  settings(os: Os, values?: Record<string, string>): McpSettings | null
  steps(os: Os): string[]
}

export const QUICK_MCP: Record<'roblox-studio' | 'blender' | 'perchance', QuickMcp> = {
  // https://create.roblox.com/docs/studio/mcp
  'roblox-studio': {
    settings: (os) =>
      os === 'windows'
        ? { command: 'cmd.exe', args: ['/c', '%LOCALAPPDATA%\\Roblox\\mcp.bat'] }
        : os === 'mac'
          ? { command: '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP', args: [] }
          : null,
    steps: (os) =>
      os === 'linux'
        ? ['Roblox Studio runs on Windows and macOS only.']
        : ['Open Roblox Studio and its Assistant.', 'Click … → Manage MCP Servers and turn on “Enable Studio as MCP server”.', 'Press Connect here. Keep Studio open while the agent works in it.'],
  },
  // https://github.com/ahujasid/mcp-for-blender (a community add-on, not the Blender Foundation's)
  blender: {
    settings: () => ({ command: 'uvx', args: ['mcp-for-blender'], env: { DISABLE_TELEMETRY: 'true' } }),
    steps: (os) => [
      `Install uv once: ${os === 'windows' ? 'winget install --id=astral-sh.uv -e' : os === 'mac' ? 'brew install uv' : 'curl -LsSf https://astral.sh/uv/install.sh | sh'}, then restart Sir Code.`,
      'Run once: uvx mcp-for-blender install-addon',
      'In Blender: Edit → Preferences → Add-ons → enable “MCP for Blender”. It starts its server when Blender opens.',
      'Press Connect here.',
    ],
  },
  // The person's own perchance.org/api-gen page; electron/apiGen.mjs speaks to it.
  perchance: {
    fields: [
      { env: 'PERCHANCE_TOPIC', label: 'Topic (TOPIC)', initial: 'perchance/api/n878vbm0ije9wwvais53' },
      { env: 'PERCHANCE_TOKEN', label: 'Token (TOKEN)', initial: '6jjhok4f0c8q9ues' },
      // Its own key on the page (apiBridgeConfig.adminKey), never the comments password: it travels in the open.
      { env: 'PERCHANCE_ADMIN_KEY', label: 'API admin key (optional)', secret: true, optional: true },
    ],
    settings: (_, values = {}) => ({ command: 'sircode:api-gen', args: [], env: Object.fromEntries(Object.entries(values).filter(([, value]) => value)) }),
    steps: () => [
      'Open your perchance.org/api-gen page and leave it open while the agent uses it.',
      'Press Connect. Change the fields below only for another api-gen page.',
      'The admin key lifts the page’s limits. Use a separate key, not your comments password.',
      'Unofficial and public: others can read what is sent and answered, so send nothing private.',
    ],
  },
}

export const quickSettings = (id: string, os: Os, values?: Record<string, string>): McpSettings | null => (Object.hasOwn(QUICK_MCP, id) ? QUICK_MCP[id as keyof typeof QUICK_MCP].settings(os, values) : null)
