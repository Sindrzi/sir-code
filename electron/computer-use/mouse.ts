import net from "node:net"
import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const daemonScript = path.join(here, "cursor-daemon.ps1")
const PORT = 57332

let chain: Promise<unknown> = Promise.resolve()

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function tryConnect(): Promise<net.Socket | null> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: PORT })
    socket.setTimeout(1500)
    socket.once("connect", () => {
      socket.setTimeout(0)
      resolve(socket)
    })
    socket.once("error", () => resolve(null))
    socket.once("timeout", () => {
      socket.destroy()
      resolve(null)
    })
  })
}

async function isDaemonUp(): Promise<boolean> {
  const socket = await tryConnect()
  if (!socket) return false
  socket.destroy()
  return true
}

async function ensureDaemon(): Promise<void> {
  if (process.platform !== "win32") throw new Error("computer_use is only supported on Windows")
  if (await isDaemonUp()) return
  spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", daemonScript, "-Port", String(PORT)],
    { stdio: "ignore", windowsHide: true },
  ).unref()
  for (let i = 0; i < 120; i++) {
    await sleep(500)
    if (await isDaemonUp()) return
  }
  throw new Error("nie udało się uruchomić demona kursora agenta (cursor-daemon.ps1)")
}

async function send(command: string, timeoutMs: number): Promise<string> {
  const socket = await tryConnect()
  if (!socket) throw new Error("brak połączenia z demonem kursora agenta")
  return new Promise((resolve, reject) => {
    let data = ""
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error(`brak odpowiedzi od kursora po ${timeoutMs} ms`))
    }, timeoutMs)
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8")
      const nl = data.indexOf("\n")
      if (nl >= 0) {
        clearTimeout(timer)
        const line = data.slice(0, nl).trim()
        socket.destroy()
        if (line.startsWith("err")) reject(new Error(line.slice(3).trim()))
        else resolve(line)
      }
    })
    socket.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    socket.write(`${command}\n`)
  })
}

/** Send one command to the persistent agent-cursor daemon (serialized, one at a time). */
export function mouseCommand(command: string, timeoutMs = 30_000): Promise<string> {
  const run = chain.then(async () => {
    await ensureDaemon()
    return send(command, timeoutMs)
  })
  chain = run.catch(() => undefined)
  return run
}

/** Same transport, but the daemon answers with a JSON payload (UI Automation commands). */
export async function uiCommand(command: string, timeoutMs = 60_000): Promise<any> {
  const line = await mouseCommand(command, timeoutMs)
  let parsed: any
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new Error(`nieoczekiwana odpowiedź demona: ${line.slice(0, 200)}`)
  }
  if (!parsed.ok) throw new Error(parsed.error ?? "błąd UI Automation")
  return parsed
}

/** Query the daemon's computer-use mode ("normal" when it cannot be reached). */
export async function modeStatus(): Promise<string> {
  try {
    const line = await mouseCommand("mode", 5000)
    const m = /mode=(\w+)/.exec(line)
    return m ? m[1] : "normal"
  } catch {
    return "normal"
  }
}

/** Enable/disable computer-use mode. Returns the resulting mode. */
export async function setComputerUseMode(on: boolean): Promise<string> {
  const line = await mouseCommand(`mode ${on ? "on" : "off"}`, 8000)
  const m = /mode=(\w+)/.exec(line)
  return m ? m[1] : "normal"
}

/** Throws a clear permission error when computer-use mode is off. */
export async function requireComputerUse(what: string): Promise<void> {
  const mode = await modeStatus()
  if (mode !== "computer") {
    throw new Error(
      `BRAK UPRAWNIEŃ: tryb 'computer use' jest wyłączony, więc ${what} jest zablokowane. ` +
        `Włącz go przez computer_use_mode { action: "on" } — na ekranie pojawi się wtedy informacja, że agent używa komputera — i powtórz akcję.`,
    )
  }
}

export function b64(value: string | undefined): string {
  if (!value) return "-"
  return Buffer.from(value, "utf8").toString("base64")
}

/**
 * Fire-and-forget: tell the daemon that the agent is working so the glow border
 * shows up ("Komputerem steruje Sir Code"). Never starts the daemon and
 * never throws — if it is not running, there is simply no border.
 */
export function notifyActivity(label?: string): void {
  try {
    const socket = net.connect({ host: "127.0.0.1", port: PORT })
    socket.setTimeout(800)
    socket.on("connect", () => {
      socket.write(`activity ${label ? b64(label) : "-"}\n`)
      socket.end()
    })
    socket.on("error", () => socket.destroy())
    socket.on("timeout", () => socket.destroy())
  } catch {
    /* ignore */
  }
}
