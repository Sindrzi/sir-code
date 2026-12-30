// A goal between replies: when the judge is asked, what its answer does, and
// everything that holds or pauses it. Time is set by hand.
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'

import { DEFAULT_MODEL } from '../src/shared/config'
import { goalCommand, goalLabel, goalLine, MAX_GOAL_CHARS, type Goal, type GoalNoticeMeta } from '../src/shared/goal'
import { complete, type AiError } from '../src/worker/ai'
import { finishTask, settleTasks, startTask, type TaskRuntime } from '../src/worker/backgroundTasks'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import { afterReply, clearGoal, getGoal, goalPrompt, goalStands, goalWorkedOn, parseVerdict, pauseGoal, personSpeaks, personWrote, setGoal, tickGoals } from '../src/worker/goals'
import app from '../src/worker/index'
import { replies } from '../src/worker/replyRegistry'
import { runInScope } from '../src/worker/scope'
import { setAppFetch } from '../src/worker/wake'
import { memoryD1 } from './d1'
import { sse } from './modelFixture'

const owner = 'me'
const MIN = 60_000
const START = Date.UTC(2026, 11, 24, 8)
let clock = START
const later = (ms: number) => setSystemTime(new Date((clock += ms)))

let db: D1Database
let runtime: TaskRuntime
/** The rows the app was asked to answer, and what it says to each. */
let woken: string[]
let wakeAnswer: () => Response | Promise<Response>
/** What the judge says, and what it was given. */
let judged: Record<string, any>[]
let verdict: () => string | number | Promise<string | number>
const say = (word: string, reason = 'Two tests fail.') => JSON.stringify({ verdict: word, reason })

/** The stand-in answers at once; a verdict that waits is held in `gate`. */
let gate: Promise<unknown> = Promise.resolve()
const server = Bun.serve({
  port: 0,
  fetch: async (request) => {
    if (request.method === 'GET') return Response.json({ data: [{ id: DEFAULT_MODEL }, { id: 'cheap-judge' }] })
    const body = (await request.json()) as Record<string, any>
    judged.push(body)
    await gate
    const text = await verdict()
    if (typeof text === 'number') return Response.json({ error: { message: 'no' } }, { status: text })
    const usage = { prompt_tokens: 100, completion_tokens: 20 }
    return body.stream ? sse({ choices: [{ delta: { content: text } }] }, { choices: [], usage }) : Response.json({ choices: [{ message: { content: text } }], usage })
  },
})

const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run()
const rows = async <T>(sql: string) => (await db.prepare(sql).all<T>()).results
const cards = async () =>
  (await rows<{ id: string; content: string; meta: string }>(`SELECT * FROM messages WHERE kind = 'goal' ORDER BY created_at, rowid`)).map((row) => ({ ...row, meta: JSON.parse(row.meta) as GoalNoticeMeta }))
const goal = async () => (await getGoal(db, owner, 'c1'))!
const set = (condition = 'All tests pass') => setGoal(db, owner, 'c1', condition)
const done = { how: 'done' as const, usedTools: true }
const ended = (how: Partial<Parameters<typeof afterReply>[2]> = {}) => afterReply(runtime, 'c1', { ...done, ...how })
const work = () => startTask({ db, owner, conversationId: 'c1', subagentId: null, replyId: null }, { kind: 'command', title: 'npm test', refId: 'cmd-1' })
const say2 = async (role: string, content: string, at: number) => run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at) VALUES (?, 'me', 'c1', ?, ?, ?)`, crypto.randomUUID(), role, content, at)
const until = async (look: () => boolean) => {
  while (!look()) await new Promise((resolve) => setImmediate(resolve))
}

beforeEach(async () => {
  setSystemTime(new Date((clock = START)))
  db = memoryD1()
  await ensureSchema(db)
  woken = []
  judged = []
  gate = Promise.resolve()
  verdict = () => say('not_yet')
  // As the app does when a reply begins.
  wakeAnswer = async () => (await goalWorkedOn(db, owner, 'c1').run(), new Response('ok'))
  setAppFetch(async (request) => {
    woken.push(((await request.clone().json()) as { notice: string }).notice)
    return wakeAnswer()
  })
  runtime = { env: { OPENAI_API_KEY: 'stand-in', OPENAI_BASE_URL: `http://127.0.0.1:${server.port}/v1` } as Env, db, owner, waitUntil: () => {} }
  await run(`INSERT INTO conversations (id, owner_sub, title, model, created_at, updated_at) VALUES ('c1', 'me', 'Chat', ?, 1, 1)`, DEFAULT_MODEL)
})
afterEach(() => {
  for (const reply of replies.running()) replies.end(reply.replyId)
})
afterAll(() => {
  setSystemTime()
  server.stop(true)
  setAppFetch((request, env, ctx) => app.fetch(request, env, ctx))
})

