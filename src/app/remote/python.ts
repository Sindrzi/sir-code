// Runs the agent's Python programs on this phone (src/worker/phoneJobs.ts). Each
// gets a frame without an origin and without network (mobile/frames), with
// copies of the chat's files. Only this page loads anything: Python itself comes
// with the app, and a package the program imports from its maker, checked
// against the hash that came with the app.

import { JOB_BEAT, type PhoneJob, type PhoneJobResult } from '../../shared/phoneJobs'
import { api } from '../lib/api'
import { readCloudFile } from '../lib/cloudFiles'
import { send } from '../lib/transport'

type Lock = { version: string; from: string; urls: Record<string, string>; lock: { packages: Record<string, { file_name: string; sha256: string }> } }
type Made = { path: string; bytes: Uint8Array<ArrayBuffer> }
type Program = { code: string; look: string[]; seconds: number; files: { path: string; bytes: ArrayBuffer }[] }
type Said =
  | { type: 'need'; name: string }
  | { type: 'started' }
  | { type: 'print'; text: string }
  | { type: 'done'; error: string; files: Made[]; images: { name: string; dataUrl: string }[] }

const MAX_PRINTED = 400_000
/** Python and its packages on a slow phone and line. */
const MAX_START = 240_000
const CACHE = 'sircode-python-'

const asset = async (name: string) => {
  const response = await fetch(`/frames/${name}`)
  if (!response.ok) throw new Error('This version of the app has no Python.')
  return response
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/** A package, from this phone when it was loaded before. */
export async function loadPackage({ version, from, urls, lock }: Lock, name: string): Promise<ArrayBuffer> {
  const entry = Object.values(lock.packages).find((each) => each.file_name === name)
  if (!entry) throw new Error(`${name} is not among the packages.`)
  const url = urls[name] ?? from + name
  const right = async (bytes: ArrayBuffer) => hex(await crypto.subtle.digest('SHA-256', bytes)) === entry.sha256
  const store = await caches.open(CACHE + version).catch(() => null)
  const kept = await store?.match(url)
  if (kept) {
    const bytes = await kept.arrayBuffer()
    if (await right(bytes)) return bytes
  }
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => null)
  if (!response?.ok) throw new Error(`The package ${name.split('-')[0]} could not be downloaded.`)
  const bytes = await response.arrayBuffer()
  if (!(await right(bytes))) throw new Error(`The package ${name.split('-')[0]} is not the one this app expects, so it was not used.`)
  // A full phone only means that it is loaded again next time.
  await store?.put(url, new Response(bytes.slice(0))).catch(() => {})
  return bytes
}

const forgetOld = async (version: string) => {
  for (const name of await caches.keys()) if (name.startsWith(CACHE) && name !== CACHE + version) await caches.delete(name)
}

/** Runs one program to its end, its time limit or `signal`. */
export async function runPython({ code, look, seconds, files }: Program, signal: AbortSignal): Promise<PhoneJobResult & { files: Made[] }> {
  const [lock, worker, ...parts] = await Promise.all([
    asset('python-lock.json').then((response) => response.json() as Promise<Lock>),
    asset('python-worker.js').then((response) => response.text()),
    ...['pyodide.mjs', 'pyodide.asm.mjs'].map((name) => asset(name).then(async (response) => [name, await response.text()] as const)),
    ...['pyodide.asm.wasm', 'python_stdlib.zip'].map((name) => asset(name).then(async (response) => [name, await response.arrayBuffer()] as const)),
  ])
  void forgetOld(lock.version).catch(() => {})

  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.title = 'Python'
  frame.ariaHidden = 'true'
  frame.style.cssText = 'position:fixed;width:1px;height:1px;left:-9px;top:0;border:0;opacity:0;pointer-events:none'
  const { port1: port, port2: theirs } = new MessageChannel()
  let output = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let heard: ((event: MessageEvent) => void) | undefined
  try {
    return await new Promise((resolve) => {
      const end = (error: string, done: { files: Made[]; images: { name: string; dataUrl: string }[] } = { files: [], images: [] }) => resolve({ output, ...(error ? { error } : {}), images: done.images, files: done.files })
      const limit = (ms: number, error: string) => {
        clearTimeout(timer)
        timer = setTimeout(() => end(error), ms)
      }
      signal.addEventListener('abort', () => end('Stopped.'), { once: true })
      limit(MAX_START, 'Python did not start on the phone in time. Its packages may be loading over a slow connection: try once more.')
      port.onmessage = ({ data }: MessageEvent<Said>) => {
        if (data.type === 'print') output = output.length < MAX_PRINTED ? output + data.text : output
        else if (data.type === 'started') limit(seconds * 1000, `The program did not end within ${seconds} seconds, so it was stopped and its files were not kept. Make it do less, or give a longer timeout_seconds.`)
        else if (data.type === 'done') end(data.error, data)
        else
          loadPackage(lock, data.name).then(
            (bytes) => port.postMessage({ name: data.name, bytes }, [bytes]),
            (error: Error) => port.postMessage({ name: data.name, error: error.message }),
          )
      }
      heard = ({ source, data }) => {
        if (source !== frame.contentWindow) return
        if (data?.failed) end(`Python could not start on this phone: ${String(data.failed).slice(0, 500)}`)
        if (!data?.ready) return
        const core = Object.fromEntries(parts as (readonly [string, string | ArrayBuffer])[])
        // '*': the frame has no origin to name. It is ours, and what it gets is only the program.
        frame.contentWindow!.postMessage({ worker, job: { core, lock: lock.lock, code, look, files } }, '*', [theirs])
      }
      addEventListener('message', heard)
      frame.src = '/frames/python.html'
      document.body.appendChild(frame)
    })
  } finally {
    clearTimeout(timer)
    if (heard) removeEventListener('message', heard)
    port.close()
    // The worker ends with its frame.
    frame.remove()
  }
}

let busy = false

/** Takes one of the waiting programs. The rest waits for the next look at them. */
export async function takePhoneJob(ids: string[]): Promise<void> {
  if (busy || !ids.length) return
  busy = true
  const at = `/phone-jobs/${ids[0]}`
  const over = new AbortController()
  let beat: ReturnType<typeof setInterval> | undefined
  try {
    const taken = await send(`${at}/take`, { method: 'POST' })
    // Another phone of this person was faster.
    if (!taken.ok) return
    beat = setInterval(() => {
      void send(`${at}/alive`, { method: 'POST' }).then((response) => response.status === 410 && over.abort(), () => {})
    }, JOB_BEAT)
    const job = (await taken.json()) as PhoneJob
    let result: PhoneJobResult
    try {
      const files = await Promise.all(job.files.map(async ({ path, url }) => ({ path, bytes: await (await readCloudFile(url)).arrayBuffer() })))
      const { files: made, ...rest } = await runPython({ ...job, files }, over.signal)
      for (const { path, bytes } of made) await send(`${at}/file?${new URLSearchParams({ path })}`, { method: 'PUT', body: new Blob([bytes]) })
      result = job.left ? { ...rest, output: `${rest.output}\n(${job.left} files of this chat did not come along: together they are too large. Name a file in the program to have it.)` } : rest
    } catch (error) {
      result = { output: '', error: error instanceof Error ? error.message : 'The program could not run on the phone.' }
    }
    await api(`${at}/done`, { method: 'POST', json: result })
  } catch {
    // Nobody waits for it any more, or the line is down: the service says so to the agent.
  } finally {
    clearInterval(beat)
    busy = false
  }
}
