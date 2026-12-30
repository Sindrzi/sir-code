import { expect, test } from 'bun:test'

import { arrived, clientIdFor, giveUpClientId, settleClientId } from '../src/app/lib/clientIds'
import { composerOpened, dropWords, joinWords, keepWords, returnWords, withoutWords, wordsFor } from '../src/app/lib/returnedWords'

test('the same words said twice are two messages while the first is on its way', () => {
  const first = clientIdFor('a', 'continue')
  const second = clientIdFor('a', 'continue')
  expect(second).not.toBe(first)
  // Only the one that was given up on is sent again under its name.
  settleClientId(first)
  giveUpClientId(second)
  expect(clientIdFor('a', ' continue ')).toBe(second)
  expect(clientIdFor('a', 'continue')).not.toBe(second)
})

test('words that did arrive are told once', () => {
  const id = clientIdFor('b', 'hello')
  expect(arrived([{ clientId: id }])).toEqual([])
  giveUpClientId(id)
  expect(arrived([{ clientId: id }])).toEqual(['hello'])
  expect(arrived([{ clientId: id }])).toEqual([])
})

test('words that did not get through wait in the chat they were written in', () => {
  keepWords('a', 'one')
  keepWords(undefined, 'new')
  expect([wordsFor('a'), wordsFor('b'), wordsFor(undefined)]).toEqual(['one', '', 'new'])
  keepWords('a', 'zero')
  expect(wordsFor('a')).toBe('zero\n\none')
  dropWords('a')
  expect(wordsFor('a')).toBe('')
})

test('they stand before what was typed meanwhile, and leave again when they had arrived', () => {
  expect(joinWords('one', 'one')).toBe('one')
  expect(withoutWords('one', joinWords('one', 'typed'))).toBe('typed')
  expect(withoutWords('one', 'one')).toBe('')
  expect(withoutWords('one', 'other')).toBe('other')
})

test('they go into the composer that is open by then, also a new one for the same chat', () => {
  const got: string[] = []
  composerOpened('r', (text) => got.push(`first ${text}`))()
  const close = composerOpened('r', (text) => got.push(text))
  returnWords('r', 'one')
  returnWords('other', 'two')
  expect([got, wordsFor('r'), wordsFor('other')]).toEqual([['one'], '', 'two'])
  close()
  returnWords('r', 'three')
  expect([got, wordsFor('r')]).toEqual([['one'], 'three'])
})
