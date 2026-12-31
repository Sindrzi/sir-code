// A goal through the app's own routes, with a model that says what the test wants.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'

import { DEFAULT_MODEL } from '../src/shared/config'
import type { Goal, GoalNoticeMeta } from '../src/shared/goal'
import { UNFINISHED_PART } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import app from '../src/worker/index'
import { replies } from '../src/worker/replyRegistry'
import { runInScope } from '../src/worker/scope'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'
import { sse } from './modelFixture'

// @ts-expect-error plain ESM module of the desktop app
import { forPhone } from '../electron/remote/routes.mjs'

type Asked = { stream?: boolean; messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }
let asked: Asked[] = []
let judged: Asked[] = []
/** What the judge says, one after another; then "met". */
let verdicts: string[] = []
let answer: () => object | number | Promise<object | number> = () => ({ content: 'Done.' })
let gate: Promise<unknown> = Promise.resolve()
const model = Bun.serve({
  port: 0,
  async fetch(request) {
    if (request.method === 'GET') return Response.json({ data: [{ id: DEFAULT_MODEL }] })
    const body = (await request.json()) as Asked
    const first = String(body.messages[0]!.content)
    const reply = (delta: object) => (body.stream ? sse({ choices: [{ delta }] }) : Response.json({ choices: [{ message: delta }] }))
    if (first.startsWith('You name conversations')) return reply({ content: 'A title' })
    if (first.startsWith('You judge whether')) {
      judged.push(body)
      const verdict = verdicts.shift() ?? 'met'
      await gate
      return reply({ content: JSON.stringify({ verdict, reason: `It is ${verdict}.` }) })
    }
    asked.push(body)
    const said = await answer()
    return typeof said === 'number' ? Response.json({ error: { message: 'no' } }, { status: said }) : reply(said)
  },
})
const nowhere = Bun.serve({ port: 0, fetch: () => Response.json({ error: 'no' }, { status: 404 }) })
afterAll(() => {
  model.stop(true)
  nowhere.stop(true)
})

