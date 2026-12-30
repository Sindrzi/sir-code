// electron/computer-use/tools.ts
import path6 from "node:path";
import { pathToFileURL } from "node:url";

// electron/computer-use/bridge.ts
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
var here = path.dirname(fileURLToPath(import.meta.url));
var script = path.join(here, "bridge.ps1");
function callBridge(payload) {
  if (process.platform !== "win32") {
    throw new Error("computer_use is only supported on Windows");
  }
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 60000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024
  });
  if (result.error)
    throw new Error(`failed to run the PowerShell bridge: ${result.error.message}`);
  const stdout = (result.stdout ?? "").trim();
  if (!stdout) {
    const stderr = (result.stderr ?? "").trim();
    throw new Error(`the PowerShell bridge returned no output${stderr ? `: ${stderr.slice(0, 500)}` : ""}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`the PowerShell bridge returned invalid JSON: ${stdout.slice(0, 300)}`);
  }
  if (!parsed?.ok) {
    const error = new Error(parsed?.error ?? "bridge error");
    if (Array.isArray(parsed?.candidates))
      error.candidates = parsed.candidates;
    throw error;
  }
  return parsed.data;
}
function asArray(value) {
  if (value === null || value === undefined)
    return [];
  return Array.isArray(value) ? value : [value];
}

// electron/computer-use/mouse.ts
import net from "node:net";
import { spawn } from "node:child_process";
import path2 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var here2 = path2.dirname(fileURLToPath2(import.meta.url));
var daemonScript = path2.join(here2, "cursor-daemon.ps1");
var PORT = 57332;
var chain = Promise.resolve();
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function tryConnect() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: PORT });
    socket.setTimeout(1500);
    socket.once("connect", () => {
      socket.setTimeout(0);
      resolve(socket);
    });
    socket.once("error", () => resolve(null));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(null);
    });
  });
}
async function isDaemonUp() {
  const socket = await tryConnect();
  if (!socket)
    return false;
  socket.destroy();
  return true;
}
async function ensureDaemon() {
  if (process.platform !== "win32")
    throw new Error("computer_use is only supported on Windows");
  if (await isDaemonUp())
    return;
  spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", daemonScript, "-Port", String(PORT)], { stdio: "ignore", windowsHide: true }).unref();
  for (let i = 0;i < 120; i++) {
    await sleep(500);
    if (await isDaemonUp())
      return;
  }
  throw new Error("nie udało się uruchomić demona kursora agenta (cursor-daemon.ps1)");
}
async function send(command, timeoutMs) {
  const socket = await tryConnect();
  if (!socket)
    throw new Error("brak połączenia z demonem kursora agenta");
  return new Promise((resolve, reject) => {
    let data = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`brak odpowiedzi od kursora po ${timeoutMs} ms`));
    }, timeoutMs);
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      const nl = data.indexOf(`
`);
      if (nl >= 0) {
        clearTimeout(timer);
        const line = data.slice(0, nl).trim();
        socket.destroy();
        if (line.startsWith("err"))
          reject(new Error(line.slice(3).trim()));
        else
          resolve(line);
      }
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.write(`${command}
`);
  });
}
function mouseCommand(command, timeoutMs = 30000) {
  const run = chain.then(async () => {
    await ensureDaemon();
    return send(command, timeoutMs);
  });
  chain = run.catch(() => {
    return;
  });
  return run;
}
async function uiCommand(command, timeoutMs = 60000) {
  const line = await mouseCommand(command, timeoutMs);
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error(`nieoczekiwana odpowiedź demona: ${line.slice(0, 200)}`);
  }
  if (!parsed.ok)
    throw new Error(parsed.error ?? "błąd UI Automation");
  return parsed;
}
async function modeStatus() {
  try {
    const line = await mouseCommand("mode", 5000);
    const m = /mode=(\w+)/.exec(line);
    return m ? m[1] : "normal";
  } catch {
    return "normal";
  }
}
async function setComputerUseMode(on) {
  const line = await mouseCommand(`mode ${on ? "on" : "off"}`, 8000);
  const m = /mode=(\w+)/.exec(line);
  return m ? m[1] : "normal";
}
async function requireComputerUse(what) {
  const mode = await modeStatus();
  if (mode !== "computer") {
    throw new Error(`BRAK UPRAWNIEŃ: tryb 'computer use' jest wyłączony, więc ${what} jest zablokowane. ` + `Włącz go przez computer_use_mode { action: "on" } — na ekranie pojawi się wtedy informacja, że agent używa komputera — i powtórz akcję.`);
  }
}
function b64(value) {
  if (!value)
    return "-";
  return Buffer.from(value, "utf8").toString("base64");
}
function notifyActivity(label) {
  try {
    const socket = net.connect({ host: "127.0.0.1", port: PORT });
    socket.setTimeout(800);
    socket.on("connect", () => {
      socket.write(`activity ${label ? b64(label) : "-"}
`);
      socket.end();
    });
    socket.on("error", () => socket.destroy());
    socket.on("timeout", () => socket.destroy());
  } catch {}
}

// electron/computer-use/ocr.ts
import { spawnSync as spawnSync2 } from "node:child_process";
import { existsSync } from "node:fs";
import path3 from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";
var here3 = path3.dirname(fileURLToPath3(import.meta.url));
var script2 = path3.join(here3, "ocr.py");
function pythonExecutable() {
  if (process.env.SIRCODE_PYTHON)
    return process.env.SIRCODE_PYTHON;
  const venv = path3.join(here3, ".venv", "Scripts", "python.exe");
  return existsSync(venv) ? venv : "python";
}
function runOcr(opts) {
  if (process.platform !== "win32")
    throw new Error("computer_use is only supported on Windows");
  const args = [script2, "--image", opts.image];
  if (opts.region)
    args.push(`--region=${opts.region}`);
  if (opts.offset)
    args.push(`--offset=${opts.offset}`);
  if (opts.fast)
    args.push("--fast");
  if (opts.cuda)
    args.push("--cuda");
  if (opts.minConf !== undefined)
    args.push("--min-conf", String(opts.minConf));
  if (opts.textScore !== undefined)
    args.push("--text-score", String(opts.textScore));
  if (opts.boxThresh !== undefined)
    args.push("--box-thresh", String(opts.boxThresh));
  if (opts.maxItems !== undefined)
    args.push("--max-items", String(opts.maxItems));
  const result = spawnSync2(pythonExecutable(), args, {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 240000,
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024
  });
  if (result.error)
    throw new Error(`failed to run the OCR engine: ${result.error.message}`);
  const stdout = (result.stdout ?? "").trim();
  if (!stdout) {
    const stderr = (result.stderr ?? "").trim();
    throw new Error(`the OCR engine returned no output${stderr ? `: ${stderr.slice(-400)}` : ""}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`the OCR engine returned invalid JSON: ${stdout.slice(0, 300)}`);
  }
  if (!parsed.ok)
    throw new Error(parsed.error ?? "OCR failed");
  return parsed;
}
function findOcrItem(items, query) {
  const list = items ?? [];
  const q = query.trim().toLowerCase();
  if (!q)
    return;
  const norm = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const byLength = (a, b) => norm(a.text).length - norm(b.text).length;
  const exact = list.filter((i) => norm(i.text) === q).sort(byLength);
  if (exact.length)
    return exact[0];
  const prefix = list.filter((i) => {
    const t = norm(i.text);
    return t.startsWith(q) && (t.length === q.length || /[\s:.,;!?()\-–—/\\]/.test(t[q.length] ?? " "));
  }).sort(byLength);
  if (prefix.length)
    return prefix[0];
  const wordRe = new RegExp("(^|[^\\p{L}\\p{N}])" + escapeRe(q) + "([^\\p{L}\\p{N}]|$)", "u");
  const word = list.filter((i) => wordRe.test(norm(i.text))).sort(byLength);
  if (word.length)
    return word[0];
  const sub = list.filter((i) => norm(i.text).includes(q)).sort(byLength);
  if (sub.length)
    return sub[0];
  let best;
  let bestScore = 0;
  for (const i of list) {
    const t = norm(i.text);
    if (Math.abs(t.length - q.length) > Math.max(2, Math.round(q.length * 0.35)))
      continue;
    let common = 0;
    for (const ch of new Set(q))
      if (t.includes(ch))
        common++;
    const score = common / Math.max(1, new Set(q).size);
    if (score >= 0.9 && score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

// electron/computer-use/macros.ts
import fs from "node:fs";
import path4 from "node:path";
import { fileURLToPath as fileURLToPath4 } from "node:url";
var here4 = path4.dirname(fileURLToPath4(import.meta.url));
var MACROS_FILE = path4.join(here4, "macros.json");
var recording = null;
function recordStart() {
  recording = { steps: [], started: Date.now() };
}
function recordStop() {
  const steps = recording?.steps ?? null;
  recording = null;
  return steps;
}
function recordedSteps() {
  return recording?.steps ?? [];
}
function recordStep(step) {
  if (!recording)
    return;
  const last = recording.steps[recording.steps.length - 1];
  if (last && step.do === "type" && last.do === "type" && typeof last.text === "string" && typeof step.text === "string") {
    last.text += step.text;
    return;
  }
  recording.steps.push(step);
}
function loadMacros() {
  try {
    const raw = fs.readFileSync(MACROS_FILE, "utf8");
    const data = JSON.parse(raw);
    if (data && typeof data === "object" && data.macros)
      return data;
  } catch {}
  return { version: 1, macros: {} };
}
function writeMacros(data) {
  fs.writeFileSync(MACROS_FILE, JSON.stringify(data, null, 1), "utf8");
}
function getMacro(name) {
  return loadMacros().macros[name];
}
function listMacros() {
  return Object.values(loadMacros().macros).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}
function saveMacro(name, steps, description, script3) {
  const data = loadMacros();
  const built = script3 ?? buildScriptLines(steps).lines.join(`
`);
  const existing = data.macros[name];
  const macro = {
    name,
    description: description ?? existing?.description,
    created: existing?.created ?? new Date().toISOString(),
    updated: new Date().toISOString(),
    uses: existing?.uses ?? 0,
    script: built,
    steps
  };
  data.macros[name] = macro;
  writeMacros(data);
  return macro;
}
function deleteMacro(name) {
  const data = loadMacros();
  if (!data.macros[name])
    return false;
  delete data.macros[name];
  writeMacros(data);
  return true;
}
function touchMacro(name) {
  try {
    const data = loadMacros();
    const m = data.macros[name];
    if (!m)
      return;
    m.uses = (m.uses ?? 0) + 1;
    writeMacros(data);
  } catch {}
}
function estimateTimeoutMs(steps, gap) {
  let ms = 20000;
  for (const s of steps ?? []) {
    const a = String(s?.do ?? s?.action ?? "").toLowerCase();
    if (a === "wait")
      ms += Math.max(0, Number(s?.ms ?? s?.duration ?? 0));
    else if (a === "type" || a === "text")
      ms += String(s?.text ?? "").length * 35 + 1500;
    else if (a === "paste")
      ms += 3000;
    else if (a === "ocr" || a === "click_text")
      ms += 12000;
    else if (a === "expect")
      ms += Math.min(8000, Number(s?.timeout_ms ?? 3000)) + 7000;
    else if (a === "focus" || a === "raise" || a === "win" || a === "untop")
      ms += 2500;
    else if (a === "maxtime")
      ms += 0;
    else
      ms += 1500;
  }
  ms += Math.max(0, Number(gap ?? 80)) * (steps?.length ?? 0);
  return Math.max(30000, Math.min(900000, ms));
}
function buildScriptLines(steps, opts = {}) {
  const resolveWin = (w) => {
    const r = callBridge({ command: "resolve", window: w });
    return Number(r.id);
  };
  const num = (v, name, act) => {
    const n = Number(v);
    if (!Number.isFinite(n))
      throw new Error(`script (${act}): brak lub niepoprawne '${name}'`);
    return Math.round(n);
  };
  const lines = [];
  const notes = [];
  const errors = [];
  let ocrCache = null;
  const readScreen = (s) => {
    const winSpec = s.window ?? (s.target === "window" ? opts.window : undefined);
    if (winSpec) {
      const info = callBridge({ command: "resolve", window: String(winSpec) });
      const bx2 = Number(info?.x ?? 0) - 8;
      const by2 = Number(info?.y ?? 0) - 8;
      const bw = Number(info?.w ?? 0) + 16;
      const bh = Number(info?.h ?? 0) + 16;
      let region2 = `0,0,${bw},${bh}`;
      if (s.region) {
        const p = String(s.region).split(",").map((v) => Number(v.trim()));
        if (p.length === 4 && p.every((n) => Number.isFinite(n)))
          region2 = [p[0] - bx2, p[1] - by2, p[2], p[3]].join(",");
      }
      const shot2 = callBridge({ command: "screenshot", target: "screen", cursor: false });
      const res2 = runOcr({ image: shot2.path, region: region2, offset: `${bx2},${by2}`, fast: s.fast === true, minConf: s.min_conf });
      return { ...res2, occluded: false, winSpec: String(winSpec), winRect: { x: bx2, y: by2, w: bw, h: bh } };
    }
    const target = s.target ?? "screen";
    const shot = callBridge({ command: "screenshot", target, monitor: s.monitor, cursor: false });
    const bx = shot?.bounds?.x ?? 0;
    const by = shot?.bounds?.y ?? 0;
    let region;
    if (s.region) {
      const p = String(s.region).split(",").map((v) => Number(v.trim()));
      if (p.length === 4 && p.every((n) => Number.isFinite(n)))
        region = [p[0] - bx, p[1] - by, p[2], p[3]].join(",");
    }
    const res = runOcr({ image: shot.path, region, offset: `${bx},${by}`, fast: s.fast === true, minConf: s.min_conf });
    return { ...res, occluded: shot?.occluded === true };
  };
  if (opts.gap)
    lines.push(`gap ${num(opts.gap, "gap", "gap")}`);
  if (opts.window)
    lines.push(`win ${resolveWin(String(opts.window))}`);
  for (const raw of steps) {
    const s = raw ?? {};
    const act = String(s.do ?? s.action ?? "").toLowerCase();
    switch (act) {
      case "move":
        lines.push(`move ${num(s.x, "x", act)} ${num(s.y, "y", act)} ${s.duration ? num(s.duration, "duration", act) : 0}${s.mode === "real" ? " real" : ""}`);
        break;
      case "click":
      case "dclick":
        lines.push(`${act} ${num(s.x, "x", act)} ${num(s.y, "y", act)} ${s.button ?? "left"} ${s.mode === "real" ? "real" : "messages"}${s.duration ? ` ${num(s.duration, "duration", act)}` : ""}`);
        break;
      case "click_text": {
        const q = String(s.text ?? "").trim();
        if (!q)
          throw new Error("click_text: podaj 'text'");
        if (!ocrCache || s.refresh === true)
          ocrCache = readScreen(s);
        const list = ocrCache?.items ?? [];
        const norm = (t) => String(t).toLowerCase().replace(/\s+/g, " ").trim();
        const nth = Math.max(1, Number(s.nth ?? 1));
        const exacts = list.filter((it) => norm(it.text) === norm(q));
        const item = exacts.length >= nth ? exacts[nth - 1] : findOcrItem(list, q);
        if (!item) {
          errors.push(`click_text: nie znaleziono "${q}"`);
          notes.push(`click_text "${q}" → NIE ZNALEZIONO`);
          break;
        }
        const [ix, iy] = item.screen_center;
        let x = ix;
        let y = iy;
        if (ocrCache?.winSpec && ocrCache?.winRect) {
          try {
            const now = callBridge({ command: "resolve", window: ocrCache.winSpec });
            const dx = Number(now?.x ?? ocrCache.winRect.x) - ocrCache.winRect.x;
            const dy = Number(now?.y ?? ocrCache.winRect.y) - ocrCache.winRect.y;
            x = ix + dx;
            y = iy + dy;
            if (dx !== 0 || dy !== 0)
              notes.push(`click_text: okno przesunięte o (${dx},${dy}) — koryguję`);
          } catch {}
        }
        lines.push(`click ${x} ${y} ${s.button ?? "left"} ${s.mode === "messages" ? "messages" : "real"}${s.duration ? ` ${num(s.duration, "duration", act)}` : ""}`);
        notes.push(`click_text "${item.text}" → (${x},${y})  [conf ${item.conf}]`);
        break;
      }
      case "ocr": {
        ocrCache = readScreen(s);
        const texts = (ocrCache?.items ?? []).slice(0, 12).map((it) => `"${it.text}" @ (${it.screen_center[0]},${it.screen_center[1]})`);
        notes.push(`ocr: ${ocrCache?.count ?? 0} elementów${ocrCache?.occluded ? "  [UWAGA: okno zasłonięte — OCR widzi to, co jest na wierzchu!]" : ""}; np. ${texts.join(" · ")}`);
        break;
      }
      case "drag":
        lines.push(`drag ${num(s.x, "x", act)} ${num(s.y, "y", act)} ${num(s.to_x, "to_x", act)} ${num(s.to_y, "to_y", act)} ${s.button ?? "left"} ${s.duration ? num(s.duration, "duration", act) : 0} ${s.mode === "messages" ? "messages" : "real"}`);
        break;
      case "draw": {
        const pts = Array.isArray(s.points) ? s.points : [];
        if (pts.length < 2)
          throw new Error("draw: podaj 'points' (min. 2 punkty)");
        const flat = [];
        for (const p of pts) {
          const px = Array.isArray(p) ? p[0] : p?.x;
          const py = Array.isArray(p) ? p[1] : p?.y;
          if (px === undefined || py === undefined)
            throw new Error("draw: każdy punkt musi mieć x i y");
          flat.push(String(Math.round(Number(px))), String(Math.round(Number(py))));
        }
        lines.push(`draw ${flat.join(" ")}`);
        break;
      }
      case "type":
        lines.push(`type ${b64(String(s.text ?? ""))}`);
        break;
      case "text":
        lines.push(`text ${b64(String(s.text ?? ""))}`);
        break;
      case "paste": {
        const text = String(s.text ?? "");
        if (!text)
          throw new Error("paste: podaj 'text'");
        callBridge({ command: "clipboard_set", text });
        lines.push(`keys ctrl+v`);
        notes.push(`paste: ${text.length} znaków przez schowek`);
        break;
      }
      case "keys":
        lines.push(`keys ${String(s.key ?? s.keys ?? "")}`);
        break;
      case "keyp":
        lines.push(`keyp ${String(s.key ?? "")}`);
        break;
      case "wait":
        lines.push(`wait ${num(s.ms ?? s.duration, "ms", act)}`);
        break;
      case "chardelay":
        lines.push(`chardelay ${num(s.ms ?? s.chardelay, "ms", act)}`);
        break;
      case "focus":
        lines.push(`focus ${resolveWin(String(s.window))}`);
        break;
      case "win":
        lines.push(`win ${resolveWin(String(s.window))}`);
        break;
      case "scroll":
        lines.push(`scroll ${num(s.amount ?? -1, "amount", act)}`);
        break;
      case "down":
      case "up":
        lines.push(`${act} ${s.button ?? "left"} ${s.mode === "real" ? "real" : "messages"}`);
        break;
      case "gap":
        lines.push(`gap ${num(s.ms ?? s.gap, "ms", act)}`);
        break;
      case "note":
        notes.push(`note: ${String(s.text ?? "")}`);
        break;
      default:
        throw new Error(`script: nieznany krok '${act}' (dozwolone: move, click, dclick, click_text, drag, draw, type, text, paste, keys, keyp, wait, chardelay, focus, win, scroll, down, up, gap, ocr, note)`);
    }
  }
  return { lines, notes, errors };
}

// electron/computer-use/verify.ts
import { spawnSync as spawnSync3 } from "node:child_process";
import path5 from "node:path";
import { fileURLToPath as fileURLToPath5 } from "node:url";
var here5 = path5.dirname(fileURLToPath5(import.meta.url));
var ocrScript = path5.join(here5, "ocr.py");
var lastCaptures = new Map;
var sleep2 = (ms) => new Promise((r) => setTimeout(r, ms));
function capture(target, opts = {}) {
  return callBridge({ command: "screenshot", target, monitor: opts.monitor, window: opts.window, cursor: false });
}
function runPython(args) {
  const res = spawnSync3(pythonExecutable(), [ocrScript, ...args], {
    encoding: "utf8",
    timeout: 120000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024
  });
  const out = (res.stdout ?? "").trim();
  if (!out)
    throw new Error(`verify: python zwrócił nic${res.stderr ? ": " + res.stderr.slice(-300) : ""}`);
  const parsed = JSON.parse(out);
  if (!parsed.ok)
    throw new Error(parsed.error ?? "verify failed");
  return parsed;
}
function regionInImage(region, bx, by) {
  if (!region)
    return;
  const p = String(region).split(",").map((v) => Number(v.trim()));
  if (p.length !== 4 || !p.every((n) => Number.isFinite(n)))
    return;
  return [p[0] - bx, p[1] - by, p[2], p[3]].join(",");
}
function checkPixel(x, y, target, opts = {}) {
  const shot = capture(target, opts);
  const bx = shot?.bounds?.x ?? 0;
  const by = shot?.bounds?.y ?? 0;
  const p = runPython([`--image=${shot.path}`, `--pixel=${x},${y}`, `--offset=${bx},${by}`]);
  return { ok: true, message: `piksel (${x},${y}) = ${p.pixel.hex}`, data: p.pixel };
}
function checkChanged(key, target, region, opts = {}) {
  const shot = capture(target, opts);
  const bx = shot?.bounds?.x ?? 0;
  const by = shot?.bounds?.y ?? 0;
  const regionArg = regionInImage(region, bx, by);
  const args = [`--image=${shot.path}`, `--offset=${bx},${by}`];
  if (regionArg)
    args.push(`--region=${regionArg}`);
  const prev = lastCaptures.get(key);
  let message = "zapisano stan odniesienia (pierwsze wywołanie — brak porównania)";
  let data = null;
  if (prev) {
    args.push(`--diff-against=${prev.path}`);
    if (prev.region)
      args.push(`--diff-region=${prev.region}`);
    const d = runPython(args);
    data = d;
    message = d.changed_px > 0 ? `zmiana: ${d.changed_pct}% (${d.changed_px} px)${d.bbox ? `, obszar (${d.bbox.join(",")})` : ""}` : "brak zmian (0 px)";
  }
  lastCaptures.set(key, { path: shot.path, region: regionArg });
  return { ok: true, message, data };
}
function checkText(text, target, region, opts = {}, absent = false) {
  const shot = capture(target, opts);
  const bx = shot?.bounds?.x ?? 0;
  const by = shot?.bounds?.y ?? 0;
  const regionArg = regionInImage(region, bx, by);
  const res = runOcr({ image: shot.path, region: regionArg, offset: `${bx},${by}` });
  const q = String(text).trim().toLowerCase();
  const hit = (res.items ?? []).find((it) => String(it.text).toLowerCase().includes(q));
  if (absent) {
    return hit ? { ok: false, message: `"${text}" nadal widoczne @ (${hit.screen_center.join(",")})`, data: hit } : { ok: true, message: `"${text}" zniknęło ✓`, data: { count: res.count } };
  }
  return hit ? { ok: true, message: `"${hit.text}" znalezione @ (${hit.screen_center.join(",")}) [${hit.conf}]`, data: hit } : { ok: false, message: `"${text}" NIE znalezione (${res.count} elementów na ekranie)`, data: { count: res.count } };
}
function checkWindow(spec) {
  try {
    const info = callBridge({ command: "resolve", window: spec });
    const w = info ?? {};
    return {
      ok: true,
      message: `okno "${w.title}" [${w.x},${w.y} ${w.w}x${w.h}]${w.focused ? " FOCUSED" : ""}`,
      data: w
    };
  } catch (e) {
    return { ok: false, message: `brak okna "${spec}" (${String(e?.message ?? e).slice(0, 120)})` };
  }
}
async function pollCheck(fn, timeoutMs, intervalMs = 500) {
  const t0 = Date.now();
  let last = { ok: false, message: "brak próby" };
  for (;; ) {
    try {
      last = fn();
    } catch (e) {
      last = { ok: false, message: `błąd sprawdzania: ${String(e?.message ?? e).slice(0, 160)}` };
    }
    if (last.ok)
      return last;
    if (Date.now() - t0 >= timeoutMs)
      return last;
    await sleep2(intervalMs);
  }
}
async function runExpect(step, defaults) {
  const target = step.target ?? (step.window ?? defaults.window ? "window" : "screen");
  const win = step.window ?? (target === "window" ? defaults.window : undefined);
  const opts = { window: win, monitor: step.monitor };
  const timeout = Math.max(0, Number(step.timeout_ms ?? 3000));
  if (step.title !== undefined)
    return pollCheck(() => checkWindow(String(step.title)), timeout);
  if (step.window_spec !== undefined)
    return pollCheck(() => checkWindow(String(step.window_spec)), timeout);
  if (step.pixel !== undefined) {
    const [x, y] = String(step.pixel).split(",").map((v) => Number(v.trim()));
    return pollCheck(() => checkPixel(x, y, target, opts), timeout);
  }
  if (step.changed !== undefined) {
    const key = String(step.key ?? `${target}:${win ?? ""}:${step.region ?? "all"}`);
    return pollCheck(() => checkChanged(key, target, step.region, opts), timeout);
  }
  if (step.text !== undefined) {
    const absent = step.absent === true;
    return pollCheck(() => checkText(String(step.text), target, step.region, opts, absent), timeout);
  }
  return { ok: false, message: "expect: podaj text / title / pixel / changed" };
}

// electron/computer-use/tools.ts
var WINDOW_ACTIONS = [
  "list",
  "focus",
  "minimize",
  "maximize",
  "restore",
  "move",
  "resize",
  "set_bounds",
  "topmost_on",
  "topmost_off",
  "bring_to_front",
  "send_to_back",
  "move_to_monitor",
  "close",
  "swap",
  "tile",
  "cascade",
  "stack",
  "apps",
  "launch"
];
function fmtWindow(win) {
  const focus = win.focused ? "  [FOCUSED]" : "";
  return `- id ${win.id}  "${win.title}"  (${win.process}, pid ${win.pid})  ${win.state}  monitor ${win.monitor}  [${win.x},${win.y} ${win.w}x${win.h}]${focus}`;
}
function rethrow(error) {
  if (Array.isArray(error?.candidates) && error.candidates.length) {
    throw new Error(`${error.message}. Kandydaci:
${error.candidates.map(fmtWindow).join(`
`)}
Podaj dokładniejsze id albo pełniejszy tytuł.`);
  }
  throw error;
}
function formatResult(action, data) {
  if (data?.arranged !== undefined) {
    return `OK: ${data.mode} → ${data.arranged} okno/okien${data.grid ? ` (siatka ${data.grid})` : ""}${data.monitor !== undefined ? `, monitor ${data.monitor}` : ""}.`;
  }
  if (data?.swapped)
    return `OK: zamieniono "${data.swapped[0]}" ↔ "${data.swapped[1]}".`;
  if (data?.window) {
    const bounds = data.x !== undefined ? ` (${data.x},${data.y} ${data.w}x${data.h})` : "";
    return `OK: "${data.window}" → ${data.result}${bounds}.`;
  }
  return `OK: ${action}${data ? ` → ${JSON.stringify(data)}` : ""}`;
}
function makeTools() {
  return [
    {
      name: "windows",
      description: "Windows desktop: list open windows or installed apps (action='apps'), launch an app (action='launch', app=AppID or a full .exe path), and control a single window (focus, minimize, maximize, restore, move, resize, set_bounds, topmost, bring/send to back/front, move_to_monitor) or arrange several (swap, tile, cascade, stack). Address a window by numeric id or by a title/process substring.",
      input: {
        type: "object",
        properties: {
          action: { type: "string", enum: WINDOW_ACTIONS, description: "list = enumerate windows; other actions operate on windows." },
          app: { type: "string", description: "For action=launch: an AppID from action=apps (e.g. Microsoft.WindowsNotepad_8wekyb3d8bbwe!App) or a full path to an .exe." },
          window: { type: "string", description: "Window id (HWND) or a title/process substring." },
          other: { type: "string", description: "Second window, for swap." },
          windows: { type: "array", items: { type: "string" }, description: "For tile/cascade/stack: list of windows; omit to use all non-minimized (optionally filtered by query)." },
          x: { type: "integer" },
          y: { type: "integer" },
          w: { type: "integer" },
          h: { type: "integer" },
          monitor: { type: "integer", description: "Monitor index (0-based) for move_to_monitor and tile/cascade/stack." },
          grid: { type: "string", description: 'For tile, e.g. "2x1", "2x2", "3x2". Auto when omitted.' },
          confirm: { type: "boolean", description: "Required true for close." },
          query: { type: "string", description: "For list: filter by title/process. For tile/cascade/stack: filter the fallback window pool." },
          limit: { type: "integer", description: "For list (default 100)." }
        },
        required: ["action"],
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        if (input.action === "apps") {
          const data = callBridge({ command: "apps" });
          const all = asArray(data?.apps);
          const ordered = [...all.filter((app) => app.running), ...all.filter((app) => !app.running)].slice(0, 120);
          const body = ordered.length ? ordered.map((app) => `- ${app.running ? "[running]" : "[installed]"} ${app.name}  id=${app.id}${app.pid ? `  pid ${app.pid}` : ""}`).join(`
`) : "(brak aplikacji)";
          return { content: `Aplikacje (${all.length}, pokazano ${ordered.length}):
${body}`, metadata: { count: all.length, apps: ordered } };
        }
        if (input.action === "launch") {
          const app = input.app ?? input.window;
          if (!app)
            throw new Error("launch: podaj app (AppID lub ścieżkę .exe)");
          const data = callBridge({ command: "launch", app });
          return { content: `Uruchomiono: ${data?.app ?? app}`, metadata: data };
        }
        if (input.action === "list") {
          try {
            const data = callBridge({ command: "list", query: input.query, limit: input.limit });
            const list = asArray(data?.windows);
            const body = list.length ? list.map(fmtWindow).join(`
`) : "(brak okien)";
            return { content: `Okna (${list.length}):
${body}`, metadata: { count: list.length } };
          } catch (error) {
            rethrow(error);
          }
        }
        if (input.action === "close" && input.confirm !== true) {
          throw new Error("zamykanie okna wymaga confirm:true");
        }
        try {
          const data = callBridge({ command: "window", ...input });
          return { content: formatResult(input.action, data), metadata: data };
        } catch (error) {
          rethrow(error);
        }
      }
    },
    {
      name: "screenshot",
      description: "Capture the screen as an image attachment. GUIDANCE (not a hard rule): do NOT use screenshots for everything — prefer computer_use_ocr (text + positions), computer_use_ui (element tree), computer_use_verify (did it change / is the text there / pixel colour) and saved macros; take a screenshot only when you really must SEE something and no OCR/tree/CLI check can answer it. Images are downscaled by default (scale 0.5) to save tokens/cost — pass scale:1 only for the most important decisions.",
      input: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["screen", "monitor", "window"], description: "Default: screen (all monitors)." },
          monitor: { type: "integer", description: "Monitor index (0-based) for target=monitor." },
          window: { type: "string", description: "Window id or title/process substring for target=window." },
          cursor: { type: "boolean", description: "Draw the mouse cursor into the image." },
          scale: { type: "number", description: "Downscale factor (default 0.5 = half size, cheaper; 1 = full resolution for important checks; 0.25 = cheap overview)." }
        },
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        try {
          const scale = input.scale === undefined ? 0.5 : Number(input.scale);
          const data = callBridge({
            command: "screenshot",
            target: input.target ?? "screen",
            monitor: input.monitor,
            window: input.window,
            cursor: input.cursor === true,
            scale
          });
          const bounds = data.bounds ? `x=${data.bounds.x}, y=${data.bounds.y}` : "?";
          const meta = `Screenshot: ${data.target} ${data.width}x${data.height} (${bounds}); monitors: ${data.monitors}; scale ${data.scale ?? 1}${data.occluded ? "; occluded (shows what is on top)" : ""}
path: ${data.path}
(pełne współrzędne ekranu dają OCR/verify — obraz może być pomniejszony)`;
          return {
            content: [
              { type: "text", text: meta },
              { type: "file", uri: pathToFileURL(data.path).href, mime: "image/png", name: path6.basename(data.path) }
            ],
            metadata: data
          };
        } catch (error) {
          rethrow(error);
        }
      }
    },
    {
      name: "ocr",
      description: "Read text from the screen LOCALLY (RapidOCR PP-OCRv6 ONNX, CPU) and return it as text/markdown with positions — WITHOUT sending an image to the model (big token savings). Use it instead of screenshot when you only need the words: dialog texts, menus, chat, forms, tables (markdown), error messages. format=ui returns short items (buttons/labels) with clickable screen coordinates — the 'button tree' for apps that expose no UI Automation (games, canvases, remote desktops). Supports Polish and other languages (auto-detected); headings/lists/tables are reconstructed; bold/italic are rough estimates. Optionally 'click' a matching text right away (real input, since modern apps ignore posted clicks). For speed, pass 'region' (or target=window) so only that part is OCR'd.",
      input: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["screen", "monitor", "window"], description: "What to read (default screen). window needs id/title." },
          monitor: { type: "integer", description: "Monitor index (0-based) for target=monitor." },
          window: { type: "string", description: "Window id or title/process substring for target=window." },
          region: { type: "string", description: 'Optional crop BEFORE OCR, in screen coordinates: "x,y,w,h". Much faster for a dialog/panel.' },
          format: { type: "string", enum: ["markdown", "text", "ui", "json"], description: "markdown (default: structure+positions), text (plain lines), ui (clickable items with coords), json (all items: text, box, screen_rect, conf, lang, style)." },
          fast: { type: "boolean", description: "Use the tiny models (much faster, a bit less accurate)." },
          min_conf: { type: "number", description: "Drop items below this confidence (default 0.45)." },
          text_score: { type: "number", description: "Detection score floor (default 0.35; lower = catches faint UI text like 'Options...' but more noise)." },
          box_thresh: { type: "number", description: "Box threshold (default 0.4; lower = more boxes)." },
          max_items: { type: "integer", description: "Cap the number of items (default 600)." },
          click: { type: "string", description: "After OCR, click the item whose text best matches this string (exact/prefix/substring/letter-overlap) using real input." }
        },
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        if (input.click)
          await requireComputerUse("kliknięcie po tekście OCR");
        const target = input.target ?? (input.window ? "window" : "screen");
        let shot;
        let bx = 0;
        let by = 0;
        let region;
        let occluded = false;
        const wantRegion = (r, ox, oy) => {
          if (!r)
            return;
          const parts = String(r).split(",").map((v) => Number(v.trim()));
          if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
            throw new Error('region musi być w formacie "x,y,w,h" (współrzędne ekranu)');
          }
          return [parts[0] - ox, parts[1] - oy, parts[2], parts[3]].join(",");
        };
        if (target === "window" && input.window) {
          const info = callBridge({ command: "resolve", window: String(input.window) });
          bx = Number(info?.x ?? 0) - 8;
          by = Number(info?.y ?? 0) - 8;
          const bw = Number(info?.w ?? 0) + 16;
          const bh = Number(info?.h ?? 0) + 16;
          shot = callBridge({ command: "screenshot", target: "screen", cursor: false });
          region = wantRegion(input.region, bx, by) ?? `0,0,${bw},${bh}`;
          try {
            const chk = callBridge({ command: "integrity", window: String(input.window) });
            occluded = chk?.on_top === false;
          } catch {}
        } else {
          shot = callBridge({ command: "screenshot", target, monitor: input.monitor, cursor: false });
          bx = shot?.bounds?.x ?? 0;
          by = shot?.bounds?.y ?? 0;
          region = wantRegion(input.region, bx, by);
          occluded = shot?.occluded === true;
        }
        const res = runOcr({
          image: shot.path,
          region,
          offset: `${bx},${by}`,
          fast: input.fast === true,
          minConf: input.min_conf,
          maxItems: input.max_items
        });
        const langs = Object.entries(res.languages ?? {}).map(([k, v]) => `${k} ${Math.round(Number(v) * 100)}%`).join(", ");
        const occludedNote = occluded ? "  [UWAGA: okno zasłonięte — zrzut pokazuje to, co jest na wierzchu]" : "";
        const meta = `OCR ${input.target ?? "screen"}${region ? ` (region ${input.region})` : ""}: ${res.count} elementów, ${res.device}/${res.model}, ${res.ms?.ocr} ms, języki: ${langs || "?"}${occludedNote}`;
        let body;
        const format = input.format ?? "markdown";
        if (format === "text") {
          body = (res.lines ?? []).map((l) => l.text).join(`
`);
        } else if (format === "ui") {
          body = (res.ui ?? []).map((u) => `#${u.id} "${u.text}" @ (${u.screen[0]},${u.screen[1]})  ${u.conf.toFixed(2)}`).join(`
`);
          if (!body)
            body = "(brak krótkich elementów UI)";
        } else if (format === "json") {
          body = JSON.stringify((res.items ?? []).map((it) => ({
            text: it.text,
            screen: it.screen_center,
            rect: it.screen_rect,
            conf: it.conf,
            lang: it.lang,
            style: it.style
          })), null, 1);
        } else {
          body = res.markdown ?? "";
          if (res.tables?.length)
            body += `

` + res.tables.map((t) => t.markdown).join(`

`);
        }
        let clicked = "";
        if (input.click) {
          const item = findOcrItem(res.items, String(input.click));
          if (!item) {
            clicked = `

(klik: nie znaleziono tekstu "${input.click}")`;
          } else {
            const [cx, cy] = item.screen_center;
            const r = await mouseCommand(`click at ${cx} ${cy} mode real`);
            clicked = `

(klik: "${item.text}" @ (${cx},${cy}) → ${r})`;
          }
        }
        return {
          content: `${meta}

${body}${clicked}`,
          metadata: { ...res, click: input.click ?? null }
        };
      }
    },
    {
      name: "keyboard",
      description: `Send keyboard input to Windows. Delivery: with a window given (and no focus:true) the keys are posted as Windows messages DIRECTLY to that window — it does NOT need focus and the user is not disturbed. Set focus:true (or mode:'focus') only when an app ignores posted input; that brings the window to the front. action=type writes text (uppercase/special/Polish chars, \\n → Enter, \\t → Tab); action=keys presses keys/hotkeys ("enter", "ctrl+c", "alt+f4"). dry_run:true validates without sending.`,
      input: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["type", "keys"], description: "type = write text; keys = press keys/hotkeys." },
          text: { type: "string", description: "For action=type: the text to write (\\n = Enter, \\t = Tab)." },
          key: { type: "string", description: 'For action=keys: a single key or combo, e.g. "enter" or "ctrl+c".' },
          keys: { type: "array", items: { type: "string" }, description: "For action=keys: a sequence of keys/combos pressed in order." },
          window: { type: "string", description: "Target window (id or title/process substring). Without focus:true the input is posted straight to it (no focus needed)." },
          focus: { type: "boolean", description: "Bring the window to the front first (may disturb the user). Only when the app ignores posted input." },
          mode: { type: "string", enum: ["auto", "targeted", "focus"], description: "auto (default): targeted when a window is given, otherwise real input to the focused window. targeted: post messages, never focus. focus: raise the window and use real input." },
          delay: { type: "integer", description: "Delay per typed char in ms (default 25)." },
          press_delay: { type: "integer", description: "Delay after each key/combo in ms (default 60)." },
          repeat: { type: "integer", description: "For action=keys: repeat the whole sequence N times (default 1)." },
          submit: { type: "boolean", description: "For action=type: press Enter after writing (e.g. to submit a chat message)." },
          dry_run: { type: "boolean", description: "Validate/echo the input without sending any keystrokes." }
        },
        required: ["action"],
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        if (input.dry_run !== true)
          await requireComputerUse("wpisywanie na klawiaturze");
        if (input.dry_run !== true) {
          const targeted = Boolean(input.window) && input.mode !== "focus";
          if (input.action === "type") {
            recordStep({ do: targeted ? "text" : "type", text: String(input.text ?? ""), ...input.window ? { window: input.window } : {} });
          } else if (input.action === "keys") {
            const list = input.keys ? asArray(input.keys) : input.key ? [input.key] : [];
            for (const k of list)
              recordStep({ do: targeted ? "keyp" : "keys", key: String(k), ...input.window ? { window: input.window } : {} });
          }
        }
        try {
          const data = callBridge({ command: "keyboard", ...input });
          if (data?.dry_run) {
            const invalid = Array.isArray(data.invalid_keys) && data.invalid_keys.length ? `; nieznane klawisze: ${data.invalid_keys.join(", ")}` : "";
            return {
              content: `dry_run — odebrany tekst: ${JSON.stringify(data.received_text)}; klawisze: ${JSON.stringify(data.received_keys)}${invalid}`,
              metadata: data
            };
          }
          const parts = [];
          if (data?.action === "type")
            parts.push(`wpisano ${data.chars} znak(ów)${data.submitted ? " + Enter" : ""}`);
          if (data?.action === "keys")
            parts.push(`wysłano ${data.sent} klawisz(y)/kombinacji${data.repeat > 1 ? ` (${data.repeat}x)` : ""}`);
          if (data?.delivery)
            parts.push(data.delivery === "targeted" ? "dostarczono bezpośrednio do okna (bez fokusu)" : "przez wejście systemowe");
          if (data?.foreground === true)
            parts.push("okno sfokusowane");
          if (data?.foreground === false)
            parts.push("bez zmiany fokusu");
          if (data?.focused === false)
            parts.push("UWAGA: nie udało się ustawić fokusu");
          return { content: `OK: ${parts.join("; ")}.`, metadata: data };
        } catch (error) {
          rethrow(error);
        }
      }
    },
    {
      name: "mouse",
      description: "Move a SEPARATE on-screen agent cursor (visible overlay; the user's real mouse is untouched) and act with it. The cursor glides to the target, then acts. Delivery: clicks are posted as Windows messages straight to the window under the point (or to the explicit 'window') — no focus needed, the user is not disturbed. If a target is occluded, pass 'window' to address it directly. focus:true only when an app ignores posted input (raises the window; may disturb the user). mode:'real' uses SendInput instead. NOTE: drag and draw use real SendInput by default — modern apps (WinUI/UWP/Chromium) ignore posted mouse input entirely, so posted drags silently do nothing; the user's cursor is restored afterwards unless restore:false. Pass mode:'messages' for the no-disturb path on classic Win32 apps. Actions: move/goto, click/double_click/right_click/middle_click (+button x1/x2), down/up, drag, draw, scroll, position, show/hide.",
      input: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["move", "goto", "click", "double_click", "right_click", "middle_click", "down", "up", "drag", "draw", "scroll", "position", "show", "hide"]
          },
          x: { type: "integer", description: "Target X (move/goto/click, or drag start)." },
          y: { type: "integer", description: "Target Y." },
          to_x: { type: "integer", description: "Drag end X." },
          to_y: { type: "integer", description: "Drag end Y." },
          points: { type: "array", items: { type: "array", items: { type: "integer" } }, description: "For draw: [[x,y],[x,y],…] path." },
          button: { type: "string", enum: ["left", "right", "middle", "x1", "x2"], description: "Mouse button (default left)." },
          amount: { type: "integer", description: "Scroll wheel notches (positive = up)." },
          duration: { type: "integer", description: "Glide time in ms (0 = automatic, based on distance)." },
          window: { type: "string", description: "Address this window (id or title substring) directly — works even when occluded; the click goes to it, not to whatever is on top." },
          focus: { type: "boolean", description: "Raise/focus the target window first (only when needed; may disturb the user)." },
          mode: { type: "string", enum: ["messages", "real"], description: "Delivery: messages (never touches the real cursor; ignored by modern WinUI/UWP/Chromium apps) or real (SendInput). Clicks default to messages; drag/draw default to real (posted drags are unreliable), down/up default to messages." },
          restore: { type: "boolean", description: "In mode=real, restore the user's cursor position afterwards (default true)." }
        },
        required: ["action"],
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        const needsMode = ["move", "goto", "click", "double_click", "right_click", "middle_click", "down", "up", "drag", "draw", "scroll"];
        if (needsMode.includes(input.action))
          await requireComputerUse("użycie myszki agenta");
        {
          const recDo = { move: "move", goto: "move", click: "click", double_click: "dclick", right_click: "click", middle_click: "click", down: "down", up: "up", drag: "drag", draw: "draw", scroll: "scroll" };
          const doName = recDo[input.action];
          if (doName) {
            const step = { do: doName };
            if (input.x !== undefined)
              step.x = input.x;
            if (input.y !== undefined)
              step.y = input.y;
            if (input.to_x !== undefined)
              step.to_x = input.to_x;
            if (input.to_y !== undefined)
              step.to_y = input.to_y;
            if (input.points)
              step.points = input.points;
            if (input.amount !== undefined)
              step.amount = input.amount;
            if (input.duration)
              step.duration = input.duration;
            if (input.mode)
              step.mode = input.mode;
            if (input.window)
              step.window = input.window;
            if (input.action === "right_click")
              step.button = "right";
            else if (input.action === "middle_click")
              step.button = "middle";
            else if (input.button)
              step.button = input.button;
            recordStep(step);
          }
        }
        const x = input.x;
        const y = input.y;
        const button = input.button ?? "left";
        const parts = [];
        const targetedActions = ["click", "double_click", "right_click", "middle_click", "down", "up", "drag", "draw", "scroll"];
        const targetSuffix = () => {
          const suffix = [];
          if (input.window && targetedActions.includes(input.action)) {
            try {
              const resolved = callBridge({ command: "resolve", window: input.window });
              suffix.push("win", String(resolved.id));
            } catch (error) {
              rethrow(error);
            }
          }
          if (input.focus === true || input.mode === "real" && input.window)
            suffix.push("focus");
          return suffix;
        };
        switch (input.action) {
          case "move":
          case "goto":
            if (x === undefined || y === undefined)
              throw new Error("x i y są wymagane dla move/goto");
            parts.push("move", String(x), String(y), String(input.duration ?? 0));
            break;
          case "click":
          case "double_click":
          case "right_click":
          case "middle_click": {
            const proto = input.action === "double_click" ? "double" : input.action === "right_click" ? "right" : input.action === "middle_click" ? "middle" : "click";
            parts.push(proto);
            if (x !== undefined && y !== undefined)
              parts.push("at", String(x), String(y));
            if (input.action === "click" && input.button)
              parts.push("button", String(button));
            parts.push("mode", input.mode === "real" ? "real" : "messages");
            if (input.duration)
              parts.push("dur", String(input.duration));
            if (input.restore === false)
              parts.push("norestore");
            break;
          }
          case "down":
          case "up":
            parts.push(input.action, String(button));
            parts.push("mode", input.mode === "real" ? "real" : "messages");
            break;
          case "drag":
            if (x === undefined || y === undefined || input.to_x === undefined || input.to_y === undefined)
              throw new Error("x, y, to_x, to_y są wymagane dla drag");
            parts.push("drag", String(x), String(y), String(input.to_x), String(input.to_y), String(button), String(input.duration ?? 0));
            parts.push("mode", input.mode === "messages" ? "messages" : "real");
            if (input.restore === false)
              parts.push("norestore");
            break;
          case "draw": {
            const points = asArray(input.points);
            if (points.length < 2)
              throw new Error("points (min. 2 punkty [[x,y],…]) są wymagane dla draw");
            const flat = [];
            for (const p of points) {
              const px = Array.isArray(p) ? p[0] : p?.x;
              const py = Array.isArray(p) ? p[1] : p?.y;
              if (px === undefined || py === undefined)
                throw new Error("każdy punkt musi mieć x i y");
              flat.push(String(px), String(py));
            }
            parts.push("draw", ...flat);
            parts.push("mode", input.mode === "messages" ? "messages" : "real");
            if (input.restore === false)
              parts.push("norestore");
            break;
          }
          case "scroll":
            parts.push("scroll", String(input.amount ?? -1));
            break;
          case "position":
            parts.push("status");
            break;
          case "show":
            parts.push("show");
            break;
          case "hide":
            parts.push("hide");
            break;
          default:
            throw new Error(`unknown mouse action '${input.action}'`);
        }
        parts.push(...targetSuffix());
        const response = await mouseCommand(parts.join(" "));
        if (input.action === "position") {
          const m = /x=(-?\d+)\s+y=(-?\d+)\s+visible=(\d)\s+alpha=(\d+)\s+idle=(-?\d+)\s+border=(\d+)/.exec(response);
          return {
            content: m ? `Kursor agenta: x=${m[1]}, y=${m[2]}, widoczny=${m[3] === "1" ? "tak" : "nie"}, alpha=${m[4]}, bezczynność=${m[5]} ms, ramka=${m[6]}` : response,
            metadata: m ? { x: Number(m[1]), y: Number(m[2]), visible: m[3] === "1", alpha: Number(m[4]), idle: Number(m[5]), border: Number(m[6]) } : {}
          };
        }
        const label = {
          move: "przesunięty",
          goto: "przesunięty",
          click: "kliknięty",
          double_click: "podwójnie kliknięty",
          right_click: "kliknięty prawym",
          middle_click: "kliknięty środkowym",
          down: "przycisk wciśnięty",
          up: "przycisk zwolniony",
          drag: "przeciągnięty",
          draw: "narysowany",
          scroll: "przewinięty",
          show: "pokazany",
          hide: "ukryty"
        };
        return { content: `Kursor agenta: ${label[input.action] ?? input.action}${x !== undefined && y !== undefined ? ` (${x},${y})` : ""}.`, metadata: { response } };
      }
    },
    {
      name: "script",
      description: "Run a WHOLE planned sequence of mouse+keyboard steps in ONE call — instead of click → check → type → check (many slow round trips). The daemon executes the steps back-to-back with tiny gaps (default 80 ms) while the agent cursor visibly glides/clicks on screen, so the user still sees everything. Perfect for dialogs and repetitive flows: focus the window, type into a field, press a shortcut, click a button — planned up front and done at once. Steps: move, click, dclick, drag, type (real typing), text (posted typing into the target window, no focus), keys (real hotkey e.g. ctrl+s), keyp (posted hotkey), wait, focus (raise a window), win (set default target window for posted actions), scroll, down/up, gap. Use click mode:'real' for modern apps (WinUI/Chromium).",
      input: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            items: { type: "object" },
            description: "Ordered steps. Examples: {do:'focus', window:'Notatnik'} · {do:'click', x:100, y:200, mode:'real'} · {do:'type', text:'hello'} · {do:'keys', key:'ctrl+s'} · {do:'wait', ms:400} · {do:'text', text:'abc'} (posted to the target window) · {do:'drag', x,y,to_x,to_y} · {do:'scroll', amount:-3} · {do:'click_text', text:'Zapisz'} (OCR finds the text and clicks it — survives window moves) · {do:'ocr', window:'Notatnik'} (read the screen once; later click_text steps reuse it)."
          },
          gap: { type: "integer", description: "Delay between steps in ms (default 80; smaller = faster, bigger = safer)." },
          window: { type: "string", description: "Default target window (id or title/process substring) for posted actions and typing." },
          run: { type: "string", description: "Replay a SAVED macro by name (no planning, no model)." },
          save: { type: "string", description: "Save 'steps' (or the current recording) under this macro name. Save only the important, reusable flows — not every one-off." },
          description: { type: "string", description: "For save: a short description of what the macro does." },
          list: { type: "boolean", description: "List saved macros." },
          delete: { type: "string", description: "Delete a saved macro by name." },
          record: { type: "string", enum: ["start", "stop"], description: "start/stop recording the actions you perform (mouse/keyboard/script steps) — pair with save to store the recording." }
        },
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        if (input.list === true) {
          const macros = listMacros();
          if (!macros.length)
            return { content: `Brak zapisanych makr (${MACROS_FILE})`, metadata: { macros: [] } };
          const lines = macros.map((m) => `• "${m.name}" — ${m.steps.length} kroków${m.description ? ` — ${m.description}` : ""}${m.uses ? ` (użyte ${m.uses}×)` : ""}`);
          return { content: `Zapisane makra (${macros.length}):
${lines.join(`
`)}`, metadata: { macros } };
        }
        if (input.delete) {
          const ok = deleteMacro(String(input.delete));
          if (!ok)
            throw new Error(`brak makra '${input.delete}'`);
          return { content: `Usunięto makro "${input.delete}"`, metadata: { deleted: input.delete } };
        }
        if (input.record === "start") {
          recordStart();
          return { content: 'Nagrywanie włączone — wykonaj akcje (mysz/klawiatura/makro), potem script { record: "stop", save: "nazwa" }', metadata: { recording: true } };
        }
        if (input.record === "stop") {
          const steps2 = recordStop() ?? [];
          if (input.save) {
            const m = saveMacro(String(input.save), steps2, input.description);
            return { content: `Nagranie zapisane jako "${m.name}" (${steps2.length} kroków) → ${MACROS_FILE}`, metadata: { macro: m } };
          }
          return { content: `Nagrywanie zatrzymane: ${steps2.length} kroków (nie zapisane — dodaj save:"nazwa" albo powtórz)`, metadata: { steps: steps2 } };
        }
        await requireComputerUse("sekwencja akcji (makro)");
        if (input.run) {
          const m = getMacro(String(input.run));
          if (!m)
            throw new Error(`brak makra '${input.run}' (użyj list:true)`);
          touchMacro(m.name);
          const res = await mouseCommand(`seq ${b64(m.script)}`);
          return {
            content: `Makro "${m.name}": ${res}${m.description ? `
opis: ${m.description}` : ""}`,
            metadata: { macro: m.name, result: res }
          };
        }
        const steps = asArray(input.steps);
        if (input.save) {
          const toSave = steps.length ? steps : recordedSteps();
          if (!toSave.length)
            throw new Error("save: podaj steps albo najpierw record:start");
          const m = saveMacro(String(input.save), toSave, input.description);
          return { content: `Zapisano makro "${m.name}" (${toSave.length} kroków) → ${MACROS_FILE}`, metadata: { macro: m } };
        }
        if (!steps.length)
          throw new Error("script: podaj steps (albo run/save/list/delete/record)");
        for (const s of steps)
          recordStep(s);
        const needsReal = steps.some((s) => {
          const a = String(s?.do ?? s?.action ?? "").toLowerCase();
          if (a === "type" || a === "keys" || a === "draw" || a === "paste")
            return true;
          if (a === "click" || a === "dclick" || a === "drag")
            return s?.mode !== "messages";
          if (a === "down" || a === "up")
            return s?.mode === "real";
          return false;
        });
        const notes = [];
        const errors = [];
        let raisedWin = 0;
        if (input.window && needsReal) {
          try {
            raisedWin = Number(callBridge({ command: "resolve", window: String(input.window) }).id);
            const r = await mouseCommand(`seq ${b64(`raise ${raisedWin}`)}`);
            notes.push(`okno "${input.window}": ${r}`);
          } catch (e) {
            errors.push(`nie udało się wynieść okna: ${String(e?.message ?? e).slice(0, 120)}`);
          }
        } else if (input.window) {
          notes.push(`okno "${input.window}": akcje postowane — nie wynoszę (nie zabieram fokusu)`);
        }
        const batches = [];
        let pending = [];
        for (const s of steps) {
          if (String(s?.do ?? s?.action ?? "").toLowerCase() === "expect") {
            batches.push({ steps: pending, expect: s });
            pending = [];
          } else
            pending.push(s);
        }
        batches.push({ steps: pending });
        let lastResponse = "brak krokow";
        let stepCount = 0;
        for (const b of batches) {
          if (b.steps.length) {
            const built = buildScriptLines(b.steps, { gap: input.gap, window: input.window });
            const batchMs = estimateTimeoutMs(b.steps, input.gap);
            const batchSec = Math.max(5, Math.min(3600, Math.ceil(batchMs / 1000)));
            lastResponse = await mouseCommand(`seq ${b64(`maxtime ${batchSec}
` + built.lines.join(`
`))}`, batchMs);
            stepCount += built.lines.length;
            notes.push(...built.notes);
            errors.push(...built.errors);
          }
          if (b.expect) {
            const chk = await runExpect(b.expect, { window: input.window });
            notes.push(`expect: ${chk.ok ? "✓" : "✗"} ${chk.message}`);
            if (!chk.ok) {
              errors.push(`expect nie przeszedł: ${chk.message} — reszta makra pominięta`);
              break;
            }
          }
        }
        if (raisedWin) {
          try {
            await mouseCommand(`seq ${b64(`untop ${raisedWin}`)}`);
          } catch {}
        }
        const extra = [...notes, ...errors.map((e) => "BLAD: " + e)].join(`
`);
        return {
          content: `Makro: ${lastResponse}
Kroki: ${stepCount}, przerwy ${input.gap ?? 80} ms${extra ? `
` + extra : ""}`,
          metadata: { steps: stepCount, notes, errors }
        };
      }
    },
    {
      name: "explore",
      description: "Map a menu/dialog as a BUTTON TREE before acting — one call returns the whole map, so you can then write ONE macro (script + click_text) without screenshotting every step. How: reads the current view (OCR), then clicks each button one by one to discover which submenu it opens (recording the labels+coordinates found), pressing the back key in between. SAFETY: never clicks labels matching the built-in deny list (quit/exit/delete/buy/shop/reset/...) or your extra deny; use 'match' to probe only chosen labels (recommended); 'max_items' bounds the number of probes. Chain calls to go deeper: explore({match:['Options']}) → explore({match:['Music and Sound']}).",
      input: {
        type: "object",
        properties: {
          window: { type: "string", description: "Window id or title/process substring (recommended: the game/app window)." },
          target: { type: "string", enum: ["screen", "monitor"], description: "If no window: screen (default) or monitor." },
          monitor: { type: "integer", description: "Monitor index for target=monitor." },
          region: { type: "string", description: 'Optional crop "x,y,w,h" (screen coords) to limit what is read.' },
          match: { type: "array", items: { type: "string" }, description: "Probe ONLY labels containing one of these strings (case-insensitive). Strongly recommended." },
          depth: { type: "integer", description: "1 (default) = probe the current level only. 2 = also probe one level inside each discovered submenu (slower, more clicks)." },
          max_items: { type: "integer", description: "Max labels to probe per level (default 8)." },
          deny: { type: "array", items: { type: "string" }, description: "Extra labels never to click (substring match)." },
          back_key: { type: "string", description: "Key that returns/goes back (default escape)." },
          wait_ms: { type: "integer", description: "Wait after each click/back in ms (default 800)." }
        },
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        await requireComputerUse("mapowanie menu (explore)");
        const sleep3 = (ms) => new Promise((r) => setTimeout(r, ms));
        const DEFAULTS_DENY = [
          "quit",
          "exit",
          "close",
          "delete",
          "remove",
          "reset",
          "buy",
          "purchase",
          "pay",
          "shop",
          "store",
          "sell",
          "uninstall",
          "drop",
          "format",
          "overwrite",
          "wyjdz",
          "wyjdź",
          "zamknij",
          "usun",
          "usuń",
          "kup",
          "zaplac",
          "zapłać",
          "sklep",
          "sprzedaj",
          "anuluj",
          "cancel",
          "wstecz",
          "back"
        ];
        const deny = DEFAULTS_DENY.concat(asArray(input.deny).map((s) => String(s).toLowerCase()));
        const matchList = asArray(input.match).map((s) => String(s).toLowerCase()).filter(Boolean);
        const waitMs = Math.max(100, Number(input.wait_ms ?? 800));
        const backKey = String(input.back_key ?? "escape");
        const maxItems = Math.max(1, Number(input.max_items ?? 8));
        const depth = Math.max(1, Math.min(2, Number(input.depth ?? 1)));
        const readView = (extra) => {
          const winSpec = input.window;
          if (winSpec) {
            const info = callBridge({ command: "resolve", window: String(winSpec) });
            const bx2 = Number(info?.x ?? 0) - 8;
            const by2 = Number(info?.y ?? 0) - 8;
            const bw = Number(info?.w ?? 0) + 16;
            const bh = Number(info?.h ?? 0) + 16;
            let region2 = `0,0,${bw},${bh}`;
            if (input.region) {
              const p = String(input.region).split(",").map((v) => Number(v.trim()));
              if (p.length === 4 && p.every((n) => Number.isFinite(n)))
                region2 = [p[0] - bx2, p[1] - by2, p[2], p[3]].join(",");
            }
            const shot2 = callBridge({ command: "screenshot", target: "screen", cursor: false });
            return runOcr({ image: shot2.path, region: region2, offset: `${bx2},${by2}`, minConf: 0.5 });
          }
          const target = input.target ?? "screen";
          const shot = callBridge({ command: "screenshot", target, monitor: input.monitor, cursor: false });
          const bx = shot?.bounds?.x ?? 0;
          const by = shot?.bounds?.y ?? 0;
          let region;
          if (input.region) {
            const p = String(input.region).split(",").map((v) => Number(v.trim()));
            if (p.length === 4 && p.every((n) => Number.isFinite(n)))
              region = [p[0] - bx, p[1] - by, p[2], p[3]].join(",");
          }
          return runOcr({ image: shot.path, region, offset: `${bx},${by}`, minConf: 0.5 });
        };
        const isButtonish = (t) => {
          const s = t.trim();
          if (s.length < 2 || s.length > 40)
            return false;
          if (/^[\d\s.,:%€$+\-]+$/.test(s))
            return false;
          if (/^https?:|www\.|@/.test(s))
            return false;
          const low = s.toLowerCase();
          if (deny.some((d) => low.includes(d)))
            return false;
          if (matchList.length && !matchList.some((m) => low.includes(m)))
            return false;
          return true;
        };
        const labels = (res) => (res?.items ?? []).filter((it) => isButtonish(String(it.text))).map((it) => ({
          text: String(it.text).trim(),
          at: it.screen_center,
          conf: it.conf
        }));
        const clickAt = async (x, y) => {
          await mouseCommand(`seq ${b64(`click ${x} ${y} left real`)}`);
        };
        const pressBack = async () => {
          const script3 = `keys ${backKey}`;
          await mouseCommand(`seq ${b64(script3)}`);
        };
        const view0 = readView();
        const level0 = labels(view0);
        const out = {
          view: { count: view0?.count ?? 0, occluded: view0?.occluded === true },
          buttons: level0,
          opened: {},
          probed: [],
          skipped: (view0?.items ?? []).filter((it) => !isButtonish(String(it.text))).slice(0, 12).map((it) => String(it.text).trim()),
          notes: []
        };
        const probeList = level0.slice(0, maxItems);
        const budgetMs = 240000;
        const startedAt = Date.now();
        for (const item of probeList) {
          if (Date.now() - startedAt > budgetMs) {
            out.notes.push("PRZEKROCZONO BUDŻET CZASU (240 s) — mapowanie przerwane (częściowa mapa powyżej)");
            break;
          }
          await clickAt(item.at[0], item.at[1]);
          await sleep3(waitMs);
          const view = readView();
          const sub = labels(view);
          out.opened[item.text] = sub;
          out.probed.push(item.text);
          if (depth >= 2) {
            const deeper = {};
            for (const child of sub.slice(0, maxItems)) {
              if (Date.now() - startedAt > budgetMs) {
                out.notes.push("PRZEKROCZONO BUDŻET CZASU (240 s) — głębszy poziom przerwany");
                break;
              }
              await clickAt(child.at[0], child.at[1]);
              await sleep3(waitMs);
              const v2 = readView();
              deeper[child.text] = labels(v2);
              await pressBack();
              await sleep3(waitMs);
            }
            out.opened[item.text + " > ..."] = deeper;
          }
          await pressBack();
          await sleep3(waitMs);
        }
        out.notes.push(`kliknięto: ${out.probed.length}; pominięto etykiet: ${out.skipped.length}`);
        const fmt = (arr) => arr.map((x) => `"${x.text}" @ (${x.at[0]},${x.at[1]})`).join(" · ");
        const lines = [];
        lines.push(`WIDOK: ${fmt(out.buttons) || "(brak)"}`);
        for (const [k, v] of Object.entries(out.opened)) {
          if (k.endsWith("> ...")) {
            lines.push(`
GŁĘBIEJ (${k}):`);
            for (const [k2, v2] of Object.entries(v))
              lines.push(`  "${k2}" → ${fmt(v2) || "(brak)"}`);
          } else {
            lines.push(`
PO "${k}" → ${fmt(v) || "(brak)"}`);
          }
        }
        if (out.skipped.length)
          lines.push(`
(pominięte etykiety: ${out.skipped.join(" · ")})`);
        lines.push(`
${out.notes.join("; ")}`);
        return { content: lines.join(`
`), metadata: out };
      }
    },
    {
      name: "macros",
      description: "Saved macros (level 3): record once, replay forever — even without the AI (run-macro.ps1). Actions: list (show saved macros), record:'start'/'stop' (capture the mouse/keyboard/script actions you perform), save (store the recording or given steps under a name), run (replay a saved macro — no planning), delete. Save only the IMPORTANT, reusable flows (not every one-off). Macros support every step the script tool supports (click, click_text, drag, draw, type, text, paste, keys, wait, focus, ocr, …).",
      input: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "record_start", "record_stop", "save", "run", "delete"], description: "What to do." },
          name: { type: "string", description: "Macro name (save/run/delete)." },
          description: { type: "string", description: "For save: short description of what the macro does." },
          steps: { type: "array", items: { type: "object" }, description: "For save: explicit steps (omit to save the current recording)." }
        },
        required: ["action"],
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        const action = String(input.action ?? "").toLowerCase();
        if (action === "list") {
          const macros = listMacros();
          if (!macros.length)
            return { content: `Brak zapisanych makr (${MACROS_FILE})`, metadata: { macros: [] } };
          const lines = macros.map((m) => `• "${m.name}" — ${m.steps.length} kroków${m.description ? ` — ${m.description}` : ""}${m.uses ? ` (użyte ${m.uses}×)` : ""}`);
          return { content: `Zapisane makra (${macros.length}):
${lines.join(`
`)}

Plik: ${MACROS_FILE}`, metadata: { macros } };
        }
        if (action === "record_start") {
          recordStart();
          return { content: `Nagrywanie włączone — wykonaj akcje, potem macros { action: "record_stop", name: "nazwa", description: "…" }`, metadata: { recording: true } };
        }
        if (action === "record_stop") {
          const steps = recordStop() ?? [];
          if (input.name) {
            const m = saveMacro(String(input.name), steps, input.description);
            return { content: `Nagranie zapisane jako "${m.name}" (${steps.length} kroków) → ${MACROS_FILE}`, metadata: { macro: m } };
          }
          return { content: `Nagrywanie zatrzymane: ${steps.length} kroków (nie zapisane — podaj name, żeby zapisać)`, metadata: { steps } };
        }
        if (action === "save") {
          if (!input.name)
            throw new Error("save: podaj name");
          const steps = asArray(input.steps);
          const toSave = steps.length ? steps : recordedSteps();
          if (!toSave.length)
            throw new Error("save: podaj steps albo najpierw record_start");
          const m = saveMacro(String(input.name), toSave, input.description);
          return { content: `Zapisano makro "${m.name}" (${toSave.length} kroków) → ${MACROS_FILE}`, metadata: { macro: m } };
        }
        if (action === "delete") {
          if (!input.name)
            throw new Error("delete: podaj name");
          const ok = deleteMacro(String(input.name));
          if (!ok)
            throw new Error(`brak makra '${input.name}'`);
          return { content: `Usunięto makro "${input.name}"`, metadata: { deleted: input.name } };
        }
        if (action === "run") {
          if (!input.name)
            throw new Error("run: podaj name");
          await requireComputerUse("odtwarzanie makra");
          const m = getMacro(String(input.name));
          if (!m)
            throw new Error(`brak makra '${input.name}' (użyj action:'list')`);
          touchMacro(m.name);
          const est = estimateTimeoutMs(m.steps ?? []);
          const res = await mouseCommand(`seq ${b64(`maxtime ${Math.min(3600, Math.ceil(est / 1000))}
` + m.script)}`, est);
          return { content: `Makro "${m.name}": ${res}${m.description ? `
opis: ${m.description}` : ""}`, metadata: { macro: m.name, result: res } };
        }
        throw new Error(`macros: nieznana akcja '${action}' (list, record_start, record_stop, save, run, delete)`);
      }
    },
    {
      name: "verify",
      description: "Verify an action WITHOUT a screenshot (very few tokens, high certainty). check=changed: compares the current view with the last one (per region) and says HOW MUCH and WHERE it changed — call it once before the action (baseline) and once after. check=text: is a text visible (or absent) on a window/region. check=title: does the window exist / is it focused / its rect. check=pixel: colour at x,y (e.g. did the button turn green). Combine with the script tool's {do:'expect'} steps to check inside a macro (fail fast).",
      input: {
        type: "object",
        properties: {
          check: { type: "string", enum: ["changed", "text", "title", "pixel"], description: "What to verify." },
          window: { type: "string", description: "Window id or title/process substring (for target=window and check=title)." },
          target: { type: "string", enum: ["screen", "window", "monitor"], description: "What to look at (default: window when 'window' given, else screen)." },
          monitor: { type: "integer", description: "Monitor index for target=monitor." },
          region: { type: "string", description: 'Limit to "x,y,w,h" (screen coords) — faster and more precise.' },
          text: { type: "string", description: "For check=text: the text to look for." },
          absent: { type: "boolean", description: "For check=text: true = expect it to be GONE (e.g. dialog closed)." },
          pixel: { type: "string", description: 'For check=pixel: "x,y" in screen coords.' },
          key: { type: "string", description: "For check=changed: a name for this region's baseline (default derived from target/region)." }
        },
        required: ["check"],
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        const target = input.target ?? (input.window ? "window" : "screen");
        const opts = { window: input.window, monitor: input.monitor };
        let r;
        if (input.check === "changed") {
          const key = String(input.key ?? `${target}:${input.window ?? ""}:${input.region ?? "all"}`);
          r = checkChanged(key, target, input.region, opts);
        } else if (input.check === "text") {
          r = checkText(String(input.text ?? ""), target, input.region, opts, input.absent === true);
        } else if (input.check === "title") {
          r = checkWindow(String(input.window ?? ""));
        } else if (input.check === "pixel") {
          const [x, y] = String(input.pixel ?? "").split(",").map((v) => Number(v.trim()));
          if (!Number.isFinite(x) || !Number.isFinite(y))
            throw new Error('verify: pixel musi być "x,y"');
          r = checkPixel(x, y, target, opts);
        } else {
          throw new Error(`verify: nieznany check '${input.check}'`);
        }
        return { content: `${r.ok ? "✓" : "✗"} ${r.message}`, metadata: { ok: r.ok, ...r.data ? { data: r.data } : {} } };
      }
    },
    {
      name: "write",
      description: "Write text into a CHOSEN window — you pick the window and it goes there. The tool does the boring parts: raises the window (and drops the topmost flag afterwards), types (posted messages first — no focus needed — with real input as fallback for WinUI/UWP), optionally presses Enter, and (by default) VERIFIES with OCR that the text really landed. Returns a short ✓/✗. Use it instead of keyboard when you know the target window; use computer_use_keyboard when you need fine control over keys/combos.",
      input: {
        type: "object",
        properties: {
          window: { type: "string", description: "Target window (id or title/process substring)." },
          text: { type: "string", description: "Text to write (\\n = Enter, \\t = Tab)." },
          submit: { type: "boolean", description: "Press Enter after writing (e.g. submit a chat message)." },
          method: { type: "string", enum: ["auto", "posted", "real"], description: "auto (default): posted first, real fallback; posted: messages only; real: SendInput only." },
          verify: { type: "boolean", description: "Read the window back with OCR to confirm the text landed (default true; disable to save a few seconds)." }
        },
        required: ["window", "text"],
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        await requireComputerUse("pisanie do okna");
        const text = String(input.text ?? "");
        if (!text)
          throw new Error("write: podaj text");
        const info = callBridge({ command: "resolve", window: String(input.window) });
        const id = Number(info?.id);
        if (!id)
          throw new Error(`write: nie znalazłem okna "${input.window}"`);
        const method = String(input.method ?? "auto");
        const notes = [];
        const raised = await mouseCommand(`seq ${b64(`raise ${id}`)}`);
        notes.push(`okno: ${raised}`);
        const typePosted = () => String(callBridge({ command: "keyboard", action: "type", text, window: String(id) })?.result ?? "ok");
        const typeReal = async () => {
          await mouseCommand(`seq ${b64(`type ${b64(text)}`)}`);
          return "ok";
        };
        const submitKey = async () => {
          if (input.submit)
            await mouseCommand(`seq ${b64("keys enter")}`);
        };
        let used = method === "real" ? "real" : "posted";
        let result;
        if (method === "real")
          result = await typeReal();
        else
          result = typePosted();
        await submitKey();
        let verified = "";
        if (input.verify !== false) {
          const probe = text.trim().replace(/\s+/g, " ").slice(0, 40);
          let chk = checkText(probe, "window", undefined, { window: String(id) });
          if (!chk.ok && method === "auto") {
            notes.push("posted nie zadziałało — próbuję realnego inputu");
            await mouseCommand(`seq ${b64("keys ctrl+a")}`);
            await mouseCommand(`seq ${b64("keys delete")}`);
            result = await typeReal();
            await submitKey();
            used = "real (fallback)";
            chk = checkText(probe, "window", undefined, { window: String(id) });
          }
          verified = chk.ok ? `✓ zweryfikowane: ${chk.message}` : `✗ NIE widzę tekstu: ${chk.message}`;
        }
        await mouseCommand(`seq ${b64(`untop ${id}`)}`);
        return {
          content: `Write → "${info?.title ?? input.window}": ${result} (metoda: ${used})${verified ? `
` + verified : ""}
${notes.join(`
`)}`,
          metadata: { window: info?.title, id, used, verified }
        };
      }
    },
    {
      name: "user_click",
      description: "Click like a HUMAN — for apps that must treat it as a normal user click (Chromium/Electron windows like Avast's UI, games, launchers). The REAL cursor travels to the target in many small steps, settles with a micro-move, then presses and releases with a realistic duration (OS-level input, not posted messages). It also checks window permissions first: if the target runs ELEVATED (antivirus/security UIs usually do) and the agent does not, it reports that clearly instead of silently doing nothing (Windows UIPI blocks such input).",
      input: {
        type: "object",
        properties: {
          x: { type: "integer", description: "Target X (screen pixels)." },
          y: { type: "integer", description: "Target Y." },
          button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)." },
          double: { type: "boolean", description: "Double click." },
          restore: { type: "boolean", description: "Put the user's cursor back afterwards (default true)." },
          window: { type: "string", description: "Optional target window (id or title/process substring): it gets raised first and its permissions are checked." }
        },
        required: ["x", "y"],
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        await requireComputerUse("kliknięcie jak użytkownik");
        const notes = [];
        if (input.window) {
          try {
            const chk = callBridge({ command: "integrity", window: String(input.window) });
            if (chk?.can_control === false) {
              return {
                content: `✗ Nie mogę klikać w "${chk.window}": to okno działa z podniesionymi uprawnieniami (elevated), a agent nie. Windows (UIPI) zablokuje taki input — uruchom Sir Code jako administrator albo kliknij tam ręcznie.`,
                metadata: chk
              };
            }
            if (chk?.elevated === true)
              notes.push("okno jest elevated, ale agent też — input powinien przejść");
            if (chk?.id) {
              const raised = await mouseCommand(`seq ${b64(`raise ${chk.id}`)}`);
              notes.push(`okno: ${raised}`);
            }
          } catch (e) {
            notes.push(`nie udało się sprawdzić/wyniesć okna: ${String(e?.message ?? e).slice(0, 100)}`);
          }
        }
        const parts = [`hclick ${Math.round(Number(input.x))} ${Math.round(Number(input.y))}`, String(input.button ?? "left")];
        if (input.double === true)
          parts.push("dbl");
        if (input.restore === false)
          parts.push("norestore");
        const r = await mouseCommand(parts.join(" "));
        return {
          content: `Klik jak użytkownik: ${r}${notes.length ? `
` + notes.join(`
`) : ""}`,
          metadata: { result: r, notes }
        };
      }
    },
    {
      name: "ui",
      description: "PRECISE, element-level control of native Windows apps via UI Automation — the desktop equivalent of the browser's refs: you name what you want, the system finds and clicks it; no pixel guessing. Workflow: action='tree' (or 'find') returns elements with refs like @u12; then action='act' with that ref (prefers semantic patterns: invoke/toggle/select/expand/value/range; falls back to a click at the element's center through the agent mouse). refs expire after a new tree/find. Also: hover (glide the agent cursor onto an element), drag (ref to ref), read state, scroll_into_view.",
      input: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["tree", "find", "act", "hover", "drag"], description: "tree/find = inspect elements (returns refs); act/hover/drag = use a ref." },
          window: { type: "string", description: "For tree/find: window (id or title substring). Omit for the whole desktop (shallow depth recommended)." },
          depth: { type: "integer", description: "For tree: max depth (default 3)." },
          max: { type: "integer", description: "For tree/find: max elements (default 120 / 50)." },
          name: { type: "string", description: "For find: case-insensitive substring of the element name." },
          type: { type: "string", description: "For find: control type substring, e.g. Button, Edit, CheckBox, ComboBox, ListItem, MenuItem, TabItem." },
          ref: { type: "string", description: "For act/hover: element ref from the latest tree/find, e.g. @u12." },
          act: { type: "string", enum: ["click", "invoke", "focus", "set_value", "get_value", "text", "read", "toggle", "select", "expand", "collapse", "scroll_into_view", "set_range"], description: "For act: what to do with the element (default: read). 'text' reads the element's text content." },
          value: { type: "string", description: "For set_value / set_range." },
          from: { type: "string", description: "For drag: source element ref." },
          to: { type: "string", description: "For drag: target element ref." }
        },
        required: ["action"],
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        notifyActivity();
        if (["act", "drag", "hover"].includes(input.action))
          await requireComputerUse("sterowanie elementami (UI Automation)");
        const resolveHwnd = () => {
          if (!input.window)
            return 0;
          try {
            const resolved = callBridge({ command: "resolve", window: input.window });
            return resolved.id;
          } catch (error) {
            rethrow(error);
          }
        };
        switch (input.action) {
          case "tree": {
            const hwnd = resolveHwnd();
            const data = await uiCommand(`ui-tree ${hwnd} ${input.depth ?? 3} ${input.max ?? 120}`);
            return { content: String(data.content ?? "").trim() || "(brak elementów)", metadata: { count: data.count } };
          }
          case "find": {
            const hwnd = resolveHwnd();
            const data = await uiCommand(`ui-find ${hwnd} ${b64(input.name)} ${b64(input.type)} ${input.max ?? 50}`);
            return { content: String(data.content ?? "").trim() || "(brak dopasowań)", metadata: { count: data.count } };
          }
          case "act": {
            if (!input.ref)
              throw new Error("ref jest wymagany dla act");
            const data = await uiCommand(`ui-act ${input.ref} ${input.act ?? "read"} ${b64(input.value)}`);
            return { content: `OK: ${data.result ?? ""}`, metadata: { result: data.result } };
          }
          case "hover": {
            if (!input.ref)
              throw new Error("ref jest wymagany dla hover");
            const data = await uiCommand(`ui-hover ${input.ref}`);
            return { content: `Kursor agenta nad elementem (${data.result}).`, metadata: { at: data.result } };
          }
          case "drag": {
            if (!input.from || !input.to)
              throw new Error("from i to są wymagane dla drag");
            const data = await uiCommand(`ui-drag ${input.from} ${input.to}`);
            return { content: `OK: ${data.result ?? ""}`, metadata: { result: data.result } };
          }
          default:
            throw new Error(`unknown ui action '${input.action}'`);
        }
      }
    },
    {
      name: "mode",
      description: `Computer-use mode gate. 'normal' (default): the agent may take screenshots and manage windows, but the mouse and keyboard are BLOCKED. 'on': enables all input tools (mouse, keyboard, UI Automation actions) AND shows a permanent on-screen notice ("Komputerem steruje Sir Code") that stays visible until the mode is turned off. Use action='status' to check.`,
      input: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["status", "on", "off"], description: "status (default) | on | off." }
        },
        additionalProperties: false
      },
      options: { namespace: "computer_use" },
      execute: async (input) => {
        const action = input.action ?? "status";
        if (action === "status") {
          const mode2 = await modeStatus();
          return {
            content: mode2 === "computer" ? "Tryb: computer use — pełna kontrola (mysz, klawiatura, UI Automation); na ekranie widnieje informacja, że agent używa komputera." : "Tryb: normalny — mysz i klawiatura zablokowane; dozwolone zrzuty ekranu i operacje na oknach.",
            metadata: { mode: mode2 }
          };
        }
        const mode = await setComputerUseMode(action === "on");
        return {
          content: mode === "computer" ? 'Włączono tryb computer use — na ekranie pojawiła się (i pozostanie) informacja, że agent używa komputera. Wyłącz go przez computer_use_mode { action: "off" }, gdy skończysz.' : "Wyłączono tryb computer use — informacja na ekranie zniknęła, mysz i klawiatura są zablokowane.",
          metadata: { mode }
        };
      }
    }
  ];
}
export {
  makeTools
};
