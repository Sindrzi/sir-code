import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { FileChanges } from '../src/app/components/UndoChanges'
import { actionLabel, lastUndoable, UNKEPT, undoOutcome, whyNot } from '../src/app/lib/checkpoints'
import { undoMark, type CheckpointEntry, type CheckpointFile } from '../src/shared/checkpoints'
import { parseSlashCommand } from '../src/shared/commands'

const file = (name: string, more: Partial<CheckpointFile> = {}): CheckpointFile => ({ path: `/r/${name}`, name, action: 'write', status: 'ok', now: 'x', ...more })
const entry = (messageId: string, more: Partial<CheckpointEntry> = {}): CheckpointEntry => ({ messageId, kind: 'reply', at: 1, files: 1, undone: false, ...more })

test('/undo opens the last reply whose changes still stand', () => {
  expect(parseSlashCommand('/undo')?.command.name).toBe('undo')
  expect(lastUndoable([entry('a'), entry('b'), entry('c', { undone: true, undoId: 'undo-1' }), entry('undo-1', { kind: 'undo' })])?.messageId).toBe('b')
  expect(lastUndoable([entry('undo-1', { kind: 'undo' })])).toBeNull()
})

test('the outcome says what was done and what was left, and why', () => {
  const result = (done: CheckpointFile[], left: CheckpointFile[]) => ({ messageId: 'm', undoId: 'u', done, left })
  expect(undoOutcome(result([file('a')], []), false)).toEqual({ text: 'Undid the changes to 1 file.', tone: 'neutral' })
  expect(undoOutcome(result([file('a'), file('b')], []), true).text).toBe('Put back the changes to 2 files.')
  const partly = undoOutcome(result([file('a')], [file('b', { error: 'Another program has it open, or it is read-only.' })]), false)
  expect(partly).toEqual({ text: 'Undid the changes to 1 file. b was left alone: Another program has it open, or it is read-only.', tone: 'neutral' })
  expect(undoOutcome(result([], [file('b', { status: 'unavailable', reason: 'too_big' })]), false)).toMatchObject({ tone: 'danger', text: expect.stringContaining('Over 5 MB') })
})

test('rows and marks are plain words', () => {
  expect([file('a'), file('b', { action: 'delete' }), file('c', { action: 'create' }), file('d', { action: 'create', folder: true })].map(actionLabel)).toEqual(['Change back', 'Delete', 'Bring back', 'Create'])
  expect(whyNot(file('a'))).toBe('')
  expect(undoMark('reply', ['a', 'b', 'c'].map((name) => ({ name })))).toBe('Undid the changes to a, b, c')
  expect(undoMark('undo', ['a', 'b', 'c', 'd'].map((name) => ({ name })))).toBe('Put back the changes to a, b and 2 more')
})

test('a reply whose commands were not kept says so, and offers no undo of it', () => {
  const line = (more: Partial<CheckpointEntry>) => renderToStaticMarkup(createElement(FileChanges, { entry: entry('a', more), onOpen: () => {} }))
  expect(line({ files: 0, unkept: 'large' })).toContain(UNKEPT.large)
  expect(line({ files: 0, unkept: 'large' })).not.toContain('<button')
  expect(line({ files: 2, unkept: 'large' })).toContain('Undo changes')
  expect(line({ files: 2, unkept: 'slow' })).toContain('took too long')
  expect(lastUndoable([entry('a'), entry('b', { files: 0, unkept: 'large' })])?.messageId).toBe('a')
})
