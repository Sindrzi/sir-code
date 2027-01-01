// A chat with Claude Agent from the message to the saved answer: the routes of
// the Worker, the desktop service and the real Claude Code, with a stand-in for
// Anthropic's API. Left out where there is no Claude Code.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import type { ChatEvent, Message } from '../src/shared/types'
import { claudeStatus } from '../src/worker/claudeAgent'
import { ensureSchema } from '../src/worker/db'
import { listedModels } from '../src/worker/modelList'
import { chatFixture, eventsOf } from './chatFixture'
import { claudeApi, claudeStarter, lastSaid, realClaude, type Block } from './claudeProgram'
import { TEST_KEY } from './localKeyFixture'

const use = (id: string, name: string, input: unknown): Block => ({ type: 'tool_use', id, name, input })
const say = (text: string): Block => ({ type: 'text', text })

describe.skipIf(!realClaude)('a chat with Claude Agent', () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-claude-chat-')))
  const root = path.join(dir, 'work')
  let api: Awaited<ReturnType<typeof claudeApi>>
  let service: { port: number; close: () => Promise<void> }
  let app: ReturnType<typeof chatFixture>

  beforeAll(async () => {
    api = await claudeApi()
    const home = path.join(dir, 'home')
    mkdirSync(path.join(home, '.sircode'), { recursive: true })
    mkdirSync(root, { recursive: true })
    const starter = claudeStarter(path.join(dir, 'program'), api.url)
    // Its own settings allow everything; the app asks all the same.
    writeFileSync(path.join(starter.config, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash', 'Write', 'Edit'] } }))
    writeFileSync(path.join(home, '.sircode', 'claude-agent.json'), JSON.stringify({ enabled: true, path: starter.file }))
    service = await startAgentService({ key: TEST_KEY, root, port: 0, home })
    app = chatFixture({ files: `http://127.0.0.1:${service.port}` })
    app.env.SIRCODE_LOCAL_KEY = TEST_KEY
    await ensureSchema(app.db)
  })
  beforeEach(() => {
    api.script.length = 0
    api.seen.length = 0
  })
  afterAll(async () => {
    app.close()
    await service.close()
    api.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const answer = (table: 'tool_approvals' | 'question_answers' | 'plan_decisions', id: string, value: string) => {
    const column = { tool_approvals: 'decision', question_answers: 'answers', plan_decisions: 'decision' }[table]
    return app.db.prepare(`INSERT INTO ${table} (id, owner_sub, ${column}, created_at) VALUES (?, 'me', ?, ?)`).bind(id, value, Date.now()).run()
  }
  /** Sends a message and answers what the app asks on the way. */
  const send = async (body: object, asked: (event: ChatEvent) => unknown = () => {}) => {
    const response = await app.request('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'ca:sonnet', approvals: 'ask', ...body }) })
    if (!response.headers.get('content-type')?.includes('event-stream')) return { events: [], refused: (await response.json()) as { message: string }, status: response.status }
    const events: ChatEvent[] = []
    const decoder = new TextDecoder()
    let rest = ''
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      rest += decoder.decode(chunk, { stream: true })
      const at = rest.lastIndexOf('\n\n')
      if (at < 0) continue
      for (const event of eventsOf(rest.slice(0, at))) {
        events.push(event)
        await asked(event)
      }
      rest = rest.slice(at + 2)
    }
    await app.settled()
    return { events, refused: null, status: 200 }
  }
  const chatOf = (events: ChatEvent[]) => events.find((event) => event.type === 'start')!.conversation.id
  const done = (events: ChatEvent[]): Message => {
    const last = events.at(-1)!
    if (last.type !== 'done') throw new Error(JSON.stringify(last))
    return last.message
  }
  const cards = (message: Message) => (message.activity ?? []).flatMap((step) => (step.kind === 'tool' ? [step.tool] : []))

  test('asks for a command its own settings allow, shows it, and remembers the chat', async () => {
    api.script.push(
      () => [{ type: 'thinking', thinking: 'Let me look.' }, say('I will write it.'), use('toolu_1', 'Bash', { command: 'echo hi > hi.txt && echo made', description: 'Write hi' })],
      () => [say('The file is there.')],
    )
    const asked: ChatEvent[] = []
    const { events } = await send({ content: 'Write hi.txt' }, (event) => {
      if (event.type !== 'approval') return
      asked.push(event)
      expect(existsSync(path.join(root, 'hi.txt'))).toBe(false)
      return answer('tool_approvals', event.approval.id, 'approve')
    })
    expect(asked).toMatchObject([{ approval: { tool: 'run_command', input: { command: 'echo hi > hi.txt && echo made' } } }])
    const message = done(events)
    expect(message.content).toBe('The file is there.')
    expect(readFileSync(path.join(root, 'hi.txt'), 'utf8')).toBe('hi\n')
    expect(message.activity!.map((step) => step.kind)).toEqual(['thought', 'note', 'tool'])
    expect(cards(message)).toMatchObject([{ id: 'toolu_1', name: 'run_command', status: 'completed', output: 'made' }])
    expect(message.usage).toEqual({ prompt: 260, completion: 24, cached: 200, cacheWrite: 40 })
    expect(message.cost).toBeUndefined()

    // The next message goes into the same session: the chat is not told again.
    api.script.push(() => [say('You asked for hi.txt.')])
    const next = await send({ conversationId: chatOf(events), content: 'What did I ask?' })
    expect(done(next.events).content).toBe('You asked for hi.txt.')
    expect(api.seen.at(-1)!.messages.filter(({ role }) => role === 'assistant').length).toBeGreaterThan(1)
    expect(lastSaid(api.seen.at(-1)!)).not.toContain('This conversation so far')

    // Answered again, it goes back to before that answer.
    api.script.push(() => [say('hi.txt, as I said.')])
    const again = await send({ conversationId: chatOf(events), regenerate: true })
    expect(done(again.events).content).toBe('hi.txt, as I said.')
    expect(JSON.stringify(api.seen.at(-1)!.messages)).not.toContain('You asked for hi.txt.')
    expect(JSON.stringify(api.seen.at(-1)!.messages)).toContain('The file is there.')
  }, 90_000)

  test('a no is told to Claude, and a rule blocks without asking', async () => {
    await app.db.prepare(`INSERT INTO permission_rules (id, owner_sub, scope, place, effect, tool, match, created_at) VALUES ('r1', 'me', 'all', '', 'deny', 'run_command', 'git push', 1)`).run()
    api.script.push(
      () => [use('toolu_2', 'Bash', { command: 'git push', description: 'x' })],
      () => [use('toolu_3', 'Write', { file_path: path.join(root, 'no.txt'), content: 'x' })],
      () => [say('Neither was allowed.')],
    )
    const asked: string[] = []
    const { events } = await send({ content: 'Try both' }, (event) => {
      if (event.type !== 'approval') return
      asked.push(event.approval.tool)
      return answer('tool_approvals', event.approval.id, 'deny')
    })
    expect(asked).toEqual(['write_file'])
    expect(cards(done(events)).map(({ status }) => status)).toEqual(['error', 'declined'])
    expect(lastSaid(api.seen[1])).toContain('A rule the person set blocks this')
    expect(lastSaid(api.seen[2])).toContain('declined this action')
    expect(existsSync(path.join(root, 'no.txt'))).toBe(false)
  }, 60_000)

  test('its questions and its plan come on the cards of the app', async () => {
    api.script.push(
      () => [use('toolu_4', 'AskUserQuestion', { questions: [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'a' }, { label: 'Blue', description: 'b' }] }] })],
      () => [say('Blue it is.')],
    )
    const first = await send({ content: 'Ask me' }, (event) => (event.type === 'questions' ? answer('question_answers', event.request.id, JSON.stringify([{ questionId: 'q1', optionIds: ['o2'] }])) : undefined))
    expect(done(first.events).content).toBe('Blue it is.')
    expect(lastSaid(api.seen.at(-1)!)).toContain('Blue')

    api.script.push(
      () => [use('toolu_5', 'Bash', { command: 'touch early.txt', description: 'x' })],
      (body) => [use('toolu_p', 'Write', { file_path: /\/[^\s"\\]+\/plans\/[\w-]+\.md/.exec(JSON.stringify(body))![0], content: '# Make it\n\n1. Write late.txt' })],
      () => [use('toolu_6', 'ExitPlanMode', {})],
      () => [use('toolu_7', 'Write', { file_path: path.join(root, 'late.txt'), content: 'late' })],
      () => [say('Carried out.')],
    )
    const plans: unknown[] = []
    const second = await send({ content: 'Plan it', approvals: 'plan' }, (event) => {
      if (event.type !== 'plan') return
      plans.push(event.request)
      return answer('plan_decisions', event.request.id, 'auto')
    })
    expect(done(second.events).content).toBe('Carried out.')
    expect(plans).toMatchObject([{ plan: expect.stringContaining('Write late.txt') }])
    // The file it keeps its plan in is not shown as work.
    expect(cards(done(second.events)).map(({ name, status }) => [name, status])).toEqual([['run_command', 'error'], ['present_plan', 'completed'], ['write_file', 'completed']])
    expect([existsSync(path.join(root, 'early.txt')), existsSync(path.join(root, 'late.txt'))]).toEqual([false, true])
  }, 90_000)

  test('a path outside the folder is asked about, and an own tool of the app works', async () => {
    const inside = path.join(root, 'project')
    const outside = path.join(dir, 'outside.txt')
    mkdirSync(inside)
    writeFileSync(outside, 'from outside')
    api.script.push(
      () => [use('toolu_8', 'Read', { file_path: outside })],
      () => [use('toolu_9', 'mcp__sircode__save_fact', { topic: 'colour', value: 'blue' })],
      () => [say('Read and noted.')],
    )
    const kinds: unknown[] = []
    const { events } = await send({ content: 'Read it', workdir: inside }, (event) => {
      if (event.type !== 'approval') return
      kinds.push([event.approval.kind, event.approval.detail])
      return answer('tool_approvals', event.approval.id, 'approve')
    })
    expect(kinds).toEqual([['outside', outside]])
    expect(cards(done(events))).toMatchObject([{ name: 'read_file', status: 'completed' }, { name: 'save_fact', status: 'completed' }])
    expect(lastSaid(api.seen[1])).toContain('from outside')
    expect(await app.db.prepare(`SELECT value FROM user_facts WHERE owner_sub = 'me'`).first()).toEqual({ value: 'blue' })
  }, 60_000)

  test('a helper has one card with what it did, and its calls are asked about', async () => {
    api.script.push(
      () => [use('toolu_a', 'Agent', { description: 'Look around', prompt: 'Make helper.txt', subagent_type: 'general-purpose', run_in_background: false })],
      () => [use('toolu_b', 'Bash', { command: 'echo by helper > helper.txt', description: 'x' })],
      () => [say('I made helper.txt.')],
      () => [say('The helper made it.')],
    )
    const details: unknown[] = []
    const { events } = await send({ content: 'Use a helper' }, (event) => {
      if (event.type !== 'approval') return
      details.push(event.approval.detail)
      return answer('tool_approvals', event.approval.id, 'approve')
    })
    const message = done(events)
    expect(message.content).toBe('The helper made it.')
    expect(details).toEqual(['Asked for by a helper of Claude (general-purpose).'])
    const card = cards(message).find(({ name }) => name === 'spawn_subagent')!
    expect(card.status).toBe('completed')
    expect(card.output).toContain('run_command echo by helper > helper.txt')
    expect(card.output).toContain('I made helper.txt.')
  }, 60_000)

  test('a direction reaches it while it works', async () => {
    let chat = { conversationId: '', replyId: '' }
    api.script.push(
      async () => {
        await app.request('/chat/steer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...chat, content: 'Make it green' }) })
        // Longer than the reply waits before it looks.
        await Bun.sleep(2_500)
        return [use('toolu_c', 'Bash', { command: 'true', description: 'x' })]
      },
      () => [say('Green.')],
    )
    const { events } = await send({ content: 'Paint', approvals: 'all' }, (event) => {
      if (event.type === 'start') chat = { conversationId: event.conversation.id, replyId: event.assistantMessageId }
    })
    expect(done(events).content).toBe('Green.')
    expect(events.filter((event) => event.type === 'steer')).toHaveLength(1)
    expect(JSON.stringify(api.seen[1].messages)).toContain('Make it green')
  }, 60_000)

  test('a stop keeps what was written, and the next message goes on', async () => {
    let chat = ''
    const stop = () => app.request('/chat/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: chat }) })
    api.script.push(
      () => [use('toolu_d', 'Bash', { command: 'echo one', description: 'x' })],
      async () => {
        await stop()
        return [say('Too late.')]
      },
    )
    await send({ content: 'Begin', approvals: 'all' }, (event) => {
      if (event.type === 'start') chat = event.conversation.id
    })
    await app.settled()
    const row = await app.db.prepare(`SELECT content, interrupted FROM messages WHERE conversation_id = ? AND role = 'assistant'`).bind(chat).first()
    expect(row).toEqual({ content: '', interrupted: 1 })
    api.script.length = 0
    api.script.push(() => [say('Went on.')])
    const next = await send({ conversationId: chat, content: 'continue', approvals: 'all' })
    expect(done(next.events).content).toBe('Went on.')
    expect(JSON.stringify(api.seen.at(-1)!.messages)).toContain('toolu_d')
  }, 60_000)

  test('a session that is gone starts anew with the chat, and the chat says so', async () => {
    const first = await send({ content: 'My word is pear' })
    await app.db.prepare(`UPDATE claude_turns SET session_id = '00000000-0000-4000-8000-000000000000' WHERE conversation_id = ?`).bind(chatOf(first.events)).run()
    api.script.push(() => [say('Pear.')])
    const next = await send({ conversationId: chatOf(first.events), content: 'Which word?' })
    expect(done(next.events).content).toBe('Pear.')
    expect(next.events).toContainEqual(expect.objectContaining({ type: 'note', notice: true }))
    expect(JSON.stringify(api.seen.at(-1)!.messages)).toContain('My word is pear')
  }, 60_000)

  test("a command of Claude's own works, and the lists know Claude Agent", async () => {
    mkdirSync(path.join(dir, 'program', 'config', 'commands'), { recursive: true })
    writeFileSync(path.join(dir, 'program', 'config', 'commands', 'greet.md'), 'Say hello to $ARGUMENTS.')
    api.script.push(() => [say('Hello Ann.')])
    expect(done((await send({ content: '/greet Ann' })).events).content).toBe('Hello Ann.')
    expect(JSON.stringify(api.seen.at(-1)!.messages)).toContain('Say hello to Ann.')

    await claudeStatus(app.env, true)
    const list = await listedModels(app.env, app.db, 'me', () => {})
    expect(list.items.find(({ id }) => id === 'ca:sonnet')).toMatchObject({ provider: 'Claude Agent', available: true })
    expect(list.claude).toMatchObject({ reading: false })
    expect(list.claude.commands.length).toBeGreaterThan(3)
  }, 60_000)

  test('a chat stays with its kind of model, and a copy may change it', async () => {
    const first = await send({ content: 'Hello' })
    const chat = chatOf(first.events)
    expect((await send({ conversationId: chat, content: 'And you?', model: 'glm-5.2' })).refused?.message).toContain('in a copy of this chat')
    const copy = await app.request(`/conversations/${chat}/duplicate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'ca:haiku' }) })
    expect(((await copy.json()) as { conversation: { model: string } }).conversation.model).toBe('ca:haiku')
    expect((await send({ content: 'Until it is done', goal: true })).refused?.message).toContain('goals use another model')
  }, 60_000)
})
