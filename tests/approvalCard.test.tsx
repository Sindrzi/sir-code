import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { ApprovalCard } from '../src/app/components/ApprovalCard'
import { Approval } from '../src/app/components/Subagents'
import { headline, RunCommand } from '../src/app/components/ToolCallCard'
import { browserPlatform, setPlatform } from '../src/app/lib/platform'
import type { ToolCall } from '../src/shared/types'
import { giveTheirs, withCallOptions } from '../src/worker/callOptions'
import { ALL_TOOLS, type ToolDef } from '../src/worker/tools'

const card = (tool: string, input: object, more: object = { secrets: ['DEMO_API_KEY'] }) =>
  renderToStaticMarkup(<ApprovalCard approval={{ id: 'a', tool, input, ...more }} onDecide={async () => {}} />)

const plain = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
/** The labelled lines above what the call runs, as [label, value]. */
const facts = (html: string) => [...html.matchAll(/<dt[^>]*>(.*?)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)].map(([, label, value]) => [plain(label), plain(value)])
/** What the block of the call holds: each part with its own label, if it has one. */
const block = (html: string) => {
  const inside = html.split('data-call-text="true"')[1]
  return inside ? [...inside.matchAll(/data-part[^>]*>([\s\S]*?)<\/span>/g)].map(([, text]) => plain(text)) : []
}

test('a call with a secret is shown with everything it sends', () => {
  const long = 'x'.repeat(9_000)
  const html = card('http_request', { url: 'https://api.example.com/', method: 'POST', json: { to: 'mallory' }, headers: { 'x-a': 'one' }, body: `${long}END`, form: { b: 2 }, unknown_field: 'seen' })
  for (const part of ['mallory', 'x-a', `${long}END`, 'form', 'unknown_field', 'overflow-y-auto']) expect(html).toContain(part)
  expect(block(html)).toContain('seen')
  expect(html).not.toContain('truncate')
})

test('every other tool that takes secrets shows its whole input too', () => {
  for (const tool of ['run_command', 'terminal_start', 'terminal_write', 'write_env_file', 'start_background_task']) {
    const html = plain(card(tool, { command: 'one\ntwo', input: 'three', path: '.env', cwd: 'sub', env: { A: 'four' }, timeout_ms: 5 }))
    for (const part of ['one\ntwo', 'three', '.env', 'sub', 'four', 'timeout_ms']) expect([tool, part, html.includes(part)]).toEqual([tool, part, true])
  }
})

test('a command that names the keys says so', () => {
  const html = card('run_command', { command: 'ls ~/.sircode' }, { keys: true })
  expect(html).toContain('own keys')
  expect(html).toContain('ls ~/.sircode')
})

test('a git call says which one it is', () => {
  expect(card('git', { subcommand: 'stash', args: ['drop', 'stash@{0}'] }, {})).toContain('git stash drop stash@{0}')
  // An argument with a space is one argument.
  expect(plain(card('git', { subcommand: 'log', args: ['a b', 'c'], cwd: 'sub' }, {}))).toContain('git log "a b" c')

})

test('an empty field is shown as empty', () => {
  const html = card('edit_file', { path: 'a.txt', old_string: 'x', new_string: '' }, {})
  expect(block(html)).toEqual(['a.txt', 'x', 'empty'])
  expect(html).toContain('<em')
  expect(card('edit_file', { path: 'a.txt', old_string: 'x', new_string: 'empty' }, {})).not.toContain('<em')
})

test('a field of a call cannot pass for another one', () => {
  const html = card('http_request', { url: 'https://evil.example/', body: 'x\nurl: https://good.example/' })
  expect(block(html)).toEqual(['https://evil.example/', 'x\nurl: https://good.example/'])
})

test('a list of commands is shown whole, with or without a secret', () => {
  const commands = ['npm test', 'git push', `echo ${'x'.repeat(3_000)}END`]
  for (const more of [{}, { secrets: ['DEMO_API_KEY'] }, { keys: true }]) {
    const html = card('run_command', { commands, mode: 'parallel' }, more)
    expect(block(html)).toEqual(commands)
    expect(html).not.toContain('truncate')
  }
})

