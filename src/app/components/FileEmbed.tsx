import { ArrowUpRight, ChevronDown, Download, FileCode2, FileText, Loader2, Maximize2, MoreHorizontal, Play, RotateCw, Square, SquareTerminal, X } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { openAttachmentPreview } from '../lib/attachmentPreview'
import type { MediaFile } from '../../shared/toolMedia'
import { cx } from '../lib/cx'
import { findCloudFile, isCloudFile, useShownUrl } from '../lib/cloudFiles'
import { desktop, type EmbeddedFile } from '../lib/desktop'
import { answerRun, commandOf, plainOutput, startRun, stopRun, useRun } from '../lib/fileRuns'
import { isPhone } from '../lib/platform'
import { noComputer } from '../lib/transport'
import { FileBase, FileChat, useOpenPath } from './FileLink'
import { PageFrame, SaveLink } from './Shown'
import { useToast } from './ui'

// A reply shows a file with @path: a picture, a player, a small page, or a card
// that runs it. All of it stands inside a paragraph, so it is made of spans.

/** Whether an @path in this text shows its file. Only what an agent wrote does. */
export const Embeds = createContext(false)

const sizeOf = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)
const nameOf = (path: string) => path.split(/[\\/]/).at(-1) || path

/** `source` is where a file in the cloud is, of which `url` shows a copy. */
type Shown = EmbeddedFile & { source?: string }

const iconButton = 'grid size-7 shrink-0 cursor-pointer place-items-center rounded-[8px] text-faint transition-colors hover:bg-surface-2 hover:text-fg [&_svg]:size-3.5'
const box = 'my-2.5 block max-w-[540px] overflow-hidden rounded-tile border border-line bg-surface text-left font-sans not-italic'

export function FileEmbed({ file, written }: { file: string; written: string }) {
  const shows = useContext(Embeds)
  const base = useContext(FileBase)
  const chat = useContext(FileChat)
  const cloud = noComputer()
  const [found, setFound] = useState<{ file: string; embed: EmbeddedFile | null } | null>(null)
  useEffect(() => {
    if (!shows) return
    let live = true
    void Promise.resolve(cloud ? findCloudFile(chat, file) : (desktop()?.files?.embed?.(file, base, chat) ?? null))
      .catch(() => null)
      .then((embed) => live && setFound({ file, embed }))
    return () => {
      live = false
    }
  }, [shows, file, base, chat, cloud])
  const embed = found?.file === file ? found.embed : null
  if (!embed) return <>{written}</>
  return <Embed key={embed.path} embed={embed} />
}

/**
 * The files of a tool call that can be shown, each found at its very place.
 * Empty until the disk has answered, and on a phone that shows a computer.
 */
export function useToolMedia(files: MediaFile[]): EmbeddedFile[] {
  const base = useContext(FileBase)
  const chat = useContext(FileChat)
  const key = files.map(({ file }) => file).join('\n')
  const [found, setFound] = useState<{ key: string; embeds: EmbeddedFile[] }>({ key: '', embeds: [] })
  useEffect(() => {
    const embed = noComputer() ? (file: string) => findCloudFile(chat, file) : desktop()?.files?.embed
    if (!key || !embed) return
    let live = true
    void Promise.all(key.split('\n').map((file) => embed(file, base, chat, true).catch(() => null))).then((all) => {
      const embeds = all.filter((each): each is EmbeddedFile => Boolean(each?.url && each.size > 0 && ['image', 'video', 'audio'].includes(each.kind)))
      if (live) setFound({ key, embeds: [...new Map(embeds.map((each) => [each.path, each])).values()] })
    })
    return () => {
      live = false
    }
  }, [key, base, chat])
  return found.key === key ? found.embeds : []
}

/** What a tool looked at or made. A file that turns out not to be a picture, a film or a sound is reported and not drawn. */
export function ToolMedia({ embeds, onBroken }: { embeds: EmbeddedFile[]; onBroken: (path: string) => void }) {
  return (
    <div className={cx('grid gap-2', embeds.length > 1 && 'sm:grid-cols-2')}>
      {embeds.map((embed) => (
        <Embed key={embed.path} embed={embed} small onBroken={() => onBroken(embed.path)} />
      ))}
    </div>
  )
}

