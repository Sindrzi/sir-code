// The plan the model keeps while it works: a short checklist the app shows
// above the composer, so a long task has visible progress instead of a wall of
// narration in the answer.

import type { TodoItem } from '../shared/types'

/** How many steps a plan may hold. */
export const MAX_TODOS = 20

export type TodoStatus = TodoItem['status']

const known = (value: unknown): TodoStatus => {
  if (value === 'done' || value === 'completed' || value === 'complete') return 'done'
  if (value === 'in_progress' || value === 'in-progress' || value === 'active' || value === 'doing') return 'in_progress'
  return 'pending'
}

/** Reads the tool's input into steps, or null when there is nothing usable. */
export function parseTodos(input: unknown): TodoItem[] | null {
  const record = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
  const list = Array.isArray(record.todos) ? record.todos : Array.isArray(input) ? input : []
  const todos: TodoItem[] = []
  for (const raw of list.slice(0, MAX_TODOS)) {
    const entry = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
    const text = typeof entry?.text === 'string' ? entry.text : typeof entry?.content === 'string' ? entry.content : typeof raw === 'string' ? raw : ''
    const cleaned = text.replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!cleaned) continue
    todos.push({ text: cleaned, status: known(entry?.status) })
  }
  return todos.length ? todos : null
}

/** What the model reads back: the plan as it now stands. */
export function todosForModel(todos: TodoItem[]): string {
  const done = todos.filter((todo) => todo.status === 'done').length
  const lines = todos.map((todo) => {
    const mark = todo.status === 'done' ? '[x]' : todo.status === 'in_progress' ? '[~]' : '[ ]'
    return `${mark} ${todo.text}`
  })
  return [`Plan updated — ${done} of ${todos.length} done.`, ...lines, '', 'Keep it current as the work moves; the person sees it above the composer.'].join('\n')
}