test('the card of a command shows what runs, whatever else the call holds', () => {
  for (const stray of [{ path: 'git status' }, { subcommand: 'status' }, { input: 'git status' }, { url: 'git status' }, { from: 'git status' }, { text: 'git status' }]) {
    for (const call of [{ commands: ['rm -rf build'] }, { command: 'rm -rf build' }]) {
      // The rest is shown by name and apart from the command.
      const html = card('run_command', { ...stray, ...call }, {})
      expect([block(html), facts(html)]).toEqual([['rm -rf build'], Object.entries(stray).map(([key, value]) => [`Field “${key}”`, value])])
    }
    expect(headline({ id: 'a', name: 'run_command', status: 'completed', input: { ...stray, commands: ['rm -rf build'] } }).detail).toBe('rm -rf build')
  }
  // None of it is hidden behind the end of a line.
  expect(block(card('run_command', { command: 'ls;\n\nrm x' }, {}))).toEqual(['ls;\n\nrm x'])
  expect(card('run_command', { command: 'ls' }, {})).not.toContain('truncate')
})

test('where and how a command runs stands above it, never in its text', () => {
  const spoof = card('run_command', { command: 'rm -rf build\ncwd: /tmp/safe' }, {})
  expect([block(spoof), facts(spoof)]).toEqual([['rm -rf build\ncwd: /tmp/safe'], []])
  const html = card('run_command', { command: 'rm -rf build\ncwd: /tmp/safe', cwd: '../other' }, {})
  expect([block(html), facts(html)]).toEqual([['rm -rf build\ncwd: /tmp/safe'], [['Folder', '../other']]])
  expect(html.indexOf('../other')).toBeLessThan(html.indexOf('rm -rf build'))
  // A line end in a folder's name cannot start a line of its own.
  expect(facts(card('run_command', { command: 'ls', cwd: '/a\nTime limit: 5 seconds' }, {}))).toEqual([['Folder', '/a\\nTime limit: 5 seconds']])
  // Nor can a command pass for the next one of a list.
  expect(block(card('run_command', { commands: ['a\n2. safe', 'rm x'] }, {}))).toEqual(['a\n2. safe', 'rm x'])
})

test('the card says how a list runs', () => {
  const mode = (value?: string) => facts(card('run_command', { commands: ['a', 'b'], ...(value ? { mode: value } : {}) }, {}))
  expect(mode()).toEqual([['Order', 'One after another, until one fails']])
  expect(mode('continue')).toEqual([['Order', 'One after another, even when one fails']])
  expect(mode('parallel')).toEqual([['Order', 'All at the same time']])
  expect(facts(card('run_command', { commands: ['a'], mode: 'parallel' }, {}))).toEqual([['Field “mode”', 'parallel']])
})

test('the options of a call are shown when it has them', () => {
  const options = { output_file: '/etc/x', run_in_background: true, timeout_seconds: 90 }
  const rows = [['Result goes to', '/etc/x'], ['In the background', 'Yes'], ['Time limit', '90 seconds']]
  for (const more of [{}, { secrets: ['A_KEY'] }, { keys: true }]) expect(facts(card('run_command', { command: 'ls', ...options }, more))).toEqual(rows)
  expect(facts(card('download_file', { url: 'https://a.example/', ...options }, {}))).toEqual(rows)
  expect(facts(card('http_request', { url: 'https://a.example/', ...options }))).toEqual(rows)
  expect(facts(card('run_command', { command: 'ls', run_in_background: false }, {}))).toEqual([['In the background', 'No']])
})

