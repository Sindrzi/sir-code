// Decision models (Jev and others): typed questions about text and pictures,
// answered with probabilities instead of prose. One call takes many questions,
// many items, or a different set of questions for every item; the items are
// asked side by side.

import type { OpenCodeAccess } from './opencodeApi'
import type { ToolOutcome } from './tools'

export const DECISION_MODELS = ['jev-1.16', 'gemini-decision-2', 'gpt-6-luna-decision'] as const
const DEFAULT_MODEL = DECISION_MODELS[0]
/** Takes over when the material does not fit Jev and no model was named. */
const LARGE_MODEL = 'gemini-decision-2'

const TYPES = ['yes_no', 'choice', 'multiple_choice', 'score', 'box'] as const
type QuestionType = (typeof TYPES)[number]
export type Question = { id: string; type: QuestionType; question: string; options: { name: string; description: string | null }[]; levels: string[] }
type Material = { text: string; files: string[]; images: string[]; questions: Question[] }
type Item = Material & { id: string }
export type DecideInput = { model: string | null; shared: Material; items: Item[]; itemsFile: string | null }

const MAX_ITEMS = 5_000
const MAX_OPTIONS = 255
/** The most questions every model takes in one request. */
const MAX_QUESTIONS = 1_000
const AT_ONCE = 12
const TRIES = 4

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const string = (value: unknown) => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')
const strings = (value: unknown) => (Array.isArray(value) ? value.map(string).filter(Boolean) : string(value) ? [string(value)] : [])

class InputError extends Error {}

function parseQuestion(value: unknown, at: number): Question {
  const input = record(value)
  const id = string(input.id) || `q${at + 1}`
  const type = string(input.type) as QuestionType
  if (!TYPES.includes(type)) throw new InputError(`Question "${id}" needs a type: ${TYPES.join(', ')}.`)
  const question = string(input.question)
  if (!question) throw new InputError(`Question "${id}" has no question text.`)
  const options = (Array.isArray(input.options) ? input.options : [])
    .map((option) => (typeof option === 'object' ? { name: string(record(option).name), description: string(record(option).description) || null } : { name: string(option), description: null }))
    .filter((option) => option.name)
  const levels = strings(input.levels)
  if (type === 'choice' || type === 'multiple_choice') {
    if (options.length < (type === 'choice' ? 2 : 1) || options.length > MAX_OPTIONS) throw new InputError(`Question "${id}" needs ${type === 'choice' ? 2 : 1} to ${MAX_OPTIONS} options.`)
    if (new Set(options.map((option) => option.name)).size !== options.length) throw new InputError(`Question "${id}" names an option twice.`)
  }
  if (type === 'score' && (levels.length < 2 || levels.length > 10)) throw new InputError(`Question "${id}" needs 2 to 10 levels, lowest first.`)
  return { id, type, question, options, levels }
}

const parseMaterial = (input: Record<string, unknown>): Material => ({
  text: typeof input.text === 'string' ? input.text : '',
  files: strings(input.files),
  images: strings(input.images),
  questions: (Array.isArray(input.questions) ? input.questions : []).map(parseQuestion),
})

/** The items of a call or of its items_file, checked against the shared part. */
function parseItems(values: unknown[], shared: Material): Item[] {
  if (values.length > MAX_ITEMS) throw new InputError(`That is ${values.length} items; one call takes up to ${MAX_ITEMS}.`)
  const items = values.map((value, at): Item => {
    // A row of a data file without the known fields is itself the material.
    const known = value && typeof value === 'object' && !Array.isArray(value) && ['text', 'files', 'images'].some((key) => key in value)
    const material = parseMaterial(known ? record(value) : { text: typeof value === 'string' ? value : JSON.stringify(value), questions: record(value).questions })
    return { ...material, id: string(record(value).id) || String(at + 1) }
  })
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(item.id)) throw new InputError(`Two items have the id "${item.id}".`)
    seen.add(item.id)
    checkQuestions(item, shared)
  }
  return items
}

function checkQuestions(item: Item, shared: Material): void {
  const questions = [...shared.questions, ...item.questions]
  if (!questions.length) throw new InputError(`Item "${item.id}" has no question: give it its own, or put questions for every item at the top.`)
  const ids = new Set<string>()
  for (const question of questions) {
    if (ids.has(question.id)) throw new InputError(`The question id "${question.id}" is used twice for item "${item.id}".`)
    ids.add(question.id)
  }
  const images = shared.images.length + item.images.length
  if (questions.some((question) => question.type === 'box') && images !== 1) throw new InputError('A box question needs exactly one image per item to look in.')
  if (!images && !(shared.text + item.text).trim() && !shared.files.length && !item.files.length) throw new InputError(`Nothing to judge${item.id === '1' ? '' : ` in item "${item.id}"`}: give text, files or images.`)
}

