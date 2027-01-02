import { afterAll, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

import { modelsAt } from '../src/worker/ai'
import { ensureSchema } from '../src/worker/db'
import { replies } from '../src/worker/replyRegistry'
import { currentScope, runInScope, scoped, scopedValue, type Scope } from '../src/worker/scope'
import { isInternal, wakeRequest } from '../src/worker/wake'
import { chatFixture, eventsOf, textOf } from './chatFixture'

const account = (id: string): Scope => ({ id })

// ---------------------------------------------------------------------------
// scoped, scopedValue and runInScope

// The stream is read inside the scope here; read by the runtime, `pull` would be outside.
test('two accounts that take turns keep their own values', async () => {
  const seen = scoped(() => new Map<string, string>())
  const work = async (name: string) => {
    seen.set('await', name)
    await Bun.sleep(1)
    seen.set('after', name)
    await new Promise<void>((resolve) =>
      setTimeout(() => {
        seen.set('timer', name)
        resolve()
      }, 1),
    )
    const stream = new ReadableStream<string>({
      async start(controller) {
        await Bun.sleep(1)
        seen.set('start', name)
        controller.enqueue(name)
      },
      async pull(controller) {
        await Bun.sleep(1)
        seen.set('pull', name)
        controller.close()
      },
    })
    const read = await new Response(stream.pipeThrough(new TextEncoderStream())).text()
    return { read, scope: currentScope()?.id, all: Object.fromEntries(seen) }
  }
  const [a, b] = await Promise.all([runInScope(account('a'), () => work('a')), runInScope(account('b'), () => work('b'))])
  const all = (name: string) => ({ await: name, after: name, timer: name, start: name, pull: name })
  expect(a).toEqual({ read: 'a', scope: 'a', all: all('a') })
  expect(b).toEqual({ read: 'b', scope: 'b', all: all('b') })
  expect(seen.size).toBe(0)
})

test('without an account there is one shared value', async () => {
  let made = 0
  const seen = scoped(() => {
    made++
    return new Map<string, number>()
  })
  expect(made).toBe(0)
  expect(currentScope()).toBeNull()
  seen.set('a', 1)
  await Bun.sleep(1)
  expect(seen.get('a')).toBe(1)
  expect(made).toBe(1)
})

test('an account comes back to its values, and an equal id is not the same account', () => {
  const seen = scoped(() => new Set<string>())
  const first = account('a')
  runInScope(first, () => seen.add('x'))
  expect(runInScope(first, () => seen.has('x'))).toBe(true)
  expect(runInScope(account('a'), () => seen.has('x'))).toBe(false)
})

test('a scoped value reads like the real one', () => {
  const map = scoped(() => new Map([['a', 1], ['b', 2]]))
  expect(map.size).toBe(2)
  expect([...map]).toEqual([['a', 1], ['b', 2]])
  expect([...map.values()]).toEqual([1, 2])
  expect(new Map(map).get('b')).toBe(2)
  const set = scoped(() => new Set(['a']))
  for (const item of set) expect(item).toBe('a')
  const plain = scoped<{ count: number; more?: string }>(() => ({ count: 1 }))
  plain.count++
  plain.more = 'yes'
  expect({ ...plain }).toEqual({ count: 2, more: 'yes' })
  expect('more' in plain).toBe(true)
  delete plain.more
  expect(Object.keys(plain)).toEqual(['count'])
})

test('a single value is made once per account and can be replaced', () => {
  let made = 0
  const value = scopedValue<string | undefined>(() => `made ${++made}`)
  const a = account('a')
  expect(value.get()).toBe('made 1')
  expect(runInScope(a, () => value.get())).toBe('made 2')
  runInScope(a, () => value.set(undefined))
  expect(runInScope(a, () => value.get())).toBeUndefined()
  expect(value.get()).toBe('made 1')
})

// ---------------------------------------------------------------------------
// The state that uses them

test('the same chat replies in two accounts, and a stop reaches only one', () => {
  const a = account('a')
  const b = account('b')
  const first = runInScope(a, () => replies.begin('c1', 'r1'))
  const second = runInScope(b, () => replies.begin('c1', 'r1'))
  expect(replies.current('c1')).toBeNull()
  expect(runInScope(a, () => replies.stop('c1'))).toBe(true)
  expect([first.stopRequested, second.stopRequested]).toEqual([true, false])
  runInScope(a, () => replies.end('r1'))
  expect(runInScope(b, () => replies.running())).toEqual([second])
})

test("one account's internal token is refused in another, and outside", () => {
  const a = account('a')
  const headers = runInScope(a, () => wakeRequest('c1', 'm1').headers)
  expect(runInScope(a, () => isInternal(headers))).toBe(true)
  expect(runInScope(account('b'), () => isInternal(headers))).toBe(false)
  expect(isInternal(headers)).toBe(false)
  expect(runInScope(a, () => isInternal(wakeRequest('c1', 'm1').headers))).toBe(true)
  expect(runInScope(a, () => isInternal(new Headers()))).toBe(false)
})

const chats = [chatFixture(), chatFixture()]
afterAll(() => chats.forEach((chat) => chat.close()))

test('a message on its way in one account does not hold up another', async () => {
  const [slow, quick] = chats
  await Promise.all(chats.map((chat) => ensureSchema(chat.db)))
  const prepare = slow.db.prepare.bind(slow.db)
  let goOn = () => {}
  const held = new Promise<void>((resolve) => (goOn = resolve))
  let reached = () => {}
  const looking = new Promise<void>((resolve) => (reached = resolve))
  // The first account stays at the lookup of its message's id.
  slow.db.prepare = (sql: string) => {
    const statement = prepare(sql)
    if (!/FROM messages .*client_id = \?/.test(sql)) return statement
    const bind = statement.bind.bind(statement)
    statement.bind = (...values: unknown[]) => {
      const bound = bind(...values)
      const first = bound.first.bind(bound) as () => Promise<unknown>
      bound.first = (async () => {
        reached()
        await held
        return first()
      }) as typeof bound.first
      return bound
    }
    return statement
  }
  const clientId = crypto.randomUUID()
  const send = (chat: (typeof chats)[number], scope: Scope) =>
    runInScope(scope, async () => {
      const response = await chat.request('/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'hello', clientId }),
      })
      return textOf(eventsOf(await response.text()))
    })
  const waiting = send(slow, account('a'))
  await looking
  const answered = await Promise.race([send(quick, account('b')), Bun.sleep(3_000).then(() => 'held up')])
  goOn()
  expect(answered).toBe('one two')
  expect(await waiting).toBe('one two')
  await Promise.all(chats.map((chat) => chat.settled()))
})

