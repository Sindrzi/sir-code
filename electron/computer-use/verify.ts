import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { callBridge } from "./bridge.js"
import { pythonExecutable, runOcr } from "./ocr.js"

const here = path.dirname(fileURLToPath(import.meta.url))
const ocrScript = path.join(here, "ocr.py")

/** Last capture per region key — powers the "did it change?" check without images. */
const lastCaptures = new Map<string, { path: string; region?: string }>()

export interface CheckResult {
  ok: boolean
  message: string
  data?: any
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function capture(target: string, opts: { window?: string; monitor?: number } = {}) {
  return callBridge<any>({ command: "screenshot", target, monitor: opts.monitor, window: opts.window, cursor: false })
}

function runPython(args: string[]): any {
  const res = spawnSync(pythonExecutable(), [ocrScript, ...args], {
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  })
  const out = (res.stdout ?? "").trim()
  if (!out) throw new Error(`verify: python zwrócił nic${res.stderr ? ": " + res.stderr.slice(-300) : ""}`)
  const parsed = JSON.parse(out)
  if (!parsed.ok) throw new Error(parsed.error ?? "verify failed")
  return parsed
}

function regionInImage(region: string | undefined, bx: number, by: number): string | undefined {
  if (!region) return undefined
  const p = String(region).split(",").map((v) => Number(v.trim()))
  if (p.length !== 4 || !p.every((n) => Number.isFinite(n))) return undefined
  return [p[0] - bx, p[1] - by, p[2], p[3]].join(",")
}

/** Read one pixel's colour (cheap, no OCR, no image). */
export function checkPixel(x: number, y: number, target: string, opts: { window?: string; monitor?: number } = {}): CheckResult {
  const shot = capture(target, opts)
  const bx = shot?.bounds?.x ?? 0
  const by = shot?.bounds?.y ?? 0
  const p = runPython([`--image=${shot.path}`, `--pixel=${x},${y}`, `--offset=${bx},${by}`])
  return { ok: true, message: `piksel (${x},${y}) = ${p.pixel.hex}`, data: p.pixel }
}

/** Compare the current view with the previous one (per key) — where and how much changed. */
export function checkChanged(key: string, target: string, region: string | undefined, opts: { window?: string; monitor?: number } = {}): CheckResult {
  const shot = capture(target, opts)
  const bx = shot?.bounds?.x ?? 0
  const by = shot?.bounds?.y ?? 0
  const regionArg = regionInImage(region, bx, by)
  const args = [`--image=${shot.path}`, `--offset=${bx},${by}`]
  if (regionArg) args.push(`--region=${regionArg}`)
  const prev = lastCaptures.get(key)
  let message = "zapisano stan odniesienia (pierwsze wywołanie — brak porównania)"
  let data: any = null
  if (prev) {
    args.push(`--diff-against=${prev.path}`)
    if (prev.region) args.push(`--diff-region=${prev.region}`)
    const d = runPython(args)
    data = d
    message =
      d.changed_px > 0
        ? `zmiana: ${d.changed_pct}% (${d.changed_px} px)${d.bbox ? `, obszar (${d.bbox.join(",")})` : ""}`
        : "brak zmian (0 px)"
  }
  lastCaptures.set(key, { path: shot.path, region: regionArg })
  return { ok: true, message, data }
}

/** Is this text visible (or absent)? Uses OCR on a window/region only. */
export function checkText(text: string, target: string, region: string | undefined, opts: { window?: string; monitor?: number } = {}, absent = false): CheckResult {
  const shot = capture(target, opts)
  const bx = shot?.bounds?.x ?? 0
  const by = shot?.bounds?.y ?? 0
  const regionArg = regionInImage(region, bx, by)
  const res = runOcr({ image: shot.path, region: regionArg, offset: `${bx},${by}` })
  const q = String(text).trim().toLowerCase()
  const hit = (res.items ?? []).find((it) => String(it.text).toLowerCase().includes(q))
  if (absent) {
    return hit
      ? { ok: false, message: `"${text}" nadal widoczne @ (${hit.screen_center.join(",")})`, data: hit }
      : { ok: true, message: `"${text}" zniknęło ✓`, data: { count: res.count } }
  }
  return hit
    ? { ok: true, message: `"${hit.text}" znalezione @ (${hit.screen_center.join(",")}) [${hit.conf}]`, data: hit }
    : { ok: false, message: `"${text}" NIE znalezione (${res.count} elementów na ekranie)`, data: { count: res.count } }
}

/** Window state: does it exist / is it in front / what is its rect? */
export function checkWindow(spec: string): CheckResult {
  try {
    const info = callBridge<any>({ command: "resolve", window: spec })
    const w = info ?? {}
    return {
      ok: true,
      message: `okno "${w.title}" [${w.x},${w.y} ${w.w}x${w.h}]${w.focused ? " FOCUSED" : ""}`,
      data: w,
    }
  } catch (e: any) {
    return { ok: false, message: `brak okna "${spec}" (${String(e?.message ?? e).slice(0, 120)})` }
  }
}

/** Poll a check until it passes (UIs are async) or the timeout expires. */
export async function pollCheck(fn: () => CheckResult, timeoutMs: number, intervalMs = 500): Promise<CheckResult> {
  const t0 = Date.now()
  let last: CheckResult = { ok: false, message: "brak próby" }
  for (;;) {
    try {
      last = fn()
    } catch (e: any) {
      last = { ok: false, message: `błąd sprawdzania: ${String(e?.message ?? e).slice(0, 160)}` }
    }
    if (last.ok) return last
    if (Date.now() - t0 >= timeoutMs) return last
    await sleep(intervalMs)
  }
}

/** Run one `expect` step (used inside macros). */
export async function runExpect(step: any, defaults: { window?: string }): Promise<CheckResult> {
  const target = step.target ?? (step.window ?? defaults.window ? "window" : "screen")
  const win = step.window ?? (target === "window" ? defaults.window : undefined)
  const opts = { window: win, monitor: step.monitor }
  const timeout = Math.max(0, Number(step.timeout_ms ?? 3000))
  if (step.title !== undefined) return pollCheck(() => checkWindow(String(step.title)), timeout)
  if (step.window_spec !== undefined) return pollCheck(() => checkWindow(String(step.window_spec)), timeout)
  if (step.pixel !== undefined) {
    const [x, y] = String(step.pixel).split(",").map((v) => Number(v.trim()))
    return pollCheck(() => checkPixel(x, y, target, opts), timeout)
  }
  if (step.changed !== undefined) {
    const key = String(step.key ?? `${target}:${win ?? ""}:${step.region ?? "all"}`)
    return pollCheck(() => checkChanged(key, target, step.region, opts), timeout)
  }
  if (step.text !== undefined) {
    const absent = step.absent === true
    return pollCheck(() => checkText(String(step.text), target, step.region, opts, absent), timeout)
  }
  return { ok: false, message: "expect: podaj text / title / pixel / changed" }
}
