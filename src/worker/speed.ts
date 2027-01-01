// How fast a reply was written. The stream readers give each piece and when it
// came, and at the end of a request the API says how many tokens they were.
//
// Pieces that come together are one arrival. The first arrival of a request
// starts its clock, and as nobody knows how long it took, its tokens do not
// count; each later one counts as written evenly since the one before it. So a
// slow second is slow, not empty, and a steady stream has one speed whatever
// the size of its pieces. Only seconds are kept, never pieces, so measuring
// costs next to nothing.
//
// A number that looks exact and is wrong is worse than none: where the times or
// the counts cannot be right, there is no speed.

import type { ReplySpeed, TokenUsage } from '../shared/types'

export type { ReplySpeed }

const SECOND = 1_000
/** The most points, and the most pauses, kept for one reply. */
const MAX_POINTS = 120
/** Shorter than this, or in fewer arrivals, the reply came in one go and the distances say nothing. */
const MIN_WRITING = 100
const MIN_ARRIVALS = 4
/** Nor do they when one arrival has more of the characters than this. */
const MOST = 0.8
/** No model writes this many tokens a second; the reply was ready before, and this is how fast it was sent. */
const TOO_FAST = 5_000
/** Pieces this few ms apart are always one arrival. */
const TOGETHER = 3
/** After a wait they may be further apart, and go on for a quarter of the wait up to a limit. */
const LOOSELY = 20
const LONGEST_ARRIVAL = 100
/** A request with fewer tokens has no highest or lowest. */
const MIN_TOKENS = 20
/** The whole seconds of a steady reply can miss its average by this much. */
const TRACE = 0.01
/** Characters in a token, where the request itself does not tell. */
const USUAL_TOKEN = 4

type Arrival = {
  /** When the one before it ended, or the request went out. */
  after: number
  from: number
  to: number
  chars: number
}

type Request = {
  sentAt: number
  /** The first piece, and the end of the arrival it was in. */
  firstAt: number | null
  clockAt: number
  lastAt: number
  endedAt: number | null
  /** The arrival that may still go on, and the count and the largest of those before it. */
  arrival: Arrival | null
  arrivals: number
  largest: number
  /** Characters of the first arrival. */
  opening: number
  /** Characters written in each second since `clockAt`. */
  seconds: number[]
  /** All characters, thinking apart, and all bytes. */
  thought: number
  said: number
  bytes: number
  /** Set when a part had to wait to be read, so its time is not known. */
  late: boolean
  usage: TokenUsage | null
  /** The counts are from before the end. */
  partial: boolean
  tools: string[]
}

export type SpeedMeter = {
  /** A request goes out. */
  request(): void
  /** What is written next came at this time; `late`: at some time before it. */
  arrived(at: number, late: boolean): void
  /** The model wrote this: text, thinking or the input of a tool call. */
  wrote(text: string, thought?: boolean): void
  /** The request ended, with what the API reported and the tools it asked for. `partial`: the counts are not the last. */
  done(usage: TokenUsage | null, tools?: string[], partial?: boolean): void
  /** What is known so far. */
  result(): ReplySpeed
  /** The tokens of all requests, or null when none were reported. */
  spent(): TokenUsage | null
}

const tenth = (value: number) => Math.round(value * 10) / 10