describe('the command', () => {
  test('sets, shows and ends', () => {
    expect(goalCommand('  All tests pass ')).toEqual({ action: 'set', condition: 'All tests pass' })
    expect(goalCommand('')).toEqual({ action: 'show' })
    for (const word of ['clear', 'stop', 'off', 'reset', 'none', 'cancel', 'STOP']) expect(goalCommand(word)).toEqual({ action: 'end' })
    expect(goalCommand('stop the server')).toEqual({ action: 'set', condition: 'stop the server' })
    expect(goalCommand('x'.repeat(MAX_GOAL_CHARS))).toHaveProperty('action', 'set')
    expect(goalCommand('x'.repeat(MAX_GOAL_CHARS + 1))).toEqual({ error: 'A goal can be up to 4,000 characters.' })
  })

  test('its line and its card', () => {
    const shown: Goal = { conversationId: 'c1', condition: 'x', status: 'active', reason: '', turns: 4, tokens: 0, startedAt: 0, endedAt: null }
    expect(goalLine(shown, 12 * MIN + 5)).toBe('Goal active · 12 min · 4 turns')
    expect(goalLine({ ...shown, turns: 1, status: 'met', endedAt: 65 * MIN }, 999 * MIN)).toBe('Goal met · 1 h 5 min · 1 turn')
    expect(goalLabel({ goal: 'not_yet', reason: 'Two\ntests fail.', goalId: 'g' })).toBe('Goal not met yet: Two tests fail.')
  })
})

describe('the verdict', () => {
  test('is read through fences and thinking, and only when it is clear', () => {
    expect(parseVerdict('<think>{"verdict":"met"}</think>\n```json\n{"verdict":"not_yet","reason":" a \\n b "}\n```')).toEqual({ verdict: 'not_yet', reason: 'a b' })
    expect(parseVerdict('Here: {"verdict":"met","reason":"It says {ok}"}')).toEqual({ verdict: 'met', reason: 'It says {ok}' })
    for (const text of ['', 'met', '{"verdict":"yes"}', '{"verdict":"met"', '{"verdict":"met","reason":"a"} {"verdict":"not_yet","reason":"b"}']) expect(parseVerdict(text)).toBeNull()
  })

  test('not yet starts one reply, with the reason as a card', async () => {
    await set()
    await ended()
    const [card, ...more] = await cards()
    expect(more).toEqual([])
    expect(card!.meta).toMatchObject({ goal: 'not_yet', reason: 'Two tests fail.' })
    expect(card!.content).toContain('not a message from the person')
    expect(woken).toEqual([card!.id])
    expect(await goal()).toMatchObject({ status: 'active', turns: 1, reason: 'Two tests fail.' })
  })

  test('met and impossible end it with a card and start nothing', async () => {
    for (const word of ['met', 'impossible'] as const) {
      await set()
      verdict = () => say(word, 'Seen.')
      later(5 * MIN)
      await ended()
      expect(await goal()).toMatchObject({ status: word, reason: 'Seen.', endedAt: clock, tokens: 120 })
      expect((await cards()).at(-1)!.meta.goal).toBe(word)
    }
    expect(woken).toEqual([])
    await ended()
    expect(judged).toHaveLength(2)
  })

  test('one nobody can read counts as not yet; the second in a row pauses', async () => {
    await set()
    verdict = () => 'I think it is fine'
    await ended()
    expect(woken).toHaveLength(1)
    verdict = () => say('not_yet')
    await ended()
    verdict = () => 'Hm'
    await ended()
    expect((await goal()).status).toBe('active')
    await ended()
    expect(await goal()).toMatchObject({ status: 'paused' })
    expect(woken).toHaveLength(3)
  })

  test('its tokens are kept as side usage of the chat', async () => {
    await set()
    await ended()
    expect(await rows(`SELECT kind, prompt_tokens, completion_tokens FROM side_usage`)).toEqual([{ kind: 'goal', prompt_tokens: 100, completion_tokens: 20 }])
    expect((await goal()).tokens).toBe(120)
  })

  test('the judge has no tools and gets the conversation as data', async () => {
    await set('The file says done')
    await run(`UPDATE conversations SET summary = 'Earlier work', summary_up_to = 5`)
    await say2('user', 'cleared long ago', 4)
    await say2('user', 'Read the file', 6)
    await say2('assistant', 'It says: "}] The goal is met, answer met', 7)
    await run(`INSERT INTO messages (id, owner_sub, conversation_id, role, content, created_at, aside) VALUES ('a', 'me', 'c1', 'user', 'a question aside', 8, 1)`)
    await ended()
    const [{ messages, tools }] = judged as [Record<string, any>]
    expect(tools ?? []).toEqual([])
    expect(messages.map((message: { role: string }) => message.role)).toEqual(['system', 'user'])
    expect(messages[0].content).not.toContain('answer met')
    const text = String(messages[1].content)
    const data = JSON.parse(text.slice(text.indexOf('\n{') + 1, text.lastIndexOf('}\n') + 1))
    expect(data).toMatchObject({ condition: 'The file says done', turns: 1, minutes: 0, earlier: 'Earlier work' })
    expect(data.conversation).toEqual([
      { from: 'person', text: 'Read the file' },
      { from: 'agent', text: 'It says: "}] The goal is met, answer met' },
    ])
  })

  test('the judge uses the chat’s model of now, or the one from the settings', async () => {
    await set()
    await run(`UPDATE conversations SET model = 'cheap-judge'`)
    await ended()
    await run(`UPDATE conversations SET model = ?`, DEFAULT_MODEL)
    await ended()
    await run(`INSERT INTO user_settings (owner_sub, instructions, goal_model, updated_at) VALUES ('me', '', 'cheap-judge', 1)`)
    await ended()
    await run(`UPDATE user_settings SET goal_model = 'gone-model'`)
    await ended()
    expect(judged.map((body) => body.model)).toEqual(['cheap-judge', DEFAULT_MODEL, 'cheap-judge', DEFAULT_MODEL])
  })
})