/** Runs once, just before the database is asked something that matches: a window held open by hand. */
let window: { sql: RegExp; act: () => Promise<unknown> } | null = null
const watched = (): D1Database => {
  const real = memoryD1()
  const at = async (sql: string) => {
    if (!window?.sql.test(sql)) return
    const { act } = window
    window = null
    await act()
  }
  const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement =>
    ({
      sql,
      statement,
      bind: (...args: unknown[]) => wrap(sql, statement.bind(...args)),
      all: async () => (await at(sql), statement.all()),
      first: async () => (await at(sql), statement.first()),
      run: async () => (await at(sql), statement.run()),
    }) as unknown as D1PreparedStatement
  return {
    prepare: (sql: string) => wrap(sql, real.prepare(sql)),
    batch: async (all: { sql: string; statement: D1PreparedStatement }[]) => {
      await at(`BATCH ${all.map((one) => one.sql).join(';')}`)
      return real.batch(all.map((one) => one.statement))
    },
  } as unknown as D1Database
}
let db = watched()
let pending: Promise<unknown>[] = []
const env = () => ({ DB: db, SIRCODE_LOCAL_KEY: TEST_KEY, OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1`, SIRCODE_FILES_URL: `http://127.0.0.1:${nowhere.port}` }) as unknown as Env
const ctx = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException() {} } as unknown as ExecutionContext
const call = async <T = Record<string, any>>(method: string, path: string, json?: unknown) => {
  const response = await app.fetch(
    new Request(`http://sir.test/api${path}`, { method, headers: { 'x-sircode-key': TEST_KEY, origin: 'http://sir.test', 'content-type': 'application/json' }, ...(json === undefined ? {} : { body: JSON.stringify(json) }) }),
    env(),
    ctx,
  )
  const text = await response.text()
  return { status: response.status, body: (text.startsWith('{') ? JSON.parse(text) : { text }) as T }
}
const settled = async () => {
  while (pending.length) await Promise.allSettled(pending.splice(0))
}
const until = async (look: () => boolean) => {
  for (let at = 0; at < 1_000 && !look(); at++) await Bun.sleep(5)
  expect(look()).toBe(true)
}
const chatOf = async () => (await db.prepare(`SELECT id FROM conversations ORDER BY created_at DESC LIMIT 1`).first<{ id: string }>())!.id
const goal = async (chat: string) => (await call<{ goal: Goal | null }>('GET', `/conversations/${chat}/goal`)).body.goal
const cards = async (chat: string) =>
  (await db.prepare(`SELECT meta FROM messages WHERE conversation_id = ? AND kind = 'goal' ORDER BY created_at, rowid`).bind(chat).all<{ meta: string }>()).results.map((row) => (JSON.parse(row.meta) as GoalNoticeMeta).goal)
const send = (json: object) => call('POST', '/chat', { model: DEFAULT_MODEL, approvals: 'ask', ...json })
/** A chat without a goal, its first reply over. */
const chat = async () => {
  await send({ content: 'Hello' })
  await settled()
  asked = []
  return chatOf()
}
const held = () => {
  let open = () => {}
  gate = new Promise<void>((resolve) => (open = resolve))
  return () => open()
}

beforeEach(async () => {
  window = null
  await settled()
  db = watched()
  asked = []
  judged = []
  verdicts = []
  gate = Promise.resolve()
  answer = () => ({ content: 'Done.' })
})

describe('setting', () => {
  test('a new chat works on the condition until the judge is content', async () => {
    verdicts = ['not_yet', 'not_yet']
    await send({ content: 'All tests pass', goal: true })
    await settled()
    const id = await chatOf()
    expect(asked).toHaveLength(3)
    expect(asked[0]!.messages.some((message) => message.role === 'user' && message.content === 'All tests pass')).toBe(true)
    expect(JSON.stringify(asked[0]!.messages.filter((message) => message.role === 'system'))).toContain('# Goal')
    expect(JSON.stringify(asked[1]!.messages)).toContain('Goal not met yet')
    expect(await cards(id)).toEqual(['not_yet', 'not_yet', 'met'])
    expect(await goal(id)).toMatchObject({ condition: 'All tests pass', status: 'met', turns: 3, reason: 'It is met.' })
    const { body } = await call('GET', `/conversations/${id}`)
    expect(body.messages.filter((message: { kind?: string }) => message.kind === 'goal').map((message: { meta: GoalNoticeMeta }) => message.meta.reason)).toEqual(['It is not_yet.', 'It is not_yet.', 'It is met.'])
    // Its replies are told apart in the usage.
    expect((await db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'assistant'`).bind(id).first<{ n: number }>())!.n).toBe(3)
  })

  test('PUT starts a reply in an idle chat, and replaces an old goal', async () => {
    const id = await chat()
    expect((await call('PUT', `/conversations/${id}/goal`, { condition: 'One' })).body.goal).toMatchObject({ condition: 'One', status: 'active' })
    await settled()
    expect(asked).toHaveLength(1)
    expect(await cards(id)).toEqual(['set', 'met'])
    await call('PUT', `/conversations/${id}/goal`, { condition: 'Two' })
    await settled()
    expect(await goal(id)).toMatchObject({ condition: 'Two', status: 'met', turns: 1 })
  })

  test('PUT while a reply runs joins it', async () => {
    const id = await chat()
    let open = () => {}
    const wait = new Promise<void>((resolve) => (open = resolve))
    answer = async () => (await wait, { content: 'Done.' })
    const first = send({ conversationId: id, content: 'Go' })
    await until(() => asked.length === 1)
    await call('PUT', `/conversations/${id}/goal`, { condition: 'One' })
    open()
    await first
    await settled()
    // The direction came too late for that reply, so one more reads it.
    expect(asked).toHaveLength(2)
    expect((await goal(id))!.status).toBe('met')
  })

  test('nothing too long, nothing empty, nothing for a chat that is gone', async () => {
    const id = await chat()
    expect((await call('PUT', `/conversations/${id}/goal`, { condition: 'x'.repeat(4_001) })).status).toBe(400)
    expect((await send({ content: 'x'.repeat(4_001), goal: true })).status).toBe(400)
    expect((await call('PUT', `/conversations/${id}/goal`, { condition: ' ' })).status).toBe(400)
    expect((await call('PUT', `/conversations/nope/goal`, { condition: 'x' })).status).toBe(404)
    expect(await goal(id)).toBeNull()
  })

  test('from a phone that never uses Auto it takes the chat out of Auto', async () => {
    const id = await chat()
    await call('POST', `/conversations/${id}/approvals`, { mode: 'auto' })
    const path = `/conversations/${id}/goal`
    const body = JSON.parse(forPhone(path, JSON.stringify({ condition: 'One', approvals: 'auto' }), { neverAuto: true, startedBy: 'phone:1' }))
    expect(body).toEqual({ condition: 'One', approvals: 'ask', startedBy: 'phone:1' })
    await call('PUT', path, body)
    await settled()
    expect((await db.prepare(`SELECT approvals FROM conversations WHERE id = ?`).bind(id).first<{ approvals: string }>())!.approvals).toBe('ask')
  })

  test('the judge’s model is a setting', async () => {
    expect((await call('GET', '/settings')).body.goalModel).toBe('')
    expect((await call('PUT', '/settings', { goalModel: 'nope' })).status).toBe(400)
    expect((await call('PUT', '/settings', { goalModel: DEFAULT_MODEL })).body.goalModel).toBe(DEFAULT_MODEL)
    expect((await call('PUT', '/settings', { goalModel: '' })).body.goalModel).toBe('')
  })
})

describe('the person comes first', () => {
  /** A goal whose first reply is over and whose judge is thinking. */
  const thinking = async (verdict: string) => {
    const open = held()
    verdicts = [verdict]
    await send({ content: 'All tests pass', goal: true })
    await until(() => judged.length === 1)
    asked = []
    return { id: await chatOf(), open }
  }

  test('Stop while the judge thinks, with no reply to stop', async () => {
    const { id, open } = await thinking('not_yet')
    await call('POST', '/chat/stop', { conversationId: id })
    open()
    await settled()
    expect(asked).toEqual([])
    expect(await goal(id)).toMatchObject({ status: 'paused', reason: 'You stopped the reply.' })
    // The next message goes on with it.
    gate = Promise.resolve()
    await send({ conversationId: id, content: 'Go on' })
    await settled()
    expect((await goal(id))!.status).toBe('met')
  })

  test('Stop in the middle of a reply', async () => {
    let open = () => {}
    const wait = new Promise<void>((resolve) => (open = resolve))
    answer = async () => (await wait, { content: 'Done.' })
    const first = send({ content: 'All tests pass', goal: true })
    await until(() => asked.length === 1)
    const id = await chatOf()
    await call('POST', '/chat/stop', { conversationId: id })
    open()
    await first
    await settled()
    expect(judged).toEqual([])
    expect((await goal(id))!.status).toBe('paused')
  })

  test('a message while the judge thinks: one reply, and a new judgement after it', async () => {
    const { id, open } = await thinking('not_yet')
    const second = send({ conversationId: id, content: 'Look at this' })
    await until(() => asked.length === 1)
    open()
    await second
    await settled()
    expect(asked).toHaveLength(1)
    expect(judged).toHaveLength(2)
    expect(await cards(id)).toEqual(['met'])
  })

  test('/clear, the end of the goal, and an answer made again', async () => {
    for (const act of [
      (id: string) => call('POST', `/conversations/${id}/context`, { action: 'clear' }),
      (id: string) => call('DELETE', `/conversations/${id}/goal`),
    ]) {
      judged = []
      const { id, open } = await thinking('not_yet')
      await act(id)
      open()
      await settled()
      expect(asked).toEqual([])
      expect((await goal(id))!.status).toBe('cleared')
    }
    judged = []
    const { id, open } = await thinking('not_yet')
    const again = send({ conversationId: id, regenerate: true })
    await until(() => asked.length === 1)
    open()
    await again
    await settled()
    expect(asked).toHaveLength(1)
    expect((await goal(id))!.status).toBe('met')
  })

  test('dictating', async () => {
    const { id, open } = await thinking('not_yet')
    expect((await call('POST', `/conversations/${id}/goal/speaking`)).status).toBe(200)
    open()
    await settled()
    expect(asked).toEqual([])
    expect((await goal(id))!.status).toBe('active')
    // The message is sent: from here on it is judged as ever.
    await send({ conversationId: id, content: 'What I said' })
    await settled()
    expect((await goal(id))!.status).toBe('met')
  })

  test('a deleted or archived chat', async () => {
    const one = await thinking('not_yet')
    await call('DELETE', `/conversations/${one.id}`)
    one.open()
    await settled()
    expect(asked).toEqual([])
    expect((await db.prepare(`SELECT COUNT(*) AS n FROM goals`).first<{ n: number }>())!.n).toBe(0)
    judged = []
    const two = await thinking('not_yet')
    await call('PATCH', `/conversations/${two.id}`, { archived: true })
    two.open()
    await settled()
    expect(asked).toEqual([])
    expect((await goal(two.id))!.status).toBe('paused')
    expect(replies.running()).toEqual([])
  })

  test('an archived chat stops the reply that works on the goal', async () => {
    let open = () => {}
    const wait = new Promise<void>((resolve) => (open = resolve))
    answer = async () => (await wait, { content: 'Done.' })
    const first = send({ content: 'All tests pass', goal: true })
    await until(() => asked.length === 1)
    const id = await chatOf()
    await call('PATCH', `/conversations/${id}`, { archived: true })
    await until(() => replies.running().length === 0)
    open()
    await first
    await settled()
    expect((await goal(id))!.status).toBe('paused')
  })

  test('the goals of a removed phone wait', async () => {
    const open = held()
    verdicts = ['not_yet']
    await send({ content: 'All tests pass', goal: true, startedBy: 'phone:goal-test' })
    await until(() => judged.length === 1)
    asked = []
    await call('POST', '/chat/stop', { startedBy: 'phone:goal-test' })
    open()
    await settled()
    expect(asked).toEqual([])
    expect((await goal(await chatOf()))!.status).toBe('paused')
  })

  test('a copied chat has no goal', async () => {
    const { id, open } = await thinking('met')
    const { body } = await call('POST', `/conversations/${id}/duplicate`)
    expect(await goal(body.conversation.id)).toBeNull()
    open()
    await settled()
  })
})

test('a failed reply: the tick tries again; credits that are used up pause at once', async () => {
  answer = () => 400
  await send({ content: 'All tests pass', goal: true })
  await settled()
  const id = await chatOf()
  expect(await goal(id)).toMatchObject({ status: 'active', turns: 1 })
  answer = () => 402
  await send({ conversationId: id, content: 'Again' })
  await settled()
  expect(await goal(id)).toMatchObject({ status: 'paused', reason: 'A usage limit is reached.' })
})

test('after a restart the first tick goes on, once', async () => {
  const open = held()
  verdicts = ['not_yet']
  await send({ content: 'All tests pass', goal: true })
  await until(() => judged.length === 1)
  asked = []
  const id = await chatOf()
  await runInScope({ id: 'the next run' }, async () => {
    gate = Promise.resolve()
    const both = await Promise.all([call('POST', '/schedules/tick'), call('POST', '/schedules/tick')])
    expect(both.map((result) => result.body)).toEqual([{ started: 0, missed: 0 }, { started: 0, missed: 0 }])
    await until(() => judged.length === 2)
  })
  open()
  await settled()
  // The reply was over, so it is judged; a goal that is met costs no other one.
  expect(asked).toHaveLength(0)
  expect(await cards(id)).toEqual(['met'])
  expect((await goal(id))!.status).toBe('met')
})

describe('a message sent as the goal starts its reply', () => {
  // The goal's request has the chat and reads whether the goal still stands; or it writes its reply.
  const WINDOWS = { 'while the goal is read': /^SELECT g\.\*/, 'while its history is read': /activity_duration/, 'while its reply is saved': /^BATCH[\s\S]*INSERT INTO messages[\s\S]*'assistant'/ }
  /** What the app does with a message: sent, and a direction when the chat is busy. */
  const arrive = async (id: string, json: object) => {
    const sent = await send({ conversationId: id, ...json })
    if (sent.body.error !== 'busy') return sent
    const [reply] = (await call('GET', '/chat/running')).body.items
    return call('POST', '/chat/steer', { conversationId: id, replyId: reply.replyId, content: (json as { content: string }).content })
  }
  const starts: [string, (id: string) => Promise<unknown>, string][] = [
    ['after a reply', async () => {}, 'not_yet'],
    ['from the tick', async (id) => {
      await db.prepare(`UPDATE goals SET moved_at = 0, pending = '' WHERE conversation_id = ?`).bind(id).run()
      await call('POST', '/schedules/tick')
    }, 'resumed'],
    ['as a check-in', async (id) => {
      await db.prepare(`INSERT INTO background_tasks (id, owner_sub, conversation_id, kind, title, status, started_at) SELECT 'task-x', owner_sub, id, 'command', 'npm test', 'running', 1 FROM conversations WHERE id = ?`).bind(id).run()
      await db.prepare(`UPDATE goals SET held_since = 1, next_check_at = 1 WHERE conversation_id = ?`).bind(id).run()
      await call('POST', '/schedules/tick')
    }, 'check_in'],
  ]
  for (const [how, start, card] of starts) {
    for (const [when, sql] of Object.entries(WINDOWS)) {
      for (const json of [{ content: 'Look here' }, { content: 'Look here', aside: true }]) {
        test(`${how}, ${when}${'aside' in json ? ', /btw' : ''}: it is saved and answered once, and the goal gives way`, async () => {
          const open = held()
          verdicts = ['not_yet']
          await send({ content: 'All tests pass', goal: true })
          await until(() => judged.length === 1)
          const id = await chatOf()
          asked = []
          let most = 0
          answer = async () => ((most = Math.max(most, replies.running().length)), { content: 'Done.' })
          let sent: Promise<Awaited<ReturnType<typeof arrive>>> | null = null
          // The tick starts the reply itself, so the judge says nothing then.
          if (card !== 'not_yet') {
            await db.prepare(`UPDATE goals SET version = 'other' WHERE conversation_id = ?`).bind(id).run()
            open()
            await settled()
          }
          const arm = () =>
            (window = {
              sql,
              act: async () => {
                if (!replies.current(id)) return void arm()
                sent = arrive(id, json)
                await Bun.sleep(60)
              },
            })
          arm()
          if (card === 'not_yet') open()
          await start(id)
          await until(() => sent !== null)
          const result = await sent!
          expect(result.status).toBe(200)
          await settled()
          const rows = (await db.prepare(`SELECT role, content, kind FROM messages WHERE conversation_id = ? AND content = 'Look here'`).bind(id).all()).results
          expect(rows).toHaveLength(1)
          expect(JSON.stringify(asked[0]!.messages)).toContain('Look here')
          expect(most).toBe(1)
          // An aside changes nothing for the judge, so the goal goes on after it with what it said.
          const goesOn = 'aside' in json && card === 'not_yet'
          expect(asked).toHaveLength(goesOn ? 2 : 1)
          if (goesOn) expect(await cards(id)).toEqual(['not_yet', 'met'])
          else expect(await cards(id)).not.toContain(card)
          expect((await db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'assistant' AND content = ''`).bind(id).first<{ n: number }>())!.n).toBe(0)
          await db.prepare(`UPDATE background_tasks SET status = 'done'`).run()
        })
      }
    }
  }

  test('a task notice that meets a goal reply which gives way is answered', async () => {
    const id = await chat()
    const { deliverToChat } = await import('../src/worker/backgroundTasks')
    const runtime = { env: env(), db, owner: (await db.prepare(`SELECT owner_sub AS o FROM conversations`).first<{ o: string }>())!.o, waitUntil: (work: Promise<unknown>) => void pending.push(work) }
    let told: Promise<unknown> | null = null
    window = {
      sql: /^SELECT g\.\*[\s\S]*conversation_id = \?/,
      act: async () => {
        window = {
          sql: /^SELECT g\.\*/,
          act: async () => {
            told = deliverToChat(runtime, id, { kind: 'task', content: 'npm test ended', meta: {} as never })
            await Bun.sleep(40)
            await call('POST', '/chat/stop', { conversationId: 'nobody' })
            await db.prepare(`UPDATE goals SET status = 'paused' WHERE conversation_id = ?`).bind(id).run()
          },
        }
      },
    }
    await call('PUT', `/conversations/${id}/goal`, { condition: 'One' })
    await until(() => told !== null)
    await told
    await settled()
    expect(asked).toHaveLength(1)
    expect(JSON.stringify(asked[0]!.messages)).toContain('npm test ended')
  })
})