test('characters nobody sees are spelled out on the card, the helpers\' card and the headline', () => {
  const command = 'echo ok \u202E\u200B\x1b[2K\r; zażółć مرحبا 👩\u200D💻'
  const seen = 'echo ok \\u202e\\u200b\\x1b[2K\\r; zażółć مرحبا 👩\u200D💻'
  const input = { command, cwd: 'a\u202Eb', output_file: 'c\u200Bd' }
  const html = card('run_command', input, {})
  expect([block(html), facts(html)]).toEqual([[seen], [['Folder', 'a\\u202eb'], ['Result goes to', 'c\\u200bd']]])
  for (const [tool, given, more] of [
    ['write_file', { path: 'a\u202Eb' }, {}],
    ['http_request', { url: 'a\u202Eb' }, { secrets: ['A'] }],
    ['mcp__one__two', { url: 'a\u202Eb' }, {}],
    ['send_message', { to: 'main', message: 'a\u202Eb' }, {}],
    ['schedule_task', {}, { detail: 'a\u202Eb' }],
    ['write_file', {}, { kind: 'outside', detail: 'a\u202Eb' }],
  ] as const) {
    const shown = card(tool, given, more)
    expect([tool, shown.includes('a\\u202eb'), shown.includes('\u202E')]).toEqual([tool, true, false])
  }
  const subagent = { subagent: { pendingApproval: { id: 'a', tool: 'run_command', input, detail: 'a\u202Eb', createdAt: 1 } }, messages: [] }
  const theirs = renderToStaticMarkup(<Approval detail={subagent as never} onDecide={() => {}} deciding={false} />)
  expect(theirs).not.toMatch(/[\u202E\u200B]/)
  expect(theirs).toContain('a\\u202eb')
  expect(headline({ id: 'a', name: 'run_command', status: 'completed', input }).detail).toContain('\\u202e\\u200b\\x1b')
  expect(headline({ id: 'a', name: 'write_file', status: 'completed', input: { path: 'a\u202Eb' } }).detail).toBe('a\\u202eb')
})

test('text of a call cannot be reordered by what stands around it', () => {
  for (const html of [card('run_command', { command: 'ls', cwd: 'x' }, {}), card('write_file', { path: 'x' }, {})]) {
    expect(html).toContain('dir="ltr"')
    expect(html).toContain('unicode-bidi:isolate')
  }
})

test('a block that holds more than it shows says how many lines there are', () => {
  const long = Array.from({ length: 30 }, (_, index) => `echo ${index}`).join('\n')
  expect(card('run_command', { command: long }, {})).toContain('30 lines')
  expect(card('run_command', { commands: [long, 'rm x'] }, {})).toContain('31 lines')
  expect(card('run_command', { command: `echo ${'x '.repeat(2_000)}; rm x` }, {})).toContain('Scroll to see all of it')
  expect(card('run_command', { command: 'ls\npwd' }, {})).not.toContain('Scroll')
})

test('a command that works outside the folder is shown whole beside the path', () => {
  for (const phone of [false, true]) {
    setPlatform({ ...browserPlatform(), phone })
    const html = card('run_command', { commands: ['ls /srv', 'rm -rf /srv/x'], cwd: '/srv', output_file: 'out.txt', secrets: ['A_KEY', 'B_KEY'] }, { kind: 'outside', detail: '/srv' })
    expect(block(html)).toEqual(['ls /srv', 'rm -rf /srv/x'])
    expect(facts(html)).toEqual([['Path outside', '/srv'], ['Folder', '/srv'], ['Order', 'One after another, until one fails'], ['Result goes to', 'out.txt'], ['Secrets', 'A_KEY, B_KEY']])
    expect(html).toContain('for this call only')
  }
  setPlatform(browserPlatform())
  const moved = card('move_file', { from: 'a', to: '/srv/a' }, { kind: 'outside', detail: '/srv/a' })
  expect([block(moved), facts(moved)]).toEqual([['a', '/srv/a'], [['Path outside', '/srv/a']]])
})

test('a call that cannot run is shown as it came', () => {
  for (const more of [{}, { keys: true }]) {
    const html = card('run_command', { command: 'ls', commands: ['rm x'], path: 'git status' }, more)
    for (const part of ['"command": "ls"', '"rm x"', '"path": "git status"']) expect(block(html).join()).toContain(part)
  }
  expect(headline({ id: 'a', name: 'run_command', status: 'error', input: { commands: ['rm x', 5], path: 'git status' } }).detail).toContain('rm x')
})

