import { Check, Hand, ListChecks, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { worksAlone, type ApprovalMode } from '../../shared/config'
import { cx } from '../lib/cx'
import { useNeverAuto } from '../remote/session'
import { Popover } from './ui'
import { ShieldAlertIcon } from './ApprovalCard'

/** The same warning colour the approval card uses, so the two read as one control. */
const WARNING = 'text-warning'

const APPROVAL_OPTIONS = [
  {
    id: 'ask' as const,
    name: 'Ask before risky tools',
    description: 'Writes, deletes and commands wait for your OK.',
    Icon: Hand,
  },
  {
    id: 'auto' as const,
    name: 'Guarded',
    description: 'Tools run straight away, also outside the chat’s folder. Still asks about secrets not marked for it, your ask rules and a few more.',
    Icon: ShieldCheck,
  },
  {
    id: 'all' as const,
    name: 'Auto mode',
    description: 'Never asks: every tool, command and secret. Only your block rules still stop it.',
    Icon: ShieldAlertIcon,
  },
  {
    id: 'plan' as const,
    name: 'Plan',
    description: 'Reads and researches, then shows you a plan. Changes nothing.',
    Icon: ListChecks,
  },
]

/** The tooltip. Only Plan leaves a running reply alone, and only Auto leaves the chat's folder, so they say so. */
export const pickerHint = ({ id, name }: { id: ApprovalMode; name: string }) =>
  `${name} (Shift+Tab)${id === 'plan' ? '. Counts from your next message; a reply that runs goes on as it was.' : id === 'auto' || id === 'all' ? '. Also outside the chat’s folder.' : ''}`

/** Those this device may use; `ask` is the first and stands in for one it may not. */
export function useApprovalOptions() {
  const neverAuto = useNeverAuto()
  return neverAuto ? APPROVAL_OPTIONS.filter((option) => !worksAlone(option.id)) : APPROVAL_OPTIONS
}

/**
 * How this chat treats dangerous tools: ask first (the default), let them
 * through, or only plan. Ask and Auto count at once, also for a reply that runs. A hand, a warning shield or a list; plan mode also says
 * its name, because in it nothing gets done.
 */
export function ApprovalPicker({
  value,
  onChange,
  disabled,
}: {
  value: ApprovalMode
  onChange: (mode: ApprovalMode) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const options = useApprovalOptions()
  const current = options.find((option) => option.id === value) ?? APPROVAL_OPTIONS[0]
  const Icon = current.Icon

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Tool permissions: ${current.name}`}
        title={pickerHint(current)}
        onClick={() => setOpen((v) => !v)}
        className={cx(
          'flex h-8 items-center justify-center rounded-full transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40',
          current.id === 'plan' ? 'gap-1.5 bg-surface-2 px-2.5 text-[12.5px] font-medium text-fg' : 'w-8 text-muted',
        )}
      >
        <Icon className={cx('size-4', current.id === 'all' && WARNING)} />
        {current.id === 'plan' && 'Plan'}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} role="listbox" aria-label="Tool permissions" className="absolute bottom-full left-0 z-40 mb-2 w-[300px] max-w-[calc(100vw-2rem)] rounded-[14px] bg-surface p-1 shadow-pop">
        <ul role="none">
          {options.map((option) => (
            <li key={option.id} role="none">
              <button
                type="button"
                role="option"
                aria-selected={option.id === current.id}
                onClick={() => {
                  onChange(option.id)
                  setOpen(false)
                }}
                className="flex w-full items-start gap-2.5 rounded-tile px-2.5 py-2 text-left transition-colors hover:bg-surface-2"
              >
                <option.Icon className={cx('mt-0.5 size-4 shrink-0', option.id === 'all' ? WARNING : option.id === current.id ? 'text-fg' : 'text-faint')} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium">{option.name}</span>
                  <span className="block text-[12px] leading-snug text-faint">{option.description}</span>
                </span>
                {option.id === current.id && <Check className="mt-0.5 size-4 shrink-0 text-fg" />}
              </button>
            </li>
          ))}
        </ul>
      </Popover>
    </div>
  )
}

/** Said above the message box when the running reply works in another mode than the one shown there. */
export function ReplyMode({ mode, onChange }: { mode: 'ask' | 'auto' | 'all'; onChange: () => void }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-line bg-surface px-3 py-2 text-[12.5px] text-muted">
      <span className="min-w-0 flex-1">{mode === 'ask' ? 'This reply works in Ask mode and asks before risky tools.' : mode === 'auto' ? 'This reply works in Guarded mode and runs tools without asking.' : 'This reply works in Auto mode and asks about nothing.'}</span>
      <button type="button" onClick={onChange} className="shrink-0 font-medium text-fg underline underline-offset-2 max-md:min-h-11">
        {mode === 'ask' ? 'Stop asking now' : 'Ask from now on'}
      </button>
    </div>
  )
}

/** The mode of the running reply when it is not the one shown beside the message box; null when there is nothing to say. */
export const replyModeToSay = (reply: ApprovalMode | null | undefined, shown: ApprovalMode, justPicked: boolean): 'ask' | 'auto' | 'all' | null =>
  !reply || reply === 'plan' || shown === 'plan' || reply === shown || justPicked ? null : reply