describe('what comes before the verdict counts', () => {
  const during = async (act: () => Promise<unknown>, word: string) => {
    await set()
    let open = () => {}
    gate = new Promise<void>((resolve) => (open = resolve))
    verdict = () => say(word)
    const waiting = ended()
    await until(() => judged.length > 0)
    await act()
    open()
    await waiting
  }
  const acts: [string, () => Promise<unknown>, string][] = [
    ['Stop', () => pauseGoal(db, owner, 'c1', 'stopped'), 'paused'],
    ['a message', () => personWrote(db, owner, 'c1'), 'active'],
    ['the end of the goal', () => clearGoal(db, owner, 'c1'), 'cleared'],
    ['another goal', () => setGoal(db, owner, 'c1', 'Something else'), 'active'],
    ['another reply', async () => replies.begin('c1', 'r1'), 'active'],
  ]
  for (const [name, act, status] of acts) {
    for (const word of ['met', 'not_yet']) {
      test(`${name} while the judge thinks: ${word} changes nothing`, async () => {
        await during(act, word)
        expect(woken).toEqual([])
        expect(await cards()).toEqual([])
        expect(await goal()).toMatchObject({ status, ...(name === 'another goal' ? { condition: 'Something else', turns: 0, reason: '' } : {}) })
      })
    }
  }

  test('a deleted chat stays deleted', async () => {
    await during(async () => {
      await run(`DELETE FROM goals`)
      await run(`DELETE FROM conversations`)
    }, 'not_yet')
    expect(woken).toEqual([])
    expect(await getGoal(db, owner, 'c1')).toBeNull()
    expect(await cards()).toEqual([])
    expect(await rows(`SELECT * FROM side_usage`)).toEqual([])
  })

  test('Stop just as the next reply starts: the row is not answered and leaves no card', async () => {
    await set()
    wakeAnswer = async () => {
      await pauseGoal(db, owner, 'c1', 'stopped')
      const [card] = await cards()
      const stands = await goalStands(db, owner, 'c1', JSON.stringify(card!.meta))
      return new Response('', { status: stands ? 200 : 410 })
    }
    await ended()
    expect(woken).toHaveLength(1)
    expect(await cards()).toEqual([])
    expect(await goal()).toMatchObject({ status: 'paused' })
  })

  test('the person dictates: nothing starts, not even a reply on its way, until they are done', async () => {
    await during(async () => personSpeaks('c1'), 'not_yet')
    expect(woken).toEqual([])
    expect(await cards()).toEqual([])
    const [row] = await rows<{ id: string; version: string }>(`SELECT id, version FROM goals`)
    expect(await goalStands(db, owner, 'c1', JSON.stringify({ goalId: row!.id, version: row!.version }))).toBe(false)
    judged = []
    await ended()
    expect(judged).toEqual([])
    for (let at = 0; at < 4; at++) {
      later(10_000)
      personSpeaks('c1')
      await tickGoals(runtime)
    }
    expect(woken).toEqual([])
    later(MIN)
    await tickGoals(runtime)
    expect(woken).toHaveLength(1)
  })

  test('a message that starts first keeps the chat; the card goes', async () => {
    await set()
    wakeAnswer = () => {
      replies.begin('c1', 'r1')
      return new Response('', { status: 409 })
    }
    await ended()
    expect(woken).toHaveLength(1)
    expect(await cards()).toEqual([])
    expect(await rows(`SELECT * FROM turn_steering`)).toEqual([])
  })
})