export function createSpeedMeter(now: () => number = Date.now): SpeedMeter {
  const startedAt = now()
  const requests: Request[] = []
  const open = () => (requests.length && requests.at(-1)!.endedAt === null ? requests.at(-1)! : null)

  let [arrivedAt, arrivedLate] = [startedAt, false]

  return {
    request() {
      const at = now()
      ;[arrivedAt, arrivedLate] = [at, false]
      requests.push({ sentAt: at, firstAt: null, clockAt: at, lastAt: at, endedAt: null, arrival: null, arrivals: 0, largest: 0, opening: 0, seconds: [], thought: 0, said: 0, bytes: 0, late: false, usage: null, partial: false, tools: [] })
    },
    arrived(at, late) {
      ;[arrivedAt, arrivedLate] = [at, late]
    },
    wrote(text, thought = false) {
      const current = open()
      if (!current || !text) return
      const at = arrivedAt
      if (thought) current.thought += text.length
      else current.said += text.length
      current.bytes += bytesOf(text)
      current.late ||= arrivedLate
      current.firstAt ??= at
      current.lastAt = at
      const { arrival } = current
      if (arrival && goesOn(arrival, at)) {
        arrival.to = at
        arrival.chars += text.length
        return
      }
      if (arrival) settle(current, arrival)
      current.arrival = { after: arrival?.to ?? current.sentAt, from: at, to: at, chars: text.length }
    },
    done(usage, tools = [], partial = false) {
      const current = open()
      if (!current) return
      if (current.arrival) settle(current, current.arrival)
      Object.assign(current, { endedAt: now(), arrival: null, usage, partial, tools: [...new Set(tools)] })
    },
    result() {
      const at = now()
      const points: ReplySpeed['points'] = []
      const pauses: ReplySpeed['pauses'] = []
      let [tokens, whole, timed, hidden, measured, writingMs, waitingMs, toolsMs] = [0, 0, 0, 0, 0, 0, 0, 0]
      let overcounted = false
      requests.forEach((request, round) => {
        const { firstAt, usage } = request
        const next = requests[round + 1]
        if (request.tools.length && request.endedAt !== null) {
          const pause = { from: request.endedAt - startedAt, to: (next?.sentAt ?? at) - startedAt, tools: request.tools }
          toolsMs += pause.to - pause.from
          if (next) pauses.push(pause)
        }
        waitingMs += (firstAt ?? request.endedAt ?? at) - request.sentAt
        if (firstAt === null) return
        writingMs += request.lastAt - firstAt
        if (!usage || request.partial) return
        const unseen = hiddenThinking(request, usage)
        const sent = usage.completion - (unseen <= usage.completion ? unseen : 0)
        hidden += unseen
        // A token is at least a byte, so some of these were never sent and nobody said which.
        if (sent > request.bytes) return void (overcounted = true)
        const writing = request.lastAt - request.clockAt
        const chars = request.thought + request.said
        if (request.late || request.arrivals < MIN_ARRIVALS || request.largest > chars * MOST || writing < MIN_WRITING || sent <= 0) return
        const perChar = sent / chars
        const written = (chars - request.opening) * perChar
        if ((written / writing) * SECOND > TOO_FAST) return
        measured++
        tokens += written
        timed += writing
        if (written < MIN_TOKENS) return
        // The last second is there only in part, unless the writing ended with it.
        for (let second = 0; (second + 1) * SECOND <= writing; second++) {
          const rate = (request.seconds[second] ?? 0) * perChar
          whole += rate
          points.push({ ms: Math.round(request.clockAt - startedAt + (second + 0.5) * SECOND), rate: tenth(rate), round })
        }
      })
      const average = timed ? tenth((tokens / timed) * SECOND) : null
      const rates = points.map((point) => point.rate)
      // Seconds that hold little of the reply, or do not reach its average, do not show how its speed went.
      const [fastest, slowest] = [Math.max(...rates), Math.min(...rates)]
      const typical = average !== null && rates.length > 0 && whole >= tokens / 2 && fastest >= average * (1 - TRACE) && slowest <= average * (1 + TRACE)
      // A request that came whole has tokens and no pieces: when its first one was written is not known.
      const opening = requests.find((request) => request.firstAt !== null || request.usage)
      const unreported = requests.filter((request) => !request.usage).length
      const asked = requests.filter(({ usage }) => usage?.fast !== undefined)
      const waits = requests.flatMap((request) => (request.firstAt === null ? [] : [request.firstAt - request.sentAt]))
      return {
        average,
        highest: typical ? Math.max(fastest, average) : null,
        lowest: typical ? Math.min(slowest, average) : null,
        firstTokenMs: opening && opening.firstAt !== null ? opening.firstAt - startedAt : null,
        firstTokenAverageMs: waits.length ? Math.round(waits.reduce((sum, wait) => sum + wait, 0) / waits.length) : null,
        writingMs,
        waitingMs,
        toolsMs,
        totalMs: at - startedAt,
        estimated: measured > 0 && hidden > 0,
        hidden,
        ...(overcounted ? { overcounted } : {}),
        requests: requests.length,
        ...(asked.length ? { fast: { asked: asked.length, served: asked.filter(({ usage }) => usage!.fast).length } } : {}),
        measured,
        ...(unreported ? { unreported } : {}),
        points: typical ? thinned(points) : [],
        pauses: longest(pauses),
      }
    },
    spent() {
      const reported = requests.flatMap((request) => (request.usage ? [request.usage] : []))
      if (!reported.length) return null
      const sum = (key: Exclude<keyof TokenUsage, 'fast'>) => reported.reduce((total, usage) => total + (usage[key] ?? 0), 0)
      const [cached, cacheWrite, reasoning] = [sum('cached'), sum('cacheWrite'), sum('reasoning')]
      return { prompt: sum('prompt'), completion: sum('completion'), ...(cached ? { cached } : {}), ...(cacheWrite ? { cacheWrite } : {}), ...(reasoning ? { reasoning } : {}) }
    },
  }
}

