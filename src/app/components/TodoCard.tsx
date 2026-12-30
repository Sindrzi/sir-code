import { Check, ChevronDown, Circle, ListChecks, Loader2 } from 'lucide-react'
import { useState } from 'react'

import type { TodoItem } from '../../shared/types'
import { cx } from '../lib/cx'

/**
 * The plan the model keeps while it works, shown above the composer while the
 * reply runs. Folded to one line ("Plan 1/3 · current step") so it never
 * pushes the conversation away; a click opens the whole checklist.
 */
export function TodoCard({ todos }: { todos: TodoItem[] }) {
  const [open, setOpen] = useState(false)
  if (!todos.length) return null
  const done = todos.filter((todo) => todo.status === 'done').length
  const share = Math.round((done / todos.length) * 100)
  const current = todos.find((todo) => todo.status === 'in_progress') ?? todos.find((todo) => todo.status !== 'done')
  return (
    <div className="mb-2 overflow-hidden rounded-card border border-line bg-surface shadow-card">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3.5 py-2 text-left transition-colors hover:bg-surface-2"
      >
        <ListChecks className="size-4 shrink-0 text-muted" />
        <span className="shrink-0 text-[12.5px] font-medium">Plan</span>
        <span className="shrink-0 font-mono text-[11.5px] text-faint">
          {done}/{todos.length}
        </span>
        {!open && current && <span className="min-w-0 truncate text-[12.5px] text-muted">· {current.text}</span>}
        <span className="min-w-0 flex-1" />
        <ChevronDown className={cx('size-3.5 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
      </button>
      <div className="h-0.5 bg-surface-2">
        <div className="h-full bg-fg/50 transition-[width] duration-300" style={{ width: `${share}%` }} />
      </div>
      {open && (
        <ol className="scrollbar-thin max-h-[240px] space-y-1.5 overflow-y-auto px-3.5 py-2.5">
          {todos.map((todo, index) => (
            <li key={`${index}-${todo.text}`} className="flex items-start gap-2">
              {todo.status === 'done' ? (
                <Check className="mt-0.5 size-3.5 shrink-0 text-success" strokeWidth={2.5} />
              ) : todo.status === 'in_progress' ? (
                <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-fg" />
              ) : (
                <Circle className="mt-0.5 size-3.5 shrink-0 text-faint" />
              )}
              <span
                className={cx(
                  'min-w-0 flex-1 text-[12.5px] leading-snug',
                  todo.status === 'done' ? 'text-faint line-through' : todo.status === 'in_progress' ? 'font-medium text-fg' : 'text-muted',
                )}
              >
                {todo.text}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