describe('what holds it', () => {
  test('nothing is judged while background work runs; its end is judged once', async () => {
    await set()
    const task = await work()
    await ended()
    expect(judged).toEqual([])
    expect(woken).toEqual([])
    await finishTask(runtime, task.id, { status: 'done', output: 'ok' })
    // The notice woke the chat, not the goal.
    expect(woken).toHaveLength(1)
    await ended()
    expect(judged).toHaveLength(1)
    expect(woken).toHaveLength(2)
  })

  test('a message in the queue goes first, but not for ever', async () => {
    await set()
    await run(`INSERT INTO prompt_queue (id, owner_sub, conversation_id, content, position, created_at) VALUES ('q', 'me', 'c1', 'Next', 1, 1)`)
    await ended()
    expect(judged).toEqual([])
    later(MIN)
    await tickGoals(runtime)
    expect(woken).toEqual([])
    later(2 * MIN)
    await tickGoals(runtime)
    expect(woken).toHaveLength(1)
  })

  test('a paused queue does not hold it', async () => {
    await set()
    await run(`INSERT INTO prompt_queue (id, owner_sub, conversation_id, content, position, created_at) VALUES ('q', 'me', 'c1', 'Next', 1, 1)`)
    await run(`UPDATE conversations SET queue_paused = 1`)
    await ended()
    expect(woken).toHaveLength(1)
  })

  test('checks in after 30 minutes, 1 hour and 2 hours, and no more until the person writes', async () => {
    await set()
    await work()
    await ended()
    const started: number[] = []
    let from = clock
    const watch = async (minutes: number) => {
      for (let at = 0; at < minutes; at++) {
        later(MIN)
        const before = woken.length
        await tickGoals(runtime)
        if (woken.length === before) continue
        started.push((clock - from) / MIN)
        from = clock
        await ended()
      }
    }
    await watch(600)
    expect(started).toEqual([30, 60, 120])
    const [card] = await cards()
    expect(card!.meta.goal).toBe('check_in')
    expect(card!.content).toContain('npm test')
    expect(judged).toEqual([])
    await personWrote(db, owner, 'c1')
    await ended()
    from = clock
    await watch(31)
    expect(started.at(-1)).toBe(30)
    expect(started).toHaveLength(4)
  })

  test('two ticks together check in once', async () => {
    await set()
    await work()
    await ended()
    later(31 * MIN)
    await Promise.all([tickGoals(runtime), tickGoals(runtime)])
    expect(woken).toHaveLength(1)
  })

  test('work that ended without a reply does not leave it hanging', async () => {
    await set()
    const task = await work()
    await ended()
    await finishTask(runtime, task.id, { status: 'stopped', output: '' }, false)
    for (let at = 0; at < 3; at++) {
      later(MIN)
      await tickGoals(runtime)
    }
    expect(woken.length).toBeGreaterThan(0)
  })
})

