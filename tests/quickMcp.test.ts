import { expect, test } from 'bun:test'

// @ts-expect-error plain ESM module of the desktop service
import { checkName, readEntry } from '../electron/mcpConfig.mjs'
import { CONNECTORS } from '../src/app/lib/pluginCatalog'
import { computerOs, quickSettings } from '../src/app/lib/quickMcp'

const quick = CONNECTORS.filter((item) => item.mcp)

test('Roblox Studio, Blender and Perchance are connectors that add an MCP server', () => {
  expect(quick.map((item) => item.id)).toEqual(['roblox-studio', 'blender', 'perchance'])
})

test('each system gets the command its maker documents', () => {
  expect(quickSettings('roblox-studio', 'windows')).toEqual({ command: 'cmd.exe', args: ['/c', '%LOCALAPPDATA%\\Roblox\\mcp.bat'] })
  expect(quickSettings('roblox-studio', 'mac')).toEqual({ command: '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP', args: [] })
  expect(quickSettings('roblox-studio', 'linux')).toBe(null)
  for (const os of ['windows', 'mac', 'linux'] as const) expect(quickSettings('blender', os)).toEqual({ command: 'uvx', args: ['mcp-for-blender'], env: { DISABLE_TELEMETRY: 'true' } })
})

test('the desktop service takes every one of them as it is', () => {
  for (const item of quick) {
    expect(() => checkName(item.id)).not.toThrow()
    for (const os of ['windows', 'mac', 'linux'] as const) {
      const settings = quickSettings(item.id, os)
      if (settings) expect(readEntry(settings)).toMatchObject({ command: settings.command })
    }
  }
})

test('the system is read from the browser', () => {
  expect(computerOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows')
  expect(computerOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('mac')
  expect(computerOs('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux')
})