/** Whether a piece that comes now is still part of this arrival. */
function goesOn({ after, from, to }: Arrival, at: number): boolean {
  if (at - from <= TOGETHER) return true
  return at - to <= LOOSELY && at - from <= Math.min(LONGEST_ARRIVAL, (from - after) / 4)
}

/** An arrival has ended: its characters go to the seconds they were written in. */
function settle(request: Request, { after, to, chars }: Arrival) {
  request.arrivals++
  request.largest = Math.max(request.largest, chars)
  if (request.arrivals === 1) return void Object.assign(request, { opening: chars, clockAt: to })
  const { seconds } = request
  const [start, end] = [after - request.clockAt, to - request.clockAt]
  for (let second = Math.floor(start / SECOND); second * SECOND < end; second++) {
    while (seconds.length <= second) seconds.push(0)
    seconds[second]! += (chars * (Math.min(end, (second + 1) * SECOND) - Math.max(start, second * SECOND))) / (end - start)
  }
}

/** The length in UTF-8. */
function bytesOf(text: string): number {
  let bytes = text.length
  for (let n = 0; n < text.length; n++) {
    const code = text.charCodeAt(n)
    // Half of a pair is two of its four bytes.
    if (code > 0x7f) bytes += code < 0x800 || (code >= 0xd800 && code < 0xe000) ? 1 : 2
  }
  return bytes
}

/** Thinking tokens that were counted and not sent. A summary of the thinking is much shorter than what was thought. */
function hiddenThinking({ thought, said }: Request, usage: TokenUsage): number {
  const counted = usage.reasoning ?? 0
  if (!counted || !thought) return counted
  const answer = usage.completion - counted
  const perToken = answer >= MIN_TOKENS && said ? said / answer : USUAL_TOKEN
  const sent = Math.round(thought / perToken)
  return sent < counted / 2 ? counted - sent : 0
}

/** The lowest and highest of each stretch, so the shape stays and so do the extremes. */
function thinned(points: ReplySpeed['points']): ReplySpeed['points'] {
  if (points.length <= MAX_POINTS) return points
  const stretches = MAX_POINTS / 2
  return Array.from({ length: stretches }, (_, n) => {
    const part = points.slice(Math.floor((n * points.length) / stretches), Math.floor(((n + 1) * points.length) / stretches))
    const low = part.reduce((a, b) => (b.rate < a.rate ? b : a))
    const high = part.reduce((a, b) => (b.rate > a.rate ? b : a))
    return low === high ? [low] : low.ms < high.ms ? [low, high] : [high, low]
  }).flat()
}

const longest = (pauses: ReplySpeed['pauses']): ReplySpeed['pauses'] =>
  pauses.length <= MAX_POINTS
    ? pauses
    : [...pauses]
        .sort((a, b) => b.to - b.from - (a.to - a.from))
        .slice(0, MAX_POINTS)
        .sort((a, b) => a.from - b.from)

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const NUMBERS = ['writingMs', 'waitingMs', 'toolsMs', 'totalMs', 'hidden', 'requests', 'measured'] as const
const PERHAPS = ['average', 'highest', 'lowest', 'firstTokenMs', 'firstTokenAverageMs'] as const

/** The stored numbers of a reply, as JSON or parsed; undefined when there are none, or they are not what this file writes. */
export function readSpeed(stored: unknown): ReplySpeed | undefined {
  let speed = stored as ReplySpeed
  if (typeof stored === 'string') {
    try {
      speed = JSON.parse(stored) as ReplySpeed
    } catch {
      return undefined
    }
  }
  const { points, pauses } = speed ?? {}
  const sound =
    NUMBERS.every((key) => isNumber(speed?.[key])) &&
    PERHAPS.every((key) => speed[key] === null || isNumber(speed[key])) &&
    typeof speed.estimated === 'boolean' &&
    (speed.overcounted === undefined || speed.overcounted === true) &&
    (speed.unreported === undefined || isNumber(speed.unreported)) &&
    (speed.fast === undefined || (isNumber(speed.fast?.asked) && isNumber(speed.fast.served) && (speed.fast.extra === undefined || isNumber(speed.fast.extra)))) &&
    Array.isArray(points) &&
    points.length <= MAX_POINTS &&
    points.every((point) => isNumber(point?.ms) && isNumber(point.rate) && isNumber(point.round)) &&
    Array.isArray(pauses) &&
    pauses.length <= MAX_POINTS &&
    pauses.every((pause) => isNumber(pause?.from) && isNumber(pause.to) && Array.isArray(pause.tools) && pause.tools.every((tool) => typeof tool === 'string'))
  return sound ? speed : undefined
}
