import { expect, test } from 'bun:test'

import { boxButtons, composerMode, factFromPrompt, historyStep, shellMessage, typedText } from '../src/app/lib/composerKeys'
import { parseSlashCommand } from '../src/shared/commands'

test('a leading ! or # switches the composer, and only there', () => {
  expect(composerMode('!git status')).toBe('shell')
  expect(composerMode('!')).toBe('shell')
  expect(composerMode(' !git status')).toBe('message')
  expect(composerMode('# likes tea')).toBe('memory')
  expect(composerMode('#')).toBe('memory')
  // Markdown keeps working: a subheading or several lines is a message.
  expect(composerMode('## Title')).toBe('message')
  expect(composerMode('# Title\nBody')).toBe('message')
  expect(composerMode('#1 is broken')).toBe('message')
  expect(composerMode('hello')).toBe('message')
})

test('Stop is there while a reply runs and while the judge of a goal thinks', () => {
  const idle = { busy: false, judging: false, canSend: false, isEmpty: true, queuePaused: false, hasVoice: true }
  expect(boxButtons(idle)).toEqual({ stop: false, main: 'voice' })
  expect(boxButtons({ ...idle, canSend: true, isEmpty: false })).toEqual({ stop: false, main: 'send' })
  expect(boxButtons({ ...idle, queuePaused: true })).toEqual({ stop: false, main: 'resume' })
  expect(boxButtons({ ...idle, hasVoice: false })).toEqual({ stop: false, main: 'send' })
  for (const works of [{ busy: true }, { judging: true }]) {
    expect(boxButtons({ ...idle, ...works })).toEqual({ stop: true, main: null })
    expect(boxButtons({ ...idle, ...works, canSend: true, isEmpty: false })).toEqual({ stop: true, main: 'send' })
  }
  // A paused queue goes on when the person says so, unless a reply runs.
  expect(boxButtons({ ...idle, queuePaused: true, judging: true })).toEqual({ stop: true, main: 'resume' })
  expect(boxButtons({ ...idle, queuePaused: true, busy: true })).toEqual({ stop: true, main: null })
})

test('a memory line becomes a topic and a value', () => {
  expect(factFromPrompt('# coffee: black, no sugar')).toEqual({ topic: 'coffee', value: 'black, no sugar' })
  expect(factFromPrompt('# I always deploy on Friday mornings')).toEqual({ topic: 'I always deploy on Friday…', value: 'I always deploy on Friday mornings' })
  expect(factFromPrompt('# see https://example.com/a')).toEqual({ topic: 'see https://example.com/a', value: 'see https://example.com/a' })
  expect(factFromPrompt('#  ')).toBeNull()
})

test('history walks back and forward and returns to an empty box', () => {
  const list = ['first', 'second', 'third']
  expect(historyStep(list, null, -1)).toEqual({ index: 2, value: 'third' })
  expect(historyStep(list, 2, -1)).toEqual({ index: 1, value: 'second' })
  expect(historyStep(list, 0, -1)).toEqual({ index: 0, value: 'first' })
  expect(historyStep(list, 1, 1)).toEqual({ index: 2, value: 'third' })
  expect(historyStep(list, 2, 1)).toEqual({ index: null, value: '' })
  expect(historyStep(list, null, 1)).toBeNull()
  expect(historyStep([], null, -1)).toBeNull()
})

test('history recalls what was typed, not the attachments', () => {
  expect(typedText('Fix this\n\nAttached file: a.txt (3 B)\n```\nabc\n```')).toBe('Fix this')
  expect(typedText('Attached image: a.png (3 B)')).toBe('')
  expect(typedText('Plain')).toBe('Plain')
})

test('shell output is quoted safely and cut to fit a message', () => {
  const text = shellMessage('cat a.md', '```js\n1\n```', 8_000)
  expect(text).toContain('`cat a.md`')
  expect(text).toContain('````\n```js')
  const long = shellMessage('yes', `start${'y'.repeat(20_000)}end`, 8_000)
  expect(long.length).toBeLessThanOrEqual(8_000)
  expect(long).toContain('start')
  expect(long).toContain('end')
})

test('/context is a command', () => {
  expect(parseSlashCommand('/context')?.command.name).toBe('context')
})
