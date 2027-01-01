import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { startCloud, type Cloud } from './cloudFixture'

const MB = 1024 * 1024
let cloud: Cloud
beforeAll(async () => void (cloud = await startCloud()), 60_000)
afterAll(() => cloud.stop())

const files = (account: string) => (...call: unknown[]) => cloud.json(account, 'files', call)

describe('the files of the cloud', () => {
  test('are as long as what was written, up to 25 MB', async () => {
    const call = files('sizes')
    for (const length of [0, 1, MB, MB + 1, 25 * MB]) {
      await call('write', 'chat/a', `f${length}`, length)
      expect(await call('read', 'chat/a', `f${length}`)).toEqual({ length, whole: true })
    }
    expect((await call('write', 'chat/a', 'over', 25 * MB + 1)).error).toContain('the limit in the cloud is 25 MB a file')
    expect(await call('read', 'chat/a', 'over')).toBeNull()
  })

  test('take 100 MB together, over all folders, and a refused one leaves the old whole', async () => {
    const call = files('room')
    await call('write', 'chat/a', 'kept', 5)
    for (const root of ['chat/a', 'chat/b', 'project/c']) await call('write', root, 'big', 25 * MB)
    await call('write', 'chat/b', 'more', 24 * MB)
    expect((await call('write', 'chat/a', 'kept', 2 * MB)).error).toContain('There is no room for it')
    expect(await call('read', 'chat/a', 'kept')).toEqual({ length: 5, whole: true })
    await call('removeRoot', 'project/c')
    expect(await call('used')).toBe(74 * MB + 5)
    expect(await call('write', 'chat/a', 'kept', 2 * MB)).toBeNull()
  })

  test('are listed by folder, a folder by what is in it', async () => {
    const call = files('list')
    for (const path of ['a/b/c.txt', 'a.txt', 'a/z', 'a0']) await call('write', 'chat/a', path, 1)
    await call('makeFolder', 'chat/a', 'empty')
    const paths = async (...args: unknown[]) => (await call('list', 'chat/a', ...args)).map((entry: { path: string }) => entry.path)
    expect(await paths()).toEqual(['a.txt', 'a/b/c.txt', 'a/z', 'a0', 'empty'])
    expect(await paths('a')).toEqual(['a/b/c.txt', 'a/z'])
    expect(await call('find', 'chat/a', 'a/b')).toMatchObject({ folder: true })
    expect(await call('find', 'chat/a', 'empty')).toMatchObject({ folder: true })
    expect(await call('find', 'chat/a', 'none')).toBeNull()
  })

  test('move and go with all that is in a folder', async () => {
    const call = files('move')
    for (const path of ['a/1', 'a/b/2', 'ab', 'to/old']) await call('write', 'chat/a', path, 3)
    await call('move', 'chat/a', 'a', 'to')
    expect((await call('list', 'chat/a')).map((entry: { path: string }) => entry.path)).toEqual(['ab', 'to/1', 'to/b/2'])
    await call('copyRoot', 'chat/a', 'chat/b')
    expect(await call('remove', 'chat/a', 'to')).toBe(true)
    expect(await call('remove', 'chat/a', 'to')).toBe(false)
    expect(await call('read', 'chat/b', 'to/b/2')).toEqual({ length: 3, whole: true })
    expect(await call('used')).toBe(12)
  })
})