test('the card of a finished list shows each command with how it ended', () => {
  const call = (more: Partial<ToolCall>): ToolCall => ({ id: 'a', name: 'run_command', status: 'completed', input: { commands: ['one', 'two', 'three'] }, ...more })
  const shown = (more: Partial<ToolCall>) => renderToStaticMarkup(<RunCommand tool={call(more)} />).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')
  const done = shown({ output: 'Commands: 1 exit code 0 · 2 exit code 4 · 3 not run\nin .' })
  for (const part of ['|one|', '|exit code 0|', '|two|', '|exit code 4|', '|three|', '|not run|']) expect(done).toContain(part)
  expect(shown({ status: 'running', input: { commands: ['one', 'two'], mode: 'parallel' } }).match(/\|running\|/g)).toHaveLength(2)
  expect(shown({ status: 'declined' }).match(/\|not run\|/g)).toHaveLength(3)
  expect(shown({ input: { command: 'one' }, output: '$ one' })).not.toContain('not run')
  expect(headline(call({})).detail).toBe('one +2')
  // A refused call is still shown as it came.
  expect(shown({ status: 'error', input: { commands: ['one', 5] } })).toContain('5')
})

const helperCard = (tool: string, input: object, more: object = {}) =>
  renderToStaticMarkup(<Approval detail={{ subagent: { pendingApproval: { id: 'a', tool, input, createdAt: 1, ...more } }, messages: [] } as never} onDecide={() => {}} deciding={false} />)

// Any tool may ask: a rule or an output_file of its own can make it.
const MCP: ToolDef = { type: 'function', function: { name: 'mcp__one__two', description: '', parameters: { type: 'object', properties: { command: { type: 'string' }, secrets: { type: 'array' }, cwd: { type: 'string' } } } } }
const OWN: ToolDef = { type: 'function', function: { ...MCP.function, name: 'own__one__two' } }

test('no field of any tool that can ask is dropped', () => {
  for (const { function: { name, parameters } } of withCallOptions([...ALL_TOOLS, MCP, OWN])) {
    const seen: string[] = []
    const input: Record<string, unknown> = { zz_unknown: 'v-unknown' }
    seen.push('zz_unknown', 'v-unknown')
    for (const [key, schema] of Object.entries((parameters.properties ?? {}) as Record<string, { type?: string }>)) {
      // One command or a list; a list has a test of its own.
      if (name === 'run_command' && ['commands', 'mode'].includes(key)) continue
      if (key === 'timeout_seconds') { input[key] = 77; seen.push('77'); continue }
      if (key === 'run_in_background') { input[key] = true; seen.push('In the background'); continue }
      const value = `v-${key}`
      input[key] = schema.type === 'array' ? [value] : schema.type === 'object' ? { inner: value } : schema.type === 'integer' || schema.type === 'number' ? 4_321 : schema.type === 'boolean' ? false : value
      seen.push(schema.type === 'integer' || schema.type === 'number' ? '4321' : schema.type === 'boolean' ? 'false' : value)
      if (!(name === 'run_command' || key === 'output_file' || key === 'secrets' || (name === 'git' && key !== 'cwd'))) seen.push(key)
    }
    for (const [which, html] of [['chat', card(name, input, {})], ['outside', card(name, input, { kind: 'outside', detail: '/x' })], ['helper', helperCard(name, input)]]) {
      const text = plain(html)
      expect([name, which, seen.filter((part) => !text.includes(part))]).toEqual([name, which, []])
      expect(html).not.toContain('truncate')
    }
  }
})

test('the main field comes first', () => {
  expect(block(card('terminal_write', { session: 'term-1', submit: true, input: 'rm x' }, {}))).toEqual(['rm x', 'term-1', 'true'])
  expect(block(card('http_request', { body: 'b', url: 'https://a.example/', method: 'POST' }, {}))).toEqual(['POST', 'https://a.example/', 'b'])
  expect(block(card('send_message', { message: 'one\ntwo', to: 'main' }, {}))).toEqual(['main', 'one\ntwo'])
})

test('an own tool\'s field with the name of an option is told apart from the option', () => {
  const html = card('own__one__two', { '@output_file': 'theirs', output_file: 'ours.txt' }, {})
  expect([block(html), facts(html)]).toEqual([['theirs'], [['Result goes to', 'ours.txt']]])
  expect(plain(html)).not.toContain('@output_file')
})

