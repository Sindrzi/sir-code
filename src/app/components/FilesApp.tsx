import { ArrowLeft, FileText, Film, Folder, Image as ImageIcon, Music, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { offerAnnotation, screenshotAttachment } from '../lib/annotations'
import { parentOf } from '../lib/chatTabs'
import type { AnnotationPick, FileEntry } from '../lib/desktop'
import { desktop, formatSize } from '../lib/desktop'
import { cx } from '../lib/cx'
import { readViewport, viewportSize, writeViewport, type Viewport } from '../lib/viewport'
import { AnnotationIcon, RegionOverlay, SelectionCard, type PickRect, type Selection } from './Annotations'
import { ViewportMenu } from './ViewportMenu'

const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i
const VIDEO = /\.(mp4|webm|ogv|mov|m4v)$/i
const AUDIO = /\.(mp3|m4a|wav|ogg|oga|flac|aac)$/i
const PAGE = /\.(html?|xhtml)$/i
const PDF = /\.pdf$/i
const TEXT =
  /\.(txt|md|markdown|json|jsonc|js|mjs|cjs|ts|tsx|jsx|css|scss|less|xml|yml|yaml|toml|ini|env|sh|bash|zsh|ps1|bat|cmd|py|rs|go|java|kt|c|h|cpp|hpp|cs|php|rb|swift|sql|log|csv|tsv|srt|vtt|gitignore)$/i

type Kind = 'image' | 'video' | 'audio' | 'page' | 'pdf' | 'text' | 'none'

const kindOf = (file: string): Kind =>
  IMAGE.test(file) ? 'image' : VIDEO.test(file) ? 'video' : AUDIO.test(file) ? 'audio' : PAGE.test(file) ? 'page' : PDF.test(file) ? 'pdf' : TEXT.test(file) ? 'text' : 'none'

const nameOf = (file: string) => file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1)

const padded = (rect: PickRect, bounds: DOMRect, pad = 26): PickRect => {
  const left = Math.max(bounds.left, rect.x - pad)
  const top = Math.max(bounds.top, rect.y - pad)
  const right = Math.min(bounds.right, rect.x + rect.width + pad)
  const bottom = Math.min(bounds.bottom, rect.y + rect.height + pad)
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
}