export function parseDecide(input: unknown): DecideInput | { error: string } {
  const value = record(input)
  try {
    const shared = parseMaterial(value)
    const model = string(value.model)
    if (model && !(DECISION_MODELS as readonly string[]).includes(model)) throw new InputError(`There is no decision model "${model}". Choose ${DECISION_MODELS.join(', ')}.`)
    const itemsFile = string(value.items_file) || null
    const listed = Array.isArray(value.items) ? value.items : []
    if (itemsFile && listed.length) throw new InputError('Give items or items_file, not both.')
    if (!shared.questions.length && !listed.length && !itemsFile) throw new InputError('Give at least one question.')
    const items = itemsFile ? [] : parseItems(listed.length ? listed : [{ text: '' }], shared)
    return { model: model || null, shared, items, itemsFile }
  } catch (error) {
    if (error instanceof InputError) return { error: error.message }
    throw error
  }
}

/** Items from a file: a JSON array, one JSON value per line, or one text per line. */
export function readItems(text: string): unknown[] {
  try {
    const all = JSON.parse(text) as unknown
    if (Array.isArray(all)) return all
  } catch {
    /* not one JSON document */
  }
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      if (!/^\s*[{["]/.test(line)) return line
      try {
        return JSON.parse(line) as unknown
      } catch {
        return line
      }
    })
}

// --- The wire ---------------------------------------------------------------

type Wire = Record<string, { type: string; instructions: string; criteria?: unknown }>

/** The questions as the models take them. Multiple choice is one yes/no per option. */
export function wireQuestions(questions: Question[]): Wire {
  const wire: Wire = {}
  for (const { id, type, question, options, levels } of questions) {
    if (type === 'yes_no') wire[id] = { type: 'noul', instructions: question }
    else if (type === 'box') wire[id] = { type: 'box', instructions: question }
    else if (type === 'score') wire[id] = { type: 'score', instructions: question, criteria: levels }
    else if (type === 'choice') wire[id] = { type: 'choice', instructions: question, criteria: Object.fromEntries(options.map((option) => [option.name, option.description])) }
    else {
      options.forEach((option, at) => {
        wire[`${id}#${at}`] = { type: 'noul', instructions: `${question}\nSeveral options may apply. Does this one: ${option.name}${option.description ? ` (${option.description})` : ''}?` }
      })
    }
  }
  return wire
}

type Box = { left: number; top: number; right: number; bottom: number }
export type Answer = {
  answer: boolean | string | string[] | number | Box | null
  probability?: number
  confidence?: number
  level?: string
  probabilities?: Record<string, number>
}
/** How much of the sent picture the original fills; the rest is padding. */
type Scale = { scaleX: number; scaleY: number }

const round = (value: unknown, digits = 2) => {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : 0
  return Math.round(number * 10 ** digits) / 10 ** digits
}
const probabilities = (value: unknown, name: (key: string) => string = (key) => key) => Object.fromEntries(Object.entries(record(value)).map(([key, share]) => [name(key), round(share)]))

export function readAnswers(questions: Question[], raw: Record<string, unknown>, scale: Scale = { scaleX: 1, scaleY: 1 }): Record<string, Answer> {
  const answers: Record<string, Answer> = {}
  for (const { id, type, options, levels } of questions) {
    const value = record(raw[id])
    const confidence = typeof value.confidence === 'number' ? { confidence: round(value.confidence) } : {}
    if (type === 'yes_no') answers[id] = { answer: Number(value.noul) >= 0.5, probability: round(value.noul) }
    else if (type === 'choice') answers[id] = { answer: string(value.choice), ...confidence, probabilities: probabilities(value.probabilities) }
    else if (type === 'score') {
      const shares = Object.entries(record(value.probabilities)).sort((a, b) => Number(b[1]) - Number(a[1]))
      const likely = levels[Number(shares[0]?.[0] ?? Math.round(Number(value.score)))]
      answers[id] = { answer: round(value.score), ...(likely ? { level: likely } : {}), ...confidence, probabilities: probabilities(value.probabilities) }
    } else if (type === 'box') {
      const box = record(value.box)
      const side = (at: string, by: number) => Math.min(1, round(Number(box[at]) * by, 3))
      answers[id] = {
        answer: value.box ? { left: side('left', scale.scaleX), top: side('top', scale.scaleY), right: side('right', scale.scaleX), bottom: side('bottom', scale.scaleY) } : null,
        ...confidence,
      }
    } else {
      const shares = options.map((option, at) => [option.name, round(record(raw[`${id}#${at}`]).noul)] as const)
      answers[id] = { answer: shares.filter(([, share]) => share >= 0.5).map(([name]) => name), probabilities: Object.fromEntries(shares) }
    }
  }
  return answers
}

// --- Asking -----------------------------------------------------------------

type Picture = Scale & { dataUrl: string }
export type DecideDeps = {
  access: OpenCodeAccess[]
  readText: (path: string) => Promise<{ text: string } | { error: string }>
  readImage: (path: string) => Promise<Picture | { error: string }>
  fetcher?: typeof fetch
  pause?: (ms: number) => Promise<void>
}
type ItemResult = { id: string; answers?: Record<string, Answer>; error?: string; model?: string }
export type DecideRun = { model: string; questions: Question[]; items: ItemResult[]; tokens: number; cost: number; requests: number }

class AskError extends Error {
  constructor(message: string, readonly tooLarge = false) {
    super(message)
  }
}

const errorText = (body: unknown): string => {
  const { error, detail, message } = record(body)
  const inner = record(Array.isArray(detail) ? detail[0] : detail)
  return string(record(error).message) || string(error) || string(inner.message) || string(inner.msg) || string(inner.error_type) || string(message)
}

export async function runDecide(input: DecideInput, deps: DecideDeps): Promise<DecideRun> {
  const { shared } = input
  const fetcher = deps.fetcher ?? fetch
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const spent = { tokens: 0, cost: 0, requests: 0 }
  /** The way in that worked last: the others are not tried again for every item. */
  let way = 0

  const post = async (model: string, state: unknown, questions: Wire): Promise<Record<string, unknown>> => {
    const body = JSON.stringify({ model, state, questions })
    let last = ''
    for (let at = way; at < deps.access.length; at++) {
      const access = deps.access[at]
      for (let attempt = 1; ; attempt++) {
        const response = await fetcher(`${access.url}/systemone/v1/systemone`, {
          method: 'POST',
          headers: { ...access.headers, authorization: `Bearer ${access.token}`, 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(90_000),
        }).catch(() => null)
        const answer = (await response?.json().catch(() => null)) as unknown
        if (response?.ok) {
          way = at
          const usage = record(record(answer).usage)
          const cost = Number(record(usage.opencode).list_cost)
          spent.requests++
          spent.tokens += Number(usage.input_tokens) || 0
          spent.cost += Number.isFinite(cost) ? cost : 0
          return record(record(answer).answers)
        }
        last = errorText(answer) || (response ? `HTTP ${response.status}` : 'OpenCode could not be reached')
        if (/max_tokens_exceeded|too (many|long)|context/i.test(last) || response?.status === 413) throw new AskError('That is too much for one question.', true)
        if (response && response.status !== 429 && response.status < 500) {
          // This key or plan does not cover it; the next one may.
          if ([401, 402, 403, 404].includes(response.status)) break
          throw new AskError(last)
        }
        // OpenCode says with a 500 that a plan lacks the model.
        if (/isn't included/i.test(last)) break
        if (attempt >= TRIES) throw new AskError(last)
        await pause(400 * 2 ** attempt)
      }
    }
    throw new AskError(last || 'No OpenCode key is set.')
  }

  /** Asks in halves when the questions together do not fit. */
  const ask = async (model: string, state: unknown, entries: [string, Wire[string]][]): Promise<Record<string, unknown>> => {
    const half = Math.ceil(entries.length / 2)
    const halves = async () => {
      const parts = await Promise.all([ask(model, state, entries.slice(0, half)), ask(model, state, entries.slice(half))])
      return { ...parts[0], ...parts[1] }
    }
    if (entries.length > MAX_QUESTIONS) return halves()
    try {
      return await post(model, state, Object.fromEntries(entries))
    } catch (error) {
      if (entries.length > 1 && error instanceof AskError && error.tooLarge) return halves()
      throw error
    }
  }

  const loaded = new Map<string, Promise<unknown>>()
  /** Shared files are read once for every item. */
  const once = <T,>(key: string, keep: boolean, read: () => Promise<T | { error: string }>): Promise<T> => {
    const known = loaded.get(key) as Promise<T> | undefined
    if (known) return known
    const work = read().then((value) => {
      if (value && typeof value === 'object' && 'error' in value) throw new AskError(String(value.error))
      return value as T
    })
    if (keep) loaded.set(key, work)
    return work
  }

  const stateOf = async (item: Item) => {
    const texts = [shared.text, item.text]
    const files = [...shared.files, ...item.files]
    for (const [at, path] of files.entries()) {
      const { text } = await once(`text ${path}`, at < shared.files.length, () => deps.readText(path))
      texts.push(`File ${path}:\n${text}`)
    }
    const text = texts.filter((part) => part.trim()).join('\n\n')
    const paths = [...shared.images, ...item.images]
    if (!paths.length) return { state: text as unknown, scale: undefined }
    const pictures = await Promise.all(paths.map((path, at) => once<Picture>(`image ${path}`, at < shared.images.length, () => deps.readImage(path))))
    const parts = pictures.flatMap(({ dataUrl }, at) => [
      { type: 'text', text: `Image ${at + 1} (${paths[at].split(/[\\/]/).pop()}):` },
      { type: 'image_url', image_url: { url: dataUrl } },
    ])
    return { state: [...(text ? [{ type: 'text', text }] : []), ...parts] as unknown, scale: pictures[0] }
  }

  const one = async (item: Item): Promise<ItemResult> => {
    try {
      const questions = [...shared.questions, ...item.questions]
      const { state, scale } = await stateOf(item)
      const entries = Object.entries(wireQuestions(questions))
      const model = input.model ?? DEFAULT_MODEL
      try {
        return { id: item.id, answers: readAnswers(questions, await ask(model, state, entries), scale) }
      } catch (error) {
        const larger = input.model === null && !questions.some((question) => question.type === 'box')
        if (!(error instanceof AskError && error.tooLarge)) throw error
        if (!larger) throw new AskError(`This is too much for ${model}. Shorten the material, use fewer images, or split it into items.`)
        return { id: item.id, answers: readAnswers(questions, await ask(LARGE_MODEL, state, entries), scale), model: LARGE_MODEL }
      }
    } catch (error) {
      if (error instanceof AskError) return { id: item.id, error: error.message }
      throw error
    }
  }

  const items: ItemResult[] = new Array(input.items.length)
  let next = 0
  const worker = async () => {
    for (let at = next++; at < input.items.length; at = next++) items[at] = await one(input.items[at])
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, input.items.length) }, worker))
  return { model: input.model ?? DEFAULT_MODEL, questions: [...shared.questions, ...input.items.flatMap((item) => item.questions)], items, ...spent }
}

// --- What the agent reads ---------------------------------------------------

const percent = (value: number | undefined) => `${Math.round((value ?? 0) * 100)}%`

function answerText(value: Answer): string {
  const { answer } = value
  if (typeof answer === 'boolean') return answer ? `yes (${percent(value.probability)})` : `no (${percent(1 - (value.probability ?? 0))})`
  if (Array.isArray(answer)) return `${answer.join(', ') || 'none'} (${Object.entries(value.probabilities ?? {}).map(([name, share]) => `${name} ${percent(share)}`).join(', ')})`
  if (typeof answer === 'number') return `${answer}${value.level ? ` "${value.level}"` : ''} (confidence ${percent(value.confidence)})`
  if (typeof answer === 'string') {
    const others = Object.entries(value.probabilities ?? {})
      .filter(([name, share]) => name !== answer && share >= 0.1)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
    return `${answer} (${[percent(value.probabilities?.[answer]), ...others.map(([name, share]) => `${name} ${percent(share)}`)].join(', ')})`
  }
  return answer ? `left ${answer.left}, top ${answer.top}, right ${answer.right}, bottom ${answer.bottom} (confidence ${percent(value.confidence)})` : 'not found'
}

/** Per question, how the answers fall over all the items. */
function tally(run: DecideRun): string[] {
  const all = new Map<string, Answer[]>()
  for (const item of run.items) for (const [id, answer] of Object.entries(item.answers ?? {})) all.set(id, [...(all.get(id) ?? []), answer])
  return [...all].map(([id, answers]) => {
    const first = answers[0].answer
    if (typeof first === 'boolean') {
      const yes = answers.filter((value) => value.answer === true).length
      return `${id}: ${yes} yes, ${answers.length - yes} no`
    }
    if (typeof first === 'number') return `${id}: average ${round(answers.reduce((sum, value) => sum + Number(value.answer), 0) / answers.length)}`
    if (typeof first === 'string' || Array.isArray(first)) {
      const counts = new Map<string, number>()
      for (const { answer } of answers) for (const name of [answer].flat()) counts.set(String(name), (counts.get(String(name)) ?? 0) + 1)
      return `${id}: ${[...counts].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => `${name} ${count}`).join(', ') || 'none'}`
    }
    return `${id}: found in ${answers.filter((value) => value.answer).length}`
  })
}

export function formatDecisions(run: DecideRun): ToolOutcome {
  const failed = run.items.filter((item) => item.error)
  if (failed.length === run.items.length) return { error: failed[0]?.error ?? 'There was nothing to ask about.' }
  const larger = run.items.filter((item) => item.model).length
  const head = [
    `${run.model}: ${run.items.length} ${run.items.length === 1 ? 'item' : 'items'}, ${run.tokens} tokens, $${run.cost.toFixed(5)}`,
    ...(larger ? [`${larger} too large for it went to ${LARGE_MODEL}`] : []),
    ...(failed.length ? [`${failed.length} failed`] : []),
  ].join('; ')
  const lines = run.items.map((item) => `${item.id}: ${item.error ? `failed: ${item.error}` : Object.entries(item.answers ?? {}).map(([id, value]) => `${id} = ${answerText(value)}`).join('; ')}`)
  const summary = [head, ...tally(run), ...failed.slice(0, 5).map((item) => `${item.id} failed: ${item.error}`)].join('\n')
  return {
    output: [head, ...lines].join('\n'),
    // One item per line: easy for grep and jq, and for the next items_file.
    file: { text: `{"model":${JSON.stringify(run.model)},"items":[\n${run.items.map((item) => JSON.stringify(item)).join(',\n')}\n]}\n`, extension: 'json', summary },
    spent: { model: run.model, tokens: run.tokens, cost: run.cost, requests: run.requests },
  }
}

/** The whole tool: reads the call, asks, and writes the answer. */
export async function decide(input: unknown, deps: DecideDeps): Promise<ToolOutcome> {
  const parsed = parseDecide(input)
  if ('error' in parsed) return { error: parsed.error }
  if (!deps.access.length) return { error: 'Decision models need OpenCode: sign in with it in Settings → AI providers, or set an OpenCode key.' }
  if (parsed.itemsFile) {
    const file = await deps.readText(parsed.itemsFile)
    if ('error' in file) return { error: file.error }
    const rows = readItems(file.text)
    if (!rows.length) return { error: `${parsed.itemsFile} holds no items.` }
    try {
      parsed.items = parseItems(rows, parsed.shared)
    } catch (error) {
      if (error instanceof InputError) return { error: error.message }
      throw error
    }
  }
  return formatDecisions(await runDecide(parsed, deps))
}

const QUESTIONS = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Short name for the answer.' },
      type: { type: 'string', enum: [...TYPES] },
      question: { type: 'string', description: 'One clear question. For yes_no, phrase it so yes is what you look for.' },
      options: {
        type: 'array',
        description: 'For choice (one wins) and multiple_choice (any number apply): names, or {name, description}.',
        items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } }, required: ['name'] }] },
      },
      levels: { type: 'array', items: { type: 'string' }, description: 'For score: 2 to 10 descriptions, lowest first. The score counts from 0.' },
    },
    required: ['type', 'question'],
  },
} as const