test('a direction to a goal reply that has not begun: the goal gives way, and it is sent as a message', async () => {
  const open = held()
  verdicts = ['not_yet']
  await send({ content: 'All tests pass', goal: true })
  await until(() => judged.length === 1)
  const id = await chatOf()
  asked = []
  let steered: ReturnType<typeof call> | null = null
  const arm = () => (window = { sql: /activity_duration/, act: async () => {
    const reply = replies.current(id)
    if (!reply) return void arm()
    steered = call('POST', '/chat/steer', { conversationId: id, replyId: reply.replyId, content: 'Look here' })
    await Bun.sleep(40)
  } })
  arm()
  open()
  await until(() => steered !== null)
  expect((await steered!).status).toBe(404)
  await settled()
  expect(asked).toEqual([])
  expect(await cards(id)).toEqual([])
  await send({ conversationId: id, content: 'Look here' })
  await settled()
  expect(asked).toHaveLength(1)
  expect((await goal(id))!.status).toBe('met')
})

describe('after the person has spoken', () => {
  const spoken = async (verdict: string, at: 'reply' | 'judge') => {
    const open = held()
    verdicts = at === 'judge' ? [verdict] : []
    let go = () => {}
    const wait = new Promise<void>((resolve) => (go = resolve))
    if (at === 'reply') answer = async () => (await wait, { content: 'Done.' })
    const first = send({ content: 'All tests pass', goal: true })
    await until(() => (at === 'reply' ? asked : judged).length === 1)
    const id = await chatOf()
    await call('POST', `/conversations/${id}/goal/speaking`)
    if (at === 'reply') verdicts = [verdict]
    go()
    await first
    open()
    await settled()
    gate = Promise.resolve()
    answer = () => ({ content: 'Done.' })
    return id
  }
  /** Long after they fell silent. */
  const silent = async (id: string) => {
    const { personDone } = await import('../src/worker/goals')
    personDone(id)
    await db.prepare(`UPDATE goals SET moved_at = 0 WHERE conversation_id = ?`).bind(id).run()
    asked = []
    await call('POST', '/schedules/tick')
    await settled()
  }

  test('and sent nothing, a goal that is met costs no other reply', async () => {
    const id = await spoken('met', 'reply')
    expect(judged).toHaveLength(0)
    await silent(id)
    expect(judged).toHaveLength(1)
    expect(asked).toEqual([])
    expect(await cards(id)).toEqual(['met'])
  })

  test('the verdict that was saved is used, with its reason', async () => {
    const id = await spoken('not_yet', 'judge')
    expect(judged).toHaveLength(1)
    await silent(id)
    expect(JSON.stringify(asked[0]!.messages)).toContain('It is not_yet.')
    expect(await cards(id)).toEqual(['not_yet', 'met'])
  })

  test('a refused message and a direction hold the goal no longer than they take', async () => {
    let go = () => {}
    const wait = new Promise<void>((resolve) => (go = resolve))
    answer = async () => (await wait, { content: 'Done.' })
    const first = send({ content: 'All tests pass', goal: true })
    await until(() => asked.length === 1)
    const id = await chatOf()
    expect((await send({ conversationId: id, content: 'More' })).status).toBe(409)
    await call('POST', `/conversations/${id}/goal/speaking`)
    const [reply] = (await call('GET', '/chat/running')).body.items
    expect((await call('POST', '/chat/steer', { conversationId: id, replyId: reply.replyId, content: 'More' })).status).toBe(200)
    go()
    await first
    await settled()
    expect((await goal(id))!.status).toBe('met')
  })
})

