// Programs for the person's phone. The cloud runs none, so run_python becomes a
// job here; a phone that looks at GET /chat/running takes it, runs it in a page
// without network and sends back what it printed and the files it made
// (src/app/remote/python.ts). Kept in memory: a job is over with its reply.

import { JOB_SILENCE, MAX_JOB_BYTES, MAX_JOB_FILES, MAX_JOB_SAVED, type PhoneJob, type PhoneJobFile, type PhoneJobResult } from '../shared/phoneJobs'
import type { Env } from './env'
import { scoped } from './scope'
import { callService } from './service'
import type { ToolDef, ToolImage, ToolOutcome } from './tools'

export const PYTHON = 'run_python'
const MAX_CODE = 200_000
const MAX_OUTPUT = 60_000
const MAX_LOOK = 4
/** Until a phone takes it. */
const MAX_WAIT = 40_000

export const PYTHON_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: PYTHON,
    description:
      "Runs a short Python 3.14 program on the person's phone and returns what it prints. Use it instead of working things out yourself: exact calculations, hashes, dates, statistics, and reading or converting data. Use it also to make, read and change files: charts and pictures (matplotlib, Pillow, opencv), animated GIFs (no MP4: there is no ffmpeg), sound (wave, numpy, soundfile), Word, Excel, PowerPoint and PDF files (docx, openpyxl, pptx, pypdf, reportlab, fpdf), archives. The program starts in the folder of this chat with the chat's files in it, and the files it writes or changes there are kept. Packages load when the code imports them: also pandas, scipy, scikit-learn, sympy, lxml, bs4, qrcode and most of what Pyodide has. There is no network, no input and no other program, nothing stays in memory between runs, and the phone's app has to be open. Save a chart with savefig, then show a file to the person by writing @ and its path in your reply, e.g. @chart.png.",
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'The whole program. What it prints comes back.' },
        look: { type: 'array', items: { type: 'string' }, description: 'Up to 4 picture files you want to see after the run, e.g. a chart it just made or a photo the person sent. Only if you can see images.' },
      },
      required: ['code'],
    },
  },
}

type Job = {
  conversationId: string
  code: string
  look: string[]
  seconds: number
  state: 'waiting' | 'taken'
  /** When the phone last said something. */
  heard: number
  saved: string[]
  end(result: PhoneJobResult): void
}
const jobs = scoped(() => new Map<string, Job>())

/** The jobs no phone has taken yet. */
export const waitingJobs = (): string[] => [...jobs].filter(([, job]) => job.state === 'waiting').map(([id]) => id)

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string' && each.trim() !== '') : [])

