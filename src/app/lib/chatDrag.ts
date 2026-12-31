// Dragging a chat of the sidebar into a project, or out of one.

import { useState, type DragEvent } from 'react'

const CHAT = 'application/x-sircode-chat'
/** A second type says it comes from a project: while dragging, only the types can be read. */
const FROM_PROJECT = 'application/x-sircode-chat-in-project'

type Dragged = { id: string; projectId: string | null }
type Transfer = Pick<DataTransfer, 'types' | 'setData' | 'getData'> & { effectAllowed?: string; dropEffect?: string }

export function dragChat(transfer: Transfer, chat: Dragged) {
  transfer.setData(CHAT, JSON.stringify({ id: chat.id, projectId: chat.projectId }))
  if (chat.projectId) transfer.setData(FROM_PROJECT, '1')
  transfer.effectAllowed = 'all'
}

/** Whether a drop on `target` (null: no project) would move what is being dragged. */
export const takesDrag = (types: readonly string[], target: string | null) => types.includes(target ? CHAT : FROM_PROJECT)

/** The chat to move to `target`, or null when it is there already or it is something else. */
export function droppedChat(transfer: Pick<Transfer, 'getData'>, target: string | null): string | null {
  try {
    const chat = JSON.parse(transfer.getData(CHAT)) as Dragged
    return typeof chat.id === 'string' && (chat.projectId ?? null) !== target ? chat.id : null
  } catch {
    return null
  }
}

/** A place that chats can be dropped on; `over` while one hangs above it. */
export function useChatDrop(target: string | null, move: (id: string) => void) {
  const [over, setOver] = useState(false)
  return {
    over,
    handlers: {
      onDragOver: (event: DragEvent) => {
        if (!takesDrag(event.dataTransfer.types, target)) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
        setOver(true)
      },
      onDragLeave: (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      },
      onDrop: (event: DragEvent) => {
        setOver(false)
        if (!takesDrag(event.dataTransfer.types, target)) return
        event.preventDefault()
        event.stopPropagation()
        const id = droppedChat(event.dataTransfer, target)
        if (id) move(id)
      },
    },
  }
}