test('removing a phone stops the reply its goal has started', async () => {
  verdicts = ['not_yet']
  let go = () => {}
  const wait = new Promise<void>((resolve) => (go = resolve))
  answer = async () => (asked.length > 1 && (await wait), { content: 'Done.' })
  await send({ content: 'All tests pass', goal: true, startedBy: 'phone:goal-reply' })
  await until(() => asked.length === 2)
  const id = await chatOf()
  expect((await call('POST', '/chat/stop', { startedBy: 'phone:goal-reply' })).body).toEqual({ ok: true, running: true })
  expect(replies.running()).toEqual([])
  go()
  await settled()
  expect((await goal(id))!.status).toBe('paused')
  expect(judged).toHaveLength(1)
})

test('a direction that arrives just as the reply ends is answered', async () => {
  const id = await chat()
  let go = () => {}
  const wait = new Promise<void>((resolve) => (go = resolve))
  answer = async () => (await wait, { content: 'Done.' })
  const first = send({ conversationId: id, content: 'Go' })
  await until(() => asked.length === 1)
  const [reply] = (await call('GET', '/chat/running')).body.items
  window = {
    sql: /^BATCH[\s\S]*INSERT INTO turn_steering/,
    act: async () => {
      go()
      await first
      await Bun.sleep(20)
    },
  }
  expect((await call('POST', '/chat/steer', { conversationId: id, replyId: reply.replyId, content: 'And this' })).status).toBe(200)
  await settled()
  expect(asked).toHaveLength(2)
  expect(JSON.stringify(asked[1]!.messages)).toContain('And this')
})

