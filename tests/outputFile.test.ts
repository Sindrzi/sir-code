import { expect, test } from 'bun:test'

import { needsApproval } from '../src/shared/config'
import { readCallOptions, withCallOptions } from '../src/worker/callOptions'
import { runCall, type CallHost } from '../src/worker/callRunner'
import { planAllows } from '../src/worker/planMode'
import { ALL_TOOLS, type ToolOutcome } from '../src/worker/tools'

const DIRECT = new Set(['ask_questions', 'request_secret', 'list_secrets', 'write_env_file', 'create_own_tool', 'update_own_tool', 'list_own_tools', 'delete_own_tool', 'present_plan', 'todo_write', 'open_tools', 'search_tools', 'wait_for'])

function host(outcome: ToolOutcome, writeError?: string) {
  const written: { path: string; content: string }[] = []
  const seen: { input: unknown; full?: boolean }[] = []
  const value = {
    target: {},
    folder: null,
    stopped: () => false,
    paused: () => false,
    detached: () => false,
    setDetachable: () => {},
    auto: false,
    askOutside: async () => ({ allow: true }),
    exec: async (name: string, input: unknown, opts: { full?: boolean }) => {
      if (name === 'write_file') {
        if (writeError) return { error: writeError }
        const file = input as { path: string; content: string }
        written.push(file)
        return { output: `Created ${file.path} — 3 lines, 10 B.` }
      }
      seen.push({ input, full: opts.full })
      return outcome
    },
  } as unknown as CallHost
  return { value, written, seen }
}

test('every tool that does work can save its result to a file', () => {
  for (const tool of withCallOptions(ALL_TOOLS)) {
    const { name, parameters } = tool.function
    expect({ name, has: 'output_file' in (parameters.properties as object) }).toEqual({ name, has: !DIRECT.has(name) })
  }
})

test('the option is read and taken off the input', () => {
  expect(readCallOptions('grep', { pattern: 'x', output_file: ' out/a.txt ' })).toMatchObject({ input: { pattern: 'x' }, outputFile: 'out/a.txt' })
  expect(readCallOptions('grep', { pattern: 'x', output_file: true }).outputFile).toBe('auto')
  expect(readCallOptions('grep', { pattern: 'x', output_file: '' }).outputFile).toBe(null)
  expect(readCallOptions('grep', { pattern: 'x' }).outputFile).toBe(null)
})

test('the model gets the path, the file gets the whole result', async () => {
  const { value, written, seen } = host({ output: 'one\ntwo\nthree' })
  const result = await runCall(value, 'grep', { pattern: 'x', output_file: 'out/a.txt' })
  expect(written).toEqual([{ path: 'out/a.txt', content: 'one\ntwo\nthree', overwrite: true } as never])
  expect(result.output).toContain('out/a.txt')
  expect(result.output).not.toContain('three')
  expect(seen).toEqual([{ input: { pattern: 'x' }, full: true }])
})

test('auto picks a name in the app folder', async () => {
  const { value, written } = host({ output: 'one' })
  await runCall(value, 'grep', { pattern: 'x', output_file: 'auto' })
  expect(written[0].path).toMatch(/^\.sircode\/outputs\/grep-[\w-]+\.txt$/)
})

test('an error is told, not saved, and a failed save keeps the result', async () => {
  const failed = host({ error: 'No such folder.' })
  expect(await runCall(failed.value, 'grep', { pattern: 'x', output_file: 'a.txt' })).toEqual({ error: 'No such folder.' })
  expect(failed.written).toEqual([])
  const unsaved = await runCall(host({ output: 'one' }, 'Disk full.').value, 'grep', { pattern: 'x', output_file: 'a.txt' })
  expect(unsaved.output).toContain('one')
  expect(unsaved.output).toContain('Disk full.')
})

test('a long structured result goes to a file by itself', async () => {
  const long = host({ output: 'x'.repeat(20_000), file: { text: '{"a":1}', extension: 'json', summary: 'q1: 3 yes, 2 no' } })
  const result = await runCall(long.value, 'decide', {})
  expect(long.written[0].content).toBe('{"a":1}')
  expect(long.written[0].path).toMatch(/\.json$/)
  expect(result.output).toContain('q1: 3 yes, 2 no')
  const short = host({ output: 'short', file: { text: '{}', extension: 'json', summary: 's' } })
  expect((await runCall(short.value, 'decide', {})).output).toBe('short')
  expect(short.written).toEqual([])
})

test('choosing a file is writing: it asks, and plan mode allows only the app folder', () => {
  expect(needsApproval('grep', { pattern: 'x', output_file: 'src/a.ts' })).toBe(true)
  expect(needsApproval('grep', '{"pattern":"x","output_file":"src/a.ts"}')).toBe(true)
  for (const output_file of ['auto', true, '', '.sircode/outputs/a.txt']) {
    expect(needsApproval('grep', { pattern: 'x', output_file })).toBe(false)
    expect(planAllows('grep', { pattern: 'x', output_file })).toBe(true)
  }
  for (const output_file of ['src/a.ts', '.sircode/outputs/../../a.ts', '.sircode/outputs\\..\\..\\a.ts', '/etc/x', '.sircode/SIR.md']) {
    expect({ output_file, plan: planAllows('grep', { pattern: 'x', output_file }), asks: needsApproval('grep', { pattern: 'x', output_file }) }).toEqual({ output_file, plan: false, asks: true })
  }
  expect(needsApproval('http_request', { url: 'https://x.y', output_file: 'a' })).toBe(true)
  expect(needsApproval('http_request', { url: 'https://x.y' })).toBe(false)
})
