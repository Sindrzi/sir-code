import { Check, LoaderCircle, Play } from 'lucide-react'
import { createContext, Fragment, useContext, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'

import { likelyEnd, pathPieces, wholePath } from '../../shared/pathText'
import { looksLikeFile } from '../../shared/fileKinds'
import { openAttachmentPreview } from '../lib/attachmentPreview'
import { chatOnScreen } from '../lib/chatTabs'
import { findCloudFile } from '../lib/cloudFiles'
import { cx } from '../lib/cx'
import { desktop, type ServerPlan, type ServerStart } from '../lib/desktop'
import { noComputer } from '../lib/transport'
import { useToast } from './ui'

/** The folder that paths of this chat are read from. Null for a chat without one. */
export const FileBase = createContext<string | null>(null)
/** The chat they stand in: of two chats' files with one name, a name alone means its own. */
export const FileChat = createContext('')

/** A path the model linked to, as opposed to a web address. */
export function filePathFromHref(href?: string): string | null {
  if (!href) return null
  let value = href.trim()
  try {
    value = decodeURIComponent(value)
  } catch {
    /* keep the text as written */
  }
  return wholePath(value) || (value && looksLikeFile(value) && !/[:\\/]/.test(value)) ? value : null
}

// --- Whether a path is there -------------------------------------------------

type Found = { length: number; dir: boolean } | null
const KEPT = 15_000
/** Each look is a request to the service. */
const KEPT_CLOUD = 5 * 60_000
const asked = new Map<string, { at: number; answer: Promise<Found> }>()
function findPath(text: string, base: string | null, chat: string): Promise<Found> {
  const files = desktop()?.files
  const cloud = noComputer()
  if (!files?.find && !cloud) return Promise.resolve(null)
  const key = `${chat}\n${base ?? ''}\n${text}`
  const known = asked.get(key)
  if (known && Date.now() - known.at < (cloud ? KEPT_CLOUD : KEPT)) return known.answer
  if (asked.size > 2_000) asked.clear()
  const answer: Promise<Found> = cloud
    ? findCloudFile(chat, text.slice(0, likelyEnd(text))).then((found) => found && { length: likelyEnd(text), dir: false }, () => null)
    : files!.find!(text, base, chat).catch(() => null)
  asked.set(key, { at: Date.now(), answer })
  return answer
}

/** `sure` is a link at once, `maybe` when the disk has it. The text behind a path, as in "C:\My files\a.txt is ready", stays text. */
export function PathText({ text, sure = false, code = false, whole = false, plain }: { text: string; sure?: boolean; code?: boolean; /** All of the text is the path. */ whole?: boolean; /** How it looks when it is no link. */ plain?: ReactNode }) {
  const base = useContext(FileBase)
  const chat = useContext(FileChat)
  const [found, setFound] = useState<{ text: string; answer: Found } | null>(null)
  const needed = !whole || !sure
  useEffect(() => {
    if (!needed) return
    let live = true
    void findPath(text, base, chat).then((answer) => live && setFound({ text, answer }))
    return () => {
      live = false
    }
  }, [text, base, chat, needed])

  const answer = found?.text === text ? found.answer : null
  const other = plain ?? (code ? <code>{text}</code> : text)
  if (!sure && (!answer || (whole && answer.length < text.trim().length))) {
    // Nothing is there, but a path may still follow in the text behind the first word.
    const word = whole ? text.length : text.search(/\s|$/)
    return word < text.length ? (
      <>
        {text.slice(0, word)}
        <Pieces text={text.slice(word)} />
      </>
    ) : (
      other
    )
  }
  const likely = whole ? text.length : likelyEnd(text)
  // A file that is not there keeps its whole name, also when a folder on the way exists.
  const end = whole ? text.length : answer && !(likely > answer.length && /[\\/]/.test(text.slice(answer.length, likely))) ? answer.length : likely
  const path = text.slice(0, end)
  return (
    <>
      <FileLink path={path}>{code ? <code>{path}</code> : path}</FileLink>
      <Pieces text={text.slice(end)} />
    </>
  )
}

function Pieces({ text }: { text: string }) {
  const pieces = useMemo(() => pathPieces(text), [text])
  return pieces.map((piece, at) => (piece.path ? <PathText key={at} text={piece.text} sure={piece.path === 'sure'} /> : <Fragment key={at}>{piece.text}</Fragment>))
}

/** Opens a path in the side panel, or the menu of it. */
export function useOpenPath() {
  const base = useContext(FileBase)
  const chat = useContext(FileChat)
  const toast = useToast()
  return async (path: string, how: 'open' | 'menu' = 'open') => {
    if (noComputer()) return openAttachmentPreview([{ label: path.split('/').at(-1) || path, mention: { kind: 'file', ref: path, place: { conversationId: chat } } }])
    const files = desktop()?.files
    if (!files) return toast('Open this file in the desktop app.', 'danger')
    try {
      const result = await files[how](path, base, chat)
      if (!result.ok) toast(result.error ?? 'Could not open this file.', 'danger')
    } catch {
      toast('Could not open this file.', 'danger')
    }
  }
}

/** A linked file: a click opens it in the side panel, a right click offers more; a server entry gets Play. */
export function FileLink({ path, children }: { path: string; children: ReactNode }) {
  const api = desktop()?.files
  const base = useContext(FileBase)
  const chat = useContext(FileChat)
  const openPath = useOpenPath()
  const toast = useToast()
  const [plan, setPlan] = useState<ServerPlan | null>(null)
  const [starting, setStarting] = useState(false)
  const [started, setStarted] = useState(false)

  useEffect(() => {
    if (!api?.server) return
    let live = true
    api
      .server(path, base, chat)
      .then((found) => live && setPlan(found))
      .catch(() => live && setPlan(null))
    return () => {
      live = false
    }
  }, [api, path, base, chat])

  const on = (how: 'open' | 'menu') => (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    void openPath(path, how)
  }

  const start = async (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (!api?.startServer || starting) return
    setStarting(true)
    try {
      const result: ServerStart = await api.startServer(path, chatOnScreen(), base)
      if (!result.ok) {
        toast(result.error ?? 'Could not start the server.', 'danger')
        return
      }
      setStarted(true)
      if (result.message) toast(result.message)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not start the server.', 'danger')
    } finally {
      setStarting(false)
    }
  }

  return (
    <span className={cx('max-w-full', plan && 'inline-flex items-center gap-1 align-baseline')}>
      <a
        href={path}
        onClick={on('open')}
        onAuxClick={(event) => event.button === 1 && on('open')(event)}
        onContextMenu={on('menu')}
        draggable={false}
        title={noComputer() ? `Open ${path}` : `Open ${path} in the side panel · right click for more`}
        className="cursor-pointer break-words rounded-[3px] font-medium text-accent underline decoration-accent/40 decoration-1 underline-offset-2 transition-colors hover:bg-accent-soft/60 hover:decoration-accent"
      >
        {children}
      </a>
      {plan && (
        <button
          type="button"
          onClick={start}
          disabled={starting}
          title={started ? `Server started (${plan.command})` : `Start server: ${plan.command}`}
          aria-label={started ? 'Server started' : `Start server with ${plan.command}`}
          className="inline-grid size-4.5 shrink-0 translate-y-[1px] place-items-center rounded-full bg-accent-soft text-accent transition-colors hover:bg-accent hover:text-bg disabled:opacity-60 [&_svg]:size-3"
        >
          {starting ? <LoaderCircle className="animate-spin" /> : started ? <Check /> : <Play className="translate-x-[0.5px] fill-current" />}
        </button>
      )}
    </span>
  )
}
