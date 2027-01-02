// The @ side of the composer: the menu, the files that were pasted, dropped or
// added, and the names that stand for both in the text.
//
// The text is the only truth. An attached file is a mention in it, and the
// file is attached for as long as that mention is there: removing one removes
// the other, and undo (which the browser keeps, because every edit here is a
// typed one) brings both back. The composer shows @[name]; the message that
// leaves it carries the full token.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react'

import {
  activeMention,
  cleanLabel,
  compactMentions,
  expandLabels,
  mentionToken,
  parseMentions,
  shownToken,
  tokensByLabel,
  uniqueLabel,
  type Mention,
  type MentionItem,
  type MentionResults,
} from '../../shared/mentions'
import type { FileFacts } from '../../shared/fileFacts'
import type { InputImage } from '../../shared/types'
import { flatMentions } from '../components/MentionMenu'
import { api, ApiError } from './api'
import { placeParams, type MentionPlace, type PreviewItem } from './attachmentPreview'
import { isCloudFile } from './cloudFiles'
import { attachmentText, desktop, type Attachment } from './desktop'
import { changeWords, inWords, replaceInWords, wordsFor } from './returnedWords'

/** What a model can be shown directly; anything else is a file to read. */
const PICTURE = /^image\/(?:png|jpe?g|gif|webp)$/
const INLINE_CHARS = 4_000
const MAX_BYTES = 200 * 1024 * 1024
/** Files of earlier messages stay a while, for a send that failed. */
const KEEP = 20

export type ComposerFile = Attachment & {
  label: string
  /** The mention's address: local-… until the file is kept on disk. */
  ref: string
  saving: boolean
  /** Shows the file here: an object URL, a data URL, or the kept copy's link. */
  url?: string
  downloadUrl?: string
}

type Added = { attachment: Attachment; body?: Blob }

// The files of every chat's message box. The text of each says which are its
// own, so a message left half written finds them again.
let pool: ComposerFile[] = []
const poolListeners = new Set<() => void>()
const readPool = () => pool
const onPool = (listener: () => void) => {
  poolListeners.add(listener)
  return () => poolListeners.delete(listener)
}
const change = (update: (files: ComposerFile[]) => ComposerFile[]) => {
  pool = update(pool)
  poolListeners.forEach((listener) => listener())
}

const isLocal = (file: ComposerFile) => file.ref.startsWith('local-')

const dataUrlOf = (blob: Blob) =>
  new Promise<string | undefined>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined)
    reader.onerror = () => resolve(undefined)
    reader.readAsDataURL(blob)
  })

