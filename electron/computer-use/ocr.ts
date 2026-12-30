import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const script = path.join(here, "ocr.py")

/** The project-local venv when it exists, so OCR works without global packages. */
export function pythonExecutable(): string {
  if (process.env.SIRCODE_PYTHON) return process.env.SIRCODE_PYTHON
  const venv = path.join(here, ".venv", "Scripts", "python.exe")
  return existsSync(venv) ? venv : "python"
}

export interface OcrItem {
  text: string
  conf: number
  rect: number[]
  screen_rect: number[]
  screen_center: number[]
  h?: number
  lang?: string
  style?: { bold?: boolean; italic?: boolean }
}

export interface OcrResult {
  ok: boolean
  error?: string | null
  image?: { w: number; h: number; offset: number[] }
  model?: string
  device?: string
  ms?: { load: number; ocr: number; total: number }
  languages?: Record<string, number>
  count?: number
  items?: OcrItem[]
  lines?: { text: string; y: number }[]
  tables?: { markdown: string; rows: number; cols: number }[]
  markdown?: string
  text?: string
  ui?: { id: number; text: string; screen: number[]; conf: number }[]
}

export interface OcrOptions {
  image: string
  region?: string
  offset?: string
  fast?: boolean
  cuda?: boolean
  minConf?: number
  textScore?: number
  boxThresh?: number
  maxItems?: number
  timeoutMs?: number
}

/** Run the local OCR engine (RapidOCR / PP-OCRv6 ONNX) on a PNG. */
export function runOcr(opts: OcrOptions): OcrResult {
  if (process.platform !== "win32") throw new Error("computer_use is only supported on Windows")

  const args = [script, "--image", opts.image]
  if (opts.region) args.push(`--region=${opts.region}`)
  if (opts.offset) args.push(`--offset=${opts.offset}`)
  if (opts.fast) args.push("--fast")
  if (opts.cuda) args.push("--cuda")
  if (opts.minConf !== undefined) args.push("--min-conf", String(opts.minConf))
  if (opts.textScore !== undefined) args.push("--text-score", String(opts.textScore))
  if (opts.boxThresh !== undefined) args.push("--box-thresh", String(opts.boxThresh))
  if (opts.maxItems !== undefined) args.push("--max-items", String(opts.maxItems))

  const result = spawnSync(pythonExecutable(), args, {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 240_000,
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024,
  })

  if (result.error) throw new Error(`failed to run the OCR engine: ${result.error.message}`)
  const stdout = (result.stdout ?? "").trim()
  if (!stdout) {
    const stderr = (result.stderr ?? "").trim()
    throw new Error(`the OCR engine returned no output${stderr ? `: ${stderr.slice(-400)}` : ""}`)
  }

  let parsed: OcrResult
  try {
    parsed = JSON.parse(stdout) as OcrResult
  } catch {
    throw new Error(`the OCR engine returned invalid JSON: ${stdout.slice(0, 300)}`)
  }
  if (!parsed.ok) throw new Error(parsed.error ?? "OCR failed")
  return parsed
}

/** Best match for a text query among OCR items (exact > prefix > whole word > substring > fuzzy). */
export function findOcrItem(items: OcrItem[] | undefined, query: string): OcrItem | undefined {
  const list = items ?? []
  const q = query.trim().toLowerCase()
  if (!q) return undefined
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim()
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const byLength = (a: OcrItem, b: OcrItem) => norm(a.text).length - norm(b.text).length

  // 1. exact
  const exact = list.filter((i) => norm(i.text) === q).sort(byLength)
  if (exact.length) return exact[0]
  // 2. prefix ending on a word boundary ("Zapisz" -> "Zapisz jako")
  const prefix = list
    .filter((i) => {
      const t = norm(i.text)
      return t.startsWith(q) && (t.length === q.length || /[\s:.,;!?()\-–—/\\]/.test(t[q.length] ?? " "))
    })
    .sort(byLength)
  if (prefix.length) return prefix[0]
  // 3. whole word somewhere in the text ("Plik" matches "Plik Edytuj", NOT "aplikacja")
  const wordRe = new RegExp("(^|[^\\p{L}\\p{N}])" + escapeRe(q) + "([^\\p{L}\\p{N}]|$)", "u")
  const word = list.filter((i) => wordRe.test(norm(i.text))).sort(byLength)
  if (word.length) return word[0]
  // 4. loose substring (shortest first)
  const sub = list.filter((i) => norm(i.text).includes(q)).sort(byLength)
  if (sub.length) return sub[0]
  // 5. letter-overlap score (handles OCR slips like "Zapisz" vs "Zap1sz"); strict on purpose
  let best: OcrItem | undefined
  let bestScore = 0
  for (const i of list) {
    const t = norm(i.text)
    if (Math.abs(t.length - q.length) > Math.max(2, Math.round(q.length * 0.35))) continue
    let common = 0
    for (const ch of new Set(q)) if (t.includes(ch)) common++
    const score = common / Math.max(1, new Set(q).size)
    if (score >= 0.9 && score > bestScore) {
      bestScore = score
      best = i
    }
  }
  return best
}