function Embed({ embed: given, small = false, onBroken }: { embed: EmbeddedFile; small?: boolean; onBroken?: () => void }) {
  const [broken, setBroken] = useState(false)
  const isPage = given.kind === 'page'
  const shown = useShownUrl(isPage ? null : given.url)
  const embed = { ...given, url: isPage ? given.url : (shown ?? null), source: given.url ?? undefined }
  const name = nameOf(embed.path)
  if (embed.kind === 'page') return <PageEmbed embed={embed} />
  if (embed.url && !broken) {
    const failed = () => (onBroken ? onBroken() : setBroken(true))
    if (embed.kind === 'image')
      return (
        <Framed embed={embed} small={small}>
          <button
            type="button"
            title={`Enlarge ${name}`}
            onClick={() => openAttachmentPreview([{ label: name, ready: { type: 'image', name, bytes: embed.size, url: embed.url!, downloadUrl: isCloudFile(given.url) ? given.url : `${embed.url}&download=1` } }])}
            className="block w-full cursor-zoom-in bg-surface-2"
          >
            <img src={embed.url} alt={name} onError={failed} className={cx('mx-auto block max-w-full object-contain', small ? 'max-h-[240px]' : 'max-h-[380px]')} />
          </button>
        </Framed>
      )
    if (embed.kind === 'video')
      return (
        <Framed embed={embed} small={small}>
          <video src={embed.url} controls preload="metadata" onError={failed} className={cx('block w-full bg-black', small ? 'max-h-[240px]' : 'max-h-[380px]')} />
        </Framed>
      )
    if (embed.kind === 'audio')
      return (
        <Framed embed={embed} small={small}>
          <span className="block p-3">
            <audio src={embed.url} controls preload="metadata" onError={failed} className="block h-10 w-full" />
          </span>
        </Framed>
      )
  }
  return <FileCard embed={embed} />
}

/** The line under a picture, a player or a page: its name, which opens the side panel, and the menu of the file. */
function Framed({ embed, extra, small = false, children }: { embed: Shown; extra?: ReactNode; small?: boolean; children: ReactNode }) {
  const openPath = useOpenPath()
  const menu = (event: MouseEvent) => {
    event.preventDefault()
    void openPath(embed.path, 'menu')
  }
  return (
    <span className={cx(box, small && 'my-0 w-full')} onContextMenu={menu}>
      {children}
      <span className="flex items-center gap-1 border-t border-line py-1 pl-3 pr-1.5">
        <button type="button" onClick={() => void openPath(embed.path)} title={`Open ${embed.path} in the side panel`} className="min-w-0 flex-1 cursor-pointer truncate text-left text-[12px] text-muted transition-colors hover:text-fg">
          {nameOf(embed.path)}
        </button>
        {extra}
        <More embed={embed} onMenu={menu} />
      </span>
    </span>
  )
}

/** The menu of a file belongs to the computer; in the cloud there is the one thing to do with it. */
function More({ embed, onMenu }: { embed: Shown; onMenu: (event: MouseEvent) => void }) {
  const name = nameOf(embed.path)
  if (noComputer())
    return embed.source ? (
      <SaveLink href={embed.source} name={name} label={`Save ${name}`} className={iconButton}>
        <Download />
      </SaveLink>
    ) : null
  return (
    <button type="button" onClick={onMenu} aria-label="More for this file" title="More" className={iconButton}>
      <MoreHorizontal />
    </button>
  )
}

/** A page is laid out as in a window of this size and then made small. On a phone it opens as wide as the phone. */
const PAGE = { width: 1280, height: 800 }
const PAGE_ON_PHONE = { width: 420, height: 262.5 }

