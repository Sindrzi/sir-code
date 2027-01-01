// A row the person did not write, drawn like a tool card: background work that
// ended, a message from another chat or helper, or the state of the goal. It is a record, so it has
// none of a message's actions.

import { Bot, Check, ChevronDown, CircleStop, Clock, Infinity as Endless, Mail, MessageSquare, Play, Target, Terminal, XCircle } from 'lucide-react'
import { useState } from 'react'

import { undeliveredText } from '../../shared/taskNotice'
import { cx } from '../lib/cx'
import { agentMeta, goalMeta, noticeBody, noticeTitle, taskMeta, type NoticeRow } from '../lib/notices'
import { Markdown } from './Markdown'
import { Fields, metaFor, OutputBlock } from './ToolCallCard'

/** `className` indents it past the mark of the replies around it, where they have one. */
export function TaskNoticeCard({ message, className = 'pl-10 max-md:pl-0' }: { message: NoticeRow; className?: string }) {
  const [open, setOpen] = useState(false)
  const task = taskMeta(message)
  const agent = agentMeta(message)
  const goal = goalMeta(message)
  const undelivered = (task ?? agent ?? goal)?.undelivered
  const failed = task?.status === 'failed'
  const stopped = task?.status === 'stopped'

  const Icon = message.kind === 'goal' ? Target : message.kind === 'message' ? Mail : task?.kind === 'subagent' ? Bot : task?.kind === 'chat' ? MessageSquare : task?.kind === 'tool' ? metaFor(task.title).icon : task?.kind === 'wait' ? Clock : task?.kind === 'persistent' ? Endless : task?.kind === 'resumed' ? Play : Terminal
  // The reason stands on its own at the end, where a long title cannot cut it off.
  const reason = undelivered ? undeliveredText(undelivered) : ''
  const title = reason ? noticeTitle(message).slice(0, -` · ${reason}`.length) : noticeTitle(message)
  // "Command finished · npm test · exit 0": what happened, then to what.
  const at = task?.kind === 'command' || task?.kind === 'tool' || task?.kind === 'wait' ? title.indexOf(' · ') : -1
  const label = at < 0 ? title : title.slice(0, at)
  const detail = at < 0 ? '' : title.slice(at + 3)

  return (
    <div className={className}>
      <div className={cx('overflow-hidden rounded-tile border bg-surface', failed ? 'border-danger/35' : 'border-line')}>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors hover:bg-surface-2/60"
        >
          <span
            className={cx(
              'grid size-6 shrink-0 place-items-center rounded-[7px]',
              failed ? 'bg-danger-soft text-danger' : message.kind === 'message' ? 'bg-info-soft text-info' : stopped || (message.kind === 'goal' && goal?.goal !== 'met') ? 'bg-surface-2 text-muted' : 'bg-accent-soft text-accent',
            )}
          >
            <Icon className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px]" title={noticeTitle(message)}>
            <span className="font-medium text-fg">{label}</span>
            {detail && <span className="ml-2 font-mono text-[11px] text-faint">{detail}</span>}
          </span>
          {reason && (
            <span className="shrink-0 text-[11px] text-warning">
              <span className="sm:hidden">Not delivered</span>
              <span className="max-sm:hidden">{reason}</span>
            </span>
          )}
          {failed ? (
            <XCircle className="size-3.5 shrink-0 text-danger" aria-hidden />
          ) : stopped ? (
            <CircleStop className="size-3.5 shrink-0 text-faint" aria-hidden />
          ) : message.kind === 'task' || goal?.goal === 'met' ? (
            <Check className="size-3.5 shrink-0 text-success" aria-hidden />
          ) : null}
          <ChevronDown className={cx('size-3.5 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
        </button>
        {open && <NoticeBody message={message} reason={reason} />}
      </div>
    </div>
  )
}

function NoticeBody({ message, reason }: { message: NoticeRow; reason: string }) {
  const { text, logPath } = noticeBody(message)
  const task = taskMeta(message)
  // Helpers, chats and messages write prose; commands and tools print.
  const prose = message.kind === 'message' || message.kind === 'goal' || task?.kind === 'subagent' || task?.kind === 'chat'
  return (
    <div className="space-y-2 border-t border-line/70 px-3 py-2.5">
      <Fields
        rows={[
          ['Command', task?.kind === 'command' && <code className="whitespace-pre-wrap break-words font-mono">{task.title}</code>],
          ['Output file', logPath && <code className="break-all font-mono">{logPath}</code>],
          ['Agent', reason && `${reason}. It reads this with the next reply.`],
        ]}
      />
      {!text ? (
        <p className="px-0.5 text-[12px] text-faint">{message.kind === 'message' ? 'The message is empty.' : message.kind === 'goal' ? 'Nothing more to show.' : 'No output.'}</p>
      ) : prose ? (
        <div className="scrollbar-thin max-h-80 overflow-y-auto rounded-tile bg-surface-2/70 px-3 py-2.5">
          <Markdown className="prose-chat prose-note">{text}</Markdown>
        </div>
      ) : (
        <OutputBlock text={text} label="Result" />
      )}
    </div>
  )
}