test('a model list that never arrives in one account does not hold up another', async () => {
  let goOn = () => {}
  const held = new Promise<void>((resolve) => (goOn = resolve))
  let reached = () => {}
  const asked = new Promise<void>((resolve) => (reached = resolve))
  let requests = 0
  const server = Bun.serve({
    port: 0,
    fetch: async () => {
      if (++requests === 1) {
        reached()
        await held
      }
      return Response.json({ data: [{ id: 'm1' }] })
    },
  })
  const list = async (scope: Scope) => [...((await runInScope(scope, () => modelsAt(`http://127.0.0.1:${server.port}`))) ?? []).keys()]
  try {
    const stuck = list(account('a'))
    await asked
    expect(await Promise.race([list(account('b')), Bun.sleep(2_000).then(() => 'held up')])).toEqual(['m1'])
    goOn()
    expect(await stuck).toEqual(['m1'])
    // The finished list is public, so nobody asks for it again.
    expect(await list(account('c'))).toEqual(['m1'])
    expect(requests).toBe(2)
  } finally {
    goOn()
    server.stop(true)
  }
})

// ---------------------------------------------------------------------------
// Nothing new slips in

const WORKER = join(import.meta.dir, '../src/worker')
const TABLE = 'a constant table'

/** Module state that is the same for every account, with the reason. */
const SHARED: Record<string, string> = {
  'scope.ts required': 'whether scopes are required at all, the same for everyone',
  'ai.ts modelCache': 'finished public model lists, by address',
  'ai.ts stillThinking': 'which models ignore Off, by address',
  'modelCatalog.ts kept': 'the public models.dev catalog, by address',
  'claude.ts writtenAfter': 'by the blocks themselves, which only their own reply holds',
  'db.ts ready': 'keyed by the database, and each account has its own',
  'toolCatalog.ts byTool': 'filled once from a constant table while the module loads',
  'available.ts kept': 'worked out from a constant list of tools',
  'chatTools.ts ANYWHERE': 'filled once from constant lists while the module loads',
  'chatTools.ts CLOUD_TOOLS': 'filled once from constant lists while the module loads',
  'chatTools.ts CHAT_TOOLS': 'filled once from constant lists while the module loads',
  'usageReport.ts catalogSizes': 'counted from the constant tool list',
  'wake.ts appFetch': 'the app itself, the same for everyone',
  'chatFiles.ts PICTURES': TABLE,
  'ai.ts RETRYABLE': TABLE,
  'cloud/tools.ts MODEL_IMAGES': TABLE,
  'skills.ts CHAT_SKILLS': TABLE,
  'backgroundTasks.ts TASK_TOOLS': TABLE,
  'callOptions.ts NO_BACKGROUND': TABLE,
  'claudeAgent.ts HARMLESS': TABLE,
  'claudeAgent.ts HAS_ITS_OWN': TABLE,
  'routes/chat.ts ANSWERED_HERE': TABLE,
  'callOptions.ts INSTANT': TABLE,
  'callOptions.ts DIRECT': TABLE,
  'callOptions.ts OWN_TIMEOUT': TABLE,
  'callRunner.ts WAITS': TABLE,
  'catalogPrompt.ts describe': TABLE,
  'chats.ts CHAT_TOOLS': TABLE,
  'commandRules.ts SHELLS': TABLE,
  'commandRules.ts NEVER': TABLE,
  'commandRules.ts WRAPPERS': TABLE,
  'commandRules.ts CLEAR_RUNNERS': TABLE,
  'commandRules.ts STARTS_ANOTHER': TABLE,
  'commandRules.ts HARD': TABLE,
  'commandRules.ts KEYWORDS': TABLE,
  'commandRules.ts SUBCOMMANDS': TABLE,
  'commandRules.ts DEEPER': TABLE,
  'commandRules.ts TOOLS': TABLE,
  'memory.ts MEMORY_TOOLS': TABLE,
  'planMode.ts PLAN_TOOLS': TABLE,
  'queue.ts QUEUE_TOOLS': TABLE,
  'routes/mentions.ts KINDS': TABLE,
  'rules.ts EDITS': TABLE,
  'rules.ts DELETES': TABLE,
  'rules.ts EVERY_TIME': TABLE,
  'rules.ts KNOWN': TABLE,
  'toolPaths.ts OWN_PLACE': TABLE,
  'scheduleTools.ts CHANGES': TABLE,
  'secrets.ts NAMING': TABLE,
  'secrets.ts USES_SECRETS': TABLE,
  'skills.ts COMMANDS': TABLE,
  'subagents.ts SUBAGENT_TOOLS': TABLE,
  'toolSearch.ts STOPWORDS': TABLE,
  'toolState.ts META': TABLE,
}

