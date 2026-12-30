// Importing chats from files: chosen or dropped, looked at first, then sent
// one by one. A file is content by others, so everything here is plain text.

import { useQueryClient } from '@tanstack/react-query'
import { FileUp } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { CHAT_FILE_ENDING } from '../../shared/chatFile'
import type { Conversation } from '../../shared/types'
import { importFile, isChatFileName, lookAt, onOpenImport, openImport, sortDropped, type Look } from '../lib/chatFiles'
import { cx } from '../lib/cx'
import { formatSize } from '../lib/desktop'
import { shortDay } from '../lib/format'
import { giveFiles } from '../lib/phone'
import { isPhone } from '../lib/platform'
import { Badge, Button, Dialog, Spinner, useToast } from './ui'

export type ImportEntry = { id: number; name: string; size: number; look: Look | null; chosen: boolean; failed?: string }

/** One file of the list. */
export function ImportRow({ entry, disabled, onToggle }: { entry: ImportEntry; disabled?: boolean; onToggle: () => void }) {
  const { look } = entry
  const problem = look && 'problem' in look ? look.problem : entry.failed
  const good = look && 'title' in look ? look : null
  return (
    <li>
      <label className={cx('flex min-h-11 items-start gap-3 px-3 py-2.5', good && !disabled && 'cursor-pointer')}>
        <input type="checkbox" checked={entry.chosen} disabled={!good || disabled} onChange={onToggle} aria-label={`Import ${good?.title ?? entry.name}`} className="mt-[3px] size-4 shrink-0 accent-[var(--color-fg)] disabled:opacity-40" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span dir="auto" className="min-w-0 truncate text-[13.5px] font-medium leading-5" title={good?.title ?? entry.name}>
              {good?.title ?? entry.name}
            </span>
            {good?.here && <Badge className="h-5 shrink-0 text-[11px]">Already here</Badge>}
          </span>
          {good && (
            <span className="block text-[12px] tabular-nums leading-snug text-faint">
              {[good.at ? shortDay(good.at) : '', `${good.messages.toLocaleString('en-US')} ${good.messages === 1 ? 'message' : 'messages'}`, formatSize(entry.size)].filter(Boolean).join(' · ')}
            </span>
          )}
          {problem && <span className="block break-words text-[12.5px] leading-snug text-danger">{problem}</span>}
          {!look && <span className="block text-[12px] text-faint">Reading…</span>}
        </span>
      </label>
    </li>
  )
}