describe('Stop, or the removal of a phone, while a direction is written', () => {
  for (const who of ['Stop', 'the removal']) {
    for (const [when, sql] of [['before it is saved', /^BATCH[\s\S]*INSERT INTO turn_steering/], ['before the goal hears of it', /^UPDATE goals SET reason = CASE/]] as const) {
      test(`${who}, ${when}: no reply starts and the goal stays paused`, async () => {
        const startedBy = `phone:${who}:${when}`
        let go = () => {}
        const wait = new Promise<void>((resolve) => (go = resolve))
        answer = async () => (await wait, { content: 'Done.' })
        const first = send({ content: 'All tests pass', goal: true, startedBy })
        await until(() => asked.length === 1)
        const id = await chatOf()
        const [reply] = (await call('GET', '/chat/running')).body.items
        window = {
          sql,
          act: async () => {
            await call('POST', '/chat/stop', who === 'Stop' ? { conversationId: id } : { startedBy })
            await first
          },
        }
        await call('POST', '/chat/steer', { conversationId: id, replyId: reply.replyId, content: 'And this', startedBy })
        expect(window).toBeNull()
        go()
        await settled()
        expect(asked).toHaveLength(1)
        expect(judged).toEqual([])
        expect((await goal(id))!.status).toBe('paused')
      })
    }
  }

  test('a removed phone gives no direction, and a goal of the computer goes on without it', async () => {
    let go = () => {}
    const wait = new Promise<void>((resolve) => (go = resolve))
    answer = async () => (await wait, { content: 'Done.' })
    const first = send({ content: 'All tests pass', goal: true })
    await until(() => asked.length === 1)
    const id = await chatOf()
    const [reply] = (await call('GET', '/chat/running')).body.items
    await call('POST', '/chat/stop', { startedBy: 'phone:gone' })
    expect(await call('POST', '/chat/steer', { conversationId: id, replyId: reply.replyId, content: 'And this', startedBy: 'phone:gone' })).toMatchObject({ status: 403, body: { error: 'removed' } })
    go()
    await first
    await settled()
    expect(JSON.stringify(asked)).not.toContain('And this')
    expect((await goal(id))!.status).toBe('met')
  })
})