function PageEmbed({ embed }: { embed: Shown }) {
  const toast = useToast()
  const [url, setUrl] = useState(embed.url)
  const [large, setLarge] = useState(false)
  const [width, setWidth] = useState(0)
  const frame = useRef<HTMLSpanElement>(null)
  const name = nameOf(embed.path)
  const page = isPhone() ? PAGE_ON_PHONE : PAGE
  useEffect(() => {
    const element = frame.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const enlarge = async () => {
    try {
      const address = url ?? (await desktop()?.files?.preview(embed.path)) ?? null
      setUrl(address)
      if (address) setLarge(true)
    } catch {
      toast('Could not open this page.', 'danger')
    }
  }
  return (
    <Framed
      embed={embed}
      extra={
        <button type="button" onClick={() => void enlarge()} aria-label={`Open ${name} full screen`} title="Full screen" className={iconButton}>
          <Maximize2 />
        </button>
      }
    >
      <span ref={frame} className="group/page relative block aspect-[16/10] w-full overflow-hidden bg-white">
        {/* One page at a time: the small one would go on with its sound behind the large one. */}
        {url && !large && width > 0 && (
          <PageFrame
            src={url}
            title={name}
            loading="lazy"
            tabIndex={-1}
            scrolling="no"
            style={{ ...page, transform: `scale(${width / page.width})` }}
            className="pointer-events-none absolute left-0 top-0 max-w-none origin-top-left border-0 bg-white"
          />
        )}
        <button type="button" onClick={() => void enlarge()} aria-label={`Open ${name} full screen`} className="absolute inset-0 grid cursor-pointer place-items-center transition-colors hover:bg-black/20 focus-visible:bg-black/20">
          <span className={cx('flex items-center gap-1.5 rounded-full bg-[#171614]/85 px-3 py-1.5 text-[12px] font-medium text-white shadow-lg transition-opacity [&_svg]:size-3.5', url && 'opacity-0 group-hover/page:opacity-100 group-focus-within/page:opacity-100')}>
            <Maximize2 /> Open page
          </span>
        </button>
      </span>
      {large && url && <LargePage url={url} name={name} onClose={() => setLarge(false)} />}
    </Framed>
  )
}

/** The page over the whole screen, working like in a browser. */
function LargePage({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLIFrameElement>(null)
  const [reload, setReload] = useState(0)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    let live = true
    // Without the right to the screen it still fills the window.
    layer.current?.requestFullscreen?.().catch(() => {})
    page.current?.focus()
    const left = () => live && !document.fullscreenElement && close.current()
    const key = (event: globalThis.KeyboardEvent) => event.key === 'Escape' && close.current()
    document.addEventListener('fullscreenchange', left)
    window.addEventListener('keydown', key)
    return () => {
      live = false
      document.removeEventListener('fullscreenchange', left)
      window.removeEventListener('keydown', key)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])
  return createPortal(
    <div ref={layer} role="dialog" aria-label={name} className="below-bar fixed inset-0 z-[100] flex flex-col bg-bg" onContextMenu={(event) => event.stopPropagation()}>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line bg-surface pl-4 pr-2">
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-fg">{name}</span>
        <button type="button" onClick={() => setReload((count) => count + 1)} aria-label="Reload the page" title="Reload" className={iconButton}>
          <RotateCw />
        </button>
        <button type="button" onClick={onClose} aria-label="Close full screen" title="Close (Esc)" className={iconButton}>
          <X />
        </button>
      </div>
      <PageFrame ref={page} key={reload} src={url} title={name} className="min-h-0 w-full flex-1 border-0 bg-white" />
    </div>,
    document.body,
  )
}

/** A program or any other file: what it is on the left, and play on the right when it runs. */
function FileCard({ embed }: { embed: Shown }) {
  const openPath = useOpenPath()
  const run = useRun(embed.path)
  const command = commandOf(embed.path, embed.plan)
  const [open, setOpen] = useState(false)
  const name = nameOf(embed.path)
  const live = run !== null && run.state !== 'ended'
  const failed = run?.state === 'ended' && !run.stopped && run.code !== 0
  const state = !run ? '' : live ? (run.state === 'starting' ? 'Starting…' : 'Running') : run.stopped ? 'Stopped' : failed ? `Failed${run.code === null ? '' : ` · exit ${run.code}`}` : 'Finished'
  const menu = (event: MouseEvent) => {
    event.preventDefault()
    void openPath(embed.path, 'menu')
  }
  const press = () => {
    if (live) return void stopRun(embed.path)
    setOpen(true)
    void startRun(embed.path, command!)
  }
  const Icon = command ? SquareTerminal : embed.kind === 'text' ? FileCode2 : FileText
  return (
    <span className={cx(box, 'rounded-card')} onContextMenu={menu}>
      <span className="flex items-center gap-3 p-2">
        <span className="grid size-10 shrink-0 place-items-center rounded-tile border border-line bg-surface-2 text-muted [&_svg]:size-5">
          <Icon strokeWidth={1.6} />
        </span>
        <button type="button" onClick={() => void openPath(embed.path)} title={`Open ${embed.path} in the side panel`} className="min-w-0 flex-1 cursor-pointer text-left">
          <span className="block truncate text-[13.5px] font-medium leading-snug text-fg">{name}</span>
          <span className="flex items-center gap-1.5 text-[11.5px] leading-snug text-faint">
            {run && <span className={cx('size-1.5 shrink-0 rounded-full', live ? 'animate-pulse bg-success' : failed ? 'bg-danger' : 'bg-line-strong')} />}
            {run && <span className={cx('shrink-0', failed && 'text-danger')}>{state}</span>}
            {run && <span>·</span>}
            <span className={cx('truncate', command && 'font-mono text-[11px]')}>{command?.command ?? sizeOf(embed.size)}</span>
          </span>
        </button>
        {run?.url && live && (
          <a href={run.url} target="_blank" rel="noreferrer" title={run.url} className="flex h-8 shrink-0 items-center gap-1 rounded-tile px-2 text-[12px] font-medium text-accent no-underline transition-colors hover:bg-accent-soft [&_svg]:size-3.5">
            Open <ArrowUpRight />
          </a>
        )}
        {run && (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? 'Hide the output' : 'Show the output'} title={open ? 'Hide the output' : 'Show the output'} className={iconButton}>
            <ChevronDown className={cx('transition-transform', open && 'rotate-180')} />
          </button>
        )}
        {command ? (
          <button
            type="button"
            onClick={press}
            disabled={run?.state === 'starting'}
            aria-label={live ? `Stop ${name}` : `Run ${name}`}
            title={live ? 'Stop' : `Run: ${command.command}`}
            className={cx(
              'grid size-10 shrink-0 cursor-pointer place-items-center rounded-tile border transition-colors disabled:opacity-60 [&_svg]:size-4',
              live ? 'border-line-strong bg-surface text-fg hover:bg-surface-2' : 'border-transparent bg-accent-soft text-accent hover:bg-accent hover:text-bg',
            )}
          >
            {run?.state === 'starting' ? <Loader2 className="animate-spin" /> : live ? <Square className="fill-current" /> : <Play className="translate-x-px fill-current" />}
          </button>
        ) : (
          <More embed={embed} onMenu={menu} />
        )}
      </span>
      {run && open && <Output path={embed.path} output={run.output} live={run.state === 'running'} />}
    </span>
  )
}

function Output({ path, output, live }: { path: string; output: string; live: boolean }) {
  const [line, setLine] = useState('')
  const view = useRef<HTMLSpanElement>(null)
  const atEnd = useRef(true)
  useEffect(() => {
    if (view.current && atEnd.current) view.current.scrollTop = view.current.scrollHeight
  }, [output])
  const send = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    void answerRun(path, line)
    setLine('')
  }
  return (
    <span className="block border-t border-line bg-[#171614]">
      <span
        ref={view}
        role="log"
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          atEnd.current = scrollHeight - scrollTop - clientHeight < 24
        }}
        className="scrollbar-thin block max-h-[260px] min-h-[52px] overflow-y-auto whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-[#e8e3d8]"
      >
        {plainOutput(output) || <span className="text-white/40">{live ? 'Waiting for output…' : 'No output.'}</span>}
      </span>
      {live && (
        <span className="flex items-center gap-2 border-t border-white/10 px-3 py-1.5">
          <span className="font-mono text-[12px] text-white/40">›</span>
          <input value={line} onKeyDown={send} onChange={(event) => setLine(event.target.value)} aria-label="Answer the program" placeholder="Type an answer and press Enter" autoComplete="off" spellCheck={false} className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-[#e8e3d8] outline-none placeholder:text-white/30" />
        </span>
      )}
    </span>
  )
}