const describePick = (pick: AnnotationPick, file: string): { target: string; context: string } => {
  const size = `${Math.round(pick.rect.width)}×${Math.round(pick.rect.height)}`
  const source = `Preview: ${file}`
  if (pick.kind === 'element') {
    return {
      target: pick.selector || pick.tag || 'Element',
      context: [
        source,
        `Element: ${pick.selector || pick.tag} (${pick.tag}, ${size})`,
        pick.accessibility
          ? `Accessibility: name ${JSON.stringify(pick.accessibility.name || '')}, role ${pick.accessibility.role}, keyboard ${pick.accessibility.focusable ? 'focusable' : 'not focusable'}`
          : '',
        pick.parent ? `Parent: ${pick.parent}` : '',
        pick.text ? `Text: ${pick.text}` : '',
        pick.html ? `HTML: ${pick.html.slice(0, 1_200)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }
  return {
    target: `Region ${size}`,
    context: [
      source,
      `Marked ${pick.shape === 'lasso' ? 'around' : 'inside a box on'} a ${size} region of the preview.`,
      pick.nearby ? `Nearby element: ${pick.nearby.selector}${pick.nearby.text ? ` — ${pick.nearby.text}` : ''}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

const IconFor = ({ entry }: { entry: FileEntry }) => {
  if (entry.dir) return <Folder className="size-3.5 shrink-0 text-faint" />
  const kind = kindOf(entry.name)
  if (kind === 'image') return <ImageIcon className="size-3.5 shrink-0 text-faint" />
  if (kind === 'video') return <Film className="size-3.5 shrink-0 text-faint" />
  if (kind === 'audio') return <Music className="size-3.5 shrink-0 text-faint" />
  return <FileText className="size-3.5 shrink-0 text-faint" />
}

/** The Files app: browse the workspace, and preview a file of any common kind. */
export function FilesApp({
  initialPath,
  initialFolder,
  shown,
  reloaded,
  active,
  onViewportChange,
}: {
  initialPath?: string
  initialFolder?: string
  /** Grows each time the agent opens or closes a preview here, also the same file again. */
  shown?: number
  /** Grows each time the agent asks to read the file again. */
  reloaded?: number
  active?: boolean
  onViewportChange?: (size: { width: number; height: number } | null) => void
}) {
  const bridge = desktop()
  const files = bridge?.files
  const [root, setRoot] = useState('')
  const [folder, setFolder] = useState('')
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [file, setFile] = useState<string | null>(null)
  const [text, setText] = useState<{ text: string; truncated: boolean; size: number } | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(files ? null : 'Files open in the desktop app.')
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [viewport, setViewport] = useState<Viewport>(() => readViewport('preview'))
  const [reloadKey, setReloadKey] = useState(0)
  const kind = file ? kindOf(file) : 'none'
  const testSize = viewportSize(viewport)
  const frame = useRef<HTMLDivElement>(null)
  const [annotating, setAnnotating] = useState<'element' | 'region' | 'lasso' | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [annotationBusy, setAnnotationBusy] = useState(false)
  const [annotationError, setAnnotationError] = useState<string | null>(null)

  useEffect(() => {
    if (reloaded) setReloadKey((value) => value + 1)
  }, [reloaded])

  // The preview's test size widens the panel while this tab is showing.
  useEffect(() => {
    if (active) onViewportChange?.(testSize)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, testSize?.width, testSize?.height, onViewportChange])

  const load = useCallback(
    async (target: string) => {
      if (!files) return
      setError(null)
      try {
        const listing = await files.list(target)
        setFolder(listing.path)
        setEntries(listing.entries)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not read that folder.')
      }
    },
    [files],
  )

  useEffect(() => {
    if (!files) return
    let alive = true
    void (async () => {
      try {
        const workspace = await bridge!.workspace!()
        if (!alive) return
        setRoot(workspace)
        if (initialFolder) {
          setFile(null)
          await load(initialFolder)
        } else if (initialPath) {
          await load(parentOf(initialPath))
          if (alive) setFile(initialPath)
        } else {
          await load(workspace)
        }
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : 'Could not open the workspace.')
      }
    })()
    return () => {
      alive = false
    }
  }, [files, bridge, load, initialPath, initialFolder])

  // A preview the agent opens later reuses this tab: follow the new path.
  useEffect(() => {
    if (!files) return
    if (initialFolder) {
      setFile(null)
      void load(initialFolder)
      return
    }
    setFile(initialPath ?? null)
    if (initialPath) void load(parentOf(initialPath))
  }, [initialPath, initialFolder, shown, files, load])

  useEffect(() => {
    if (!file || !files) return
    const kind = kindOf(file)
    setText(null)
    setUrl(null)
    setPreviewError(null)
    if (kind === 'text') {
      files
        .read(file)
        .then((read) => setText(read))
        .catch((cause) => setPreviewError(cause instanceof Error ? cause.message : 'Could not read that file.'))
    } else if (kind !== 'none') {
      files
        .preview(file)
        .then((shown) => setUrl(shown))
        .catch((cause) => setPreviewError(cause instanceof Error ? cause.message : 'Could not preview that file.'))
    }
  }, [file, files, reloadKey])

  const startAnnotation = useCallback(
    async (mode: 'element' | 'region' | 'lasso') => {
      if (!file) return
      setSelection(null)
      setAnnotationError(null)
      if (mode === 'element') {
        if (kind !== 'page' || !url || !bridge?.annotate) {
          setAnnotationError('Element picking works in HTML previews. Draw a box for other files.')
          return
        }
        setAnnotating('element')
        try {
          const pick = await bridge.annotate.frame(url, 'element')
          if (!pick || pick.cancelled) return
          const host = frame.current?.getBoundingClientRect()
          if (!host) return
          const described = describePick(pick, file)
          setSelection({
            rect: { x: host.left + pick.rect.x, y: host.top + pick.rect.y, width: pick.rect.width, height: pick.rect.height },
            target: described.target,
            context: described.context,
            kind: 'element',
          })
        } catch (cause) {
          setAnnotationError(cause instanceof Error ? cause.message : 'This preview cannot be annotated.')
        } finally {
          setAnnotating(null)
        }
        return
      }
      setAnnotating(mode)
    },
    [bridge, file, kind, url],
  )

  useEffect(() => {
    setAnnotating(null)
    setSelection(null)
    setAnnotationError(null)
  }, [file, reloadKey])

  useEffect(() => {
    if (!active || !file || selection) return
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey || String(event.key).toLowerCase() !== 'c') return
      event.preventDefault()
      event.stopPropagation()
      void startAnnotation(kind === 'page' ? 'element' : 'region')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, file, kind, selection, startAnnotation])

  const takeRegion = (rect: PickRect, shape: 'region' | 'lasso') => {
    const host = frame.current?.getBoundingClientRect()
    if (!host || !file) return
    const size = `${Math.round(rect.width)}×${Math.round(rect.height)}`
    setSelection({
      rect: { x: host.left + rect.x, y: host.top + rect.y, width: rect.width, height: rect.height },
      target: `Region ${size}`,
      context: `Preview: ${file}\nMarked ${shape === 'lasso' ? 'around' : 'inside a box on'} a ${size} region of the preview.`,
      kind: 'region',
    })
    setAnnotating(null)
  }

  const submitSelection = async (note: string) => {
    if (!selection || !bridge?.annotate) return
    setAnnotationBusy(true)
    setAnnotationError(null)
    try {
      await new Promise((resolve) => setTimeout(resolve, 90))
      const host = frame.current?.getBoundingClientRect()
      if (!host) throw new Error('The preview is not visible.')
      const shot = await bridge.annotate.capture(padded(selection.rect, host))
      if (!shot) throw new Error('The selected area could not be captured.')
      offerAnnotation(screenshotAttachment({ dataUrl: shot, target: selection.target, context: selection.context, note }))
      setSelection(null)
    } catch (cause) {
      setAnnotationError(cause instanceof Error ? cause.message : 'Could not capture this selection.')
    } finally {
      setAnnotationBusy(false)
    }
  }

  const segments = root && folder.startsWith(root) ? folder.slice(root.length).split(/[\\/]+/).filter(Boolean) : []

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2">
        {file ? (
          <>
            <button
              type="button"
              onClick={() => {
                setFile(null)
                setText(null)
                setUrl(null)
                setPreviewError(null)
              }}
              aria-label="Back to files"
              className="grid size-6 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <ArrowLeft className="size-3.5" />
            </button>
            <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium" title={file}>
              {nameOf(file)}
            </span>
            {(['element', 'region', 'lasso'] as const).map((mode) => {
              const unavailable = mode === 'element' ? kind !== 'page' || !url || !bridge?.annotate : !bridge?.annotate || kind === 'none' || Boolean(previewError)
              return (
                <button
                  key={mode}
                  type="button"
                  aria-label={
                    mode === 'element'
                      ? 'Select an element to comment on'
                      : mode === 'lasso'
                        ? 'Draw around a part to comment on'
                        : 'Draw a box to comment on'
                  }
                  title={
                    mode === 'element'
                      ? 'Select an element in this page to comment on · Ctrl+Shift+C'
                      : mode === 'lasso'
                        ? 'Draw around a part of this preview to comment on'
                        : 'Draw a box over a part of this preview to comment on'
                  }
                  disabled={unavailable || Boolean(annotating)}
                  onClick={() => void startAnnotation(mode)}
                  className={cx(
                    'grid size-6 shrink-0 place-items-center rounded-[6px] transition-colors disabled:opacity-30',
                    annotating === mode ? 'bg-surface-2 text-fg' : 'text-faint hover:bg-surface-2 hover:text-fg',
                  )}
                >
                  <AnnotationIcon mode={mode} />
                </button>
              )
            })}
            <ViewportMenu
              value={viewport}
              onChange={(next) => {
                setViewport(next)
                writeViewport('preview', next)
              }}
            />
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint" title={folder}>
              {segments.length ? segments.join(' / ') : 'workspace'}
            </span>
            <button
              type="button"
              onClick={() => void load(folder)}
              aria-label="Refresh files"
              className="grid size-6 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <RefreshCw className="size-3" />
            </button>
          </>
        )}
      </div>
      {annotating && (
        <div className="flex h-6 shrink-0 items-center justify-center border-b border-line bg-surface-2 text-[10.5px] text-muted">
          {annotating === 'element'
            ? 'Click the element to comment on'
            : annotating === 'lasso'
              ? 'Draw around the part to comment on'
              : 'Drag a box over the part to comment on'}{' '}
          · Esc to cancel
        </div>
      )}
      {annotationError && !selection && <p className="px-2 py-1.5 text-[11.5px] text-danger">{annotationError}</p>}
      {error ? (
        <p className="px-3 py-3 text-[12px] leading-relaxed text-faint">{error}</p>
      ) : file ? (
        <div className="relative flex min-h-0 flex-1 justify-center overflow-auto bg-[#121110] p-2">
          <div
            ref={frame}
            className="relative shrink-0 overflow-hidden bg-[#171614]"
            style={testSize ? { width: testSize.width, height: testSize.height } : { width: '100%', height: '100%' }}
          >
            {previewError ? (
              <p className="px-3 py-3 text-[12px] leading-relaxed text-faint">{previewError}</p>
            ) : kind === 'image' && url ? (
              <img key={reloadKey} src={url} alt={nameOf(file)} className="h-full w-full object-contain" />
            ) : kind === 'video' && url ? (
              <video key={reloadKey} src={url} controls preload="metadata" className="h-full w-full bg-[#171614] object-contain" />
            ) : kind === 'audio' && url ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-4">
                <Music className="size-6 text-faint" />
                <p className="max-w-full truncate text-[12px]">{nameOf(file)}</p>
                <audio key={reloadKey} src={url} controls className="w-full" />
              </div>
            ) : kind === 'page' && url ? (
              <iframe
                key={reloadKey}
                src={url}
                title={nameOf(file)}
                sandbox="allow-scripts allow-forms allow-modals allow-popups"
                className="h-full w-full border-0 bg-white"
              />
            ) : kind === 'pdf' && url ? (
              <iframe key={reloadKey} src={url} title={nameOf(file)} className="h-full w-full border-0 bg-white" />
            ) : kind === 'text' && text ? (
              <div className="scrollbar-thin h-full w-full overflow-auto px-3 py-2">
                <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[#e8e3d8]">{text.text}</pre>
                {text.truncated && <p className="mt-2 font-mono text-[10.5px] text-[#a8a294]">… shown the first 300 KB of {formatSize(text.size)}. Open it in an editor for the rest.</p>}
              </div>
            ) : kind === 'none' ? (
              <div className="grid h-full w-full place-items-center p-5 text-center">
                <div>
                  <FileText className="mx-auto size-5 text-faint" />
                  <p className="mt-2 text-[12.5px] font-medium">{nameOf(file)}</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-faint">No preview for this kind of file.</p>
                </div>
              </div>
            ) : (
              <p className="px-3 py-3 text-[12px] text-faint">{kind === 'text' ? 'Reading…' : 'Loading…'}</p>
            )}
            {annotating && annotating !== 'element' && (
              <RegionOverlay
                shape={annotating}
                onDone={(rect, _points) => takeRegion(rect, annotating)}
                onCancel={() => {
                  setAnnotating(null)
                  setAnnotationError(null)
                }}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-1">
          {folder && folder !== root && (
            <button
              type="button"
              onClick={() => void load(parentOf(folder))}
              className="flex w-full items-center gap-2 rounded-tile px-2 py-1.5 text-left text-[12.5px] text-muted transition-colors hover:bg-surface"
            >
              <ArrowLeft className="size-3.5 shrink-0 text-faint" />
              <span className="truncate">Up one folder</span>
            </button>
          )}
          {entries.map((entry) => (
            <button
              key={entry.path}
              type="button"
              onClick={() => (entry.dir ? void load(entry.path) : setFile(entry.path))}
              className={cx(
                'flex w-full items-center gap-2 rounded-tile px-2 py-1.5 text-left transition-colors hover:bg-surface',
                !entry.dir && file === entry.path && 'bg-surface',
              )}
            >
              <IconFor entry={entry} />
              <span className="min-w-0 flex-1 truncate text-[12.5px]">{entry.name}</span>
              {!entry.dir && <span className="shrink-0 font-mono text-[10.5px] text-faint">{formatSize(entry.size)}</span>}
            </button>
          ))}
          {entries.length === 0 && !error && <p className="px-2 py-6 text-center text-[12px] text-faint">This folder is empty.</p>}
        </div>
      )}
      {selection && (
        <div style={{ visibility: annotationBusy ? 'hidden' : undefined }}>
          <SelectionCard
            selection={selection}
            busy={annotationBusy}
            error={annotationError}
            onCancel={() => {
              setSelection(null)
              setAnnotationError(null)
            }}
            onSubmit={(note) => void submitSelection(note)}
          />
        </div>
      )}
    </div>
  )
}
