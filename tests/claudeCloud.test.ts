// Sessions in Claude's cloud, with a stand-in for the `claude` program: what it
// prints is from its documentation. Nothing here reaches Anthropic.
import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error plain ESM module of the desktop service
import { lastWords, plain, startedIn } from '../electron/claude-cloud.mjs'
import type { Message } from '../src/shared/types'
import { otherKind } from '../src/shared/config'
import { askClaudeCloud, noteSession } from '../src/worker/claudeAgent'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import { memoryD1 } from './d1'

const dir = mkdtempSync(path.join(tmpdir(), 'sircode-claude-cloud-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const CREATED = '\x1b[32mCreated cloud session: Fix the build\x1b[0m\r\nView: https://claude.ai/code/session_01AbCdEfGh\r\nResume with: claude --teleport session_01AbCdEfGh\r\n'

test('the session is read from what the terminal shows', () => {
  const made = { id: 'session_01AbCdEfGh', url: 'https://claude.ai/code/session_01AbCdEfGh' }
  expect(startedIn(CREATED)).toEqual(made)
  expect(startedIn(`session_99OtherOne\r\n${CREATED}`)).toEqual(made)
  expect(startedIn('Look at session_99OtherOne\r\n')).toBeNull()
  expect(plain('\x1b]0;title\x07a\x1b[3Cb\x1b[?25l')).toBe('a b')
  expect(lastWords('\x1b[31mError: No GitHub remote.\x1b[0m\r\n')).toBe('No GitHub remote.')
})

describe.skipIf(process.platform === 'win32')('with the program', () => {
  const program = (name: string, script: string) => {
    const file = path.join(dir, name)
    writeFileSync(file, `#!/bin/sh\n${script}\n`)
    chmodSync(file, 0o755)
    return file
  }
  const inNode = async (action: 'start' | 'send', call: object, stopAfter = 0) => {
    const child = Bun.spawn(['node', path.join(import.meta.dir, 'claudeCloudNode.mjs'), JSON.stringify({ action, call: { cwd: dir, ...call }, patience: 1_500, stopAfter })], { stderr: 'inherit' })
    return JSON.parse(await new Response(child.stdout).text())
  }

  test('a start gives it a terminal and the whole task', async () => {
    const file = program('start', `[ -t 1 ] || { echo 'Error: --cloud requires an interactive terminal'; exit 1; }\nprintf '%s' "$1" > ${dir}/task\nprintf 'Created cloud session: x\\nView: https://claude.ai/code/session_01AbCdEfGh\\n'`)
    const task = 'Fix "it" && don\'t stop\n$(whoami)'
    expect(await inNode('start', { file, task })).toEqual({ id: 'session_01AbCdEfGh', url: 'https://claude.ai/code/session_01AbCdEfGh' })
    expect(readFileSync(path.join(dir, 'task'), 'utf8')).toBe(`--cloud=${task}`)
    await inNode('start', { file, task: 'session_99OtherOne' })
    expect(readFileSync(path.join(dir, 'task'), 'utf8')).toBe('--cloud=Message: session_99OtherOne')
  })

  test('a start that fails or waits for somebody says so', async () => {
    expect(await inNode('start', { file: program('fails', `echo 'Error: This folder has no GitHub remote.'; exit 1`), task: 'x' })).toEqual({ error: 'This folder has no GitHub remote.' })
    expect((await inNode('start', { file: program('waits', `echo 'Do you trust this folder?'; sleep 30`), task: 'x' })).error).toMatch(/waiting for an answer[^]*Do you trust this folder/)
    expect(await inNode('start', { file: path.join(dir, 'waits'), task: 'x' }, 100)).toEqual({ error: 'stopped' })
  })

  test('a message goes to the session, and its refusal is told', async () => {
    const file = program('send', `printf '%s|' "$@" > ${dir}/args\necho '{"ok":true,"session_id":"session_01AbCdEfGh"}'`)
    expect(await inNode('send', { file, id: 'session_01AbCdEfGh', message: '--help me' })).toMatchObject({ id: 'session_01AbCdEfGh' })
    expect(readFileSync(path.join(dir, 'args'), 'utf8')).toBe('-p|Message: --help me|--cloud=session_01AbCdEfGh|--output-format|json|')
    const archived = program('archived', `echo '{"ok":false,"session_id":"x","error":"This session is archived and cannot accept new messages."}'; exit 1`)
    expect(await inNode('send', { file: archived, id: 'session_01AbCdEfGh', message: 'x' })).toEqual({ error: 'This session is archived and cannot accept new messages.' })
    expect(await inNode('send', { file, id: 'x; rm', message: 'x' })).toEqual({ error: 'This is no session of Claude.' })
  })
})

test('a chat starts one session and then writes to it', async () => {
  const db = memoryD1()
  await ensureSchema(db)
  const asked: unknown[] = []
  const env = { SERVICE: async (_: string, { json }: { json?: unknown }) => (asked.push(json), Response.json({ id: 'session_01AbCdEfGh', url: 'https://claude.ai/code/session_01AbCdEfGh' })) } as unknown as Env
  const at = { owner: 'me', root: '/work', signal: new AbortController().signal }
  const first = await askClaudeCloud(env, db, { ...at, before: [], message: 'Fix it' })
  expect(first.text).toContain('[Open in Claude](https://claude.ai/code/session_01AbCdEfGh)')
  expect(first.text).toContain('claude --teleport session_01AbCdEfGh')
  await noteSession(db, 'me', 'c', 'm2', first.id, '')
  const before = [{ id: 'm1', conversationId: 'c', role: 'user' }, { id: 'm2', conversationId: 'c', role: 'assistant' }] as Message[]
  expect((await askClaudeCloud(env, db, { ...at, before, message: 'And test it' })).text).toContain('Sent to the session')
  expect(asked).toEqual([{ root: '/work', message: 'Fix it' }, { root: '/work', message: 'And test it', id: 'session_01AbCdEfGh' }])
  const refused = { SERVICE: async () => Response.json({ error: 'No GitHub remote.' }) } as unknown as Env
  expect(askClaudeCloud(refused, db, { ...at, before: [], message: 'x' })).rejects.toThrow('No GitHub remote.')
})

test('a chat in the cloud does not go on with Claude on this computer', () => {
  expect([otherKind('ca:cloud', 'ca:sonnet'), otherKind('ca:opus', 'ca:sonnet'), otherKind('ca:cloud', 'glm-5.2'), otherKind('glm-5.2', 'cg:x')]).toEqual([true, false, true, false])
})
