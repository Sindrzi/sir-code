import { Brain, Check, CheckCircle2, ChevronDown, Copy, Download, FileText, Info, Loader2, MessageSquare, Pencil, Play, RefreshCw, Layers } from 'lucide-react'
import { useEffect, useState, type ReactNode, useRef } from 'react'
import { useParams } from 'react-router'

import { embeddedFiles } from '../../shared/pathText'
import { compactMentions, expandLabels, tokensByLabel } from '../../shared/mentions'
import type { ActivityStep, MessageAttachment, ReplySpeed as Speed, TokenUsage, ToolCall } from '../../shared/types'
import { openAttachmentPreview, type PreviewItem } from '../lib/attachmentPreview'
import { isMissingFile, keptPictureId, useKeptPicture } from '../lib/keptPictures'
import { cx } from '../lib/cx'
import { costLabel, tokenLabel } from '../lib/format'
import { webSources } from '../lib/sources'
import { Markdown } from './Markdown'
import { ReplyPlan } from './PlanAttachment'
import { ReplySpeed } from './ReplySpeed'
import { MentionedMedia, mentionsToLinks } from './MentionChip'
import { Mark } from './Shell'
import { SecretNotices } from './SecretNotices'
import { SaveLink, ShownAudio, ShownImage, ShownVideo } from './Shown'
import { Sources } from './Sources'
import { MoveBatchButton, MoveToBackgroundButton } from './MoveToBackground'
import { groupSteps, type BatchStep } from '../lib/batch'
import { headline, metaFor, ToolCallCard } from './ToolCallCard'

export function UserMessage({
  content,
  dim,
  onEdit,
  editing,
  editValue,
  onEditChange,
  onEditSave,
  onEditCancel,
  editBusy,
}: {
  content: string
  dim?: boolean
  onEdit?: () => void
  /** The bubble is being rewritten in place. */
  editing?: boolean
  editValue?: string
  onEditChange?: (value: string) => void
  onEditSave?: () => void
  onEditCancel?: () => void
  editBusy?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable */
    }
  }
  if (editing) {
    return (
      <div className={cx('group flex flex-col items-end', dim && 'opacity-55')}>
        <div className="w-full max-w-[78%] min-w-0 rounded-bubble max-md:max-w-none rounded-br-[8px] bg-surface-2 px-3 py-2.5">
          <textarea
            autoFocus
            rows={Math.min(10, Math.max(2, (editValue ?? content).split('\n').length))}
            value={compactMentions(editValue ?? content)}
            disabled={editBusy}
            aria-label="Edit message"
            onChange={(event) => onEditChange?.(expandLabels(event.target.value, tokensByLabel(`${content}\n${editValue ?? ''}`)))}
            onFocus={(event) => event.currentTarget.setSelectionRange(event.currentTarget.value.length, event.currentTarget.value.length)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if ((editValue ?? content).trim() && !editBusy) onEditSave?.()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onEditCancel?.()
              }
            }}
            className="scrollbar-thin block w-full resize-none bg-transparent text-[15px] leading-[1.5] text-fg"
          />
          <div className="mt-2 flex items-center gap-1.5">
            <button
              type="button"
              onClick={onEditSave}
              disabled={editBusy || !(editValue ?? content).trim()}
              className="inline-flex h-7 items-center rounded-[8px] bg-fg px-2.5 text-[12px] font-medium text-bg disabled:opacity-40"
            >
              {editBusy ? 'Saving…' : 'Save & send'}
            </button>
            <button
              type="button"
              onClick={onEditCancel}
              disabled={editBusy}
              className="h-7 rounded-[8px] px-2.5 text-[12px] text-muted transition-colors hover:bg-line hover:text-fg disabled:opacity-40"
            >
              Cancel
            </button>
            <span className="ml-auto text-[10.5px] text-faint max-md:hidden">Enter saves · Shift+Enter adds a line · Esc cancels</span>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={cx('group flex flex-col items-end', dim && 'opacity-55')}>
      <div className="max-w-[78%] min-w-0 break-words rounded-bubble max-md:max-w-[88%] rounded-br-[8px] bg-surface-2 px-4 py-2.5">
        {/* What people type is Markdown too: lists, code and LaTeX all render. */}
        <Markdown className="prose-chat prose-user" breaks quoteSource="user">
          {mentionsToLinks(content)}
        </Markdown>
      </div>
      <MentionedMedia content={content} />
      <div className="mt-1 flex h-7 items-center gap-0.5 max-md:h-11 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-md:opacity-100">
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? 'Copied' : 'Copy message'}
          className="grid size-7 place-items-center rounded-[8px] text-faint transition-colors hover:bg-surface-2 hover:text-fg [&_svg]:size-3.5"
        >
          {copied ? <Check /> : <Copy />}
        </button>
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            aria-label="Edit message"
            className="grid size-7 place-items-center rounded-[8px] text-faint transition-colors hover:bg-surface-2 hover:text-fg [&_svg]:size-3.5"
          >
            <Pencil />
          </button>
        )}
      </div>
    </div>
  )
}

