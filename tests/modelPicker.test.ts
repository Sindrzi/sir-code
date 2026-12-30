// What the picker lists and where, and which level goes along to another model.
import { expect, test } from 'bun:test'

import { aboutModel } from '../src/app/components/ModelPicker'
import { carryEffort, commandModelNote, effortStops, listedName, pickerSections, remembered, whyNot } from '../src/app/lib/modelGroups'
import type { ModelInfo } from '../src/shared/types'

const model = (id: string, more: Partial<ModelInfo> = {}): ModelInfo => ({ id, name: id, description: '', available: true, images: false, multiplier: 1, efforts: [], ...more })
const LIST = [
  model('glm-5.4', { name: 'GLM-5.4', isNew: true, efforts: ['low', 'high', 'max'], alwaysThinks: true }),
  model('iceman-free', { name: 'Iceman', free: true }),
  model('p:a/moonshotai/kimi-k3', { name: 'Kimi K3', provider: 'OpenRouter' }),
  model('p:a/z-ai/glm-5.4', { name: 'GLM-5.4', provider: 'OpenRouter' }),
  model('cg:gpt-6-luna', { name: 'GPT-6 Luna', provider: 'ChatGPT', efforts: ['none', 'low', 'high'] }),
]
const shape = (sections: ReturnType<typeof pickerSections>) => sections.map((section) => [section.name, section.models.map((entry) => entry.id)])

test('favourites and last used stand on top, then every provider', () => {
  expect(shape(pickerSections(LIST, { query: '', favourites: ['cg:gpt-6-luna', 'gone'], recent: ['glm-5.4', 'cg:gpt-6-luna'] }))).toEqual([
    ['Favourites', ['cg:gpt-6-luna']],
    ['Last used', ['glm-5.4']],
    ['Built-in', ['glm-5.4', 'iceman-free']],
    ['OpenRouter', ['p:a/moonshotai/kimi-k3', 'p:a/z-ai/glm-5.4']],
    ['ChatGPT', ['cg:gpt-6-luna']],
  ])
  expect(shape(pickerSections(LIST, { query: '', favourites: [], recent: [] }))[0][0]).toBe('Built-in')
})

test('search finds by name, id, provider and sign, all words, and names each model once', () => {
  const find = (query: string) => pickerSections(LIST, { query, favourites: ['glm-5.4'], recent: ['glm-5.4'] }).flatMap((section) => section.models.map((entry) => entry.id))
  expect(find('glm')).toEqual(['glm-5.4', 'p:a/z-ai/glm-5.4'])
  expect(find('GLM openrouter')).toEqual(['p:a/z-ai/glm-5.4'])
  expect(find('moonshot')).toEqual(['p:a/moonshotai/kimi-k3'])
  expect(find('glm 5.4 new')).toEqual(['glm-5.4'])
  expect(find('free')).toEqual(['iceman-free'])
  expect(find('nothing')).toEqual([])
})

test('the newest choice is remembered first, once', () => {
  expect(remembered(['b', 'c'], 'a')).toEqual(['a', 'b', 'c'])
  expect(remembered(['b', 'a', 'c'], 'a')).toEqual(['a', 'b', 'c'])
  expect(remembered(['b', 'c', 'd', 'e'], 'a')).toHaveLength(4)
})

test('another model keeps the level when it takes it, else it is Default', () => {
  expect(carryEffort('high', LIST[0])).toBe('high')
  expect(carryEffort('none', LIST[0])).toBe('default')
  expect(carryEffort('none', LIST[4])).toBe('none')
  expect(carryEffort('default', LIST[0])).toBe('default')
  expect(carryEffort('high', LIST[1])).toBe('default')
  // Before the list arrives nothing changes.
  expect(carryEffort('high', undefined)).toBe('high')
})

test('the slider goes from Off through the levels to Default', () => {
  expect(effortStops(LIST[4])).toEqual(['none', 'low', 'high', 'default'])
  expect(effortStops(LIST[0])).toEqual(['low', 'high', 'max', 'default'])
  expect(effortStops(LIST[1])).toEqual([])
  expect(effortStops(undefined)).toEqual([])
})

test('a model that is not ready does not ask for a key', () => {
  const claude = model('p:c/claude-opus-5-6', { available: false, notReady: 'Not yet.' })
  expect([aboutModel(claude), whyNot(claude)]).toEqual(['Not ready yet', { sign: 'Not ready yet', text: 'Not yet.' }])
  expect(aboutModel(model('glm-5.4', { available: false }))).toBe('Needs an API key')
  expect(whyNot({}).sign).toBe('No API key')
})

test('a plain list says why a model cannot be chosen', () => {
  expect(listedName(model('a', { name: 'A' }))).toBe('A')
  expect(listedName(model('a', { name: 'A', available: false }))).toBe('A (No API key)')
})

test('an own command whose model cannot be used says so', () => {
  const shut = model('glm-5.4', { name: 'GLM 5.4', available: false })
  expect(commandModelNote('glm-5.4', shut, 'a')).toBe('Its model, GLM 5.4, cannot be used, so the model stays. Not available — add an API key in Settings → AI providers.')
  expect(commandModelNote('gone', undefined, 'a')).toBe('Its model, gone, is not here, so the model stays.')
  expect(commandModelNote('b', model('b', { name: 'B' }), 'a')).toBe('It chose the model B.')
  expect(commandModelNote('b', model('b', { name: 'B' }), 'b')).toBe('')
})

test('a price that rises with the prompt says where', () => {
  expect(aboutModel(model('a', { price: { input: 0.1, output: 0.5, dearerAbove: 100_000 } }))).toBe('$0.1 in, $0.5 out, more above 100k')
  expect(aboutModel(model('a', { price: { input: 4, output: 20 } }))).toBe('$4 in, $20 out')
})
