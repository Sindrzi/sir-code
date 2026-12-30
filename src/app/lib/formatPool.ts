// Long texts wait here for a worker that formats them. What bounds the work is
// the time it really takes: a worker that is over its limit is ended.

import { formatText, TooLarge, type How, type Tree } from './formatText'
import type { Done, Job } from './markdownWorker'
import { compare, perTurn, type Place } from './shownFormat'

/** The most parts, elements and pieces of text, that are drawn for one text. */
export const MOST_PARTS = 120_000
/** A text first gets a short time, so that the others do not wait for one that is slow, and then once more a longer one. */
export const LIMITS = [1_000, 5_000]
/** Loading the worker itself is not the text's fault, but it ends too. */
const START_LIMIT = 30_000
const WORKERS = 2
/** When the worker cannot be loaded, as after an update of the app, it is tried again after these times, and then after the last one each time. */
export const PAUSES = [300, 1_000, 3_000, 60_000]
/** The most that is kept of trees that were drawn, as characters of JSON. */
const MOST_KEPT = 20_000_000

/** A text of this length is formatted in the window itself, and one with formulas up to SHORT_MATH. */
const SHORT = 1_000
const SHORT_PARTS = 1_000
/** One with formulas is slower. */
const SHORT_MATH = 400
const MATH = /\$|\\[([]/
/** Milliseconds for all texts that the window formats before it can answer again. */
const direct = perTurn(40)
/** A few letters of these can stand for a very long formula. */
const MACRO = /\\(?:[egx]?def|(?:future)?let|(?:re)?newcommand|providecommand|global|long)(?![a-zA-Z])/

/** The tree of a text, or null when it is shown as it is. */
export type Outcome = Tree | null
/** `final` is false when the text is only shown plain until a worker can be loaded. */
type Tell = (outcome: Outcome, final: boolean) => void
type Task = { key: string; text: string; how: How; limits: number[]; again: boolean; place: Place | undefined; keep: boolean; tell: Set<Tell> }
type Helper = { worker: Worker; ready: boolean; task: Task | null; timer: ReturnType<typeof setTimeout> | undefined }

const keyOf = (text: string, { breaks, colours }: How) => `${breaks ? 'b' : ''}${colours ? 'c' : ''}:${text}`

const kept = new Map<string, { outcome: Outcome; size: number }>()
let keptSize = 0
const waiting = new Map<string, Task>()
const helpers: Helper[] = []
/** How often in a row the worker did not load. */
let lost = 0
let pause: ReturnType<typeof setTimeout> | undefined
let ids = 0

function keep(key: string, outcome: Outcome, size: number) {
  keptSize += key.length + size - (kept.get(key)?.size ?? 0)
  kept.delete(key)
  kept.set(key, { outcome, size: key.length + size })
  for (const [old, { size: freed }] of kept) {
    if (keptSize <= MOST_KEPT || old === key) break
    kept.delete(old)
    keptSize -= freed
  }
}

/** What is known of a text already; undefined when it has not been formatted. */
export function known(text: string, how: How): Outcome | undefined {
  const key = keyOf(text, how)
  const found = kept.get(key)
  if (!found) return undefined
  // The least recently shown goes first.
  kept.delete(key)
  kept.set(key, found)
  return found.outcome
}

/** Formats a text at once when that is sure to be quick; undefined when it has to be asked for. */
export function quick(text: string, how: How): Outcome | undefined {
  // Outside a window, in a test, nothing waits for it.
  const alone = typeof document === 'undefined'
  if (alone) return inWindow(text, how, MOST_PARTS)
  if (text.length > (MATH.test(text) ? SHORT_MATH : SHORT) || !direct.left()) return undefined
  return inWindow(text, how)
}

function inWindow(text: string, how: How, most = SHORT_PARTS): Outcome | undefined {
  if (most === SHORT_PARTS && MACRO.test(text)) return undefined
  const at = performance.now()
  try {
    return formatText(text, how, most)
  } catch (error) {
    return most === SHORT_PARTS && error instanceof TooLarge ? undefined : null
  } finally {
    direct.add(performance.now() - at)
  }
}

function settle(task: Task, outcome: Outcome, size = 0) {
  if (task.keep) keep(task.key, outcome, size)
  for (const tell of task.tell) tell(outcome, true)
}

function end(helper: Helper) {
  clearTimeout(helper.timer)
  helper.worker.terminate()
  helpers.splice(helpers.indexOf(helper), 1)
}

/** Without a worker: the window itself formats what is short, and the rest is plain until one can be loaded. */
function doWithout(task: Task) {
  if (task.text.length <= SHORT) {
    waiting.delete(task.key)
    // Each by itself, so that the window can answer in between.
    setTimeout(() => task.tell.size && settle(task, inWindow(task.text, task.how) ?? null))
  } else for (const tell of task.tell) tell(null, false)
}
const isLost = () => lost >= PAUSES.length

function loadAgain() {
  const after = PAUSES[Math.min(lost, PAUSES.length - 1)]
  lost++
  pause = setTimeout(() => {
    pause = undefined
    next()
  }, after)
  if (lost === PAUSES.length) for (const task of [...waiting.values()]) doWithout(task)
}

function start() {
  let worker: Worker
  try {
    worker = new Worker(new URL('./markdownWorker.ts', import.meta.url), { type: 'module' })
  } catch {
    return loadAgain()
  }
  const helper: Helper = { worker, ready: false, task: null, timer: undefined }
  helpers.push(helper)
  const failed = () => {
    const { task, ready } = helper
    end(helper)
    if (task) settle(task, null)
    if (ready) next()
    else loadAgain()
  }
  helper.timer = setTimeout(failed, START_LIMIT)
  helper.worker.onerror = (event) => {
    event.preventDefault()
    failed()
  }
  helper.worker.onmessage = ({ data }: MessageEvent<Done | 'ready'>) => {
    clearTimeout(helper.timer)
    if (data === 'ready') {
      helper.ready = true
      lost = 0
    } else if (helper.task) {
      const { task } = helper
      helper.task = null
      settle(task, data.tree === null ? null : (JSON.parse(data.tree) as Tree), data.tree?.length)
    }
    next()
  }
}

/** What is read next: what is in view, then the newest text. Second tries come last and take one worker, so that a new text always finds the other. */
function first(): Task | undefined {
  let best: Task | undefined
  for (const task of waiting.values()) if (!best || (task.again === best.again ? compare(task.place, best.place) <= 0 : best.again)) best = task
  return best?.again && helpers.some((each) => each.task?.again) ? undefined : best
}

function next() {
  for (let task = first(); task; task = first()) {
    const helper = helpers.find((each) => each.ready && !each.task)
    if (!helper) {
      if (pause) return
      // While it is not known that the worker loads, one is enough to find out.
      const most = helpers.some((each) => each.ready) ? WORKERS : 1
      if (helpers.length < Math.min(most, waiting.size + helpers.filter((each) => each.task).length)) start()
      return
    }
    waiting.delete(task.key)
    const [limit, ...later] = task.limits
    helper.task = task
    helper.worker.postMessage({ id: ++ids, text: task.text, how: task.how, most: MOST_PARTS } satisfies Job)
    helper.timer = setTimeout(() => {
      end(helper)
      if (!task.tell.size) return next()
      if (later.length) waiting.set(task.key, { ...task, limits: later, again: true })
      else settle(task, null)
      next()
    }, limit)
  }
}

/** Formats a text and tells the outcome once. The returned function takes the question back. */
export function ask(text: string, how: How, tell: Tell, { limits = LIMITS, keep = true, place }: { limits?: number[]; keep?: boolean; place?: Place } = {}): () => void {
  const key = keyOf(text, how)
  const task = waiting.get(key) ?? helpers.find((each) => each.task?.key === key)?.task ?? { key, text, how, limits, again: false, place, keep, tell: new Set() }
  task.tell.add(tell)
  if (!helpers.some((each) => each.task === task)) waiting.set(key, task)
  if (isLost() && !helpers.some((each) => each.ready)) setTimeout(() => waiting.get(key) === task && task.tell.has(tell) && doWithout(task))
  next()
  return () => {
    task.tell.delete(tell)
    if (!task.tell.size) waiting.delete(key)
  }
}