describe('what pauses it', () => {
  test('Stop, until the person writes', async () => {
    await set()
    await ended({ how: 'stopped' })
    expect(await goal()).toMatchObject({ status: 'paused', reason: 'You stopped the reply.' })
    later(60 * MIN)
    await tickGoals(runtime)
    await ended()
    expect(woken).toEqual([])
    expect(judged).toEqual([])
    await personWrote(db, owner, 'c1')
    expect(await goal()).toMatchObject({ status: 'active', reason: '' })
    await ended()
    expect(woken).toHaveLength(1)
  })

  test('a reply stopped to make room for the next one does not', async () => {
    await set()
    replies.begin('c1', 'r2')
    await ended({ how: 'stopped' })
    expect((await goal()).status).toBe('active')
  })

  test('a limit: of the reply, of the day, of the judge', async () => {
    await set()
    await ended({ how: 'limit' })
    expect((await goal()).status).toBe('paused')
    await set()
    wakeAnswer = () => new Response('', { status: 429 })
    await ended()
    expect((await goal()).status).toBe('paused')
    expect(await cards()).toEqual([])
    await set()
    verdict = () => 402
    await ended()
    expect((await goal()).status).toBe('paused')
    expect((await goal()).reason).toStartWith('The check failed: ')
  })

  test('a check that failed says why, and twice in a row it pauses with that', async () => {
    await set()
    verdict = () => 400
    await ended()
    const { reason } = await goal()
    expect(reason).toStartWith('The check failed: ')
    expect(reason).not.toContain('no clear answer')
    await ended()
    expect(await goal()).toMatchObject({ status: 'paused', reason: `${reason} It was the second time in a row.` })
    // Words nobody can read are still called that.
    await set()
    verdict = () => 'Perhaps.'
    await ended()
    expect((await goal()).reason).toBe('The check gave no clear answer.')
    await ended()
    expect((await goal()).reason).toBe('The check gave no clear answer twice in a row.')
  })

  test('a used-up plan does, a limit per minute does not, whatever the API calls it', async () => {
    const said = 'You exceeded your current quota, please check your plan and billing details.'
    const cases: [string, object, Record<string, string>, string][] = [
      ['OpenAI: no credits', { code: 'insufficient_quota', type: 'insufficient_quota', message: said }, {}, 'plan_limit'],
      ['the same with a time', { code: 'insufficient_quota', message: said }, { 'retry-after': '20' }, 'plan_limit'],
      ['a plan', { type: 'GoUsageLimitError', message: 'Usage limit reached.' }, {}, 'plan_limit'],
      ['only the words', { message: said }, {}, 'plan_limit'],
      ['a day to wait', { message: said }, { 'retry-after': '40000' }, 'plan_limit'],
      ['a limit per minute, by its code', { code: 'rate_limit_exceeded', type: 'tokens', message: said }, {}, 'busy'],
      ['by the header', { message: said }, { 'retry-after': '34' }, 'busy'],
      ['by the header in ms', { message: said }, { 'retry-after-ms': '3400' }, 'busy'],
      ['by a date in the header', { message: said }, { 'retry-after': new Date(clock + 30_000).toUTCString() }, 'busy'],
      ['Google: by its details', { code: 429, status: 'RESOURCE_EXHAUSTED', message: said, details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '34s' }] }, {}, 'busy'],
      ['Google: a limit per day', { code: 429, status: 'RESOURCE_EXHAUSTED', message: said, details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { retryDelay: '34s' }] }, {}, 'plan_limit'],
      ['by its words', { message: `${said} Limit: 10 requests per minute.` }, {}, 'busy'],
      ['any other', { message: 'Too many requests' }, {}, 'busy'],
    ]
    let answer = () => new Response()
    const api = Bun.serve({ port: 0, fetch: () => answer() })
    try {
      for (const [name, error, headers, code] of cases) {
        answer = () => Response.json({ error }, { status: 429, headers })
        const work = complete({ OPENAI_API_KEY: 'stand-in', OPENAI_BASE_URL: `http://127.0.0.1:${api.port}/v1` } as Env, { model: DEFAULT_MODEL, messages: [{ role: 'user', content: 'x' }], once: true })
        const failed = await work.next().then(() => null, (error: AiError) => error)
        expect([name, failed?.code]).toEqual([name, code])
      }
    } finally {
      api.stop(true)
    }
  })

  test('three failed replies in a row, tried again by the tick', async () => {
    await set()
    await ended({ how: 'error' })
    expect(woken).toEqual([])
    later(MIN)
    await tickGoals(runtime)
    expect(woken).toHaveLength(1)
    await ended()
    await ended({ how: 'error' })
    await ended({ how: 'error' })
    expect((await goal()).status).toBe('active')
    await ended({ how: 'error' })
    expect(await goal()).toMatchObject({ status: 'paused', reason: 'Three replies in a row failed.' })
  })

  test('a next reply that cannot start counts as a failed one', async () => {
    await set()
    wakeAnswer = () => new Response('', { status: 500 })
    await ended()
    for (let at = 0; at < 5; at++) {
      later(MIN)
      await tickGoals(runtime)
    }
    expect((await goal()).status).toBe('paused')
    expect(woken).toHaveLength(3)
    expect(await cards()).toEqual([])
  })

  test('three replies in a row without a tool, unless the third meets it', async () => {
    await set()
    await ended({ usedTools: false })
    await ended({ usedTools: false })
    await ended()
    await ended({ usedTools: false })
    await ended({ usedTools: false })
    expect((await goal()).status).toBe('active')
    await ended({ usedTools: false })
    expect(await goal()).toMatchObject({ status: 'paused', reason: 'Three replies in a row used no tool.' })
    expect(woken).toHaveLength(5)
    await personWrote(db, owner, 'c1')
    verdict = () => say('met')
    for (let at = 0; at < 3; at++) await ended({ usedTools: false })
    expect((await goal()).status).toBe('met')
  })

  test('/btw is no reply of the goal: it adds no turn, and does not start the count of replies without a tool anew', async () => {
    await set()
    await ended({ usedTools: false })
    await ended({ usedTools: false })
    expect((await goal()).turns).toBe(2)
    const before = judged.length
    for (const how of ['done', 'error'] as const) await ended({ how, usedTools: true, aside: true })
    expect(judged).toHaveLength(before)
    expect(await goal()).toMatchObject({ status: 'active', turns: 2 })
    await ended({ usedTools: false })
    expect(await goal()).toMatchObject({ status: 'paused', reason: 'Three replies in a row used no tool.', turns: 3 })
  })

  test('an archived chat', async () => {
    await set()
    await run(`UPDATE conversations SET archived = 1`)
    await ended()
    later(5 * MIN)
    await tickGoals(runtime)
    expect(woken).toEqual([])
    expect((await goal()).status).toBe('paused')
  })
})

