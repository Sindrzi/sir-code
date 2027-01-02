// The chat's subagents, as the person sees them: a compact list of helpers and
// a read-only view of one session. Their work is controlled by the agent; this
// panel only reports and answers a helper's request for a dangerous tool.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, ChevronRight, Info, Loader2, Pause, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { effortLabel } from '../../shared/config'
import { isOwnTool } from '../../shared/ownTools'
import type { Subagent, SubagentDetail, SubagentMessage, SubagentStatus } from '../../shared/types'
import { ApiError, api } from '../lib/api'
import { cx } from '../lib/cx'
import { tokenLabel } from '../lib/format'
import { byComputer } from '../lib/platform'
import { between } from '../lib/transport'
import { AlwaysAllow } from './AlwaysAllow'
import { secretWords } from './ApprovalCard'
import { CallInput } from './CallInput'
import { CallText, CallValue } from './CallText'
import { isNotice } from '../lib/notices'
import { mayApprove } from '../lib/platform'
import { Markdown } from './Markdown'
import { ReplySpeed } from './ReplySpeed'
import { TaskNoticeCard } from './TaskNoticeCard'

const LABELS: Record<SubagentStatus, string> = {
  running: 'working',
  idle: 'idle',
  stopped: 'stopped',
  error: 'failed',
}

/** The small tiled mark used for every session, coloured by its state. */
function Mark({ status, className }: { status: SubagentStatus; className?: string }) {
  const color =
    status === 'running'
      ? 'bg-info'
      : status === 'error'
        ? 'bg-warning'
        : status === 'stopped'
          ? 'bg-surface-2 ring-1 ring-inset ring-line-strong'
          : 'bg-line-strong'
  return (
    <span aria-hidden className={cx('grid size-4 shrink-0 grid-cols-2 gap-[2px] rounded-[3px] p-[2px]', status === 'running' ? 'bg-info-soft' : 'bg-surface-2', className)}>
      {[0, 1, 2, 3].map((index) => (
        <span key={index} className={cx('rounded-[0.5px]', index === 2 && status === 'running' ? 'opacity-45' : '', color)} />
      ))}
    </span>
  )
}

function StatusText({ status }: { status: SubagentStatus }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 text-[11.5px]',
        status === 'running' ? 'text-info' : status === 'error' ? 'text-warning' : 'text-faint',
      )}
    >
      {status === 'running' && <Loader2 className="size-3 animate-spin" />}
      {status === 'stopped' && <Pause className="size-3" />}
      {status === 'error' && <AlertTriangle className="size-3" />}
      {LABELS[status]}
    </span>
  )
}

function useSubagents(conversationId: string | undefined, busy: boolean) {
  return useQuery({
    queryKey: ['subagents', conversationId],
    queryFn: () => api<{ items: Subagent[] }>(`/subagents?conversationId=${encodeURIComponent(conversationId ?? '')}`),
    enabled: Boolean(conversationId),
    // A helper can start or finish without a message in the parent chat, so the
    // list asks again while anything is moving.
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? []
      return busy || items.some((item) => item.status === 'running' || item.pendingApproval) ? between(2_000) : between(6_000)
    },
    staleTime: 1_000,
  })
}

/**
 * The list above the composer. It stays after the helpers are done: "idle" is
 * a session, not a disappearance.
 */