const MATERIAL = {
  text: { type: 'string' },
  files: { type: 'array', items: { type: 'string' }, description: 'Text files to judge; you need not read them first.' },
  images: { type: 'array', items: { type: 'string' }, description: 'Image files in the workspace.' },
} as const

export const DECIDE_TOOL = {
  type: 'function' as const,
  function: {
    name: 'decide',
    description:
      'Asks a small, fast, very cheap decision model typed questions about text, files or images and returns answers with probabilities. For classifying, filtering, scoring, checking and sorting, one thing or thousands. Types: yes_no, choice, multiple_choice, score, box (where something is in one image, as 0-1 fractions). Top-level text, files, images and questions go to every item; each item can add its own material and its own questions, so one call can hold one question for many items, many questions for one, or many separate tasks. Without items the top level is the one thing judged. It judges what it is given: it does not reason in steps, write text or look things up. Long results go to a JSON file by themselves.',
    parameters: {
      type: 'object',
      properties: {
        questions: { ...QUESTIONS, description: 'Asked about every item.' },
        ...MATERIAL,
        items: {
          type: 'array',
          description: 'Separate things to judge, up to 5000: plain texts, or objects.',
          items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { id: { type: 'string' }, ...MATERIAL, questions: { ...QUESTIONS, description: 'Only for this item.' } } }] },
        },
        items_file: { type: 'string', description: 'Items from a file instead: a JSON array, JSON lines, or one text per line.' },
        model: { type: 'string', enum: [...DECISION_MODELS], description: 'Default jev-1.16 (32k tokens per question, about 35 images); what does not fit goes to gemini-decision-2 (262k).' },
      },
      required: [],
    },
  },
}
