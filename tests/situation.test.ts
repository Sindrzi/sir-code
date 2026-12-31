import { expect, test } from 'bun:test'

import { situationPrompt } from '../src/worker/situation'

const client = { now: '2026-12-31T12:00:00Z', timezone: 'Europe/Warsaw', locale: 'pl-PL', languages: ['pl-PL', 'en-US'] }
const network = { city: 'Gdansk', country: 'PL', postalCode: '80-001' }

test('the model is told which model it is', () => {
  expect(situationPrompt(client, network, '', { model: 'Big One (big-1)' })).toContain('You are the model Big One (big-1).')
})

test('with location sharing off nothing says where the person is', () => {
  expect(situationPrompt(client, network)).toContain('Gdansk')
  const hidden = situationPrompt(client, network, '', { shareLocation: false })
  for (const word of ['Warsaw', 'Gdansk', 'Poland', 'Polska', 'PL', '80-001', 'US']) expect(hidden).not.toContain(word)
  expect(hidden).toContain('13:00:00')
  expect(hidden).toContain('Language: pl, en.')
})
