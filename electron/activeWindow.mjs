// Which window is in front, asked of each system in its own way. No permission
// is needed for this on any of them, and nothing has to be installed.

import { spawn } from 'node:child_process'

import { activeX11Window } from './x11.mjs'

const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class SirCodeWindow {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
'@
$handle = [SirCodeWindow]::GetForegroundWindow()
$buffer = New-Object System.Text.StringBuilder 1024
[void][SirCodeWindow]::GetWindowText($handle, $buffer, $buffer.Capacity)
$procId = [uint32]0
[void][SirCodeWindow]::GetWindowThreadProcessId($handle, [ref]$procId)
$proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
[pscustomobject]@{
  title = $buffer.ToString()
  process = if ($proc) { $proc.ProcessName } else { '' }
  pid = [int]$procId
  handle = $handle.ToInt64()
} | ConvertTo-Json -Compress
`

// The list runs from front to back; layer 0 holds the windows of applications,
// the menu bar and the Dock are above it.
const MAC_SCRIPT = `
ObjC.import('AppKit')
ObjC.import('CoreGraphics')
const front = $.NSWorkspace.sharedWorkspace.frontmostApplication
const pid = Number(front.processIdentifier)
const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || []
const own = list.filter((item) => item.kCGWindowOwnerPID === pid && item.kCGWindowLayer === 0 && item.kCGWindowAlpha !== 0)
const found = own.find((item) => item.kCGWindowBounds.Width > 60 && item.kCGWindowBounds.Height > 60) || own[0]
JSON.stringify({ title: (found && found.kCGWindowName) || '', process: ObjC.unwrap(front.localizedName) || '', pid, handle: found ? found.kCGWindowNumber : 0 })
`

const COMMANDS = {
  win32: ['powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WINDOWS_SCRIPT]],
  darwin: ['/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_SCRIPT]],
}

/** The JSON a system's own script prints, or null. The first PowerShell after a start of Windows can take six seconds. */
const asked = ([command, args], timeoutMs = 20_000) =>
  new Promise((resolve) => {
    let output = ''
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => {
      child.kill()
      resolve(null)
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (output.length < 12_000) output += chunk
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', () => {
      clearTimeout(timer)
      try {
        const data = JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))
        resolve({ id: Number(data.handle) || 0, title: String(data.title ?? ''), process: String(data.process ?? ''), pid: Number(data.pid) || 0 })
      } catch {
        resolve(null)
      }
    })
  })

/** `{ id, title, process, pid }` of the window in front, or null when it is not known. */
export async function activeWindowInfo(platform = process.platform) {
  if (COMMANDS[platform]) return asked(COMMANDS[platform])
  return activeX11Window().catch(() => null)
}

/** On Wayland no app may see another one's windows. */
export const isWayland = (env = process.env, platform = process.platform) => platform === 'linux' && (env.XDG_SESSION_TYPE === 'wayland' || (env.XDG_SESSION_TYPE !== 'x11' && Boolean(env.WAYLAND_DISPLAY)))
