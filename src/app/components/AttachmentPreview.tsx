import { ChevronLeft, ChevronRight, Download, FileText, Folder, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { shortFacts } from '../../shared/fileFacts'
import { fileKind } from '../../shared/fileKinds'
import type { MentionPreview } from '../../shared/mentions'
import { PREVIEW_EVENT, readMention, type PreviewItem, type PreviewRequest } from '../lib/attachmentPreview'
import { isCloudFile } from '../lib/cloudFiles'
import { cx } from '../lib/cx'
import { formatSize } from '../lib/desktop'
import { PageFrame, SaveLink, ShownAudio, ShownImage, ShownVideo } from './Shown'
import { Spinner } from './ui'

/**
 * An attachment nearly full screen, with the app darkened behind it. Mounted
 * once per page; openAttachmentPreview() fills it.
 */
export function AttachmentPreview() {
  const [request, setRequest] = useState<PreviewRequest | null>(null)
  useEffect(() => {
    const open = (event: Event) => setRequest((event as CustomEvent<PreviewRequest>).detail)
    window.addEventListener(PREVIEW_EVENT, open)
    return () => window.removeEventListener(PREVIEW_EVENT, open)
  }, [])
  return createPortal(
    <AnimatePresence>{request && request.items.length > 0 && <Viewer key="viewer" request={request} onClose={() => setRequest(null)} />}</AnimatePresence>,
    document.body,
  )
}

const barButton =
  'grid size-9 shrink-0 place-items-center rounded-full text-white/80 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-white [&_svg]:size-4.5'

function Viewer({ request, onClose }: { request: PreviewRequest; onClose: () => void }) {
  const [index, setIndex] = useState(request.index)
  const { items } = request
  const item = items[Math.min(index, items.length - 1)]
  const dialog = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const [found, setFound] = useState<{ item: PreviewItem; file?: MentionPreview; error?: string } | null>(null)
  const current = found?.item === item ? found : null

  useEffect(() => {
    if (item.ready) {
      setFound({ item, file: item.ready })
      return
    }
    if (!item.mention) return
    let live = true
    const { kind, ref, place } = item.mention
    readMention(kind, ref, place).then(
      (file) => live && setFound({ item, file }),
      (error) => live && setFound({ item, error: error instanceof Error ? error.message : 'This file could not be opened.' }),
    )
    return () => {
      live = false
    }
  }, [item])

  // The keys belong to the preview while it is open; afterwards the focus goes
  // back to the thumbnail or chip that opened it.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    dialog.current?.querySelector<HTMLElement>('[data-close]')?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close.current()
      } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && items.length > 1) {
        // A player that has the focus uses the arrows to seek.
        if (event.target instanceof HTMLMediaElement) return
        event.preventDefault()
        setIndex((at) => (at + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length)
      } else if (event.key === 'Tab') {
        const stops = [...(dialog.current?.querySelectorAll<HTMLElement>('button, a[href], video, audio, iframe, [tabindex="0"]') ?? [])]
        const at = stops.indexOf(document.activeElement as HTMLElement)
        const next = event.shiftKey ? at - 1 : at + 1
        if (at < 0 || next < 0 || next >= stops.length) {
          event.preventDefault()
          stops[event.shiftKey ? stops.length - 1 : 0]?.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      if (before?.isConnected) before.focus()
    }
  }, [items.length])

  const file = current?.file
  const move = (by: number) => setIndex((at) => (at + by + items.length) % items.length)
  const onBackdrop = (event: React.MouseEvent) => event.target === event.currentTarget && onClose()

  return (
    <motion.div
      ref={dialog}
      role="dialog"
      aria-modal
      aria-label={`Preview of ${item.label}`}
      className="below-bar phone-full fixed inset-0 z-[55] flex flex-col bg-black/80 backdrop-blur-md"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
    >
      <div className="flex h-14 shrink-0 items-center gap-1 px-3 text-white" onMouseDown={onBackdrop}>
        <div className="min-w-0 pl-2 leading-tight">
          <p className="truncate text-[13.5px] font-medium">{item.label}</p>
          {file?.bytes !== undefined && file.type !== 'folder' && (
            <p className="line-clamp-2 pt-0.5 text-[12px] text-white/60">
              {[...shortFacts(file.facts), formatSize(file.bytes), file.facts?.taken ? `Taken ${file.facts.taken}` : file.facts?.modified ? `Changed ${file.facts.modified}` : ''].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <span className="flex-1" />
        {items.length > 1 && (
          <span className="shrink-0 px-2 text-[12px] tabular-nums text-white/60" aria-live="polite">
            {index + 1} / {items.length}
          </span>
        )}
        {file?.downloadUrl && (
          <SaveLink href={file.downloadUrl} name={file.name} label={`Download ${item.label}`} className={barButton}>
            <Download />
          </SaveLink>
        )}
        <button type="button" data-close onClick={onClose} aria-label="Close" title="Close (Esc)" className={barButton}>
          <X />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center px-4 pb-6 sm:px-16" onMouseDown={onBackdrop}>
        {current?.error ? (
          <Card icon={<FileText />} title={item.label} text={current.error} />
        ) : !file ? (
          <span className="text-white">
            <Spinner />
          </span>
        ) : (
          <Content key={index} file={file} label={item.label} />
        )}
      </div>
      {items.length > 1 && (
        <>
          <button type="button" onClick={() => move(-1)} aria-label="Previous attachment" className={cx(barButton, 'absolute left-3 top-1/2 -translate-y-1/2 bg-black/50')}>
            <ChevronLeft />
          </button>
          <button type="button" onClick={() => move(1)} aria-label="Next attachment" className={cx(barButton, 'absolute right-3 top-1/2 -translate-y-1/2 bg-black/50')}>
            <ChevronRight />
          </button>
        </>
      )}
    </motion.div>
  )
}

const panel = 'h-full w-full max-w-[1100px] overflow-hidden rounded-card shadow-dialog'

function Content({ file, label }: { file: MentionPreview; label: string }) {
  const media = file.mediaType ?? ''
  if (media.startsWith('image/') && file.url) return <ShownImage src={file.url} alt={label} className="max-h-full max-w-full rounded-[10px] object-contain shadow-dialog" />
  if (media.startsWith('video/') && file.url) {
    return <ShownVideo src={file.url} controls autoPlay playsInline className="max-h-full max-w-full rounded-[10px] bg-black shadow-dialog" />
  }
  if (media.startsWith('audio/') && file.url) return <ShownAudio src={file.url} controls autoPlay className="w-full max-w-[560px]" />
  // A phone's web view has no viewer for it; the file can be saved and opened.
  if (media === 'application/pdf' && file.url && !isCloudFile(file.url)) return <iframe src={file.url} title={label} className={cx(panel, 'border-0 bg-white')} />
  if (isCloudFile(file.url) && fileKind(file.name ?? label) === 'page') return <PageFrame src={file.url} title={label} className={cx(panel, 'border-0 bg-white')} />
  if (file.type === 'text' && file.content !== undefined) {
    return (
      <div className={cx(panel, 'bg-code-bg')}>
        <div tabIndex={0} className="scrollbar-thin h-full overflow-auto px-5 py-4 focus:outline-none">
          <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-code-fg">{file.content}</pre>
          {file.truncated && <p className="mt-3 font-mono text-[11px] text-white/60">… only the beginning is shown. Download the file for the rest.</p>}
        </div>
      </div>
    )
  }
  if (file.type === 'folder') {
    return <Card icon={<Folder />} title={label} text={file.listing?.slice(0, 40).join('\n') || 'This folder is empty.'} />
  }
  return (
    <Card icon={<FileText />} title={label} text={[file.mediaType, file.bytes === undefined ? '' : formatSize(file.bytes)].filter(Boolean).join(' · ')}>
      {file.downloadUrl && (
        <SaveLink href={file.downloadUrl} name={file.name} className="mt-4 inline-flex h-9 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg">
          <Download className="size-4" /> Download
        </SaveLink>
      )}
    </Card>
  )
}

function Card({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="scrollbar-thin flex max-h-full w-full max-w-[420px] flex-col items-center overflow-y-auto rounded-card bg-surface px-6 py-8 text-center shadow-dialog">
      <span className="grid size-12 shrink-0 place-items-center rounded-tile bg-surface-2 text-muted [&_svg]:size-5">{icon}</span>
      <p className="mt-3 max-w-full break-words text-[14px] font-medium">{title}</p>
      <p className="mt-1 max-w-full whitespace-pre-wrap break-words text-[12.5px] text-muted">{text}</p>
      {children}
    </div>
  )
}