export function SubagentBar({ conversationId, busy }: { conversationId: string | undefined; busy: boolean }) {
  const { data } = useSubagents(conversationId, busy)
  const [openId, setOpenId] = useState<string | null>(null)
  // A session belongs to one chat: changing chats closes it rather than
  // showing the previous chat's helper over the new one.
  useEffect(() => setOpenId(null), [conversationId])
  // Idle sessions stay saved so the agent can resume them, but they are not
  // the person's worklist: the list shows only helpers that are doing
  // something or need an answer.
  const items = (data?.items ?? []).filter((item) => item.status !== 'idle')
  // The list can disappear when the last helper goes idle, but an open session
  // stays: it is exactly where its result appears.
  if (!items.length && !openId) return null
  const working = items.filter((item) => item.status === 'running').length
  const waiting = items.filter((item) => item.pendingApproval).length
  return (
    <>
      {items.length > 0 && (
      <section aria-label="Subagents" className="mb-2 overflow-hidden rounded-card border border-line bg-surface shadow-card">
        <div className="flex items-center gap-2 px-3 py-2">
          <Mark status={working ? 'running' : 'idle'} />
          <h2 className="text-[12.5px] font-semibold">Subagents</h2>
          <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[10.5px] tabular-nums text-muted">{items.length}</span>
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-faint">
            {working ? `${working} working` : 'No helper is working'}
            {waiting ? ` · ${waiting} waiting for your approval` : ''}
          </span>
        </div>
        <ul className="scrollbar-thin max-h-44 divide-y divide-line overflow-y-auto border-t border-line">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => setOpenId(item.id)}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-surface-2"
              >
                <Mark status={item.status} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-[12.5px] font-medium">{item.title}</span>
                    {item.depth > 1 && <span className="shrink-0 text-[10px] tabular-nums text-faint">L{item.depth}</span>}
                    <StatusText status={item.status} />
                    {item.queued > 0 && (
                      <span className="shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] tabular-nums text-muted">{item.queued} queued</span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-faint">
                    {item.status === 'running' && item.activity ? item.activity : item.task.split('\n')[0]}
                  </span>
                </span>
                {item.pendingApproval && <AlertTriangle className="size-3.5 shrink-0 text-warning" />}
                <ChevronRight className="size-3.5 shrink-0 text-faint" />
              </button>
            </li>
          ))}
        </ul>
      </section>
      )}
      {openId && <SubagentSession id={openId} onClose={() => setOpenId(null)} />}
    </>
  )
}

const relative = (at: number) => {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (seconds < 10) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  return `${Math.round(minutes / 60)}h ago`
}

function Tools({ message }: { message: SubagentMessage }) {
  if (!message.tools?.length) return null
  const counts = new Map<string, number>()
  for (const tool of message.tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1)
  const failed = message.tools.filter((tool) => tool.status === 'error' || tool.status === 'declined').length
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {[...counts.entries()].map(([name, count]) => (
        <span key={name} className="rounded-[6px] bg-surface-2 px-2 py-0.5 text-[11px] text-muted">
          {count}× {name}
        </span>
      ))}
      {failed > 0 && <span className="rounded-[6px] bg-warning-soft px-2 py-0.5 text-[11px] text-warning">{failed} declined or failed</span>}
    </div>
  )
}

export function Approval({ detail, onDecide, deciding }: { detail: SubagentDetail; onDecide: (decision: 'approve' | 'deny') => void; deciding: boolean }) {
  const approval = detail.subagent.pendingApproval
  const [always, setAlways] = useState<string | null>(null)
  if (!approval) return null
  return (
    <div className="mt-4 rounded-card border border-warning/40 bg-warning-soft p-3">
      <div className="flex items-center gap-2">
        <AlertTriangle className="size-4 shrink-0 text-warning" />
        <p className="min-w-0 flex-1 text-[13px] font-medium">
          This subagent wants to run <CallValue className="font-mono text-[12px]">{approval.tool}</CallValue>
        </p>
      </div>
      {approval.detail && <CallText parts={[{ text: approval.detail, prose: !isOwnTool(approval.tool) }]} rows={5} className="mt-2 font-mono text-[12px] max-md:min-h-11" />}
      <CallInput tool={approval.tool} input={approval.input} />
      {approval.secrets && approval.secrets.length > 0 && <p className="mt-2 text-[12.5px] leading-snug [overflow-wrap:anywhere]">{secretWords(approval.tool, approval.secrets)}</p>}
      {approval.auto && <p className="mt-2 text-[12.5px] leading-snug">{approval.auto}</p>}
      {always === approval.id && approval.always && <AlwaysAllow offer={approval.always} onCancel={() => setAlways(null)} onSaved={() => onDecide('approve')} />}
      <div className={always === approval.id ? 'hidden' : 'mt-2 flex flex-wrap justify-end gap-2'}>
        <button
          type="button"
          onClick={() => onDecide('deny')}
          disabled={deciding}
          className="inline-flex h-8 items-center gap-1.5 rounded-tile border border-line bg-surface px-2.5 text-[12.5px] font-medium text-muted transition-colors hover:text-fg disabled:opacity-50"
        >
          <X className="size-3.5" /> Deny
        </button>
        {approval.always && !byComputer() && (
          <button
            type="button"
            onClick={() => setAlways(approval.id)}
            disabled={deciding}
            className="inline-flex h-8 items-center rounded-tile border border-line bg-surface px-2.5 text-[12.5px] font-medium text-muted transition-colors hover:text-fg disabled:opacity-50"
          >
            Always allow…
          </button>
        )}
        <button
          type="button"
          onClick={() => onDecide('approve')}
          disabled={deciding}
          className="inline-flex h-8 items-center gap-1.5 rounded-tile bg-fg px-2.5 text-[12.5px] font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <Check className="size-3.5" /> {deciding ? 'Sending…' : 'Approve'}
        </button>
      </div>
    </div>
  )
}

