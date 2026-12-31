// What saving an edited note sends.

import type { MemoryNoteFull } from '../../shared/types'

export type NoteForm = { title: string; description: string; content: string }

/** Only the fields that differ from what was read, and which version that was. */
export function noteChanges(read: MemoryNoteFull, form: NoteForm): Partial<NoteForm> & { id: string; expectedUpdatedAt: number } {
  const changed = (['title', 'description', 'content'] as const).filter((key) => form[key] !== read[key])
  return { id: read.id, expectedUpdatedAt: read.updatedAt, ...Object.fromEntries(changed.map((key) => [key, form[key]])) }
}