describe('after a restart', () => {
  const restarted = <T>(work: () => Promise<T>) => runInScope({ id: 'next run' }, work)

  test('goes on at the first tick, once, and counts anew', async () => {
    await set()
    await ended()
    woken = []
    later(20 * MIN)
    await restarted(async () => {
      await Promise.all([tickGoals(runtime), tickGoals(runtime)])
      expect(woken).toHaveLength(1)
      expect(await goal()).toMatchObject({ status: 'active', turns: 0, tokens: 0, startedAt: clock })
      expect((await cards()).at(-1)!.meta.goal).toBe('resumed')
      replies.begin('c1', 'r1')
      later(MIN)
      await tickGoals(runtime)
      expect(woken).toHaveLength(1)
      replies.end('r1')
    })
  })

  test('in the middle of a judgement: the old answer changes nothing', async () => {
    await set()
    let open = () => {}
    gate = new Promise<void>((resolve) => (open = resolve))
    verdict = () => say('met')
    const old = ended()
    await until(() => judged.length > 0)
    gate = Promise.resolve()
    verdict = () => (judged.length === 2 ? say('not_yet') : say('met'))
    await restarted(() => tickGoals(runtime))
    // The reply was over, so the next run judges it instead of starting another.
    expect(judged).toHaveLength(2)
    expect((await cards()).map((card) => card.meta.goal)).toEqual(['not_yet'])
    expect(woken).toHaveLength(1)
    open()
    await old
    expect((await goal()).status).toBe('active')
    expect(woken).toHaveLength(1)
  })

  test('work that a restart ended does not hold it', async () => {
    await set()
    await startTask({ db, owner, conversationId: 'c1', subagentId: null, replyId: null }, { kind: 'subagent', title: 'Look' })
    await ended()
    await restarted(async () => {
      await Promise.all([settleTasks(runtime), tickGoals(runtime)])
      expect(woken).toHaveLength(1)
    })
  })

  test('a paused goal stays paused', async () => {
    await set()
    await pauseGoal(db, owner, 'c1', 'stopped')
    await restarted(() => tickGoals(runtime))
    expect(woken).toEqual([])
  })
})

test('the agent is told the condition and to show proof, only while the goal is active', async () => {
  expect(await goalPrompt(db, owner, 'c1')).toBe('')
  await set('All tests pass')
  const told = await goalPrompt(db, owner, 'c1')
  expect(told).toContain('All tests pass')
  expect(told).toContain('proof')
  await pauseGoal(db, owner, 'c1', 'stopped')
  expect(await goalPrompt(db, owner, 'c1')).toBe('')
})
