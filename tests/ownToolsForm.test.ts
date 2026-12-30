import { expect, test } from 'bun:test'

import { draftOfTool, followPath, inputOf, newAction, newerThan, newParameter, readDraft, template } from '../src/app/lib/ownTools'
import { readTool } from '../src/shared/ownTools'

test('both examples are whole tools, and a tool comes back from the form as it went in', () => {
  for (const kind of ['api', 'program'] as const) {
    const read = readDraft(template(kind))
    if ('field' in read) throw new Error(read.text)
    expect(readDraft(draftOfTool({ name: 'x', tool: read.tool, script: read.script }))).toEqual(read)
  }
})

test('what is wrong names its field', () => {
  const api = template('api')
  expect(readDraft({ ...api, name: 'My Tool' })).toMatchObject({ field: 'name' })
  expect(readDraft({ ...api, address: 'http://example.com' })).toMatchObject({ field: 'address' })
  expect(readDraft({ ...api, actions: [api.actions[0], newAction({ name: 'b', description: 'B', path: 'x' })] })).toMatchObject({ field: 'actions.1.path' })
  expect(readDraft({ ...template('program'), timeout: 'soon' })).toMatchObject({ field: 'timeout' })
  expect(readDraft({ ...template('program'), script: ' ' })).toMatchObject({ field: 'script' })
})

test('parameters follow the path', () => {
  let action = followPath(newAction(), '/items/{id}')
  expect(action.parameters).toMatchObject([{ name: 'id', required: true }])
  action = followPath(action, '/items/{item}')
  expect(action.parameters.map((entry) => entry.name)).toEqual(['item'])
  action = { ...action, parameters: [{ ...action.parameters[0], description: 'Which' }, newParameter({ name: 'page', in: 'query' })] }
  // Words the person wrote are not thrown away.
  expect(followPath(action, '/items').parameters.map((entry) => entry.name)).toEqual(['item', 'page'])
})

test('example values become the input the parameters ask for', () => {
  const tool = readTool({ kind: 'program', description: 'x', parameters: [{ name: 'a', type: 'string', required: true }, { name: 'n', type: 'integer' }, { name: 'l', type: 'array' }, { name: 'b', type: 'boolean' }] })
  const parameters = tool.kind === 'program' ? tool.parameters : []
  expect(inputOf(parameters, { a: '12', n: '3', l: '["x"]', b: 'false' })).toEqual({ input: { a: '12', n: 3, l: ['x'], b: false } })
  expect(inputOf(parameters, { a: 'x', n: '' })).toEqual({ input: { a: 'x' } })
  expect(inputOf(parameters, {})).toMatchObject({ field: 'a' })
  expect(inputOf(parameters, { a: 'x', n: '1.5' })).toMatchObject({ field: 'n' })
  expect(inputOf(parameters, { a: 'x', l: '{}' })).toMatchObject({ field: 'l' })
})

test('a dialog notices that its tool is another version now', () => {
  const live = { id: 'user:x', name: 'x', source: 'user' as const, state: 'on' as const, trusted: false, missing: [], digest: 'b', tool: readTool({ kind: 'program', description: 'x' }) }
  expect(newerThan({ digest: 'b' }, live)).toBeNull()
  expect(newerThan({ digest: 'a' }, live)).toBe('changed')
  expect(newerThan({ digest: 'a' }, { ...live, digest: undefined, tool: undefined, state: 'broken' })).toBe('broken')
  expect(newerThan({ digest: 'a' }, undefined)).toBe('gone')
})
