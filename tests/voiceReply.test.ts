import { expect, test } from 'bun:test'

import { createReplyReader, type ReadableTurn } from '../src/app/lib/voiceReply'
import type { Message } from '../src/shared/types'

const message = (id: string, content: string, more: Partial<Message> = {}): Message => ({ id, conversationId: 'c', role: 'assistant', content, model: null, interrupted: false, createdAt: 1000, ...more })
const turn = (text: string, more: Partial<ReadableTurn> = {}): ReadableTurn => ({ key: 't1', assistantMessageId: 'a1', text, activity: [], tools: [], status: 'streaming', ...more })
const note = (text: string) => ({ kind: 'note' as const, text, startedAt: 0, ms: 0 })
const setup = () => {
  let now = 1000
  const reader = createReplyReader('en', () => now)
  return { reader, tick: (ms: number) => (now += ms) }
}

test('old messages stay silent; a streaming reply is read as it grows', () => {
  const { reader } = setup()
  const old = message('old', 'Old answer.')
  expect(reader.observe(null, [old]).say).toEqual([])
  expect(reader.observe(turn('One. Tw'), [old]).say).toEqual(['One.'])
  expect(reader.observe(turn('One. Two. Th'), [old]).say).toEqual(['Two.'])
  // The last words arrive together with the end of the turn.
  const end = reader.observe(null, [old, message('a1', 'One. Two. Three!')])
  expect(end).toMatchObject({ say: ['Three!'], replying: false })
  expect(reader.observe(null, [old, message('a1', 'One. Two. Three!')]).say).toEqual([])
})

test('a reply already half written when voice mode starts is read from here on', () => {
  const { reader } = setup()
  expect(reader.observe(turn('Before. '), []).say).toEqual([])
  expect(reader.observe(turn('Before. After. '), []).say).toEqual(['After.'])
})

test('commentary moved to the timeline is still spoken to its end, once', () => {
  const { reader } = setup()
  reader.observe(null, [])
  expect(reader.observe(turn('I will start a helper. It checks'), []).say).toEqual(['I will start a helper.'])
  expect(reader.observe(turn('', { activity: [note('I will start a helper. It checks the tests')] }), []).say).toEqual(['It checks the tests.'])
  expect(reader.observe(turn('Started. ', { activity: [note('I will start a helper. It checks the tests')] }), []).say).toEqual(['Started.'])
})

test('a reply that woke the chat by itself is read when it appears', () => {
  const { reader, tick } = setup()
  reader.observe(null, [message('old', 'Old.')])
  tick(5000)
  expect(reader.observe(null, [message('old', 'Old.'), message('w1', 'The helper finished. All green.', { createdAt: 6000 })]).say).toEqual(['The helper finished.', 'All green.'])
})

test('older messages loaded later are not read', () => {
  const { reader } = setup()
  reader.observe(null, [])
  expect(reader.observe(null, [message('x', 'From last week.', { createdAt: 10 })]).say).toEqual([])
})

test('after an interruption the tail of the old draft is not read', () => {
  const { reader, tick } = setup()
  reader.observe(null, [])
  reader.observe(turn('First. Seco'), [])
  reader.interrupted()
  expect(reader.observe(turn('First. Second. Third. '), []).say).toEqual([])
  expect(reader.observe(turn(''), []).say).toEqual([])
  expect(reader.observe(turn('New way. '), []).say).toEqual(['New way.'])
  reader.interrupted()
  tick(2000)
  expect(reader.observe(turn('New way. Goes on. '), []).say).toEqual(['Goes on.'])
})

test('a new draft that became commentary within the quiet moment is still heard', () => {
  const { reader } = setup()
  reader.observe(null, [])
  reader.observe(turn('Old draft goes'), [])
  reader.interrupted()
  expect(reader.observe(turn('', { activity: [note('Sure, one moment.')] }), []).say).toEqual(['Sure, one moment.'])
})

test('a stopped reply goes silent', () => {
  const { reader } = setup()
  reader.observe(null, [])
  reader.observe(turn('One. Two is unfin'), [])
  expect(reader.observe(null, [message('a1', 'One. Two is unfin', { interrupted: true })])).toMatchObject({ say: [], stopped: true })
})

test('a finished voice_settings call is reported once', () => {
  const { reader } = setup()
  reader.observe(null, [])
  const tool = (status: 'running' | 'done') => ({ tools: [{ id: 'x', name: 'voice_settings', input: {}, status }] }) as Partial<ReadableTurn>
  expect(reader.observe(turn('', tool('running')), []).settingsChanged).toBe(false)
  expect(reader.observe(turn('', tool('done')), []).settingsChanged).toBe(true)
  expect(reader.observe(turn('Ok. ', tool('done')), []).settingsChanged).toBe(false)
})

test('a reply joined again after a lost connection is not read twice', () => {
  const { reader } = setup()
  reader.observe(null, [])
  const steps = { activity: [note('I will look.')] }
  reader.observe(turn('I will look.'), [])
  expect(reader.observe(turn('One. Two. ', steps), []).say).toEqual(['I will look.', 'One.', 'Two.'])
  reader.observe(null, [])
  // The same reply comes back under another key, replayed from its beginning.
  const again = (text: string, more: Partial<ReadableTurn> = {}) => turn(text, { key: 't2', ...more })
  expect(reader.observe(again('', { assistantMessageId: null, status: 'waiting' }), []).say).toEqual([])
  expect(reader.observe(again('I will look.'), []).say).toEqual([])
  expect(reader.observe(again('One. ', steps), []).say).toEqual([])
  expect(reader.observe(again('One. Two. ', steps), []).say).toEqual([])
  expect(reader.observe(again('One. Two. Three. ', steps), []).say).toEqual(['Three.'])
  expect(reader.observe(null, [message('a1', 'One. Two. Three. Four.')]).say).toEqual(['Four.'])
})

test('the next words arriving together with a note do not repeat it or lose letters', () => {
  const { reader } = setup()
  reader.observe(null, [])
  expect(reader.observe(turn('I will ask a helper. '), []).say).toEqual(['I will ask a helper.'])
  const steps = { activity: [note('I will ask a helper.')] }
  expect(reader.observe(turn('I', steps), []).say).toEqual([])
  expect(reader.observe(turn('Is this better? ', steps), []).say).toEqual(['Is this better?'])
})

test('several notes between two looks are all read, in order', () => {
  const { reader } = setup()
  reader.observe(null, [])
  reader.observe(turn('First I '), [])
  const steps = { activity: [note('First I look.'), note('Then I check.')] }
  expect(reader.observe(turn('Done. ', steps), []).say).toEqual(['First I look.', 'Then I check.', 'Done.'])
})

test('a sentence that was begun is ended whatever becomes of the reply', () => {
  const begun = { text: 'I will look at that,', end: false }
  const over = { text: '', end: true }
  const begin = () => {
    const { reader } = setup()
    reader.observe(null, [])
    expect(reader.observe(turn('I will look at that, then we'), []).say).toEqual([begun])
    return reader
  }
  const failed = begin()
  expect(failed.observe(turn('I will look at that, then we', { status: 'error' }), []).say).toEqual([over])
  expect(failed.observe(turn('I will look at that, then we', { status: 'error' }), []).say).toEqual([])
  const talkedOver = begin()
  talkedOver.interrupted()
  expect(talkedOver.observe(turn('I will look at that, then we go. '), []).say).toEqual([over])
  const another = begin()
  expect(another.observe(turn('', { activity: [note('Something else.')] }), []).say).toEqual([over, 'Something else.'])
})
