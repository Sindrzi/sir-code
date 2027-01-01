import { ArrowDown, ArrowUp, Brain, Check, Clock3, GripVertical, Pause, Pencil, Play, X } from 'lucide-react'
import { useState } from 'react'

import { DEFAULT_EFFORT, effortLabel, parseProviderModelId, type ApprovalMode } from '../../shared/config'
import { splitPrompt, type PromptSettings } from '../../shared/queuedPrompt'
import { useModels } from '../lib/api'
import { bareModelName } from '../lib/modelGroups'
import { cx } from '../lib/cx'
import { plainMentions } from '../../shared/mentions'
import type { QueuedMessage } from '../lib/queuedMessages'

const MODE_NAME: Record<ApprovalMode, string> = { ask: 'Ask', auto: 'Guarded', all: 'Auto', plan: 'Plan' }
const CHIP = 'inline-flex h-[18px] min-w-0 items-center gap-1 rounded-[5px] border border-line bg-bg px-1.5 text-[10.5px] font-medium text-muted'

/** What a prompt goes with, in one line, so nobody has to open it to see. */
function PromptChips({ model, effort, mode }: PromptSettings) {
  const { data } = useModels()
  const info = data?.items.find((item) => item.id === model)
  if (!model && !effort && !mode) return null
  const thinks = effort ?? (model && info?.efforts.length ? DEFAULT_EFFORT : undefined)
  return (
    <div className="mb-1 flex flex-wrap items-center gap-1" aria-label="Sent with">
      {model && (
        <span title={model} className={cx(CHIP, 'text-fg')}>
          <span className="truncate">{info?.name ?? parseProviderModelId(model)?.model ?? bareModelName(model) ?? model}</span>
        </span>
      )}
      {thinks && (
        <span title="Thinking effort" className={CHIP}>
          <Brain className="size-2.5 shrink-0" />
          {thinks === DEFAULT_EFFORT ? 'Default' : effortLabel(thinks)}
        </span>
      )}
      {mode && (
        <span title="Permissions" className={CHIP}>
          {MODE_NAME[mode]}
        </span>
      )}
    </div>
  )
}

/** Its text as the row shows it, without the lines the chips stand for. */
const shownText = (content: string): string => {
  const text = plainMentions(splitPrompt(content).text)
  return text.length > 240 ? `${text.slice(0, 240)}…` : text
}

/**
 * Messages typed while a reply is running. Enter adds to the queue; it drains
 * one at a time when the reply finishes. Items can be edited, reordered
 * (buttons or drag) or removed before they are sent.
 */