/** "24 seconds", "3 minutes 5s", "1 hour 2 min" — how long the work took. */
function durationLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 1) return 'a moment'
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}${rest ? ` ${rest}s` : ''}`
  const hours = Math.floor(minutes / 60)
  const leftover = minutes % 60
  return `${hours} hour${hours === 1 ? '' : 's'}${leftover ? ` ${leftover} min` : ''}`
}

const fileSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** A picture that came with an imported chat. */
function KeptPicture({ item, pictureId }: { item: MessageAttachment; pictureId: string }) {
  const { id } = useParams()
  const { data: url, isError } = useKeptPicture(id, pictureId)
  if (isError) return <MissingFile item={item} />
  const ready = { type: 'image' as const, name: item.name, bytes: item.bytes, mediaType: item.mediaType, url, downloadUrl: url }
  return (
    <div className="max-w-[540px] overflow-hidden rounded-tile border border-line bg-surface">
      <button type="button" disabled={!url} onClick={() => openAttachmentPreview([{ label: item.name, ready }])} title={`Enlarge ${item.name}`} className="block min-h-24 w-full cursor-zoom-in bg-surface-2">
        {url && <img src={url} alt={item.name} className="max-h-[380px] w-full object-contain" />}
      </button>
      <p className="truncate border-t border-line px-3 py-2 text-[12px] text-muted">{item.caption ?? item.name}</p>
    </div>
  )
}

/** A file an imported reply had, of which only the name came along. */
function MissingFile({ item }: { item: MessageAttachment }) {
  return (
    <div className="flex max-w-[540px] items-center gap-2.5 rounded-tile border border-dashed border-line px-3 py-3">
      <FileText className="size-4 shrink-0 text-faint" />
      <div className="min-w-0">
        <p className="truncate text-[13px] font-medium text-fg">{item.name}</p>
        <p className="text-[11.5px] text-faint">Not in the imported file · {fileSize(item.bytes)}</p>
      </div>
    </div>
  )
}

/** Files the agent attached: pictures inline, media playable, everything downloadable. */
function Attachments({ items: all }: { items: MessageAttachment[] }) {
  const { id: conversationId } = useParams()
  const items = all.filter((item) => !keptPictureId(item.url) && !isMissingFile(item.url))
  const previews: PreviewItem[] = items.map((item) => ({
    label: item.name,
    // Pictures and media are at hand; a text file is read when it is opened.
    ...(item.kind === 'file'
      ? { mention: { kind: 'file' as const, ref: item.path, place: { conversationId } } }
      : { ready: { type: 'binary' as const, name: item.name, bytes: item.bytes, mediaType: item.mediaType, url: item.url, downloadUrl: item.downloadUrl } }),
  }))
  return (
    <div className="mt-2.5 flex flex-col gap-2">
      {all.map((item) => {
        const kept = keptPictureId(item.url)
        return kept ? <KeptPicture key={item.url} item={item} pictureId={kept} /> : isMissingFile(item.url) ? <MissingFile key={item.url} item={item} /> : null
      })}
      {items.map((item, index) => (
        <div key={`${item.url}-${index}`} className="max-w-[540px] overflow-hidden rounded-tile border border-line bg-surface">
          {item.kind === 'image' ? (
            <button type="button" onClick={() => openAttachmentPreview(previews, index)} title={`Enlarge ${item.name}`} className="block w-full cursor-zoom-in bg-surface-2">
              <ShownImage src={item.url} alt={item.name} loading="lazy" className="max-h-[380px] w-full object-contain" />
            </button>
          ) : item.kind === 'video' ? (
            <ShownVideo src={item.url} controls preload="metadata" className="max-h-[380px] w-full bg-black" />
          ) : item.kind === 'audio' ? (
            <div className="px-3 pt-3">
              <ShownAudio src={item.url} controls className="w-full" />
            </div>
          ) : (
            <button type="button" onClick={() => openAttachmentPreview(previews, index)} title={`Open ${item.name}`} className="flex w-full items-center gap-2.5 px-3 py-3 text-left transition-colors hover:bg-surface-2">
              <span className="grid size-9 shrink-0 place-items-center rounded-tile bg-surface-2 text-muted">
                <FileText className="size-4" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-fg">{item.name}</p>
                <p className="text-[11.5px] text-faint">
                  {item.kind === 'pdf' ? 'PDF' : item.mediaType} · {fileSize(item.bytes)}
                </p>
              </div>
            </button>
          )}
          <div className="flex items-center gap-2 border-t border-line px-3 py-2">
            <p className="min-w-0 flex-1 truncate text-[12px] text-muted">{item.caption ?? item.name}</p>
            <SaveLink
              href={item.downloadUrl}
              name={item.name}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[8px] border border-line px-2 text-[12px] font-medium text-fg transition-colors hover:bg-surface-2"
            >
              <Download className="size-3.5" /> Download
            </SaveLink>
          </div>
        </div>
      ))}
    </div>
  )
}

/** An error with its addresses as links, such as the page of the ChatGPT plan's limits. */
const withLinks = (text: string): ReactNode =>
  text.split(/(https:\/\/[^\s,)]*[^\s,.)])/).map((part, at) =>
    at % 2 ? (
      <a key={at} href={part} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
        {part}
      </a>
    ) : (
      part
    ),
  )

export function AssistantMessage({
  content,
  reasoning,
  tools,
  activity,
  durationMs,
  usage,
  cost,
  speed,
  model,
  startedAt,
  streaming,
  replyId,
  interrupted,
  unfinished,
  onRegenerate,
  onContinue,
  error,
  onRetry,
  onGoOn,
  dim,
  fileChanges,
}: {
  content: string
  /** The model's reasoning, for replies saved before the timeline existed. */
  reasoning?: string[]
  /** Tools the model called, for those older replies. */
  tools?: ToolCall[]
  /** What the model did, in order, for this reply. */
  activity?: ActivityStep[]
  /** How long the work took, once it is over. */
  durationMs?: number
  /** What the reply spent, and what it cost at the model's prices. */
  usage?: TokenUsage
  cost?: number
  /** How fast it was written, and by which model. */
  speed?: Speed
  model?: string | null
  /** When the work began, for the running clock while it happens. */
  startedAt?: number
  /** Still receiving text: show the caret, hide the actions. */
  streaming?: boolean
  /** The live reply, when its running tools can be moved to the background. */
  replyId?: string | null
  interrupted?: boolean
  /** Only a part: the reply goes on after the next message. */
  unfinished?: boolean
  onRegenerate?: () => void
  /** Pick the stopped reply up from where it ended. */
  onContinue?: () => void
  error?: string | null
  onRetry?: () => void
  /** Takes the place of trying again where the reply only came to its limit. */
  onGoOn?: () => void
  /** An aside (/btw): shown, but not part of what the model remembers. */
  dim?: boolean
  /** The line about files this reply changed. */
  fileChanges?: ReactNode
}) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable */
    }
  }
  // Older replies have thoughts and tools but no timeline: lay them out in the
  // order they were stored.
  const steps: ActivityStep[] =
    activity && activity.length
      ? activity
      : [
          ...(reasoning ?? []).map((text) => ({ kind: 'thought' as const, text, startedAt: 0, ms: 0 })),
          ...(tools ?? []).map((tool) => ({ kind: 'tool' as const, tool, startedAt: 0, ms: 0 })),
        ]
  // What the app itself has to say about this reply stands in the open.
  const notices = steps.flatMap((step) => (step.kind === 'note' && step.notice ? [step.text] : []))
  // Thoughts with no tool behind them are just a reply with a thinking note.
  const thoughts = steps.flatMap((step) => (step.kind === 'thought' && step.text.trim() ? [step.text.trim()] : []))
  // Commentary alone is not work: only real tool calls earn the Worked panel.
  const worked = steps.some((step) => step.kind === 'tool')
  const waiting = Boolean(streaming) && !content
  // A reply cut off before it wrote or did anything still shows where it
  // stopped, instead of leaving a question with no answer under it.
  const stopped = Boolean(interrupted) || (!streaming && !error && !content && steps.length === 0)
  const sourceTools = [...(tools ?? []), ...steps.flatMap((step) => (step.kind === 'tool' ? [step.tool] : []))]
  const sources = !streaming && content ? webSources(sourceTools) : []
  const made = [...new Map(sourceTools.flatMap((tool) => tool.attachments ?? []).map((item) => [item.url, item])).values()]
  // A picture that a tool made and the text shows with @path stands there once.
  const inText = made.length ? embeddedFiles(content).map((file) => file.replace(/\\/g, '/')) : []
  const attachments = made.filter((item) => !inText.some((file) => `/${file}`.endsWith(`/${item.path.replace(/\\/g, '/').replace(/^\.\//, '')}`)))

  return (
    <div className={cx('group flex gap-3.5', dim && 'opacity-55')}>
      <Mark size={26} className="mt-0.5 rounded-[8px] max-md:hidden" />
      <div className="min-w-0 flex-1 pt-0.5">
        {steps.length > 0 &&
          (worked ? (
            <Working steps={notices.length ? steps.filter((step) => !(step.kind === 'note' && step.notice)) : steps} streaming={Boolean(streaming)} durationMs={durationMs} startedAt={startedAt} replyId={streaming ? replyId : null} />
          ) : thoughts.length > 0 ? (
            <Thinking text={thoughts.join('\n\n')} live={Boolean(streaming)} />
          ) : null)}
        <SecretNotices steps={steps} />
        {notices.map((text) => (
          <p key={text} className="mb-2 flex gap-1.5 text-[12.5px] leading-[1.55] text-muted">
            <Info className="mt-0.5 size-3.5 shrink-0 text-faint" />
            <span className="min-w-0 break-words">{text}</span>
          </p>
        ))}
        {content ? (
          <Markdown className={cx('prose-chat', streaming && 'streaming')} streaming={streaming} quoteSource="assistant">
            {content}
          </Markdown>
        ) : waiting && !worked && !thoughts.length ? (
          <span className="thinking inline-flex h-[24px] items-center gap-1" aria-label="Thinking">
            <span />
            <span />
            <span />
          </span>
        ) : null}
        {attachments.length > 0 && <Attachments items={attachments} />}
        <ReplyPlan tools={sourceTools} />
        {sources.length > 0 && <Sources sources={sources} />}
        {fileChanges}
        {!streaming && (usage || cost || speed) && (
          <div className="relative mt-1.5 text-[11.5px] tabular-nums text-faint">
            <span title={usage ? `${usage.prompt.toLocaleString()} in, ${usage.completion.toLocaleString()} out${usage.cached ? `, ${usage.cached.toLocaleString()} cached` : ''}` : undefined}>
              {usage ? tokenLabel(usage.prompt + usage.completion) : ''}
              {usage && cost ? ' · ' : ''}
              {cost ? costLabel(cost) : ''}
            </span>
            {speed && (usage || cost) ? ' · ' : ''}
            {speed && <ReplySpeed speed={speed} usage={usage} model={model} />}
          </div>
        )}
        {error && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-danger">
            <span className="min-w-0 break-words">{withLinks(error)}</span>
            {onGoOn && (
              <button type="button" onClick={onGoOn} className="font-medium underline underline-offset-2 hover:text-fg">
                Go on
              </button>
            )}
            {onRetry && !onGoOn && (
              <button type="button" onClick={onRetry} className="font-medium underline underline-offset-2 hover:text-fg">
                Try again
              </button>
            )}
          </div>
        )}
        {!streaming && !error && (
          <div className={cx('mt-1.5 flex h-7 items-center gap-0.5 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-md:h-11 max-md:opacity-100', !stopped && 'max-md:-ml-3.5', stopped ? 'opacity-100' : 'opacity-0')}>
            {stopped && <span className="mr-2 text-[12px] text-faint">{unfinished ? 'Not finished' : content ? 'Stopped' : 'Ended without an answer'}</span>}
            <button type="button" onClick={copy} aria-label={copied ? 'Copied' : 'Copy'} className="grid size-7 place-items-center rounded-[8px] text-faint transition-colors hover:bg-surface-2 hover:text-fg [&_svg]:size-3.5">
              {copied ? <Check /> : <Copy />}
            </button>
            {/* A stopped reply keeps its work: carry on from that point. */}
            {interrupted && onContinue && (
              <button type="button" onClick={onContinue} className="ml-0.5 flex h-7 items-center gap-1 rounded-[8px] px-2 text-[12px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg">
                <Play className="size-3" />
                Continue
              </button>
            )}
            {/* A reply that stopped early can also be picked up again from the same question. */}
            {onRegenerate &&
              (interrupted ? (
                <button type="button" onClick={onRegenerate} className="ml-0.5 flex h-7 items-center gap-1 rounded-[8px] px-2 text-[12px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg">
                  <RefreshCw className="size-3" />
                  Retry
                </button>
              ) : (
                <button type="button" onClick={onRegenerate} aria-label="Regenerate" className="grid size-7 place-items-center rounded-[8px] text-faint transition-colors hover:bg-surface-2 hover:text-fg [&_svg]:size-3.5">
                  <RefreshCw />
                </button>
              ))}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * The run-up to a reply: every thought and tool call in order, folded away so
 * the answer reads on its own. While the model is still working it says
 * "Working" and shows only what it is doing right now; afterwards it becomes
 * "Worked N steps | 2 minutes" and opens to the whole trail.
 */
function ToolIcon({ name }: { name: string }) {
  const Icon = metaFor(name).icon
  return <Icon className="size-3.5 shrink-0" />
}

function Working({ steps, streaming, durationMs, startedAt, replyId }: { steps: ActivityStep[]; streaming: boolean; durationMs?: number; startedAt?: number; replyId?: string | null }) {
  const [open, setOpen] = useState(false)
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (!streaming) return
    const origin = startedAt ?? Date.now()
    const tick = () => setElapsed(Date.now() - origin)
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [streaming, startedAt])

  // Only tool calls count as steps: thinking is part of getting there, not a step of its own.
  // Calls made together are one.
  const rows = groupSteps(steps)
  const count = rows.filter((step) => step.kind === 'tool' || step.kind === 'batch').length
  const label = count ? `Worked ${count} ${count === 1 ? 'step' : 'steps'}` : 'Worked'
  const total = streaming ? elapsed : (durationMs ?? elapsed)
  const current = rows[rows.length - 1]
  // The open list follows the newest work, unless the person scrolled away from it.
  const list = useRef<HTMLOListElement>(null)
  const follows = useRef(true)
  useEffect(() => {
    if (!open) follows.current = true
    else if (streaming && follows.current && list.current) list.current.scrollTop = list.current.scrollHeight
  }, [open, streaming, steps])

  return (
    <div className={cx('mb-3 max-w-full overflow-hidden border border-line bg-surface/80', open ? 'w-full rounded-card' : 'inline-block rounded-tile')}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-surface-2"
      >
        {streaming ? <Loader2 className="size-3.5 shrink-0 animate-spin text-faint" aria-label="Working" /> : <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-label="Finished" />}
        <span className="shrink-0 text-[12.5px] font-medium">{streaming ? 'Working…' : label}</span>
        {!streaming && total > 0 && (
          <>
            <span className="text-[12px] text-faint">|</span>
            <span className="shrink-0 text-[12.5px] text-faint">{durationLabel(total)}</span>
          </>
        )}
        <span className="min-w-0 flex-1" />
        <ChevronDown className={cx('size-3.5 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <ol
          ref={list}
          onScroll={(event) => {
            const box = event.currentTarget
            follows.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40
          }}
          className="scrollbar-thin max-h-[420px] overflow-y-auto border-t border-line px-3 pb-1 pt-3"
        >
          {rows.map((step, index) => (
            <li key={index} className="relative flex gap-2.5">
              <div className="flex w-4 shrink-0 flex-col items-center pt-1.5">
                <span className={cx('size-1.5 rounded-full', index === rows.length - 1 ? 'bg-fg/40' : 'bg-line-strong')} />
                {index < rows.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
              </div>
              <div className="min-w-0 flex-1 pb-3">
                {step.kind === 'thought' ? (
                  <ThoughtRow text={step.text} ms={step.ms} />
                ) : step.kind === 'note' ? (
                  <NoteRow text={step.text} />
                ) : step.kind === 'batch' ? (
                  <BatchCard batch={step} replyId={replyId} />
                ) : (
                  <ToolCallCard tool={step.tool} replyId={replyId} startedAt={step.startedAt} />
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {/* While working, folded or open: what it is doing at this moment. */}
      {streaming && current && (
        <div className={cx('flex items-center gap-1.5 px-3 pb-2 text-[12px] text-faint', open && 'border-t border-line pt-2')}>
          {current.kind === 'thought' ? (
            <>
              <Brain className="size-3.5 shrink-0" />
              <span className="truncate">Thinking…</span>
            </>
          ) : current.kind === 'note' ? (
            <>
              <MessageSquare className="size-3.5 shrink-0" />
              <span className="truncate">{current.text}</span>
            </>
          ) : current.kind === 'batch' ? (
            <BatchNow batch={current} replyId={replyId} />
          ) : (
            <>
              <ToolIcon name={current.tool.name} />
              <span className="shrink-0 font-medium text-muted">{headline(current.tool).label}</span>
              <bdi dir="ltr" className="min-w-0 truncate">{headline(current.tool).detail}</bdi>
              <MoveToBackgroundButton key={current.tool.id} tool={current.tool} replyId={replyId} startedAt={current.startedAt} className="-my-1 ml-auto" />
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** The one of a group that is being worked on now. */
function BatchNow({ batch, replyId }: { batch: BatchStep; replyId?: string | null }) {
  const running = batch.steps.findIndex((step) => step.tool.status === 'running')
  const at = running < 0 ? batch.steps.length - 1 : running
  const { label, detail } = headline(batch.steps[at].tool)
  return (
    <>
      <Layers className="size-3.5 shrink-0" />
      <span className="shrink-0 font-medium text-muted">
        {at + 1} of {batch.size}
      </span>
      <span className="shrink-0">{label}</span>
      <bdi dir="ltr" className="min-w-0 truncate">{detail}</bdi>
      <MoveBatchButton key={batch.id} batch={batch} replyId={replyId} className="-my-1 ml-auto" />
    </>
  )
}

/** Calls the model made together: one row, which opens to each of them. */
function BatchCard({ batch, replyId }: { batch: BatchStep; replyId?: string | null }) {
  const [open, setOpen] = useState(false)
  const failed = batch.steps.filter((step) => step.tool.status === 'error').length
  const running = batch.steps.some((step) => step.tool.status === 'running' || step.tool.status === 'pending')
  const names = [...new Set(batch.steps.map((step) => headline(step.tool).label))].join(', ')
  return (
    <div className="overflow-hidden rounded-tile border border-line bg-surface">
      <div className="flex items-center transition-colors hover:bg-surface-2/60">
        <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-left">
          <span className="grid size-6 shrink-0 place-items-center rounded-[7px] bg-surface-2 text-muted">
            <Layers className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px]">
            <span className="font-medium text-fg">{batch.size} tasks</span>
            <span className="ml-2 text-[11px] text-faint">{names}</span>
          </span>
          {failed > 0 && <span className="shrink-0 text-[11px] text-danger">{failed} failed</span>}
          {running ? <Loader2 className="size-3.5 shrink-0 animate-spin text-accent" aria-label="Running" /> : <Check className="size-3.5 shrink-0 text-success" aria-label="Done" />}
          <ChevronDown className={cx('size-3.5 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
        </button>
        <MoveBatchButton batch={batch} replyId={replyId} className="mr-1.5" />
      </div>
      {open && (
        <div className="space-y-1.5 border-t border-line/70 p-1.5">
          {batch.steps.map((step) => (
            <ToolCallCard key={step.tool.id} tool={step.tool} replyId={replyId} startedAt={step.startedAt} />
          ))}
        </div>
      )}
    </div>
  )
}

/** A line the model wrote on its way to a tool call, shown as part of the work. */
function NoteRow({ text }: { text: string }) {
  return (
    <div className="flex gap-1.5 text-[12.5px] leading-[1.55] text-muted">
      <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-faint" />
      <p className="min-w-0 whitespace-pre-wrap break-words">{text}</p>
    </div>
  )
}

/** One step of the timeline's thinking, folded away until asked for. */
function ThoughtRow({ text, ms }: { text: string; ms: number }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex items-center gap-1.5 text-[12px] text-faint transition-colors hover:text-muted"
      >
        <Brain className="size-3.5 shrink-0" />
        <span>{ms > 0 ? `Thought for ${durationLabel(ms)}` : 'Thought'}</span>
        <ChevronDown className={cx('size-3 transition-transform', open && 'rotate-180')} />
      </button>
      {open && <p className="mt-1.5 whitespace-pre-wrap break-words border-l-2 border-line pl-3 text-[13px] leading-[1.55] text-muted">{text}</p>}
    </div>
  )}

/**
 * A single thought with no tools behind it: shown on its own, collapsed once
 * the reply is done, so a plain answer stays a plain answer.
 */
function Thinking({ text, live }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(Boolean(live))
  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-faint transition-colors hover:text-muted"
      >
        <Brain className="size-3.5" />
        {live ? 'Thinking' : 'Thought'}
        {live && <span className="round size-1.5 animate-pulse rounded-full bg-faint" />}
        <ChevronDown className={cx('size-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className="mt-2 whitespace-pre-wrap break-words border-l-2 border-line pl-3 text-[13px] leading-[1.6] text-muted">{text}</div>}
    </div>
  )
}