export function ImportChats() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<ImportEntry[]>([])
  const [done, setDone] = useState<number | null>(null)
  const [over, setOver] = useState(false)
  const files = useRef(new Map<number, File>())
  const next = useRef(0)
  /** Changes when the dialog closes, which ends what still runs for it. */
  const round = useRef(0)
  const reading = useRef(Promise.resolve())
  const saving = useRef(false)
  /** Whether the dialog is on screen, for what ends after it was closed. */
  const shown = useRef(false)
  const [stopping, setStopping] = useState(false)
  const zone = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const busy = done !== null

  const add = useCallback((added: File[]) => {
    const mine = round.current
    const rows = added.map((file) => {
      const id = next.current++
      files.current.set(id, file)
      return { id, name: file.name, size: file.size, look: null, chosen: false }
    })
    setEntries((current) => [...current, ...rows])
    // One at a time: a file can be 200 MB.
    reading.current = reading.current.then(async () => {
      for (const row of rows) {
        if (round.current !== mine) return
        const file = files.current.get(row.id)
        const look = await lookAt(file!)
        if (round.current !== mine) return
        setEntries((current) => current.map((entry) => (entry.id === row.id ? { ...entry, look, chosen: 'title' in look } : entry)))
      }
    })
  }, [])

  const clear = () => {
    round.current++
    files.current.clear()
    setEntries([])
  }
  const close = () => {
    shown.current = false
    setOpen(false)
    // The chat that is being saved cannot be called back. The list stays until it is over.
    if (saving.current) setStopping(true)
    else clear()
  }
  // What the loop below asks between two chats.
  const stopped = useRef(false)
  stopped.current = stopping

  useEffect(
    () =>
      onOpenImport((dropped) => {
        shown.current = true
        setOpen(true)
        if (dropped.length) add(dropped)
      }),
    [add],
  )

  // A chat file dropped anywhere is meant for here, not for the message being
  // written. What a file is called is only known once it is dropped, so every
  // page takes files, also one without a message box or with one that is off.
  useEffect(() => {
    const holds = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes('Files'))
    /** After the message box, which goes by whether the event was taken already. */
    const last = (event: DragEvent) => {
      if (!holds(event)) return
      event.preventDefault()
      if (event.type === 'dragover' && event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onOver = () => window.addEventListener('dragover', last, { once: true })
    const onDrop = (event: DragEvent) => {
      if (!holds(event)) return
      // On the field of the dialog every file is meant for the list.
      if (zone.current?.contains(event.target as Node)) return
      const dropped = [...(event.dataTransfer?.files ?? [])]
      const folder = [...(event.dataTransfer?.items ?? [])].some((item) => item.webkitGetAsEntry?.()?.isDirectory)
      // The message box says what it says about folders, unless a chat is among them.
      if (!dropped.length || (folder && !dropped.some((file) => isChatFileName(file.name)))) return window.addEventListener('drop', last, { once: true })
      event.preventDefault()
      void sortDropped(dropped).then(({ chats, others }) => {
        if (chats.length) openImport(chats)
        if (others.length) giveFiles(others)
      })
    }
    window.addEventListener('dragover', onOver, true)
    window.addEventListener('drop', onDrop, true)
    return () => {
      for (const listener of [onOver, last]) window.removeEventListener('dragover', listener, listener === onOver)
      window.removeEventListener('drop', onDrop, true)
      window.removeEventListener('drop', last)
    }
  }, [])

  const chosen = entries.filter((entry) => entry.chosen)
  const start = async () => {
    saving.current = true
    try {
      await saveChosen()
    } finally {
      saving.current = false
      setDone(null)
      setStopping(false)
      if (!shown.current) clear()
    }
  }
  const saveChosen = async () => {
    const known = next.current
    const imported: Conversation[] = []
    for (const [at, entry] of chosen.entries()) {
      setDone(at)
      try {
        imported.push(await importFile(files.current.get(entry.id)!))
        files.current.delete(entry.id)
        setEntries((current) => current.filter((row) => row.id !== entry.id))
      } catch (error) {
        const failed = error instanceof Error ? error.message : 'This chat could not be imported.'
        setEntries((current) => current.map((row) => (row.id === entry.id ? { ...row, failed, chosen: false } : row)))
      }
      if (stopped.current) break
    }
    if (imported.length) {
      await client.invalidateQueries({ queryKey: ['conversations'] })
      toast(imported.length === 1 ? `Imported “${imported[0]!.title}”` : `Imported ${imported.length} chats`)
    }
    // Nothing is left to say, unless files were added meanwhile.
    if (!shown.current || imported.length < chosen.length || next.current > known) return
    shown.current = false
    setOpen(false)
    if (imported.length === 1) navigate(`/c/${imported[0]!.id}`)
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Import chats"
      description={`Files that end in ${CHAT_FILE_ENDING}, made with “Whole chat” in Export.`}
      width={520}
      footer={
        <>
          {busy && <Spinner className="mr-auto size-4" />}
          <Button onClick={close}>{stopping ? 'Close' : busy ? 'Stop' : 'Cancel'}</Button>
          <Button variant="primary" disabled={busy || !chosen.length} onClick={() => void start()}>
            {stopping ? 'Stopping…' : busy ? `Importing ${done + 1}…` : chosen.length > 1 ? `Import ${chosen.length} chats` : 'Import'}
          </Button>
        </>
      }
    >
        <button
          ref={zone}
          type="button"
          disabled={busy}
          onClick={() => picker.current?.click()}
          onDragOver={(event) => {
            event.preventDefault()
            setOver(true)
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setOver(false)
            if (!busy) add([...event.dataTransfer.files])
          }}
          className={cx('flex w-full flex-col items-center gap-1.5 rounded-card border border-dashed px-4 text-center transition-colors disabled:opacity-60', entries.length ? 'py-3.5' : 'py-8', over ? 'border-accent bg-accent-soft/50' : 'border-line-strong hover:bg-surface-2')}
        >
          <FileUp className="size-5 text-faint" />
          <span className="text-[13.5px] font-medium">Choose files</span>
          {!isPhone() && <span className="text-[12.5px] text-faint">or drop them on the window</span>}
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          // A phone knows no such ending, and would offer nothing.
          accept={isPhone() ? undefined : '.json,.md'}
          className="hidden"
          aria-label="Chat files"
          onChange={(event) => {
            add([...(event.target.files ?? [])])
            event.target.value = ''
          }}
        />
        {stopping && <p className="mt-3 text-[12.5px] text-muted">Stopping after the chat that is being imported now. The others stay in the list.</p>}
        {entries.length > 0 && (
          <ul aria-label="Files to import" className="mt-3 divide-y divide-line rounded-card border border-line">
            {entries.map((entry) => (
              <ImportRow key={entry.id} entry={entry} disabled={busy} onToggle={() => setEntries((current) => current.map((row) => (row.id === entry.id ? { ...row, chosen: !row.chosen } : row)))} />
            ))}
          </ul>
        )}
        <p className="mt-3 text-[12.5px] leading-relaxed text-muted">An imported chat is a new one. It starts in Ask, without a project or a folder. Import only files from people you trust: the model reads what is in them.</p>
    </Dialog>
  )
}