export function MessageQueue({
  items,
  busy,
  paused,
  onResume,
  onEdit,
  onRemove,
  onMove,
  onReorder,
}: {
  items: QueuedMessage[]
  busy: boolean
  /** A stop or a failed send is holding the queue until the person resumes it. */
  paused?: boolean
  onResume?: () => void
  /** False when it was refused: the editor then stays open. */
  onEdit: (id: string, content: string) => Promise<boolean>
  onRemove: (id: string) => void
  onMove: (id: string, direction: -1 | 1) => void
  onReorder: (from: string, to: string) => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [dragOver, setDragOver] = useState<string | null>(null)
  if (!items.length) return null

  const startEdit = (item: QueuedMessage) => {
    setEditing(item.id)
    setDraft(item.content)
  }
  const saveEdit = async () => {
    if (!editing) return
    const text = draft.trim()
    if (!text) return
    if (await onEdit(editing, text)) setEditing((now) => (now === editing ? null : now))
  }
  const cancelEdit = () => {
    setEditing(null)
    setDraft('')
  }

  return (
    <section aria-label="Queued messages" className="mb-2 overflow-hidden rounded-card border border-line bg-surface shadow-card">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        {paused ? <Pause className="size-3.5 shrink-0 text-faint" /> : <Clock3 className="size-3.5 shrink-0 text-faint" />}
        <h2 className="text-[12.5px] font-semibold">Queued</h2>
        <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[10.5px] tabular-nums text-muted">{items.length}</span>
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-faint">
          {paused ? 'Paused after a stop or a failed send' : busy ? 'Sends when the current reply finishes' : 'Sending next…'}
        </span>
        {paused && onResume && (
          <button
            type="button"
            onClick={onResume}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[7px] bg-fg px-2 text-[11px] font-medium text-bg"
          >
            <Play className="size-2.5 fill-current" /> Resume
          </button>
        )}
      </div>
      <ul className="scrollbar-thin max-h-52 divide-y divide-line overflow-y-auto">
        {items.map((item, index) => (
          <li
            key={item.id}
            draggable={editing !== item.id}
            onDragStart={(event) => {
              event.dataTransfer.setData('text/plain', item.id)
              event.dataTransfer.effectAllowed = 'move'
            }}
            onDragOver={(event) => {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              setDragOver(item.id)
            }}
            onDragLeave={() => setDragOver((current) => (current === item.id ? null : current))}
            onDrop={(event) => {
              event.preventDefault()
              setDragOver(null)
              const from = event.dataTransfer.getData('text/plain')
              if (from && from !== item.id) onReorder(from, item.id)
            }}
            className={cx('group/q flex items-start gap-2 px-3 py-2 transition-colors max-md:flex-wrap max-md:pb-0', dragOver === item.id && 'bg-surface-2')}
          >
            <GripVertical className="mt-0.5 size-3.5 shrink-0 cursor-grab text-faint opacity-50 max-md:hidden group-hover/q:opacity-100" aria-hidden />
            <span className="mt-0.5 w-4 shrink-0 text-right font-mono text-[10.5px] tabular-nums text-faint">{index + 1}</span>
            {editing === item.id ? (
              <div className="min-w-0 flex-1">
                <textarea
                  autoFocus
                  rows={Math.min(8, Math.max(2, draft.split('\n').length))}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onFocus={(event) => event.currentTarget.setSelectionRange(draft.length, draft.length)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      void saveEdit()
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      cancelEdit()
                    }
                  }}
                  aria-label="Edit queued message"
                  className="scrollbar-thin block w-full resize-none rounded-[8px] border border-line-strong bg-bg px-2 py-1.5 text-[12.5px] leading-relaxed text-fg transition-[border-color,box-shadow] focus:border-accent/60 focus:outline-none focus:ring-[3px] focus:ring-accent/15"
                />
                <div className="mt-1 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void saveEdit()}
                    disabled={!draft.trim()}
                    className="inline-flex h-6 items-center gap-1 rounded-[7px] bg-fg px-2 text-[11px] font-medium text-bg disabled:opacity-40"
                  >
                    <Check className="size-3" />
                    Save
                  </button>
                  <button type="button" onClick={cancelEdit} className="h-6 rounded-[7px] px-2 text-[11px] text-muted hover:bg-surface-2 hover:text-fg">
                    Cancel
                  </button>
                  <span className="ml-auto text-[10.5px] text-faint max-md:hidden">Enter saves · Esc cancels</span>
                </div>
              </div>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <PromptChips {...splitPrompt(item.content)} />
                  <p className="whitespace-pre-wrap break-words max-md:text-[14px] text-[12.5px] leading-relaxed text-muted">{shownText(item.content)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-0.5 max-md:w-full max-md:justify-end">
                  <button
                    type="button"
                    onClick={() => onMove(item.id, -1)}
                    disabled={index === 0}
                    aria-label="Move queued message up"
                    className="grid size-6 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-25"
                  >
                    <ArrowUp className="size-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onMove(item.id, 1)}
                    disabled={index === items.length - 1}
                    aria-label="Move queued message down"
                    className="grid size-6 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-25"
                  >
                    <ArrowDown className="size-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => startEdit(item)}
                    aria-label="Edit queued message"
                    className="grid size-6 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
                  >
                    <Pencil className="size-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(item.id)}
                    aria-label="Remove queued message"
                    className="grid size-6 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-danger"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
