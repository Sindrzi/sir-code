// The lists: pinned and old chats, projects beyond the list, two saves at once,
// day groups, the first opening, and names of exported files.
import { expect, test } from 'bun:test'

import { meRefetch } from '../src/app/lib/api'
import { chatFileName } from '../src/app/lib/chatFiles'
import { chatToMarkdown, safeName } from '../src/app/lib/exportChat'
import { dayGroup } from '../src/app/lib/format'
import { chatCount, projectsByActivity, typedDraft } from '../src/app/lib/projects'
import { ensureSchema } from '../src/worker/db'
import { account } from '../src/worker/routes/account'
import { conversations } from '../src/worker/routes/conversations'
import { projects } from '../src/worker/routes/projects'
// @ts-expect-error plain ESM module of the desktop app
import { allowed } from '../electron/remote/routes.mjs'
import type { Conversation, Me, Project } from '../src/shared/types'
import type { AppContext, Env } from '../src/worker/env'
import { Hono } from 'hono'
import { memoryD1 } from './d1'

async function app() {
  const db = memoryD1()
  await ensureSchema(db)
  const hono = new Hono<AppContext>()
  hono.use(async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me', name: 'You', email: '', email_verified: true })
    await next()
  })
  hono.route('/', account)
  hono.route('/conversations', conversations)
  hono.route('/projects', projects)
  const env = {} as Env
  const call = async <T>(path: string, method = 'GET', body?: unknown) => {
    const response = await hono.request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) }, env)
    return { status: response.status, body: (await response.json()) as T }
  }
  const chat = (id: string, at: number, projectId: string | null = null, { pinned = 0, archived = 0 } = {}) =>
    db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, project_id, pinned, archived, created_at, updated_at) VALUES (?, 'me', ?, 'm', ?, ?, ?, ?, ?)`).bind(id, id, projectId, pinned, archived, at, at).run()
  const project = (id: string, at: number) => db.prepare(`INSERT INTO projects (id, owner_sub, name, path, instructions, created_at, updated_at) VALUES (?, 'me', ?, '', '', ?, ?)`).bind(id, id, at, at).run()
  return { db, call, chat, project }
}

test('a pinned chat is in the list however old it is', async () => {
  const { call, chat } = await app()
  await chat('kept', 1, null, { pinned: 1 })
  await chat('old', 2)
  for (let at = 10; at < 210; at++) await chat(`c${at}`, at)
  const { body } = await call<{ items: Conversation[] }>('/conversations')
  const ids = body.items.map((item) => item.id)
  expect(ids).toHaveLength(201)
  expect(ids.at(-1)).toBe('kept')
  expect(ids).not.toContain('old')
})

test('the chats of a project are counted in the database, not in the chat list', async () => {
  const { call, chat, project } = await app()
  await project('shop', 500)
  await chat('old', 3, 'shop')
  await chat('put-away', 4, 'shop', { archived: 1 })
  for (let at = 10; at < 210; at++) await chat(`c${at}`, at)
  const [listed] = (await call<{ items: Project[] }>('/projects')).body.items
  expect(listed).toMatchObject({ id: 'shop', chats: 1, lastChatAt: 3 })
  expect(chatCount(listed!, [])).toBe(1)
  // One just started here is shown before the server has counted it.
  expect(chatCount({ ...listed!, chats: 0 }, [{} as Conversation])).toBe(1)
  expect(projectsByActivity([{ ...listed!, id: 'a', updatedAt: 1, lastChatAt: 900 }, listed!], []).map((item) => item.id)).toEqual(['a', 'shop'])
})

test('a project the list does not reach is given by itself, and listed when a listed chat is in it', async () => {
  const { call, chat, project } = await app()
  for (let at = 1; at <= 202; at++) await project(`p${at}`, at)
  await chat('here', 1, 'p2')
  const ids = (await call<{ items: Project[] }>('/projects')).body.items.map((item) => item.id)
  expect(ids).toContain('p2')
  expect(ids).not.toContain('p1')
  expect(await call<{ project: Project }>('/projects/p1')).toMatchObject({ status: 200, body: { project: { id: 'p1', chats: 0 } } })
  expect((await call('/projects/none')).status).toBe(404)
})

test('saves of different fields at once keep both, for a project', async () => {
  const { call, project } = await app()
  await project('shop', 1)
  await Promise.all([call('/projects/shop', 'PATCH', { name: 'New name' }), call('/projects/shop', 'PATCH', { instructions: 'New rules' })])
  expect((await call<{ project: Project }>('/projects/shop')).body.project).toMatchObject({ name: 'New name', instructions: 'New rules' })
})

test('saves of different fields at once keep both, for the settings', async () => {
  const { call } = await app()
  await call('/settings', 'PUT', { instructions: 'old' })
  await Promise.all([call('/settings', 'PUT', { instructions: 'new' }), call('/settings', 'PUT', { smartToolSearch: false })])
  expect((await call('/settings')).body).toMatchObject({ instructions: 'new', smartToolSearch: false })
  // Also when neither has a row to change yet.
  const fresh = await app()
  await Promise.all([fresh.call('/settings', 'PUT', { instructions: 'new' }), fresh.call('/settings', 'PUT', { shareLocation: false })])
  expect((await fresh.call('/settings')).body).toMatchObject({ instructions: 'new', shareLocation: false, smartToolSearch: true, compactTokens: 256_000 })
})

test('two windows opened for the first time both work, and make one welcome chat', async () => {
  const { db, call } = await app()
  const [first, second] = await Promise.all([call('/me'), call('/me')])
  expect([first.status, second.status]).toEqual([200, 200])
  const count = async (table: string) => ((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n)
  expect([await count('users'), await count('conversations'), await count('messages')]).toEqual([1, 1, 4])
})

test('at the limit the window asks again when it renews', () => {
  const me = (used: number, ai = true) => ({ capabilities: { ai }, usage: { used, limit: 50, resetsAt: 100_000 } }) as Me
  expect(meRefetch(undefined)).toBe(false)
  expect(meRefetch(me(0, false), 0)).toBe(4_000)
  expect(meRefetch(me(49), 0)).toBe(false)
  // Short steps while far off, then at the moment itself, and soon after when it has passed.
  expect(meRefetch(me(50), 0)).toBe(30_000)
  expect(meRefetch(me(50), 88_000)).toBe(12_000)
  expect(meRefetch(me(50), 999_000)).toBe(5_000)
})

test('what is typed while instructions are being saved is kept, also the old text', () => {
  expect(typedDraft(null, 'New', 'First', false)).toEqual({ text: 'New', from: 'First' })
  expect(typedDraft({ text: 'New', from: 'First' }, 'First', 'First', false)).toBeNull()
  expect(typedDraft({ text: 'New', from: 'First' }, 'First', 'First', true)).toEqual({ text: 'First', from: 'First' })
  expect(typedDraft({ text: 'New', from: 'First' }, null, 'First', true)).toBeNull()
})

test('days are told apart by the calendar across the clock changes', () => {
  const zone = process.env.TZ
  process.env.TZ = 'Europe/Warsaw'
  try {
    const at = (month: number, day: number, hour: number, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime()
    expect(dayGroup(at(3, 28, 23, 30), at(3, 30, 12))).toBe('Previous 7 days')
    expect(dayGroup(at(10, 25, 0, 30), at(10, 26, 12))).toBe('Yesterday')
    expect(dayGroup(at(3, 22, 23, 30), at(3, 30, 12))).toBe('Older')
    expect(dayGroup(at(10, 19, 0, 0), at(10, 26, 12))).toBe('Previous 7 days')
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})

test('a name Windows keeps for a device is changed', () => {
  expect(['CON', 'nul', 'com1', 'LPT9', 'Aux.tar', 'prn .x', 'COM¹'].map(safeName)).toEqual(['_CON', '_nul', '_com1', '_LPT9', '_Aux.tar', '_prn .x', '_COM¹'])
  expect(['Console', 'connect', 'a con', 'com10'].map(safeName)).toEqual(['Console', 'connect', 'a con', 'com10'])
  expect(chatFileName('con.')).toBe('_con.sircode-chat.json')
})

test('a tool output full of fences is exported', () => {
  const text = chatToMarkdown({
    conversation: { id: 'c', title: 'Chat', model: 'm' } as Conversation,
    messages: [{ id: 'a', conversationId: 'c', role: 'assistant', content: 'Done', model: null, interrupted: false, createdAt: 1, tools: [{ id: 't', name: 'run_command', status: 'completed', output: '```x\n'.repeat(200_000) }] }],
  })
  expect(text).toContain('````\n```x')
})

test('a phone may read one project', () => {
  expect(allowed('GET', '/projects/p')).toBe(true)
})
