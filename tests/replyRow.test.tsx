import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { AssistantMessage } from '../src/app/components/Message'
import type { ActivityStep } from '../src/shared/types'

const thought = (text: string): ActivityStep => ({ kind: 'thought', text, startedAt: 1, ms: 1 })
const note: ActivityStep = { kind: 'note', text: 'Drafted an answer and is checking it before replying.', startedAt: 1, ms: 0 }
const row = (activity: ActivityStep[], content = '', streaming = true) =>
  renderToStaticMarkup(<AssistantMessage content={content} activity={activity} streaming={streaming} />)

test('a reply that is still being written is never an empty row', () => {
  for (const steps of [[], [note], [thought('One')], [thought('One'), thought('Two')], [note, thought('One')]]) {
    expect(row(steps)).toMatch(/aria-label="Thinking"|>Thinking</)
  }
})

test('a finished answer keeps every thought behind it', () => {
  expect(row([note, thought('One')], 'Hi', false)).toContain('Thought')
  expect(row([thought('One'), thought('Two')], 'Hi', false)).toContain('Thought')
  expect(row([note], 'Hi', false)).not.toContain('Thought')
})
