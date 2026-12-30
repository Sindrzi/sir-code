import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { callBridge } from "./bridge.js"
import { b64 } from "./mouse.js"
import { findOcrItem, runOcr } from "./ocr.js"

const here = path.dirname(fileURLToPath(import.meta.url))
export const MACROS_FILE = path.join(here, "macros.json")

export type Step = Record<string, any>

export interface Macro {
  name: string
  description?: string
  created: string
  updated?: string
  uses?: number
  script: string
  steps: Step[]
}

// ---------------------------------------------------------------------------
// recorder — captures the steps the agent actually performs
// ---------------------------------------------------------------------------
let recording: { steps: Step[]; started: number } | null = null

export function recordStart(): void {
  recording = { steps: [], started: Date.now() }
}
export function recordStop(): Step[] | null {
  const steps = recording?.steps ?? null
  recording = null
  return steps
}
export function recordActive(): boolean {
  return recording !== null
}
export function recordedSteps(): Step[] {
  return recording?.steps ?? []
}
/** Append one performed action to the recording (no-op when not recording). */
export function recordStep(step: Step): void {
  if (!recording) return
  const last = recording.steps[recording.steps.length - 1]
  if (last && step.do === "type" && last.do === "type" && typeof last.text === "string" && typeof step.text === "string") {
    last.text += step.text // merge consecutive typing into one readable step
    return
  }
  recording.steps.push(step)
}

// ---------------------------------------------------------------------------
// storage (macros.json next to the plugin)
// ---------------------------------------------------------------------------
type MacroFile = { version: number; macros: Record<string, Macro> }

export function loadMacros(): MacroFile {
  try {
    const raw = fs.readFileSync(MACROS_FILE, "utf8")
    const data = JSON.parse(raw) as MacroFile
    if (data && typeof data === "object" && data.macros) return data
  } catch {
    /* no file yet */
  }
  return { version: 1, macros: {} }
}

function writeMacros(data: MacroFile): void {
  fs.writeFileSync(MACROS_FILE, JSON.stringify(data, null, 1), "utf8")
}

export function getMacro(name: string): Macro | undefined {
  return loadMacros().macros[name]
}

export function listMacros(): Macro[] {
  return Object.values(loadMacros().macros).sort((a, b) => String(a.name).localeCompare(String(b.name)))
}

export function saveMacro(name: string, steps: Step[], description?: string, script?: string): Macro {
  const data = loadMacros()
  const built = script ?? buildScriptLines(steps).lines.join("\n")
  const existing = data.macros[name]
  const macro: Macro = {
    name,
    description: description ?? existing?.description,
    created: existing?.created ?? new Date().toISOString(),
    updated: new Date().toISOString(),
    uses: existing?.uses ?? 0,
    script: built,
    steps,
  }
  data.macros[name] = macro
  writeMacros(data)
  return macro
}

export function deleteMacro(name: string): boolean {
  const data = loadMacros()
  if (!data.macros[name]) return false
  delete data.macros[name]
  writeMacros(data)
  return true
}