export function useComposerMentions({
  chat,
  full,
  setFull,
  input,
  place,
  disabled,
  onError,
}: {
  /** The chat whose message box this is now, by the id it began with. */
  chat: string
  full: string
  setFull: (value: string) => void
  input: RefObject<HTMLTextAreaElement | null>
  place: MentionPlace
  disabled?: boolean
  onError: (message: string | null) => void
}) {
  // Every name seen here and what it stands for, so undo can bring one back.
  const known = useRef(new Map<string, string>())
  const mentions = useMemo(() => {
    for (const [label, token] of tokensByLabel(full)) known.current.set(label, token)
    return parseMentions(full)
  }, [full])
  const value = useMemo(() => compactMentions(full), [full])
  const chatRef = useRef(chat)
  chatRef.current = chat
  const fullRef = useRef(full)
  fullRef.current = full
  const setFullRef = useRef(setFull)
  setFullRef.current = setFull
  const write = useCallback((next: string) => {
    fullRef.current = next
    setFullRef.current(next)
  }, [])
  const onChange = useCallback((shown: string) => write(expandLabels(shown, known.current)), [write])

  /** Types into the textarea, so the browser's undo knows about it. */
  const type = useCallback(
    (start: number, end: number, text: string) => {
      const el = input.current
      if (!el) return
      el.focus()
      el.setSelectionRange(start, end)
      // A box that is switched off does not take the focus; the words must not land in another field.
      const done = document.activeElement !== el ? false : text ? document.execCommand('insertText', false, text) : start === end || document.execCommand('delete')
      if (done) return
      onChange(el.value.slice(0, start) + text + el.value.slice(end))
      requestAnimationFrame(() => el.setSelectionRange(start + text.length, start + text.length))
    },
    [input, onChange],
  )

  // ---- attached files ----

  const all = useSyncExternalStore(onPool, readPool, readPool)
  /** Names given since the last message; undo may still bring them back. */
  const given = useRef(new Set<string>())
  const files = useMemo(
    () => all.filter((file) => mentions.some((mention) => mention.kind === 'attachment' && mention.ref === file.ref && mention.label === file.label)),
    [all, mentions],
  )

  /** Points a file's mention at its kept copy, or takes it out of the text. */
  const settle = useCallback(
    (label: string, local: string, ref: string | null) => {
      const before = mentionToken({ kind: 'attachment', ref: local, label })
      const after = ref ? mentionToken({ kind: 'attachment', ref, label }) : ''
      // Another chat may be open by now, with a file of the same name.
      if (known.current.get(label) === before) {
        if (after) known.current.set(label, after)
        else known.current.delete(label)
      }
      if (fullRef.current.includes(before)) write(fullRef.current.replaceAll(before, after))
      replaceInWords(before, after)
    },
    [write],
  )

  const keep = useCallback(
    async (label: string, local: string, { attachment, body }: Added) => {
      const update = (patch: Partial<ComposerFile>) => change((all) => all.map((file) => (file.ref === local ? { ...file, ...patch, saving: false } : file)))
      try {
        if (!body) {
          // The desktop app already copied it into its workspace.
          const root = (await desktop()?.workspace())?.replace(/\\/g, '/').replace(/\/$/, '')
          if (!root || !attachment.path) throw new Error('That file could not be read.')
          const ref = `${root}/${attachment.path}`
          settle(label, local, ref)
          update({ ref })
          return
        }
        const params = placeParams(place)
        params.set('name', label)
        params.set('chat', place.conversationId ?? chat)
        if (attachment.modified) params.set('modified', String(Math.floor(attachment.modified)))
        const saved = await api<{ path: string; bytes: number; mediaType: string; url: string; facts?: FileFacts }>(`/mentions/upload?${params}`, { method: 'POST', body })
        settle(label, local, saved.path)
        update({ ref: saved.path, path: saved.path, mediaType: saved.mediaType, url: saved.url, downloadUrl: isCloudFile(saved.url) ? saved.url : `${saved.url}?download=1`, facts: saved.facts })
      } catch (error) {
        const offline = !(error instanceof ApiError) || error.code === 'offline'
        // Without the desktop service a picture or a short text still fits
        // inside the message, as it did before files were kept.
        if (offline && attachment.kind === 'image' && attachment.dataUrl) return update({})
        const text = offline && body && body.size <= INLINE_CHARS * 4 ? await body.text().catch(() => null) : null
        if (text !== null && text.length <= INLINE_CHARS && !/[\u0000\uFFFD]/.test(text)) return update({ kind: 'inline', content: text })
        settle(label, local, null)
        change((all) => all.filter((file) => file.ref !== local))
        onError(`${label}: ${error instanceof Error ? error.message : 'could not be added.'}`)
      }
    },
    [chat, onError, place, settle],
  )

  /** Attaches files and writes their mentions at the caret. */
  const attach = useCallback(
    (added: Added[]) => {
      const el = input.current
      if (!added.length) return
      // Reading a file takes a moment, and another chat may be open by now: these belong to the one they were given to.
      const away = chatRef.current !== chat || !el
      const taken = new Set([...(away ? [] : given.current), ...parseMentions(away ? wordsFor(chat) : fullRef.current).map((mention) => mention.label)])
      const fresh = added.map((entry): { file: ComposerFile; entry: Added } => {
        const label = uniqueLabel(entry.attachment.name, taken)
        taken.add(label)
        const ref = `local-${Math.random().toString(36).slice(2, 10)}`
        if (!away) {
          given.current.add(label)
          known.current.set(label, mentionToken({ kind: 'attachment', ref, label }))
        }
        const url = entry.attachment.dataUrl ?? (entry.body ? URL.createObjectURL(entry.body) : undefined)
        return { entry, file: { ...entry.attachment, label, ref, saving: true, url } }
      })
      change((all) => [...all, ...fresh.map(({ file }) => file)])
      if (away) {
        const tokens = fresh.map(({ file }) => mentionToken({ kind: 'attachment', ref: file.ref, label: file.label })).join(' ')
        changeWords(chat, (current) => `${current}${/(?:^|\s)$/.test(current) ? '' : ' '}${tokens} `)
        for (const { file, entry } of fresh) void keep(file.label, file.ref, entry)
        return
      }
      const start = el.selectionStart
      const before = el.value.slice(0, start)
      const after = el.value.slice(el.selectionEnd)
      const text = `${/(?:^|[\s(])$/.test(before) ? '' : ' '}${fresh.map(({ file }) => shownToken(file.label)).join(' ')}${/^[\s.,;:!?)]/.test(after) ? '' : ' '}`
      type(start, el.selectionEnd, text)
      for (const { file, entry } of fresh) void keep(file.label, file.ref, entry)
    },
    [chat, input, keep, type],
  )

  const addAttachments = useCallback(
    (list: Attachment[]) => {
      const added = list.map(async (attachment): Promise<Added> => {
        if (attachment.dataUrl) {
          const extension = attachment.mediaType?.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
          const name = /\.(?:png|jpe?g|gif|webp)$/i.test(attachment.name) ? attachment.name : `${attachment.name}.${extension}`
          return { attachment: { ...attachment, name }, body: await (await fetch(attachment.dataUrl)).blob() }
        }
        return attachment.content === undefined ? { attachment } : { attachment, body: new Blob([attachment.content]) }
      })
      void Promise.all(added).then(attach, () => onError('That file could not be read.'))
    },
    [attach, onError],
  )

  const addFiles = useCallback(
    async (list: File[]) => {
      onError(null)
      const large = list.filter((file) => file.size > MAX_BYTES)
      if (large.length) onError(`${large[0].name} is larger than ${MAX_BYTES / 1024 / 1024} MB.`)
      const added = await Promise.all(
        list
          .filter((file) => file.size <= MAX_BYTES)
          .map(async (file): Promise<Added> => {
            const dataUrl = PICTURE.test(file.type) ? await dataUrlOf(file) : undefined
            const name = file.name || `file.${file.type.split('/')[1] || 'bin'}`
            return { body: file, attachment: { kind: dataUrl ? 'image' : 'workspace', name, size: file.size, modified: file.lastModified || undefined, mediaType: file.type || undefined, dataUrl } }
          }),
      )
      attach(added)
    },
    [attach, onError],
  )

  /** Files out of a paste or a drop. Folders cannot be read this way. */
  const takeFiles = useCallback(
    (data: DataTransfer | null): boolean => {
      const items = Array.from(data?.items ?? []).filter((item) => item.kind === 'file')
      if (!items.length || disabled) return false
      const folders = items.filter((item) => item.webkitGetAsEntry?.()?.isDirectory)
      const picked = items.filter((item) => !folders.includes(item)).flatMap((item) => item.getAsFile() ?? [])
      void addFiles(picked).then(() => {
        if (folders.length) onError('Folders cannot be dropped here. Right-click + and choose Folder instead.')
      })
      return true
    },
    [addFiles, disabled, onError],
  )

  // A file dropped anywhere in the window lands in the message; without this
  // the window would leave the app to show the file.
  const [dropping, setDropping] = useState(false)
  useEffect(() => {
    const hasFiles = (event: DragEvent) => !event.defaultPrevented && Boolean(event.dataTransfer?.types.includes('Files'))
    let leaving = 0
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
      window.clearTimeout(leaving)
      setDropping(!disabled)
      // dragover repeats while the pointer is inside; silence means it left.
      leaving = window.setTimeout(() => setDropping(false), 250)
    }
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      window.clearTimeout(leaving)
      setDropping(false)
      takeFiles(event.dataTransfer)
    }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.clearTimeout(leaving)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [disabled, takeFiles])

  /** Where every mention sits in the text as it is shown. */
  const spans = useCallback((): { mention: Mention; start: number; end: number; long: boolean }[] => {
    let shift = 0
    return parseMentions(fullRef.current).map((mention) => {
      const long = fullRef.current.startsWith('@[', mention.start)
      const length = long ? shownToken(mention.label).length : mention.end - mention.start
      const start = mention.start - shift
      shift += mention.end - mention.start - length
      return { mention, start, end: start + length, long }
    })
  }, [])

  const remove = useCallback(
    (mention: Pick<Mention, 'kind' | 'ref'>) => {
      for (const span of spans().reverse()) {
        if (span.mention.kind !== mention.kind || span.mention.ref !== mention.ref) continue
        const text = input.current?.value ?? ''
        // One of the two spaces around it goes too.
        const tail = text[span.end] === ' ' && (span.start === 0 || /\s/.test(text[span.start - 1])) ? 1 : 0
        type(span.start, span.end + tail, '')
      }
    },
    [input, spans, type],
  )

  // ---- the @ menu ----

  const [caret, setCaret] = useState(-1)
  const active = useMemo(() => (caret < 0 || disabled ? null : activeMention(value, Math.min(caret, value.length))), [caret, value, disabled])
  const [closedAt, setClosedAt] = useState(-1)
  const [index, setIndex] = useState(0)
  const [answer, setAnswer] = useState<{ query: string; results: MentionResults } | null>(null)
  const query = active && active.start !== closedAt ? active.query : null
  const { conversationId, workdir, projectId, kind } = place

  // The desktop service forgets picked folders when the app restarts; the chat
  // still names its own, so @ may look in it again.
  useEffect(() => {
    if (workdir) void desktop()?.allowWorkspace(workdir)
  }, [workdir])
  useEffect(() => {
    if (!active) setClosedAt(-1)
  }, [active])
  useEffect(() => {
    if (query === null) {
      setAnswer(null)
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(
      () => {
        const params = placeParams({ conversationId, workdir, projectId, kind, chat })
        params.set('q', query)
        api<MentionResults>(`/mentions?${params}`, { signal: controller.signal }).then(
          (results) => {
            if (controller.signal.aborted) return
            setAnswer({ query, results })
            setIndex(0)
          },
          () => controller.signal.aborted || setAnswer({ query, results: { files: [], attachments: [], artifacts: [], chats: [] } }),
        )
      },
      query ? 120 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, conversationId, workdir, projectId, kind, chat])

  const items = flatMentions(answer?.results ?? null)
  const settled = answer?.query === query
  const menu = query === null || (answer && !items.length) ? null : { results: answer?.results ?? null, index }

  const pick = useCallback(
    (item: MentionItem) => {
      if (!active) return
      const tokens = tokensByLabel(fullRef.current)
      let label = cleanLabel(item.label)
      let token = mentionToken({ ...item, label })
      if (token.startsWith('@[')) {
        // Two chats with one title still need two names in the text.
        const others = new Map([...tokens].filter(([, other]) => !other.endsWith(token.slice(token.lastIndexOf('](')))))
        label = uniqueLabel(label, others)
        token = mentionToken({ ...item, label })
        known.current.set(label, token)
      }
      const shown = token.startsWith('@[') ? shownToken(label) : token
      const after = value.slice(active.start + 1 + active.query.length)
      setClosedAt(active.start)
      type(active.start, active.start + 1 + active.query.length, `${shown}${/^[\s.,;:!?)]/.test(after) ? '' : ' '}`)
    },
    [active, type, value],
  )

  /** Opens the menu from a button: types an @ where the caret is. */
  const openMenu = useCallback(() => {
    const el = input.current
    if (!el) return
    const start = el.selectionStart
    type(start, el.selectionEnd, /(?:^|[\s(])$/.test(el.value.slice(0, start)) ? '@' : ' @')
    setCaret(el.selectionStart)
  }, [input, type])

  /** True when the key was meant for the menu or for a whole mention. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing) return false
    const take = () => {
      event.preventDefault()
      return true
    }
    if (menu) {
      if (event.key === 'Escape') {
        setClosedAt(active!.start)
        return take()
      }
      if (items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        setIndex((at) => (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
        return take()
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey)) {
        if (settled && items[index]) pick(items[index])
        // The answer to a sentence is not worth waiting for; to one word it is.
        else if (/\s/.test(query ?? '')) return false
        return take()
      }
    }
    // Backspace right after @[name] takes the whole name, not its bracket.
    const el = event.currentTarget
    if (event.key === 'Backspace' && el.selectionStart === el.selectionEnd) {
      const span = spans().find((entry) => entry.long && entry.end === el.selectionStart)
      if (span) {
        type(span.start, span.end, '')
        return take()
      }
    }
    return false
  }

  /** What the message says besides its text: only what is not kept on disk. */
  const extras = files.flatMap((file) =>
    isLocal(file)
      ? [attachmentText({ ...file, name: file.label })]
      : file.context
        ? [attachmentText({ ...file, kind: 'image', name: file.label })]
        : [],
  )
  const imagesFor = (seesImages: boolean): InputImage[] =>
    files.flatMap((file) => (file.kind === 'image' && file.dataUrl && (seesImages || isLocal(file)) ? [{ name: file.label, dataUrl: file.dataUrl }] : []))

  /** The message left the composer: names may be used again. */
  const sent = () => {
    given.current = new Set()
    const dropped = pool.slice(0, -KEEP).filter((file) => !inWords(file.ref))
    for (const file of dropped) if (file.url?.startsWith('blob:')) URL.revokeObjectURL(file.url)
    if (dropped.length) change((all) => all.filter((file) => !dropped.includes(file)))
  }

  const previews: PreviewItem[] = files.map((file) => ({
    label: file.label,
    ...(file.url && file.mediaType && !file.mediaType.startsWith('text/') && /^(?:image|video|audio)\//.test(file.mediaType)
      ? { ready: { type: 'image' as const, name: file.label, mediaType: file.mediaType, bytes: file.size, facts: file.facts, url: file.url, downloadUrl: file.downloadUrl } }
      : isLocal(file)
        ? { ready: { type: 'text' as const, name: file.label, bytes: file.size, content: file.content ?? 'This file is still being added.' } }
        : { mention: { kind: 'attachment' as const, ref: file.ref, place } }),
  }))

  return {
    /** The text to show and to edit. */
    value,
    onChange,
    type,
    files,
    previews,
    /** Mentions that are not files added here, each once. */
    others: mentions.filter(
      (mention, at) =>
        !files.some((file) => mention.kind === 'attachment' && file.ref === mention.ref) &&
        mentions.findIndex((other) => other.kind === mention.kind && other.ref === mention.ref) === at,
    ),
    saving: files.some((file) => file.saving),
    /** A picture the chosen model could only be shown, not read from disk. */
    unsavedPicture: files.some((file) => file.kind === 'image' && !file.saving && isLocal(file)),
    extras,
    imagesFor,
    addAttachments,
    addFiles,
    takeFiles,
    remove,
    sent,
    dropping,
    menu,
    setIndex,
    pick,
    openMenu,
    onKeyDown,
    onSelect: () => {
      const el = input.current
      setCaret(el && el.selectionStart === el.selectionEnd ? el.selectionStart : -1)
    },
    onBlur: () => setCaret(-1),
  }
}
