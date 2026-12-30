import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const script = path.join(here, "bridge.ps1")

export interface BridgeError extends Error {
  candidates?: unknown[]
}

/** Run one command through the PowerShell bridge and return its data payload. */
export function callBridge<T = any>(payload: Record<string, unknown>): T {
  if (process.platform !== "win32") {
    throw new Error("computer_use is only supported on Windows")
  }

  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
    {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    },
  )

  if (result.error) throw new Error(`failed to run the PowerShell bridge: ${result.error.message}`)
  const stdout = (result.stdout ?? "").trim()
  if (!stdout) {
    const stderr = (result.stderr ?? "").trim()
    throw new Error(`the PowerShell bridge returned no output${stderr ? `: ${stderr.slice(0, 500)}` : ""}`)
  }

  let parsed: any
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new Error(`the PowerShell bridge returned invalid JSON: ${stdout.slice(0, 300)}`)
  }

  if (!parsed?.ok) {
    const error = new Error(parsed?.error ?? "bridge error") as BridgeError
    if (Array.isArray(parsed?.candidates)) error.candidates = parsed.candidates
    throw error
  }
  return parsed.data as T
}

export function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value === null || value === undefined) return []
  return Array.isArray(value) ? value : [value]
}