describe('the order of a direction, Stop, the removal of a phone and the end of the reply', () => {
  const SAVED = /^BATCH[\s\S]*INSERT INTO turn_steering/
  const HEARD = /^UPDATE goals SET reason = CASE/
  const LOOKED_UP = /^SELECT id, role, content, interrupted FROM messages/
  const PAUSES = /^UPDATE goals SET status = 'paused'/
  const FINISHES = /^BATCH[\s\S]*UPDATE messages SET content = \?, interrupted/
  const WOKEN = /^SELECT \* FROM messages WHERE owner_sub = \? AND conversation_id = \? AND id = \?/
  let askedAtStop = 0
  /** Saved before the reply's last look, a direction gives it one more round; what counts is a reply of its own, not the text it had written by then. */
  const repliesIn = async (id: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'assistant' AND meta <> '${UNFINISHED_PART}'`).bind(id).first<{ n: number }>())!.n
  /** A reply under way that waits for its end, with a judge who waits too. */
  const begin = async (first: object = { goal: true }) => {
    const judge = held()
    let go = () => {}
    const wait = new Promise<void>((resolve) => (go = resolve))
    answer = async () => (asked.length === 1 && (await wait), { content: 'Done.' })
    const reply = send({ content: 'All tests pass', ...first })
    await until(() => asked.length === 1)
    const id = await chatOf()
    const { replyId } = replies.current(id)!
    return {
      id,
      end: async () => (go(), await reply),
      stop: async () => {
        await call('POST', '/chat/stop', { conversationId: id })
        askedAtStop = asked.length
      },
      steer: (startedBy = '') => call('POST', '/chat/steer', { conversationId: id, replyId, content: 'And this', ...(startedBy ? { startedBy } : {}) }),
      over: async () => {
        go()
        await reply
        judge()
        await settled()
        gate = Promise.resolve()
      },
    }
  }
  type Chat = Awaited<ReturnType<typeof begin>>
  const at = (sql: RegExp, act: () => Promise<unknown>) => (window = { sql, act })
  const text = async (id: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND content = 'And this'`).bind(id).first<{ n: number }>())!.n
  const minuteLater = async (id: string) => {
    await db.prepare(`UPDATE goals SET moved_at = 0 WHERE conversation_id = ?`).bind(id).run()
    await call('POST', '/schedules/tick')
    await settled()
  }

  /** The Stop, or the removal, and the end of the reply, in each order. */
  const both = (act: (chat: Chat) => Promise<unknown>, pauses: RegExp) =>
    [
      ['first', (chat: Chat) => act(chat)],
      ['after the reply has ended', async (chat: Chat) => (await chat.end(), await act(chat))],
      ['then the reply ends by itself', (chat: Chat) => (at(pauses, chat.end), act(chat))],
    ] as const

  for (const [goalOr, first] of [['with a goal', { goal: true }], ['without a goal', {}]] as const) {
    describe(`Stop after the direction, ${goalOr}: no reply starts, the goal stays paused`, () => {
      const over = async (chat: Chat, saved = 1) => {
        expect(window).toBeNull()
        await chat.over()
        await minuteLater(chat.id)
        expect(asked).toHaveLength(askedAtStop)
        expect(await repliesIn(chat.id)).toBeLessThanOrEqual(1)
        expect(await cards(chat.id)).toEqual([])
        expect(await goal(chat.id)).toEqual('goal' in first ? expect.objectContaining({ status: 'paused', reason: 'You stopped the reply.' }) : null)
        expect(await text(chat.id)).toBe(saved)
      }
      for (const [order, act] of both((chat) => chat.stop(), PAUSES)) {
        for (const [when, sql] of [['before the direction is saved', SAVED], ['as the goal hears of it', HEARD]] as const) {
          test(`${when}: Stop ${order}`, async () => {
            const chat = await begin(first)
            at(sql, () => act(chat))
            expect((await chat.steer()).status).toBe(200)
            await over(chat)
          })
        }
        test(`before the reply is looked up: Stop ${order}; the words go back`, async () => {
          const chat = await begin(first)
          at(LOOKED_UP, () => act(chat))
          expect(await chat.steer()).toMatchObject({ status: 409, body: { error: 'stopped' } })
          await over(chat, 0)
        })
      }
      test('the reply ends, the direction is about to wake the chat, Stop', async () => {
        const chat = await begin(first)
        at(SAVED, async () => (await chat.end(), at(WOKEN, chat.stop)))
        expect((await chat.steer()).status).toBe(200)
        await until(() => window === null)
        await over(chat)
      })
      test('the direction came too late, the reply that ends is about to wake the chat, Stop', async () => {
        const chat = await begin(first)
        at(FINISHES, async () => (expect((await chat.steer()).status).toBe(200), at(WOKEN, chat.stop)))
        await chat.end()
        await until(() => window === null)
        await over(chat)
      })
    })
  }

  describe('Stop before the direction: it is a new message, and goes on', () => {
    const goesOn = async (chat: Chat, answered: Awaited<ReturnType<Chat['steer']>>) => {
      expect(['finished', 'not_found']).toContain(answered.body.error)
      await chat.over()
      // As the app does then.
      await send({ conversationId: chat.id, content: 'And this' })
      await settled()
      expect(asked).toHaveLength(2)
      expect((await goal(chat.id))!.status).toBe('met')
    }
    test('while the reply is still stopping', async () => {
      const chat = await begin()
      let steered: ReturnType<Chat['steer']> | null = null
      at(PAUSES, async () => {
        let isThere = false
        at(LOOKED_UP, async () => void (isThere = true))
        steered = chat.steer()
        await until(() => isThere)
        await Bun.sleep(5)
      })
      await chat.stop()
      await goesOn(chat, await steered!)
    })
    test('once the reply is over', async () => {
      const chat = await begin()
      await chat.stop()
      await goesOn(chat, await chat.steer())
    })
  })

  for (const theirs of [false, true]) {
    describe(`a phone directs a reply of ${theirs ? 'its own goal' : 'the computer’s goal'} and is removed`, () => {
      const over = async (chat: Chat, replyCount = 1) => {
        expect(window).toBeNull()
        await chat.over()
        await minuteLater(chat.id)
        // One that is stopped before it says anything leaves no row.
        expect(await repliesIn(chat.id)).toBeLessThanOrEqual(replyCount)
        if (theirs) expect(await goal(chat.id)).toMatchObject({ status: 'paused', reason: 'The phone it came from was removed.' })
        else expect((await goal(chat.id))!.status).toBe('met')
      }
      const setUp = async () => {
        const phone = `phone:${crypto.randomUUID()}`
        const chat = await begin({ goal: true, ...(theirs ? { startedBy: phone } : {}) })
        return { chat, phone, remove: () => call('POST', '/chat/stop', { startedBy: phone }) }
      }
      for (const order of [0, 1, 2]) {
        const name = both(async () => {}, PAUSES)[order]![0]
        for (const [when, sql] of [['before the direction is saved', SAVED], ['as the goal hears of it', HEARD]] as const) {
          test(`${when}: the removal ${name}`, async () => {
            const { chat, phone, remove } = await setUp()
            at(sql, () => both(remove, PAUSES)[order]![1](chat))
            expect((await chat.steer(phone)).status).toBe(200)
            await over(chat)
          })
        }
      }
      test('the reply ends, the direction is about to wake the chat, the removal', async () => {
        const { chat, phone, remove } = await setUp()
        at(SAVED, async () => (await chat.end(), at(WOKEN, remove)))
        await chat.steer(phone)
        await until(() => window === null)
        await over(chat)
      })
      test('the direction has woken the chat, the removal stops that reply', async () => {
        const { chat, phone, remove } = await setUp()
        let go = () => {}
        const wait = new Promise<void>((resolve) => (go = resolve))
        at(SAVED, async () => {
          await chat.end()
          answer = async () => (asked.length === 2 && (await wait), { content: 'Done.' })
        })
        await chat.steer(phone)
        await until(() => asked.length === 2)
        expect((await remove()).body).toEqual({ ok: true, running: true })
        go()
        // The computer's goal goes on with a reply of its own.
        await over(chat, theirs ? 1 : 2)
      })
      test('the direction came too late, the reply that ends is about to wake the chat, the removal', async () => {
        const { chat, phone, remove } = await setUp()
        at(FINISHES, async () => (await chat.steer(phone), at(WOKEN, remove)))
        await chat.end()
        await until(() => window === null)
        await over(chat)
      })
      test('the removal, then the direction', async () => {
        const { chat, phone, remove } = await setUp()
        await remove()
        expect((await chat.steer(phone)).status).toBe(403)
        await over(chat)
      })
    })
  }

  test('a phone writes in a chat with a goal of the computer and is removed: its reply stops, the goal goes on', async () => {
    const id = await chat()
    await call('PUT', `/conversations/${id}/goal`, { condition: 'One' })
    await settled()
    await db.prepare(`UPDATE goals SET status = 'active' WHERE conversation_id = ?`).bind(id).run()
    asked = []
    let go = () => {}
    const wait = new Promise<void>((resolve) => (go = resolve))
    answer = async () => (asked.length === 1 && (await wait), { content: 'Done.' })
    const first = send({ conversationId: id, content: 'Look here', startedBy: 'phone:guest' })
    await until(() => asked.length === 1)
    await call('POST', '/chat/stop', { startedBy: 'phone:guest' })
    go()
    await first
    await settled()
    expect((await goal(id))!.status).toBe('active')
    await minuteLater(id)
    expect((await goal(id))!.status).toBe('met')
  })
})