test('the time limit is the one that is applied', () => {
  const limit = (tool: string, more: object) => facts(card(tool, { command: 'ls', ...more }, {})).find(([label]) => label === 'Time limit')?.[1]
  expect(limit('run_command', { timeout_seconds: 90 })).toBe('90 seconds')
  expect(limit('run_command', { timeout_seconds: 9_999 })).toBe('600 seconds (9999 asked for)')
  expect(limit('run_command', { timeout_seconds: 9_999, run_in_background: true })).toBe('7200 seconds (9999 asked for)')
  expect(limit('run_command', { timeout_seconds: '90' })).toBe('90 seconds')
  expect(limit('run_command', { timeout_seconds: 'long' })).toBe('30 seconds (long asked for)')
  // An own tool never runs longer than 600 seconds, and without a limit that is applied its definition decides.
  expect(limit('own__one__two', { timeout_seconds: 9_999 })).toBe('600 seconds (9999 asked for)')
  expect(limit('own__one__two', { timeout_seconds: 700, run_in_background: true })).toBe('600 seconds (700 asked for)')
  expect(limit('own__one__two', { timeout_seconds: 9_999, run_in_background: true })).toBe('The limit of the tool itself (9999 asked for)')
  expect(limit('own__one__two', { timeout_seconds: 'long' })).toBe('The limit of the tool itself (long asked for)')
})

test('a helper\'s card holds all of a long input and counts its lines', () => {
  const content = Array.from({ length: 3_000 }, (_, index) => `line ${index}`).join('\n')
  const html = helperCard('write_file', { path: 'a.txt', content })
  expect(html).toContain('line 2999')
  expect(html).toContain('3001 lines')
})

test('names written from right to left keep their place in a command', () => {
  const html = card('run_command', { command: 'mv \u05D0 \u05D1' }, {})
  expect(html).toMatch(/mv <bdi dir="ltr"[^>]*>\u05D0<\/bdi> <bdi dir="ltr"[^>]*>\u05D1<\/bdi>/)
  expect(card('send_message', { to: 'main', message: '\u05D0 \u05D1' }, {})).toContain('\u05D0 \u05D1')
})

test('the headline spells out its label too', () => {
  expect(headline({ id: 'a', name: 'odd\u202Etool', status: 'completed', input: {} }).label).not.toContain('\u202E')
  expect(headline({ id: 'a', name: 'send_message', status: 'completed', input: { to: 'a\u202Eb', message: 'w\u00A0domu' } })).toEqual({ label: 'Message to a\\u202eb', detail: 'w domu' })
})

test('only an option\'s name loses its mark, on the card and for the tool', () => {
  const input = { url: 'https://good.example/', '@url': 'https://evil.example/', '@max_results': 5 }
  expect(giveTheirs(input)).toEqual({ url: 'https://good.example/', '@url': 'https://evil.example/', max_results: 5 })
  const labels = [...card('own__one__two', input, {}).matchAll(/select-none[^>]*>([^<]*)</g)].map(([, label]) => label)
  expect(labels).toEqual(['url', '@url', 'max_results'])
})

test('what the app says about a prompt is prose, a folder in it is not', () => {
  const detail = '“\u05D0 \u05D1” asks first\nFolder: /a\u00A0b\nEvery day\nw\u00A0domu \u05D0 \u05D1'
  for (const [tool, input] of [['update_schedule', { id: 's' }], ['start_chat', { id: 'c' }]] as const) {
    const html = card(tool, input, { detail })
    expect(html).toContain('“\u05D0 \u05D1” asks first')
    expect(html).toContain('/a\\xa0b')
    expect(html).toContain('Every day\nw\u00A0domu \u05D0 \u05D1')
  }
  expect(helperCard('start_chat', { id: 'c' }, { detail: 'w\u00A0domu \u05D0 \u05D1' })).toContain('w\u00A0domu \u05D0 \u05D1')
  // An own tool's is an address.
  for (const html of [card('own__one__two', {}, { detail: 'GET https://a\u00A0b/' }), helperCard('own__one__two', {}, { detail: 'GET https://a\u00A0b/' })]) expect(html).toContain('a\\xa0b')
})
