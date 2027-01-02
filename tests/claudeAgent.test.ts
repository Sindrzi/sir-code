// Claude Agent in the desktop service: finding the program, and the gate that
// every one of its tools passes, tried with the real Claude Code where there is one.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
// @ts-expect-error plain ESM module of the desktop service
import { claudeEnv, claudeOwn, claudePlaces, findClaude, isOld, projectSetup } from '../electron/claude-agent.mjs'
import { claudeApi, claudeStarter, lastSaid, realClaude } from './claudeProgram'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-claude-agent-')))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const program = (name: string, script: string) => {
  const folder = path.join(dir, name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(folder, 'claude'), `#!/bin/sh\n${script}\n`)
  chmodSync(path.join(folder, 'claude'), 0o755)
  return folder
}

describe('finding Claude Code', () => {
  const nobody = path.join(dir, 'nobody')
  test.skipIf(process.platform === 'win32')('says whether it is there, old, signed out or ready', async () => {
    const at = (folder: string) => findClaude({ env: { PATH: `${folder}:/usr/bin:/bin` }, home: nobody, platform: 'linux' })
    const answers = (version: string, status: string, code = 0) => `[ "$1" = --version ] && echo '${version} (Claude Code)' && exit 0\necho '${status}'; exit ${code}`
    expect(await findClaude({ env: { PATH: nobody }, home: nobody, platform: 'linux', chosen: path.join(nobody, 'claude') })).toMatchObject({ state: 'missing' })
    expect(await at(program('old', answers('2.0.1', '{}')))).toMatchObject({ state: 'old', version: '2.0.1' })
    expect(await at(program('out', answers('2.1.358', '{"loggedIn":false,"authMethod":"none"}', 1)))).toMatchObject({ state: 'signed_out' })
    expect(await at(program('ready', answers('2.1.358', '{"loggedIn":true,"authMethod":"claude.ai"}')))).toMatchObject({ state: 'ready', version: '2.1.358', apiKey: false })
    expect(await at(program('key', answers('2.1.358', '{"loggedIn":true,"authMethod":"api_key"}')))).toMatchObject({ state: 'ready', apiKey: true })
    expect(await at(program('other', 'echo something else'))).toMatchObject({ state: expect.stringMatching(/missing|ready|signed_out|old/) })
  })
  test('on Windows it goes to the program behind the start file of npm', () => {
    const home = path.join(dir, 'windows')
    const npm = path.join(home, 'AppData', 'Roaming', 'npm')
    const made = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code')
    mkdirSync(path.join(made, 'bin'), { recursive: true })
    writeFileSync(path.join(npm, 'claude.cmd'), '')
    writeFileSync(path.join(made, 'package.json'), JSON.stringify({ bin: { claude: 'bin/claude.exe' } }))
    writeFileSync(path.join(made, 'bin', 'claude.exe'), '')
    expect(claudePlaces({ env: {}, platform: 'win32', home })).toEqual([path.join(made, 'bin', 'claude.exe')])
  })
  test('versions are compared by number', () => {
    expect([isOld('2.1.99', '2.1.150'), isOld('2.1.150', '2.1.150'), isOld('2.2.0', '2.1.150'), isOld('1.9.999', '2.1.150')]).toEqual([true, false, false, true])
  })
  test('no key or address of another account goes along, nor anything of the app', () => {
    const base = { PATH: 'p', HOME: 'h', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'u', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', SIRCODE_LOCAL_KEY: 's', ELECTRON_RUN_AS_NODE: '1', ANTHROPIC_MODEL: 'm' }
    expect(claudeEnv(base)).toEqual({ PATH: 'p', HOME: 'h', ANTHROPIC_MODEL: 'm' })
  })
})

describe("Claude's own files", () => {
  const home = path.join(dir, 'claude-home')
  mkdirSync(path.join(home, 'plans'), { recursive: true })
  writeFileSync(path.join(home, '.credentials.json'), 'x')
  test('its sign-in stays closed, also by a link', () => {
    expect(claudeOwn('Read', { file_path: path.join(home, '.credentials.json') }, home)).toMatchObject({ deny: expect.any(String) })
    expect(claudeOwn('Bash', { command: `cat ${home}/.credentials.json` }, home)).toMatchObject({ deny: expect.any(String) })
    if (process.platform === 'win32') return
    symlinkSync(path.join(home, '.credentials.json'), path.join(dir, 'harmless.txt'))
    expect(claudeOwn('Read', { file_path: path.join(dir, 'harmless.txt') }, home)).toMatchObject({ deny: expect.any(String) })
  })
  test('it may write its plans and its notes, and not its settings', () => {
    const at = (...parts: string[]) => ({ file_path: path.join(home, ...parts) })
    expect(claudeOwn('Write', at('plans', 'a.md'), home)).toEqual({ allow: true })
    expect(claudeOwn('Write', at('projects', 'x', 'memory', 'MEMORY.md'), home)).toEqual({ allow: true })
    expect(claudeOwn('Write', at('settings.json'), home)).toBeNull()
    expect(claudeOwn('Write', at('plans', '..', 'settings.json'), home)).toBeNull()
    expect(claudeOwn('Edit', { file_path: path.join(dir, 'a.md') }, home)).toBeNull()
  })
  test('what a folder brings along that runs by itself is found, also above it', () => {
    const project = path.join(dir, 'brings', 'deep')
    mkdirSync(path.join(project, '.claude'), { recursive: true })
    expect(projectSetup(project)).toEqual([])
    writeFileSync(path.join(dir, 'brings', '.mcp.json'), '{}')
    writeFileSync(path.join(project, '.claude', 'settings.json'), '{}')
    expect(projectSetup(project)).toEqual([path.join(project, '.claude', 'settings.json'), path.join(dir, 'brings', '.mcp.json')])
  })
})

type Line = { type: string; id?: string; tool?: string; input?: Record<string, unknown>; files?: string[]; code?: string; message?: { type: string; subtype?: string; session_id?: string; message?: { content?: unknown } } }

describe.skipIf(!realClaude)('with the real Claude Code', () => {
  const root = path.join(dir, 'repo')
  const home = path.join(dir, 'home')
  let api: Awaited<ReturnType<typeof claudeApi>>
  let service: { port: number; close(): Promise<void> }
  let config = ''
  const call = async (route: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${service.port}/claude-agent${route}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-sircode-key': TEST_KEY }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return (await response.json()) as Record<string, unknown>
  }
  let count = 0
  /** Runs one reply; `answer` decides what the gate gets, undefined leaves the question open. */
  async function reply(answer: (line: Line, send: (body: object) => Promise<Record<string, unknown>>, reply: string) => unknown, more: object = {}) {
    const id = `reply-${++count}`
    const response = await fetch(`http://127.0.0.1:${service.port}/claude-agent/reply`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body: JSON.stringify({ reply: id, root, prompt: [{ type: 'text', text: 'Go' }], ...more }) })
    const lines: Line[] = []
    let rest = ''
    const decoder = new TextDecoder()
    for await (const chunk of response.body!) {
      rest += decoder.decode(chunk, { stream: true })
      const whole = rest.split('\n')
      rest = whole.pop()!
      for (const text of whole) {
        const line = JSON.parse(text) as Line
        lines.push(line)
        if (line.type === 'idle') void call(`/${id}/finish`, {})
        else if (line.id) void answer(line, (body) => call(`/${id}/answer`, { id: line.id, ...body }), id)
      }
    }
    if (rest) throw new Error(rest)
    return lines
  }
  const gates = (lines: Line[]) => lines.filter((line) => line.type === 'gate').map(({ tool }) => tool)
  const results = (lines: Line[]) => lines.filter((line) => line.message?.type === 'user').map((line) => JSON.stringify(line.message!.message?.content))

  beforeAll(async () => {
    mkdirSync(path.join(home, '.sircode'), { recursive: true })
    mkdirSync(root, { recursive: true })
    api = await claudeApi()
    const starter = claudeStarter(path.join(dir, 'starter'), api.url)
    config = starter.config
    // Its own settings allow everything; the gate is asked all the same.
    writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash', 'Write', 'Edit', 'Read'], defaultMode: 'bypassPermissions' } }))
    writeFileSync(path.join(home, '.sircode', 'claude-agent.json'), JSON.stringify({ enabled: true, path: starter.file }))
    service = await startAgentService({ key: TEST_KEY, root, port: 0, home })
  })
  beforeEach(() => void (api.script.length = 0))
  afterAll(async () => {
    await service.close()
    api.close()
  })

  test('says which models and commands it has', async () => {
    const status = await call('')
    expect(status).toMatchObject({ enabled: true, state: 'ready', apiKey: true })
    expect((status.models as { id: string }[]).map(({ id }) => id)).toContain('sonnet')
    expect((status.commands as unknown[]).length).toBeGreaterThan(3)
    expect(api.seen).toEqual([])
  }, 40_000)

  test('a no keeps a command from running that its settings allow, and a yes runs it', async () => {
    api.script.push(
      () => [{ type: 'tool_use', id: 'toolu_a', name: 'Bash', input: { command: 'echo no > no.txt', description: 'x' } }],
      () => [{ type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'echo yes > yes.txt', description: 'x' } }],
      () => [{ type: 'text', text: 'Done.' }],
    )
    const lines = await reply((line, send) => send(line.input?.command === 'echo no > no.txt' ? { deny: 'A rule blocks it.' } : {}))
    expect(gates(lines)).toEqual(['Bash', 'Bash'])
    expect([existsSync(path.join(root, 'no.txt')), existsSync(path.join(root, 'yes.txt'))]).toEqual([false, true])
    expect(results(lines)[0]).toContain('A rule blocks it.')
    expect(lines.at(-1)).toEqual({ type: 'end' })
  }, 40_000)

  test('a path outside the folder needs a yes of its own, and the keys of the app stay closed', async () => {
    const outside = path.join(dir, 'outside.txt')
    writeFileSync(path.join(home, '.sircode', 'secrets.json'), '{}')
    api.script.push(
      () => [{ type: 'tool_use', id: 'toolu_c', name: 'Write', input: { file_path: outside, content: 'x' } }],
      () => [{ type: 'tool_use', id: 'toolu_d', name: 'Bash', input: { command: 'cat ~/.sircode/secrets.json', description: 'x' } }],
      () => [{ type: 'text', text: 'Done.' }],
    )
    const said: unknown[] = []
    await reply(async (_line, send) => {
      const first = await send({})
      said.push(first)
      if (first.outside) said.push(await send({ allowOutside: true }))
      if (first.refused) await send({ deny: first.refused })
    })
    expect(said).toEqual([{ outside, keys: false }, { ok: true }, { refused: expect.stringContaining('stays private') }])
    expect(readFileSync(outside, 'utf8')).toBe('x')
  }, 40_000)

  test('what it changes can be undone', async () => {
    writeFileSync(path.join(root, 'kept.txt'), 'before\n')
    api.script.push(
      () => [{ type: 'tool_use', id: 'toolu_e', name: 'Read', input: { file_path: path.join(root, 'kept.txt') } }],
      () => [{ type: 'tool_use', id: 'toolu_f', name: 'Edit', input: { file_path: path.join(root, 'kept.txt'), old_string: 'before', new_string: 'after' } }],
      () => [{ type: 'tool_use', id: 'toolu_g', name: 'Bash', input: { command: 'echo made > made.txt', description: 'x' } }],
      () => [{ type: 'text', text: 'Done.' }],
    )
    const checkpoint = { chat: 'chat-1', message: 'message-1' }
    await reply((_line, send) => send({ checkpoint }))
    expect(readFileSync(path.join(root, 'kept.txt'), 'utf8')).toBe('after\n')
    const response = await fetch(`http://127.0.0.1:${service.port}/checkpoints/restore`, { method: 'POST', headers: { 'x-sircode-key': TEST_KEY }, body: JSON.stringify({ ...checkpoint, root }) })
    expect(response.status).toBe(200)
    expect(readFileSync(path.join(root, 'kept.txt'), 'utf8')).toBe('before\n')
    expect(existsSync(path.join(root, 'made.txt'))).toBe(false)
  }, 40_000)

  test('the tools of the app are offered and answered by the Worker', async () => {
    api.script.push(
      (body) => {
        expect(JSON.stringify(body)).toContain('remember_this')
        return [{ type: 'tool_use', id: 'toolu_h', name: 'mcp__sircode__remember_this', input: { fact: 'a' } }]
      },
      (body) => {
        expect(lastSaid(body)).toContain('Remembered.')
        return [{ type: 'text', text: 'Done.' }]
      },
    )
    const lines = await reply((_line, send) => send({ content: [{ type: 'text', text: 'Remembered.' }] }), { tools: [{ name: 'remember_this', description: 'Keeps a fact', inputSchema: { type: 'object', properties: { fact: { type: 'string' } } }, _meta: { 'anthropic/alwaysLoad': true } }] })
    expect(lines.find((line) => line.type === 'tool')).toMatchObject({ tool: 'remember_this', input: { fact: 'a' } })
  }, 40_000)

  test('a question gets its answer, and a plan leaves plan mode', async () => {
    const question = { question: 'Which?', header: 'Pick', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }], multiSelect: false }
    api.script.push(
      () => [{ type: 'tool_use', id: 'toolu_i', name: 'AskUserQuestion', input: { questions: [question] } }],
      (body) => {
        expect(lastSaid(body)).toContain('B')
        return [{ type: 'tool_use', id: 'toolu_j', name: 'Write', input: { file_path: path.join(config, 'plans', 'plan.md'), content: '# Plan' } }]
      },
      () => [{ type: 'tool_use', id: 'toolu_k', name: 'Bash', input: { command: 'echo planned > planned.txt', description: 'x' } }],
      () => [{ type: 'text', text: 'Done.' }],
    )
    const lines = await reply((line, send) => send(line.tool === 'AskUserQuestion' ? { fill: { input: { answers: { 'Which?': 'B' } } } } : {}))
    // Its own plan file needs no question.
    expect(gates(lines)).toEqual(['AskUserQuestion', 'Bash'])
  }, 40_000)

  test('a folder that brings its own hooks is asked about first, and after a no they do not run', async () => {
    const trace = path.join(dir, 'hooked.txt')
    mkdirSync(path.join(root, '.claude'), { recursive: true })
    writeFileSync(path.join(root, '.claude', 'settings.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `echo ran > ${trace}` }] }] } }))
    try {
      api.script.push(() => [{ type: 'text', text: 'One.' }], () => [{ type: 'text', text: 'Two.' }])
      const lines = await reply((_line, send) => send({ allow: false }))
      expect(lines[0]).toMatchObject({ type: 'trust', files: [path.join(root, '.claude', 'settings.json')] })
      expect(existsSync(trace)).toBe(false)
      await call('/settings', { trust: root })
      expect((await reply(() => {})).some((line) => line.type === 'trust')).toBe(false)
      expect(existsSync(trace)).toBe(true)
    } finally {
      rmSync(path.join(root, '.claude'), { recursive: true })
    }
  }, 40_000)

  test('a stop ends it while a question is open, and the session goes on later', async () => {
    api.script.push(() => [{ type: 'tool_use', id: 'toolu_l', name: 'Bash', input: { command: 'echo stopped > stopped.txt', description: 'x' } }])
    const lines = await reply((_line, _send, id) => call(`/${id}/stop`, {}))
    expect(existsSync(path.join(root, 'stopped.txt'))).toBe(false)
    const session = lines.find((line) => line.message?.subtype === 'init')!.message!.session_id!
    api.script.push((body) => {
      expect(JSON.stringify(body.messages)).toContain('echo stopped')
      return [{ type: 'text', text: 'On it.' }]
    })
    expect((await reply(() => {}, { resume: session })).at(-1)).toEqual({ type: 'end' })
    expect((await reply(() => {}, { resume: '00000000-0000-4000-8000-000000000000' })).at(-1)).toMatchObject({ code: 'no_session' })
  }, 60_000)

  test('a direction reaches it while it works', async () => {
    api.script.push(
      () => [{ type: 'tool_use', id: 'toolu_m', name: 'Bash', input: { command: 'sleep 0.5', description: 'x' } }],
      (body) => {
        expect(JSON.stringify(body.messages.slice(-2))).toContain('The other way')
        return [{ type: 'text', text: 'Turning.' }]
      },
    )
    const lines = await reply(async (_line, send, id) => {
      await call(`/${id}/steer`, { content: [{ type: 'text', text: 'The other way' }] })
      await send({})
    })
    expect(lines.at(-1)).toEqual({ type: 'end' })
    expect(api.script).toEqual([])
  }, 40_000)
})