test('removing a phone stops the reply that a task notice woke in its goal', async () => {
  const { deliverToChat } = await import('../src/worker/backgroundTasks')
  const startedBy = 'phone:notice'
  const open = held()
  await send({ content: 'All tests pass', goal: true, startedBy })
  await until(() => judged.length === 1)
  const id = await chatOf()
  const owner = (await db.prepare(`SELECT owner_sub AS o FROM conversations`).first<{ o: string }>())!.o
  let go = () => {}
  const wait = new Promise<void>((resolve) => (go = resolve))
  asked = []
  answer = async () => (await wait, { content: 'Done.' })
  await deliverToChat({ env: env(), db, owner, waitUntil: (work) => void pending.push(work) }, id, { kind: 'task', content: 'npm test ended', meta: {} as never })
  await until(() => asked.length === 1)
  expect((await call('POST', '/chat/stop', { startedBy })).body).toEqual({ ok: true, running: true })
  go()
  open()
  await settled()
  expect(asked).toHaveLength(1)
  expect((await goal(id))!.status).toBe('paused')
})

describe('an undo that comes to nothing', () => {
  /** Starts one that has paused the goal, and waits there until it is let go. */
  const undoing = async (id: string) => {
    let go = () => {}
    const wait = new Promise<void>((resolve) => (go = resolve))
    let isThere = false
    window = { sql: /FROM subagents/, act: async () => ((isThere = true), await wait) }
    const undo = call('POST', `/checkpoints/${id}/restore`, { messageId: 'm' })
    await until(() => isThere)
    return async () => {
      go()
      expect((await undo).status).toBe(503)
    }
  }
  const later = async (id: string) => {
    await db.prepare(`UPDATE goals SET moved_at = 0 WHERE conversation_id = ?`).bind(id).run()
    await call('POST', '/schedules/tick')
    await settled()
  }

  for (const [when, sql, skip] of [['as the goal is read at the end of a reply', /^SELECT g\.\*/, 1], ['as the reply is counted', /^UPDATE goals SET turns/, 0]] as const) {
    test(`${when}: the reply is judged later, and no other one is paid for`, async () => {
      let letGo = async () => {}
      let left: number = skip
      let isMet = false
      const arm = () =>
        (window = {
          sql,
          act: async () => {
            // Read before too: while the reply runs, and to tell of its end.
            const chat = await chatOf()
            if (replies.current(chat) || left-- > 0) return void arm()
            letGo = await undoing(chat)
            isMet = true
          },
        })
      answer = () => (arm(), { content: 'Done.' })
      await send({ content: 'All tests pass', goal: true })
      await until(() => isMet)
      await settled()
      const id = await chatOf()
      expect(judged).toEqual([])
      await letGo()
      expect(await goal(id)).toMatchObject({ status: 'active', turns: 1 })
      await later(id)
      expect(judged).toHaveLength(1)
      expect(asked).toHaveLength(1)
      expect(await cards(id)).toEqual(['met'])
    })
  }

  for (const who of ['Stop', 'the removal of its phone', 'archiving']) {
    test(`${who} meanwhile: the goal stays paused`, async () => {
      const open = held()
      const startedBy = `phone:undo:${who}`
      await send({ content: 'All tests pass', goal: true, startedBy })
      await until(() => judged.length === 1)
      const id = await chatOf()
      asked = []
      const letGo = await undoing(id)
      if (who === 'archiving') await call('PATCH', `/conversations/${id}`, { archived: true })
      else await call('POST', '/chat/stop', who === 'Stop' ? { conversationId: id } : { startedBy })
      await letGo()
      open()
      await settled()
      expect((await goal(id))!.status).toBe('paused')
      await later(id)
      expect(asked).toEqual([])
    })
  }

  test('and takes the place of the goal’s next reply: the reason of the last check is still passed on', async () => {
    const open = held()
    verdicts = ['not_yet']
    await send({ content: 'All tests pass', goal: true })
    await until(() => judged.length === 1)
    const id = await chatOf()
    asked = []
    let undo: ReturnType<typeof call> | null = null
    window = {
      sql: /^BATCH[\s\S]*INSERT INTO messages[\s\S]*'assistant'/,
      act: async () => {
        undo = call('POST', `/checkpoints/${id}/restore`, { messageId: 'm' })
        await until(() => Boolean(replies.current(id)?.overtaken))
      },
    }
    open()
    await until(() => undo !== null)
    expect((await undo!).status).toBe(503)
    await settled()
    expect(asked).toEqual([])
    await later(id)
    expect(JSON.stringify(asked[0]!.messages)).toContain('It is not_yet.')
    expect(await cards(id)).toEqual(['not_yet', 'met'])
  })
})