export function touchMacro(name: string): void {
  try {
    const data = loadMacros()
    const m = data.macros[name]
    if (!m) return
    m.uses = (m.uses ?? 0) + 1
    writeMacros(data)
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// steps -> daemon script lines
// ---------------------------------------------------------------------------
export interface BuildResult {
  lines: string[]
  notes: string[]
  errors: string[]
}

export function estimateTimeoutMs(steps: Step[], gap?: number): number {
  let ms = 20_000
  for (const s of steps ?? []) {
    const a = String(s?.do ?? s?.action ?? "").toLowerCase()
    if (a === "wait") ms += Math.max(0, Number(s?.ms ?? s?.duration ?? 0))
    else if (a === "type" || a === "text") ms += String(s?.text ?? "").length * 35 + 1500
    else if (a === "paste") ms += 3000
    else if (a === "ocr" || a === "click_text") ms += 12_000
    else if (a === "expect") ms += Math.min(8000, Number(s?.timeout_ms ?? 3000)) + 7000
    else if (a === "focus" || a === "raise" || a === "win" || a === "untop") ms += 2500
    else if (a === "maxtime") ms += 0
    else ms += 1500
  }
  ms += Math.max(0, Number(gap ?? 80)) * (steps?.length ?? 0)
  return Math.max(30_000, Math.min(900_000, ms))
}

export function buildScriptLines(steps: Step[], opts: { gap?: number; window?: string } = {}): BuildResult {
  const resolveWin = (w: string): number => {
    const r = callBridge<{ id: number }>({ command: "resolve", window: w })
    return Number(r.id)
  }
  const num = (v: any, name: string, act: string): number => {
    const n = Number(v)
    if (!Number.isFinite(n)) throw new Error(`script (${act}): brak lub niepoprawne '${name}'`)
    return Math.round(n)
  }
  const lines: string[] = []
  const notes: string[] = []
  const errors: string[] = []
  let ocrCache: any = null

  const readScreen = (s: any): any => {
    const winSpec = s.window ?? (s.target === "window" ? opts.window : undefined)
    if (winSpec) {
      const info = callBridge<any>({ command: "resolve", window: String(winSpec) })
      const bx = Number(info?.x ?? 0) - 8
      const by = Number(info?.y ?? 0) - 8
      const bw = Number(info?.w ?? 0) + 16
      const bh = Number(info?.h ?? 0) + 16
      let region: string | undefined = `0,0,${bw},${bh}`
      if (s.region) {
        const p = String(s.region).split(",").map((v: string) => Number(v.trim()))
        if (p.length === 4 && p.every((n: number) => Number.isFinite(n))) region = [p[0] - bx, p[1] - by, p[2], p[3]].join(",")
      }
      const shot = callBridge<any>({ command: "screenshot", target: "screen", cursor: false })
      const res = runOcr({ image: shot.path, region, offset: `${bx},${by}`, fast: s.fast === true, minConf: s.min_conf })
      return { ...res, occluded: false, winSpec: String(winSpec), winRect: { x: bx, y: by, w: bw, h: bh } }
    }
    const target = s.target ?? "screen"
    const shot = callBridge<any>({ command: "screenshot", target, monitor: s.monitor, cursor: false })
    const bx = shot?.bounds?.x ?? 0
    const by = shot?.bounds?.y ?? 0
    let region: string | undefined
    if (s.region) {
      const p = String(s.region).split(",").map((v: string) => Number(v.trim()))
      if (p.length === 4 && p.every((n: number) => Number.isFinite(n))) region = [p[0] - bx, p[1] - by, p[2], p[3]].join(",")
    }
    const res = runOcr({ image: shot.path, region, offset: `${bx},${by}`, fast: s.fast === true, minConf: s.min_conf })
    return { ...res, occluded: shot?.occluded === true }
  }

  if (opts.gap) lines.push(`gap ${num(opts.gap, "gap", "gap")}`)
  if (opts.window) lines.push(`win ${resolveWin(String(opts.window))}`)

  for (const raw of steps) {
    const s = raw ?? {}
    const act = String(s.do ?? s.action ?? "").toLowerCase()
    switch (act) {
      case "move":
        lines.push(`move ${num(s.x, "x", act)} ${num(s.y, "y", act)} ${s.duration ? num(s.duration, "duration", act) : 0}${s.mode === "real" ? " real" : ""}`)
        break
      case "click":
      case "dclick":
        lines.push(
          `${act} ${num(s.x, "x", act)} ${num(s.y, "y", act)} ${s.button ?? "left"} ${s.mode === "real" ? "real" : "messages"}${s.duration ? ` ${num(s.duration, "duration", act)}` : ""}`,
        )
        break
      case "click_text": {
        const q = String(s.text ?? "").trim()
        if (!q) throw new Error("click_text: podaj 'text'")
        if (!ocrCache || s.refresh === true) ocrCache = readScreen(s)
        const list = ocrCache?.items ?? []
        const norm = (t: string) => String(t).toLowerCase().replace(/\s+/g, " ").trim()
        const nth = Math.max(1, Number(s.nth ?? 1))
        const exacts = list.filter((it: any) => norm(it.text) === norm(q))
        const item = exacts.length >= nth ? exacts[nth - 1] : findOcrItem(list, q)
        if (!item) {
          errors.push(`click_text: nie znaleziono "${q}"`)
          notes.push(`click_text "${q}" → NIE ZNALEZIONO`)
          break
        }
        const [ix, iy] = item.screen_center
        let x = ix
        let y = iy
        if (ocrCache?.winSpec && ocrCache?.winRect) {
          try {
            const now = callBridge<any>({ command: "resolve", window: ocrCache.winSpec })
            const dx = Number(now?.x ?? ocrCache.winRect.x) - ocrCache.winRect.x
            const dy = Number(now?.y ?? ocrCache.winRect.y) - ocrCache.winRect.y
            x = ix + dx
            y = iy + dy
            if (dx !== 0 || dy !== 0) notes.push(`click_text: okno przesunięte o (${dx},${dy}) — koryguję`)
          } catch {
            /* keep */
          }
        }
        lines.push(`click ${x} ${y} ${s.button ?? "left"} ${s.mode === "messages" ? "messages" : "real"}${s.duration ? ` ${num(s.duration, "duration", act)}` : ""}`)
        notes.push(`click_text "${item.text}" → (${x},${y})  [conf ${item.conf}]`)
        break
      }
      case "ocr": {
        ocrCache = readScreen(s)
        const texts = (ocrCache?.items ?? []).slice(0, 12).map((it: any) => `"${it.text}" @ (${it.screen_center[0]},${it.screen_center[1]})`)
        notes.push(
          `ocr: ${ocrCache?.count ?? 0} elementów${ocrCache?.occluded ? "  [UWAGA: okno zasłonięte — OCR widzi to, co jest na wierzchu!]" : ""}; np. ${texts.join(" · ")}`,
        )
        break
      }
      case "drag":
        lines.push(
          `drag ${num(s.x, "x", act)} ${num(s.y, "y", act)} ${num(s.to_x, "to_x", act)} ${num(s.to_y, "to_y", act)} ${s.button ?? "left"} ${s.duration ? num(s.duration, "duration", act) : 0} ${s.mode === "messages" ? "messages" : "real"}`,
        )
        break
      case "draw": {
        const pts = Array.isArray(s.points) ? s.points : []
        if (pts.length < 2) throw new Error("draw: podaj 'points' (min. 2 punkty)")
        const flat: string[] = []
        for (const p of pts) {
          const px = Array.isArray(p) ? p[0] : p?.x
          const py = Array.isArray(p) ? p[1] : p?.y
          if (px === undefined || py === undefined) throw new Error("draw: każdy punkt musi mieć x i y")
          flat.push(String(Math.round(Number(px))), String(Math.round(Number(py))))
        }
        lines.push(`draw ${flat.join(" ")}`)
        break
      }
      case "type":
        lines.push(`type ${b64(String(s.text ?? ""))}`)
        break
      case "text":
        lines.push(`text ${b64(String(s.text ?? ""))}`)
        break
      case "paste": {
        const text = String(s.text ?? "")
        if (!text) throw new Error("paste: podaj 'text'")
        callBridge({ command: "clipboard_set", text })
        lines.push(`keys ctrl+v`)
        notes.push(`paste: ${text.length} znaków przez schowek`)
        break
      }
      case "keys":
        lines.push(`keys ${String(s.key ?? s.keys ?? "")}`)
        break
      case "keyp":
        lines.push(`keyp ${String(s.key ?? "")}`)
        break
      case "wait":
        lines.push(`wait ${num(s.ms ?? s.duration, "ms", act)}`)
        break
      case "chardelay":
        lines.push(`chardelay ${num(s.ms ?? s.chardelay, "ms", act)}`)
        break
      case "focus":
        lines.push(`focus ${resolveWin(String(s.window))}`)
        break
      case "win":
        lines.push(`win ${resolveWin(String(s.window))}`)
        break
      case "scroll":
        lines.push(`scroll ${num(s.amount ?? -1, "amount", act)}`)
        break
      case "down":
      case "up":
        lines.push(`${act} ${s.button ?? "left"} ${s.mode === "real" ? "real" : "messages"}`)
        break
      case "gap":
        lines.push(`gap ${num(s.ms ?? s.gap, "ms", act)}`)
        break
      case "note":
        notes.push(`note: ${String(s.text ?? "")}`)
        break
      default:
        throw new Error(
          `script: nieznany krok '${act}' (dozwolone: move, click, dclick, click_text, drag, draw, type, text, paste, keys, keyp, wait, chardelay, focus, win, scroll, down, up, gap, ocr, note)`,
        )
    }
  }
  return { lines, notes, errors }
}