/** run_python, or null for any other tool. */
export async function runPhoneTool(env: Env, name: string, input: unknown, { chat, timeoutMs, signal }: { chat: string; timeoutMs: number; signal: AbortSignal }): Promise<ToolOutcome | null> {
  if (name !== PYTHON || !env.CLOUD) return null
  const { code, look } = (input ?? {}) as { code?: unknown; look?: unknown }
  if (typeof code !== 'string' || !code.trim()) return { error: 'Give the program in "code".' }
  if (code.length > MAX_CODE) return { error: `A program can be up to ${MAX_CODE.toLocaleString('en')} characters. Put data into a file of the chat and read it.` }
  const id = crypto.randomUUID()
  const seconds = Math.max(5, Math.round(timeoutMs / 1000))
  let job!: Job
  let over: ReturnType<typeof setInterval> | undefined
  const result = await new Promise<PhoneJobResult>((resolve) => {
    const asked = Date.now()
    job = { conversationId: chat, code, look: strings(look).slice(0, MAX_LOOK), seconds, state: 'waiting', heard: asked, saved: [], end: resolve }
    jobs.set(id, job)
    const stop = () => resolve({ output: '', error: 'Stopped.' })
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    over = setInterval(() => {
      if (job.state === 'waiting' && Date.now() - asked > MAX_WAIT) resolve({ output: '', error: "No phone took the program: run_python needs the Sir Code app open on the person's phone. Do what you can without it, or ask them to keep the app open and try again." })
      if (job.state === 'taken' && Date.now() - job.heard > JOB_SILENCE) resolve({ output: '', error: 'The phone stopped answering while the program ran, for example because the app was closed. Ask the person to keep it open, then run it again.' })
    }, 1_000)
  })
  clearInterval(over)
  jobs.delete(id)
  const printed = result.output.length > MAX_OUTPUT ? `${result.output.slice(0, MAX_OUTPUT / 2)}\n… ${(result.output.length - MAX_OUTPUT).toLocaleString('en')} characters left out …\n${result.output.slice(-MAX_OUTPUT / 2)}` : result.output
  const output = [printed.trimEnd(), ...job.saved].filter(Boolean).join('\n')
  // What was printed before it failed is often the reason.
  if (result.error) return { error: [result.error, ...(output ? [`Before that:\n${output}`] : [])].join('\n\n') }
  const images = (result.images ?? []).filter((image): image is ToolImage => typeof image?.name === 'string' && typeof image.dataUrl === 'string' && /^data:image\/(?:png|jpeg);base64,/.test(image.dataUrl) && image.dataUrl.length < 4_000_000).slice(0, MAX_LOOK)
  return { output: output || 'It ran and printed nothing.', ...(images.length ? { images } : {}) }
}

/** Gives a job to the phone that asks first; null when it is taken or over. */
export async function takeJob(env: Env, id: string): Promise<PhoneJob | null> {
  const job = jobs.get(id)
  if (!job || job.state !== 'waiting') return null
  job.state = 'taken'
  job.heard = Date.now()
  const response = await callService(env, '/job/files', { json: { chat: job.conversationId } })
  const { items = [] } = (await response.json()) as { items?: PhoneJobFile[] }
  // What the program names comes first, then the newest.
  const named = ({ path }: PhoneJobFile) => job.look.includes(path) || job.code.includes(path.slice(path.lastIndexOf('/') + 1))
  let room = MAX_JOB_BYTES
  const files: PhoneJobFile[] = []
  for (const file of [...items.filter(named), ...items.filter((file) => !named(file))]) {
    if (file.bytes > room || files.length >= MAX_JOB_FILES) continue
    room -= file.bytes
    files.push(file)
  }
  return { code: job.code, look: job.look, seconds: job.seconds, files, left: items.length - files.length }
}

const taken = (id: string) => {
  const job = jobs.get(id)
  if (job?.state !== 'taken') return null
  job.heard = Date.now()
  return job
}

/** Whether the job is still wanted. */
export const jobAlive = (id: string): boolean => taken(id) !== null

/** Keeps a file the program wrote; what is wrong with it goes into the answer to the model. */
export async function saveJobFile(env: Env, id: string, path: string, body: ArrayBuffer): Promise<boolean> {
  const job = taken(id)
  if (!job) return false
  if (job.saved.length >= MAX_JOB_SAVED) return true
  const response = await callService(env, `/job/save?${new URLSearchParams({ chat: job.conversationId, path })}`, { body })
  const { output, error } = (await response.json()) as { output?: string; error?: string }
  job.saved.push(output ?? `${path} was not saved: ${error ?? 'the files could not be reached.'}`)
  if (job.saved.length === MAX_JOB_SAVED) job.saved.push(`Only the first ${MAX_JOB_SAVED} files were saved. Put many files into one archive.`)
  return true
}

export function endJob(id: string, result: unknown): boolean {
  const job = taken(id)
  if (!job) return false
  const { output, error, images } = (result ?? {}) as Partial<PhoneJobResult>
  job.end({ output: typeof output === 'string' ? output : '', ...(typeof error === 'string' && error ? { error } : {}), ...(Array.isArray(images) ? { images } : {}) })
  return true
}