test('a refused message alone holds the goal no longer than it takes', async () => {
  let go = () => {}
  const wait = new Promise<void>((resolve) => (go = resolve))
  answer = async () => (await wait, { content: 'Done.' })
  const first = send({ content: 'All tests pass', goal: true })
  await until(() => asked.length === 1)
  const id = await chatOf()
  expect((await send({ conversationId: id, content: 'More' })).status).toBe(409)
  go()
  await first
  await settled()
  expect((await goal(id))!.status).toBe('met')
})

describe('while the judge thinks', () => {
  test('/btw is no turn of the goal, and the check goes on', async () => {
    const open = held()
    await send({ content: 'All tests pass', goal: true })
    await until(() => judged.length === 1)
    const id = await chatOf()
    await send({ conversationId: id, content: 'By the way', aside: true })
    open()
    await settled()
    expect(judged).toHaveLength(1)
    expect(await goal(id)).toMatchObject({ status: 'met', turns: 1 })
  })

  test('the app is told, until Stop or the verdict', async () => {
    let open = held()
    await send({ content: 'All tests pass', goal: true })
    await until(() => judged.length === 1)
    const id = await chatOf()
    expect((await goal(id))!.judging).toBe(true)
    await call('POST', '/chat/stop', { conversationId: id })
    expect(await goal(id)).toMatchObject({ status: 'paused', judging: false })
    open()
    await settled()
    open = held()
    await send({ conversationId: id, content: 'Go on' })
    await until(() => judged.length === 2)
    expect((await goal(id))!.judging).toBe(true)
    open()
    await settled()
    expect(await goal(id)).toMatchObject({ status: 'met', judging: false })
  })
})