/** One helper's transcript. It cannot be written in: the agent owns the run. */
function SubagentSession({ id, onClose }: { id: string; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  // The modal is mounted for a while; keep the latest close without making the
  // focus effect run again on every parent render.
  const close = useRef(onClose)
  close.current = onClose
  const query = useQuery({
    queryKey: ['subagent', id],
    queryFn: () => api<SubagentDetail>(`/subagents/${encodeURIComponent(id)}`),
    refetchInterval: (q) => {
      const detail = q.state.data
      return detail?.subagent.status === 'running' || detail?.subagent.pendingApproval ? between(1_500) : between(5_000)
    },
  })
  const detail = query.data
  const decide = useMutation({
    mutationFn: async (decision: 'approve' | 'deny') => {
      const approval = detail?.subagent.pendingApproval
      if (!approval) throw new Error('This request is no longer waiting.')
      if (!(await mayApprove(decision, approval.tool))) return
      await api(`/subagents/${encodeURIComponent(id)}/approvals/${encodeURIComponent(approval.id)}`, { method: 'POST', json: { decision } })
    },
    onSuccess: () => {
      setError('')
      void client.invalidateQueries({ queryKey: ['subagent', id] })
      void client.invalidateQueries({ queryKey: ['subagents'] })
    },
    onError: (cause) => setError(cause instanceof ApiError || cause instanceof Error ? cause.message : 'Could not send that answer.'),
  })

  // Follow new work, and bring an approval into view when it appears at the
  // bottom even if the person had scrolled up to read the transcript.
  useEffect(() => {
    const node = scroller.current
    if (node) node.scrollTop = node.scrollHeight
  }, [detail?.messages.at(-1)?.id, detail?.subagent.status, detail?.subagent.pendingApproval?.id])

  // When the approval card disappears its button takes the focus with it, so
  // bring focus back into the dialog instead of dropping it on the chat.
  useEffect(() => {
    const node = panel.current
    if (!node || node.contains(document.activeElement)) return
    node.querySelector<HTMLButtonElement>('[data-session-close]')?.focus()
  }, [detail?.subagent.status, detail?.subagent.pendingApproval?.id])

  // The session is a modal: focus stays inside it, the chat behind cannot be
  // typed into, and Escape closes it.
  useEffect(() => {
    const node = panel.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    node?.querySelector<HTMLButtonElement>('[data-session-close]')?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close.current()
        return
      }
      if (event.key !== 'Tab' || !node) return
      const focusable = [...node.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((element) => element.offsetParent !== null)
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!node.contains(document.activeElement)) {
        event.preventDefault()
        first.focus()
        return
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    const onFocusIn = (event: FocusEvent) => {
      if (!node || node.contains(event.target as Node)) return
      node.querySelector<HTMLButtonElement>('[data-session-close]')?.focus()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('focusin', onFocusIn)
      document.body.style.overflow = overflow
      previous?.focus()
    }
  }, [])

  // Count only the sessions the person can actually see in the list, plus the
  // one open here. Idle sessions are saved but hidden, so counting them made
  // the header say "5 subagents" with nothing else on screen.
  const siblings = (useSubagents(detail?.subagent.conversationId, false).data?.items ?? []).filter(
    (item) => item.id === id || item.status !== 'idle',
  )
  const position = siblings.findIndex((item) => item.id === id)
  const count = siblings.length

  return createPortal(
    <div ref={panel} role="dialog" aria-modal="true" aria-label="Subagent session" className="below-bar phone-full fixed inset-0 z-[60] flex flex-col bg-bg/95 backdrop-blur-sm">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3 md:px-5">
        <button
          type="button"
          data-session-close
          onClick={onClose}
          className="inline-flex h-8 items-center gap-1.5 rounded-tile px-2 text-[12.5px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <X className="size-3.5" /> Close
        </button>
        <span className="min-w-0 flex-1 truncate text-[12px] text-faint">
          {count > 1 ? `${count} subagents` : 'Subagent'}
          {position >= 0 && count > 1 ? ` · ${position + 1} of ${count}` : ''}
          {detail ? ` / ${detail.subagent.title}` : ''}
        </span>
        {detail && <StatusText status={detail.subagent.status} />}
      </header>

      <div ref={scroller} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[760px] px-4 py-6 md:px-6">
          {query.isError && <p className="text-[13px] text-danger">{query.error instanceof Error ? query.error.message : 'Could not load this session.'}</p>}
          {!detail && !query.isError && <p className="text-[13px] text-faint">Loading…</p>}
          {detail && (
            <>
              <div className="flex items-center gap-2">
                <Mark status={detail.subagent.status} className="size-5" />
                <h1 className="min-w-0 flex-1 truncate text-[16px] font-semibold tracking-[-0.01em]">{detail.subagent.title}</h1>
                <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] tabular-nums text-faint">level {detail.subagent.depth}</span>
              </div>
              <p className="mt-1 text-[11.5px] text-faint">
                Started {relative(detail.subagent.createdAt)} · updated {relative(detail.subagent.updatedAt)} · {detail.subagent.model}
                {detail.subagent.effort ? ` (${effortLabel(detail.subagent.effort)} thinking)` : ''} · {detail.subagent.approvals === 'ask' ? 'asks before dangerous tools' : 'runs dangerous tools without asking'}
              </p>
              {detail.subagent.status === 'running' && detail.subagent.activity && (
                <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2 py-0.5 text-[11.5px] text-muted">
                  <Loader2 className="size-3 animate-spin" />
                  {detail.subagent.activity}
                  {detail.subagent.queued > 0 ? ` · ${detail.subagent.queued} waiting` : ''}
                </p>
              )}
              <div className="mt-3 rounded-card border border-line bg-surface px-3 py-2.5">
                <p className="text-[11px] font-medium uppercase tracking-wide text-faint">Task</p>
                <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed">{detail.subagent.task}</p>
              </div>
              {detail.subagent.error && detail.subagent.status === 'error' && (
                <p className="mt-3 rounded-card border border-warning/40 bg-warning-soft px-3 py-2 text-[12.5px] text-warning">{detail.subagent.error}</p>
              )}

              <div className="mt-5 space-y-4">
                {detail.older && <p className="text-center text-[11.5px] text-faint">Only the newest {detail.messages.length} messages are shown.</p>}
                {detail.messages.map((message) =>
                  isNotice(message) ? (
                    <TaskNoticeCard key={message.id} message={message} className="" />
                  ) : message.role === 'user' ? (
                    <div key={message.id} className="flex justify-end">
                      <div className="max-w-[85%] whitespace-pre-wrap rounded-card rounded-br-md bg-surface-2 px-3.5 py-2.5 text-[13px] leading-relaxed">
                        {message.content}
                      </div>
                    </div>
                  ) : message.note ? (
                    <p key={message.id} className="flex gap-1.5 text-[12.5px] leading-[1.55] text-muted">
                      <Info className="mt-0.5 size-3.5 shrink-0 text-faint" />
                      <span className="min-w-0 break-words">{message.note}</span>
                    </p>
                  ) : (
                    <div key={message.id} className="text-[13.5px] leading-relaxed">
                      <Markdown className="prose-chat" embeds>{message.content}</Markdown>
                      <Tools message={message} />
                      {message.speed && (
                        <div className="relative mt-1.5 text-[11.5px] tabular-nums text-faint">
                          {message.usage && `${tokenLabel(message.usage.prompt + message.usage.completion)} · `}
                          <ReplySpeed speed={message.speed} usage={message.usage} model={message.model} />
                        </div>
                      )}
                      {message.interrupted && <p className="mt-1 text-[11.5px] text-faint">Stopped before it finished.</p>}
                    </div>
                  ),
                )}
                {detail.subagent.status === 'running' && !detail.subagent.activity && (
                  <p className="flex items-center gap-2 text-[12.5px] text-faint">
                    <Loader2 className="size-3.5 animate-spin" /> Working…
                  </p>
                )}
                {!detail.messages.length && detail.subagent.status !== 'running' && <p className="text-[13px] text-faint">This session has no messages yet.</p>}
              </div>

              <Approval
                detail={detail}
                deciding={decide.isPending}
                onDecide={(decision) => {
                  if (!decide.isPending) decide.mutate(decision)
                }}
              />
              {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}

              <p className="mt-6 border-t border-line pt-3 text-[11.5px] leading-relaxed text-faint">
                This session is read-only. The agent that started it can stop it, resume it, steer it, give it another task or delete it.
              </p>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
