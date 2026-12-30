import { Check, ChevronDown, Folder, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { useConversations, useProjects } from '../lib/api'
import { cx } from '../lib/cx'
import { isTouch } from '../lib/phoneLayout'
import { projectsByActivity } from '../lib/projects'
import { useProjectDialogs } from './ProjectDialogs'
import { Popover } from './ui'

const row = 'flex w-full items-center gap-2.5 rounded-tile px-2.5 py-2 text-left text-[13.5px] transition-colors hover:bg-surface-2'

/** The project a new chat starts in. It lives in the address; the chat, and so its text, stays the same. */
export function ProjectPicker({ value }: { value: string | null }) {
  const navigate = useNavigate()
  const { state } = useLocation()
  const { create } = useProjectDialogs()
  const { data } = useProjects()
  const conversations = useConversations().data?.items ?? []
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => !ref.current?.contains(event.target as Node) && setOpen(false)
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      // The option it was on goes away with the list.
      if (ref.current?.contains(document.activeElement)) ref.current.querySelector('button')?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const current = data?.items.find((project) => project.id === value)
  const gone = Boolean(value && data && !current)
  const label = current?.name ?? (gone ? 'Deleted project' : value ? 'Project' : 'No project')
  const choose = (id: string | null, created = false) => {
    setOpen(false)
    navigate(id ? `/?project=${id}` : '/', { replace: true, state })
    // Back to writing, unless the person is already somewhere else. By touch it would raise the keyboard.
    if (isTouch()) return
    window.setTimeout(() => {
      const at = document.activeElement
      if (created || at === document.body || ref.current?.contains(at)) window.dispatchEvent(new Event('sircode:focus-composer'))
    }, 60)
  }
  const step = (event: ReactKeyboardEvent) => {
    if (!open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const options = [...(ref.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    const at = options.indexOf(document.activeElement as HTMLElement)
    options[event.key === 'ArrowDown' ? Math.min(at + 1, options.length - 1) : Math.max(at - 1, 0)]?.focus()
  }
  return (
    <div ref={ref} onKeyDown={step} className="relative mb-1.5 flex">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Project: ${label}`}
        title={current?.path || 'The project this chat starts in'}
        onClick={() => setOpen((shown) => !shown)}
        className={cx('flex h-7 max-w-full items-center gap-1.5 rounded-control px-2 text-[12.5px] font-medium transition-colors hover:bg-surface-2 hover:text-fg', gone ? 'text-warning' : 'text-muted')}
      >
        <Folder className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown className="size-3 shrink-0 text-faint" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} role="group" aria-label="Project" className="absolute bottom-full left-0 z-40 mb-2 w-[300px] max-w-[calc(100vw-2rem)] rounded-[14px] bg-surface p-1 shadow-pop">
        <ul role="listbox" aria-label="Project" className="scrollbar-thin max-h-[min(320px,40vh)] overflow-y-auto">
          {[null, ...projectsByActivity(data?.items ?? [], conversations)].map((project) => (
            <li key={project?.id ?? ''} role="none">
              <button type="button" role="option" aria-selected={(project?.id ?? null) === value} onClick={() => choose(project?.id ?? null)} className={row}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{project?.name ?? 'No project'}</span>
                  {project?.path && <span className="block truncate font-mono text-[11.5px] text-faint">{project.path}</span>}
                </span>
                {(project?.id ?? null) === value && <Check className="size-4 shrink-0 text-fg" />}
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-1 border-t border-line/70 pt-1">
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              create({ then: (project) => choose(project.id, true) })
            }}
            className={row}
          >
            <Plus className="size-4 text-faint" />
            New project…
          </button>
        </div>
      </Popover>
    </div>
  )
}
