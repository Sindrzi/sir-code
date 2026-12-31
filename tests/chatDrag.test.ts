import { expect, test } from 'bun:test'

import { dragChat, droppedChat, takesDrag } from '../src/app/lib/chatDrag'

const transfer = () => {
  const data = new Map<string, string>()
  return { get types() { return [...data.keys()] }, setData: (type: string, value: string) => void data.set(type, value), getData: (type: string) => data.get(type) ?? '' }
}

test('a chat can be dropped into a project, and only one from a project can be dropped out', () => {
  const loose = transfer()
  dragChat(loose, { id: 'a', projectId: null })
  expect([takesDrag(loose.types, 'p'), takesDrag(loose.types, null)]).toEqual([true, false])
  expect(droppedChat(loose, 'p')).toBe('a')

  const held = transfer()
  dragChat(held, { id: 'b', projectId: 'p' })
  expect([takesDrag(held.types, 'q'), takesDrag(held.types, null)]).toEqual([true, true])
  expect([droppedChat(held, 'p'), droppedChat(held, 'q'), droppedChat(held, null)]).toEqual([null, 'b', 'b'])
})

test('a file or a link dragged over the list is left alone', () => {
  expect(takesDrag(['Files', 'text/uri-list'], 'p')).toBe(false)
  expect(droppedChat(transfer(), null)).toBeNull()
})
