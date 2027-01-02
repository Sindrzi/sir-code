import { expect, test } from 'bun:test'

import { ApiError } from '../src/app/lib/api'
import { browserPlatform, type Platform } from '../src/app/lib/platform'
import { copyForAMinute, createLock, draftFor, draftOf, fieldsOf, keepPin, placeKey, placeOf } from '../src/app/lib/secrets'

const phone = (yes = true) => {
  const kept = new Map<string, string>()
  const asked: string[] = []
  const device = {
    ...({ scanCode: null, saveFile: null } as unknown as Platform),
    phone: true,
    keys: { get: async (name: string) => kept.get(name) ?? null, set: async (name: string, value: string) => void kept.set(name, value), remove: async (name: string) => void kept.delete(name) },
    confirmPerson: async (reason: string) => (asked.push(reason), yes),
  } as Platform
  return { device, kept, asked }
}
const service = (pin: string) => {
  const tries: string[] = []
  let count = 0
  return {
    tries,
    unlock: async (typed: string) => {
      tries.push(typed)
      if (typed !== pin) throw new ApiError(400, 'That is not the PIN.', 'pin')
      return { token: `t${++count}`, until: 0 }
    },
  }
}
const computer = { ...({} as Platform), phone: false } as Platform

test('on a computer the PIN is typed once, and again when the token has run out', async () => {
  const { unlock, tries } = service('2468')
  let dialogs = 0
  const lock = createLock(async (tryPin) => (dialogs++, await tryPin('2468'), true), unlock, () => computer)
  const used: string[] = []
  await lock.with(async (token) => void used.push(token))
  await lock.with(async (token) => void used.push(token))
  expect([used, dialogs]).toEqual([['t1', 't1'], 1])
  await lock.with(async (token) => {
    if (token === 't1') throw new ApiError(403, 'Enter the PIN again.', 'locked')
    used.push(token)
  })
  expect([used.at(-1), dialogs, tries]).toEqual(['t2', 2, ['2468', '2468']])
  // A lock that never opens does not ask for ever.
  await expect(lock.with(async () => Promise.reject(new ApiError(403, 'x', 'locked')))).rejects.toThrow('x')
  expect(dialogs).toBe(3)
})

test('closing the PIN dialog does nothing', async () => {
  let ran = false
  expect(await createLock(async () => false, service('2468').unlock, () => computer).with(async () => void (ran = true))).toBe(false)
  expect(ran).toBe(false)
})

test('a phone keeps the PIN after the first time, then wants its owner', async () => {
  const { device, kept, asked } = phone()
  const { unlock, tries } = service('2468')
  let dialogs = 0
  const ask = async (tryPin: (pin: string) => Promise<void>) => (dialogs++, await tryPin('2468'), true)
  await createLock(ask, unlock, () => device).with(async () => {})
  expect([dialogs, asked.length, [...kept.values()]]).toEqual([1, 0, ['2468']])
  await createLock(ask, unlock, () => device).with(async () => {})
  expect([dialogs, asked.length, tries.length]).toEqual([1, 1, 2])
})

test('a phone whose owner says no gets nothing, and an old PIN is asked for anew', async () => {
  const locked = phone(false)
  locked.kept.set('secrets-pin', '2468')
  const { unlock, tries } = service('2468')
  expect(await createLock(async () => true, unlock, () => locked.device).with(async () => {})).toBe(false)
  expect(tries).toEqual([])

  const old = phone()
  old.kept.set('secrets-pin', '1111')
  expect(await createLock(async (tryPin) => (await tryPin('2468'), true), unlock, () => old.device).with(async () => {})).toBe(true)
  expect([...old.kept.values()]).toEqual(['2468'])
  // Too many tries is not a reason to forget it.
  const wait = createLock(async () => true, async () => Promise.reject(new ApiError(429, 'Wait 30 seconds.', 'wait')), () => old.device)
  await expect(wait.with(async () => {})).rejects.toThrow('Wait')
  expect(old.kept.size).toBe(1)
})

test('a browser never keeps the PIN', async () => {
  let wrote = false
  await keepPin('2468', { ...browserPlatform(), keys: { get: async () => null, set: async () => void (wrote = true), remove: async () => {} } })
  expect(wrote).toBe(false)
})

test('a copied value leaves the clipboard, but nothing copied since does', async () => {
  let held = ''
  const board = { readText: async () => held, writeText: async (text: string) => void (held = text) }
  await copyForAMinute('a-value', board, 5)
  expect(held).toBe('a-value')
  await Bun.sleep(30)
  expect(held).toBe('')
  await copyForAMinute('a-value', board, 5)
  held = 'a recipe'
  await Bun.sleep(30)
  expect(held).toBe('a recipe')
})

test('the suggestion fills the form, but the switches are the person’s', () => {
  const request = { id: 'c1', conversationId: 'chat', projectId: 'p1', scope: 'project', name: 'A_KEY', label: '', kind: 'bearer', host: '', header: 'X-Api-Key', prefix: '', username: '', note: 'For it.', withoutAsking: true, env: false } as const
  expect(fieldsOf(draftFor(request))).toEqual({ scope: 'project', scopeId: 'p1', name: 'A_KEY', label: '', kind: 'bearer', host: '', header: 'X-Api-Key', prefix: '', username: '', note: 'For it.', env: true, withoutAsking: false })
  expect(draftFor({ ...request, scope: 'chat', projectId: null }).place).toBe('chat:chat')
  for (const [scope, id] of [['all', ''], ['chat', 'a:b'], ['project', 'p']] as const) expect(placeOf(placeKey(scope, id))).toEqual({ scope, scopeId: id })
  expect(draftOf({ ...fieldsOf(draftFor(request)), id: 's', kind: 'value', header: '', prefix: '', createdAt: 1, updatedAt: 1, usedAt: null })).toMatchObject({ header: 'Authorization', prefix: 'Bearer' })
})
