// The table of the fields that are paths is whole.
import { expect, test } from 'bun:test'

import { TOOL_PATHS, writtenBy } from '../src/worker/toolPaths'
import { ALL_TOOLS } from '../src/worker/tools'

type Schema = { description?: string; properties?: Record<string, Schema>; items?: Schema }
const fieldsOf = (schema: Schema, before = ''): [string, string][] =>
  Object.entries(schema.properties ?? {}).flatMap(([name, field]) => {
    const list = field.items && !field.items.properties
    return [[`${before}${name}${list ? '[]' : ''}`, field.description ?? field.items?.description ?? ''] as [string, string], ...fieldsOf(field, `${before}${name}.`), ...(field.items ? fieldsOf(field.items, `${before}${name}[].`) : [])]
  })
const LOOKS = /path|file|folder|director|cwd|root|output/i
const SAYS = /\b(?:an?|the|new|current|original) (?:path|file|folder)\b|where to save|folder to|^(?:text|image|audio) files?\b/i

/** Named or described like a path, and none. */
const NO_PATH = new Set([
  // Part of an address, or a place in JSON.
  'create_own_tool.actions[].path', 'update_own_tool.actions[].path', 'create_own_tool.actions[].parameters[].in', 'update_own_tool.actions[].parameters[].in', 'json_query.query', 'transcribe_audio.url',
  // Always in the folder's own .sircode/artifacts.
  'artifact_create.files', 'artifact_create.files[].path', 'artifact_create.files[].content', 'artifact_create.entry', 'artifact_update.path', 'artifact_read.path', 'artifact_delete.path',
  // About a file that another field names.
  'wait_for.until', 'wait_for.every_seconds', 'find_files.pattern', 'edit_lines.edits[].after_line', 'read_skill.section', 'write_file.overwrite', 'download_file.overwrite', 'delete_file.recursive', 'present_plan.plan',
])

test('every field of a tool that is a path is in the table', () => {
  const known = (name: string) => [...(TOOL_PATHS[name]?.reads ?? []), ...(TOOL_PATHS[name]?.writes ?? [])]
  const fields = ALL_TOOLS.flatMap(({ function: { name, parameters } }) => fieldsOf(parameters as Schema).map(([field, says]) => ({ name, field, says })))
  const missing = fields.filter(({ name, field, says }) => (LOOKS.test(field.split('.').at(-1)!) || SAYS.test(says)) && !known(name).includes(field) && !NO_PATH.has(`${name}.${field}`))
  expect(missing.map(({ name, field }) => `${name}.${field}`)).toEqual([])
  // And nothing there that no tool has.
  const real = new Set(fields.map(({ name, field }) => `${name}.${field}`))
  expect(Object.keys(TOOL_PATHS).flatMap((name) => known(name).map((field) => `${name}.${field}`)).filter((each) => !real.has(each))).toEqual([])
})

test('what a call writes to is read from each of its fields', () => {
  expect(writtenBy('move_file', { from: 'a', to: ' b ' })).toEqual(['a', 'b'])
  expect(writtenBy('edit_many', { edits: [{ path: 'a' }, {}] })).toEqual(['a', undefined])
  expect(writtenBy('edit_many', {})).toEqual([undefined])
  expect(writtenBy('generate_image', { prompt: 'x' })).toEqual([])
  expect(writtenBy('read_file', { path: 'a' })).toEqual([])
  expect(writtenBy('constructor', {})).toEqual([])
})
