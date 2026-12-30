import { expect, test } from 'bun:test'
import { pickModel } from '../src/app/lib/modelGroups'
import { DEFAULT_MODEL } from '../src/shared/config'

test('keeps the saved model while it is available', () => {
  expect(pickModel('glm-5.3', [{ id: 'glm-5.3', available: true }])).toBe('glm-5.3')
})
test('a saved model the API no longer lists falls back to the default', () => {
  expect(pickModel('beam-free', [{ id: 'deepseek-v4.1-flash', available: true }, { id: 'glm-5.3', available: true }])).toBe('deepseek-v4.1-flash')
})
test('an unavailable saved model falls back to the first available one when the default is out too', () => {
  expect(pickModel('glm-5.3', [{ id: 'glm-5.3', available: false }, { id: 'subq-savant-1.4-free', available: true }])).toBe('subq-savant-1.4-free')
})
test('no saved model and an unavailable default picks the first available one', () => {
  expect(pickModel(null, [{ id: 'deepseek-v4.1-flash', available: false }, { id: 'glm-5.3', available: true }])).toBe('glm-5.3')
})
test('before the list arrives nothing changes', () => {
  expect(pickModel('x', [])).toBe('x')
  expect(pickModel(null, [])).toBe(DEFAULT_MODEL)
})

import { chatModel, resolveSavedModel } from '../src/app/lib/modelGroups'

test('a model the API no longer lists is replaced for good', () => {
  expect(resolveSavedModel('beam-free', [{ id: 'deepseek-v4.1-flash', available: true }])).toEqual({ use: 'deepseek-v4.1-flash', persist: true })
})
test('a listed model that is only unavailable right now is used around, but not forgotten', () => {
  expect(resolveSavedModel('glm-5.3', [{ id: 'glm-5.3', available: false }, { id: 'subq-savant-1.4-free', available: true }])).toEqual({
    use: 'subq-savant-1.4-free',
    persist: false,
  })
})
test('an available saved model is kept as is', () => {
  expect(resolveSavedModel('glm-5.3', [{ id: 'glm-5.3', available: true }])).toEqual({ use: 'glm-5.3', persist: false })
})
test("an old chat whose model is gone continues on the composer's model", () => {
  expect(chatModel('beam-free', 'deepseek-v4.1-flash', [{ id: 'deepseek-v4.1-flash', available: true }])).toBe('deepseek-v4.1-flash')
})
test("a chat keeps its own model while the API still lists it", () => {
  expect(chatModel('glm-5.3', 'deepseek-v4.1-flash', [{ id: 'glm-5.3', available: false }])).toBe('glm-5.3')
})
test('a new chat, or one before the list arrives, uses what it has', () => {
  expect(chatModel(undefined, 'deepseek-v4.1-flash', [{ id: 'glm-5.3', available: true }])).toBe('deepseek-v4.1-flash')
  expect(chatModel('beam-free', 'deepseek-v4.1-flash', [])).toBe('beam-free')
})

import { missingModel } from '../src/app/lib/modelGroups'
const LISTED = [{ id: 'deepseek-v4.1-flash', available: true }, { id: 'cg:gpt-6-luna', available: true }]
test('a ChatGPT model that is gone stays chosen, for a new chat and an old one, and is not saved over', () => {
  expect(resolveSavedModel('cg:gpt-5.1', LISTED)).toEqual({ use: 'cg:gpt-5.1', persist: false })
  expect(chatModel('cg:gpt-5.1', 'deepseek-v4.1-flash', LISTED)).toBe('cg:gpt-5.1')
})
test('what is said of a missing model names why it is missing', () => {
  const page = (chatgpt: 'off' | 'unread' | 'read') => ({ items: LISTED as never[], chatgpt })
  expect(missingModel('cg:gpt-5.1', page('read'))).toBe('Your ChatGPT account does not have gpt-5.1.')
  expect(missingModel('cg:gpt-5.1', page('unread'))).toContain('could not be read')
  expect(missingModel('cg:gpt-5.1', page('off'))).toContain('not signed in')
  for (const id of ['cg:gpt-6-luna', 'beam-free']) expect(missingModel(id, page('read'))).toBeNull()
  expect(missingModel('cg:gpt-5.1', undefined)).toBeNull()
})
