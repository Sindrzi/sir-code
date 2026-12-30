// Projects: which chats belong to one, what the sidebar shows of them, and
// what deleting a project says it does.
import { expect, test } from 'bun:test'

import { changedFields, deletedText, deletionText, isLoose, projectChats, projectsByActivity, sidebarChats } from '../src/app/lib/projects'
import { ensureSchema } from '../src/worker/db'
import type { Conversation, Project } from '../src/shared/types'
import { chatFixture } from './chatFixture'

const chat = (id: string, updatedAt: number, projectId: string | null = 'p', more: Partial<Conversation> = {}) => ({ id, title: id, updatedAt, projectId, pinned: false, archived: false, ...more }) as Conversation
const project = (id: string, updatedAt = 0) => ({ id, name: id, path: '', instructions: '', createdAt: 0, updatedAt }) as Project
const ids = (items: { id: string }[]) => items.map((item) => item.id)

test('the server lists the chats of one project, also those older than its newest 200', async () => {
  const fixture = chatFixture()
  await ensureSchema(fixture.db)
  try {
    const add = (id: string, projectId: string | null, at: number) =>
      fixture.db.prepare(`INSERT INTO conversations (id, owner_sub, title, model, project_id, created_at, updated_at) VALUES (?, 'me', ?, 'm', ?, ?, ?)`).bind(id, id, projectId, at, at).run()
    await add('old', 'shop', 1)
    for (let at = 2; at < 210; at++) await add(`c${at}`, null, at)
    const list = async (path: string) => ids(((await (await fixture.request(path)).json()) as { items: Conversation[] }).items)
    expect(await list('/conversations')).not.toContain('old')
    expect(await list('/conversations?projectId=shop')).toEqual(['old'])
    expect(await list('/conversations?projectId=other')).toEqual([])
  } finally {
    fixture.close()
  }
})

test('a project keeps its older chats, and the live list decides about the ones in both', () => {
  const own = [chat('moved', 5), chat('pinned', 4), chat('old', 1)]
  const all = [chat('new', 9), chat('moved', 5, null), chat('pinned', 4, 'p', { pinned: true }), chat('elsewhere', 8, 'q')]
  const chats = projectChats('p', all, own)
  expect(ids(chats)).toEqual(['new', 'pinned', 'old'])
  expect(chats[1]!.pinned).toBe(true)
})

test('the sidebar shows the newest chats of a project, and always the open one', () => {
  const chats = Array.from({ length: 9 }, (_, at) => chat(`c${at}`, 100 - at))
  expect(ids(sidebarChats(chats, undefined))).toEqual(['c0', 'c1', 'c2', 'c3', 'c4'])
  expect(ids(sidebarChats(chats, 'c8'))).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c8'])
  expect(ids(sidebarChats(chats, 'c1'))).toHaveLength(5)
})

test('projects are ordered by what happened in them last', () => {
  const projects = [project('quiet', 3), project('busy', 1), project('new', 7)]
  expect(ids(projectsByActivity(projects, [chat('a', 9, 'busy'), chat('b', 5, 'busy')]))).toEqual(['busy', 'new', 'quiet'])
})

test('a chat whose project is gone is not lost from the sidebar', () => {
  expect(isLoose(chat('a', 1, null), [])).toBe(true)
  expect(isLoose(chat('a', 1, 'gone'), [project('p')])).toBe(true)
  expect(isLoose(chat('a', 1, 'p'), [project('p')])).toBe(false)
  // Not known yet: it does not jump between the groups while they load.
  expect(isLoose(chat('a', 1, 'p'), undefined)).toBe(false)
})

test('deleting says what happens to the chats, the limits and the secrets', () => {
  const folder = { path: '/work/shop' }
  expect(deletionText(folder, 0, 0)).toBe('It has no chats. The folder on your disk stays.')
  expect(deletionText({ path: '' }, 1, 0)).toBe('Its chat stays, without the project’s instructions.')
  const full = deletionText(folder, 12, 3)
  expect(full).toContain('Its 12 chats stay')
  expect(full).toContain('whole computer')
  expect(full).toContain('3 secrets are deleted with it.')
  expect(deletionText(folder, 0, 1)).toContain('1 secret is deleted with it.')
  expect(deletionText(folder, 0, null)).toContain('Its secrets could not be counted.')
  expect([deletedText(0), deletedText(1), deletedText(2)]).toEqual(['Project deleted', 'Project and its 1 secret deleted', 'Project and its 2 secrets deleted'])
})

test('saving the dialog sends only what was changed in it', () => {
  const opened = { ...project('p'), name: 'Shop', path: '/work/shop', instructions: 'v1' }
  const fields = { name: 'Shop', path: '/work/shop', instructions: 'v1' }
  expect(changedFields(opened, fields)).toEqual({})
  expect(changedFields(opened, { ...fields, name: ' Shop 2 ' })).toEqual({ name: 'Shop 2' })
  expect(changedFields(opened, { ...fields, path: '', instructions: 'v2' })).toEqual({ path: '', instructions: 'v2' })
})