/** Every module-level `let`, collection and result of a `create…` call that is not made per account, as "file name". */
function unscopedState(file: string, code: string): string[] {
  const found: string[] = []
  const isCall = (node: ts.Expression | undefined, names: string[]) => !!node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.includes(node.expression.text)
  const holdsState = (node: ts.Node): boolean => {
    // What a function makes is made anew for each call.
    if (ts.isFunctionLike(node)) return false
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && /^(Weak)?(Map|Set)$/.test(node.expression.text)) return true
    if (ts.isCallExpression(node)) {
      const called = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression
      // A factory's result can keep anything.
      if (ts.isIdentifier(called) && called.text.startsWith('create')) return true
    }
    return ts.forEachChild(node, (child) => holdsState(child) || undefined) ?? false
  }
  for (const statement of ts.createSourceFile(file, code, ts.ScriptTarget.Latest).statements) {
    if (!ts.isVariableStatement(statement)) continue
    const changes = !(statement.declarationList.flags & ts.NodeFlags.Const)
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!changes && isCall(initializer, ['scoped', 'scopedValue'])) continue
      if (changes || (initializer && holdsState(initializer))) found.push(`${file} ${ts.isIdentifier(name) ? name.text : 'destructured'}`)
    }
  }
  return found
}

test('the search finds what it should', () => {
  const code = [
    'let a = 0',
    'export let b: string | null = null',
    'const c = new Map<string, number>()',
    'const d: Record<string, Set<string>> = {\n  x: new Set(),\n}',
    'const e = scoped(() => new Map<string, number>())',
    'const f = scopedValue(() => 0)',
    'const g = () => new Set()',
    'function h() {\n  let i = new Map()\n  return i\n}',
    'const j = `\nlet k = 1\n`',
    'let l = scopedValue(() => 0)',
    'export const m = createThing()',
    'const n = { x: things.createThing(1) }',
    'const o = scoped(createThing)',
    'const p = () => createThing()',
    'const q = recreate()',
  ].join('\n')
  expect(unscopedState('x.ts', code)).toEqual(['x.ts a', 'x.ts b', 'x.ts c', 'x.ts d', 'x.ts l', 'x.ts m', 'x.ts n'])
})

test('every value a module keeps belongs to an account, or is on the list', () => {
  const files = (readdirSync(WORKER, { recursive: true }) as string[]).map((file) => file.replaceAll('\\', '/')).filter((file) => /\.tsx?$/.test(file))
  expect(files).toContain('routes/chat.ts')
  const sources = files.sort().map((file) => ({ file, code: readFileSync(join(WORKER, file), 'utf8') }))
  const found = sources.flatMap(({ file, code }) => unscopedState(file, code))
  expect(found.filter((entry) => !(entry in SHARED))).toEqual([])
  // An entry whose value is gone, or a table that is written to, no longer holds.
  expect(Object.keys(SHARED).filter((entry) => !found.includes(entry))).toEqual([])
  for (const { file, code } of sources) {
    const tables = found.filter((entry) => entry.startsWith(`${file} `) && SHARED[entry] === TABLE).map((entry) => entry.split(' ')[1])
    for (const table of tables) expect(code).not.toMatch(new RegExp(`(?<![\\w.])${table}\\.(add|set|delete|clear)\\(`))
  }
})
