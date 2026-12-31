import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'

// @ts-expect-error plain ESM module of the desktop app
import { ROUTES, allowed, forPhone, onlyOnComputer } from '../electron/remote/routes.mjs'

const worker = path.join(import.meta.dir, '..', 'src', 'worker')

/** Every route the app's server has, as "METHOD /path" without "/api". */
async function serverRoutes(): Promise<string[]> {
  const index = readFileSync(path.join(worker, 'index.ts'), 'utf8')
  const mounts = [...index.matchAll(/api\.route\('([^']+)', (\w+)\)/g)].map(([, prefix, name]) => ({ prefix: prefix === '/' ? '' : prefix, name }))
  const found = [...index.matchAll(/\bapp\.(get|post|put|patch|delete|all)\('\/api([^']*)'/g)].map(([, method, at]) => `${method.toUpperCase()} ${at}`)
  for (const file of readdirSync(path.join(worker, 'routes'))) {
    const module = (await import(path.join(worker, 'routes', file))) as Record<string, unknown>
    for (const [name, value] of Object.entries(module)) {
      if (!(value instanceof Hono)) continue
      const mount = mounts.find((entry) => entry.name === name)
      if (!mount) throw new Error(`${name} in ${file} is not mounted in a way this test understands`)
      for (const route of value.routes) found.push(`${route.method} ${mount.prefix}${route.path === '/' ? '' : route.path}`)
    }
  }
  return [...new Set(found)]
}

describe('what a phone may ask for', () => {
  test('every route of the server is listed, and nothing that is gone', async () => {
    const known = await serverRoutes()
    expect(known.length).toBeGreaterThan(60)
    expect(known.toSorted()).toEqual(Object.keys(ROUTES).toSorted())
  })

  test.each([
    ['GET', '/me'],
    ['GET', '/models'],
    ['GET', '/settings'],
    ['GET', '/conversations'],
    ['DELETE', '/conversations/0b1c-22'],
    ['POST', '/chat'],
    ['GET', '/chat/live/0b1c-22'],
    ['PATCH', '/projects/p1'],
    ['POST', '/plans/x_1'],
    ['POST', '/questions/x'],
    ['POST', '/approvals/x'],
    ['POST', '/subagents/a/approvals/b'],
    ['DELETE', '/queue?conversationId=a%2Fb'],
    ['POST', '/tasks/detach'],
    ['GET', '/usage/report?day=1'],
    ['GET', '/search?q=..%2F..'],
    ['GET', '/mentions/open?ref=a/../b'],
    ['POST', '/voice/transcribe?language=pl'],
    ['GET', '/skills/text?id=x'],
    ['POST', '/memory/facts'],
    ['GET', '/project-memory'],
    ['GET', '/checkpoints/c1'],
    ['POST', '/checkpoints/c1/restore'],
  ])('%s %s passes', (method, at) => expect(allowed(method, at)).toBe(true))

  test.each([
    ['GET', '/providers'],
    ['POST', '/providers'],
    ['POST', '/providers/opencode/start'],
    ['PUT', '/providers/chatgpt'],
    ['PUT', '/settings'],
    ['DELETE', '/account/conversations'],
    ['POST', '/skills/install'],
    ['PUT', '/skills/state'],
    ['GET', '/project-memory/file?path=x'],
    ['PUT', '/project-memory/file?path=x'],
    ['GET', '/mcp'],
    ['POST', '/mcp/save'],
    ['POST', '/shell/stop'],
    ['POST', '/schedules/tick'],
    ['POST', '/schedules/s1/run'],
    ['POST', '/shell'],
    ['GET', '/unknown'],
    ['GET', ''],
    ['GET', '/'],
    ['GET', 'me'],
    ['HEAD', '/me'],
    ['OPTIONS', '/me'],
    ['get', '/me'],
    ['TRACE', '/me'],
    ['GET', '//me'],
    ['GET', '//evil.test/me'],
    ['GET', '/\\evil.test/me'],
    ['GET', '/me/'],
    ['GET', '/conversations/..'],
    ['GET', '/conversations/../providers'],
    ['GET', '/conversations/%2e%2e'],
    ['GET', '/conversations/%2E%2e/providers'],
    ['GET', '/conversations/a%2fb'],
    ['GET', '/conversations/a%5cb'],
    ['GET', '/conversations/a\\b'],
    ['DELETE', '/conversations/..\\account\\conversations'],
    ['GET', '/conversations//usage'],
    ['GET', '/m%65'],
    ['GET', '/me#x'],
    ['GET', '/me\n'],
    ['GET', '/conversations/a\n'],
    ['GET', '/me;x'],
    ['GET', 'http://evil.test/me'],
  ])('%s %p is refused', (method, at) => expect(allowed(method, at)).toBe(false))

  test('shell commands need the switch', () => {
    expect(allowed('POST', '/shell', { allowShell: true })).toBe(true)
    expect(allowed('POST', '/shell', { allowShell: false })).toBe(false)
    expect(allowed('POST', '/providers', { allowShell: true })).toBe(false)
  })
})

describe('never Auto', () => {
  const soften = (at: string, body: unknown) => JSON.parse(forPhone(at, JSON.stringify(body), { neverAuto: true }))
  test('a mode of a chat becomes "ask" at any depth', () => {
    expect(soften('/chat', { content: 'auto', approvals: 'auto', next: [{ approvals: 'auto' }] })).toEqual({ content: 'auto', approvals: 'ask', next: [{ approvals: 'ask' }] })
    expect(soften('/chat', { approvals: 'plan' })).toEqual({ approvals: 'plan' })
  })
  test('the last of two modes counts, as it does for the server', () => {
    expect(forPhone('/chat', '{"approvals":"ask","approvals":"auto"}', { neverAuto: true })).toBe('{"approvals":"ask"}')
    expect(forPhone('/chat', '{"\\u0061pprovals":"auto"}', { neverAuto: true })).toBe('{"approvals":"ask"}')
  })
  test('a plan is approved into "ask"; other settings called auto stay', () => {
    expect(soften('/plans/x', { decision: 'auto', feedback: 'go' })).toEqual({ decision: 'ask', feedback: 'go' })
    expect(soften('/plans/x', { decision: 'all' })).toEqual({ decision: 'ask' })
    expect(soften('/voice', { settings: { engine: 'auto' } })).toEqual({ settings: { engine: 'auto' } })
  })
  test('what is not JSON is not passed on', () => expect(() => forPhone('/chat', 'approvals=auto', { neverAuto: true })).toThrow())
  test('what joins or waits for a reply that may be in Auto says "ask" itself', () => {
    expect(soften('/chat/steer', { content: 'x' })).toEqual({ content: 'x', approvals: 'ask' })
    expect(soften('/chat/steer', { content: 'x', approvals: 'plan' })).toEqual({ content: 'x', approvals: 'ask' })
    expect(soften('/queue?a=b', { content: 'x' })).toEqual({ content: 'x', approvals: 'ask' })
    expect(soften('/queue/q1', { content: 'x' })).toEqual({ content: 'x', approvals: 'ask' })
  })
  test('so does a scheduled task, new or changed', () => {
    expect(soften('/schedules', { prompt: 'x' })).toEqual({ prompt: 'x', approvals: 'ask' })
    expect(soften('/schedules/s1', { prompt: 'x', approvals: 'auto' })).toEqual({ prompt: 'x', approvals: 'ask' })
    for (const change of [{ workdir: '/x' }, { projectId: null }, { cron: '0 8 * * *' }, { runOnceAt: 1 }, { timezone: 'UTC' }, { enabled: true, prompt: 'x' }]) {
      expect(soften('/schedules/s1', change)).toEqual({ ...change, approvals: 'ask' })
    }
  })
  test('turning a task on or off, or renaming it, leaves its mode', () => {
    for (const change of [{ enabled: false }, { enabled: true }, { name: 'x' }, { name: 'x', enabled: true }]) expect(soften('/schedules/s1', change)).toEqual(change)
    expect(soften('/schedules', { name: 'x' })).toEqual({ name: 'x', approvals: 'ask' })
    expect(forPhone('/schedules/s1', '{"name":"x","\\u0070rompt":"y"}', { neverAuto: true })).toBe('{"name":"x","prompt":"y","approvals":"ask"}')
  })
})

describe('who started it', () => {
  test('replies and commands carry the phone, whatever it says itself', () => {
    for (const at of ['/chat', '/shell', '/projects', '/schedules', '/schedules/s1']) expect(JSON.parse(forPhone(at, '{"startedBy":"me"}', { neverAuto: false, startedBy: 'phone:1' }))).toEqual({ startedBy: 'phone:1' })
  })
  test('what later replies on the computer work in and are told changes only there', () => {
    const refused = [
      ['/projects/p1', '{"path":"/"}'],
      ['/projects/p1?x=1', '{"name":"x","instructions":""}'],
      ['/projects/p1', '{"\\u0070ath":"/"}'],
      ['/projects/p1', '{"path":"/a","path":null}'],
      ['/conversations/c1', '{"workdir":null}'],
      ['/conversations/c1', '{"title":"x","project\\u0049d":"p1"}'],
    ]
    for (const [at, text] of refused) expect({ at, text, refused: onlyOnComputer(at, text) }).toEqual({ at, text, refused: true })
    const fine = [
      ['/projects/p1', '{"name":"x"}'],
      ['/projects', '{"name":"x","path":"/x","instructions":"y"}'],
      ['/conversations/c1', '{"title":"path","pinned":true,"archived":true}'],
      ['/chat', '{"content":"x","workdir":"/x","projectId":"p1"}'],
      ['/schedules/s1', '{"workdir":"/x"}'],
    ]
    for (const [at, text] of fine) expect({ at, refused: onlyOnComputer(at, text) }).toEqual({ at, refused: false })
    expect(() => onlyOnComputer('/projects/p1', '\uFEFF{"path":"/"}')).toThrow()
    expect(allowed('DELETE', '/projects/p1')).toBe(false)
  })
  // It can set a paused goal to work again.
  test('a direction says whose it is', () => expect(JSON.parse(forPhone('/chat/steer', '{"content":"x"}', { neverAuto: false, startedBy: 'phone:1' }))).toEqual({ content: 'x', startedBy: 'phone:1' }))
  test('with both switches off nothing else is touched', () => expect(forPhone('/queue', ' {"approvals":"auto"}', { neverAuto: false, startedBy: 'phone:1' })).toBe(' {"approvals":"auto"}'))
})

test('under "never Auto" a phone cannot let a secret be used without asking, and never deletes all of them', () => {
  const send = (path: string, body: object, neverAuto = true) => JSON.parse(forPhone(path, JSON.stringify(body), { neverAuto, startedBy: '' }))
  expect(send('/secrets', { name: 'A_KEY', withoutAsking: true })).toEqual({ name: 'A_KEY', withoutAsking: false })
  expect(send('/secrets?x=1', { withoutAsking: 1 })).toEqual({ withoutAsking: false })
  expect(send('/secrets/s1', { label: 'x', withoutAsking: true })).toEqual({ label: 'x' })
  expect(send('/secrets/s1', { withoutAsking: false })).toEqual({ withoutAsking: false })
  expect(send('/secrets', { withoutAsking: true }, false)).toEqual({ withoutAsking: true })
  expect(allowed('POST', '/secrets/s1/reveal')).toBe(true)
  expect(allowed('POST', '/secrets/forget')).toBe(true)
  expect(allowed('POST', '/secrets/reset')).toBe(false)
})

test('a yes says that it came from a phone, whatever the phone says itself', () => {
  for (const neverAuto of [true, false]) expect(JSON.parse(forPhone('/approvals/a1', '{"decision":"approve","fromPhone":false}', { neverAuto, startedBy: 'phone:1' }))).toEqual({ decision: 'approve', fromPhone: true })
  expect(allowed('GET', '/own-tools')).toBe(true)
  for (const action of ['save', 'allow', 'enable', 'trust', 'remove', 'copy', 'show', 'test']) expect(allowed('POST', `/own-tools/${action}`)).toBe(false)
})
