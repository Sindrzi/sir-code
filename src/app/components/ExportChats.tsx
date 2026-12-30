// Exporting one chat or several: what kind of file, and saving them.

import { useEffect, useRef, useState } from 'react'

import { exportChat, onOpenExport, placeFor, type ChatName, type ExportKind } from '../lib/chatFiles'
import { cx } from '../lib/cx'
import { Button, Dialog, useToast } from './ui'

const KINDS: { kind: ExportKind; title: string; about: string }[] = [
  { kind: 'whole', title: 'Whole chat (can be imported)', about: 'Everything in one file: messages, thinking, tools with their results, pictures and helpers.' },
  { kind: 'markdown', title: 'Markdown to read', about: 'The text, with thinking and tools in blocks that fold. It cannot be imported.' },
]

export function ExportChats() {
  const toast = useToast()
  const [chats, setChats] = useState<ChatName[]>([])
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<ExportKind>('whole')
  const [done, setDone] = useState<number | null>(null)
  const [failed, setFailed] = useState<{ chat: ChatName; why: string }[]>([])
  const running = useRef(false)
  useEffect(
    () =>
      onOpenExport((next) => {
        if (running.current || !next.length) return
        setChats(next)
        setFailed([])
        setOpen(true)
      }),
    [],
  )

  const start = async () => {
    if (running.current) return
    running.current = true
    try {
      const place = await placeFor(chats.length)
      if (!place) return
      setFailed([])
      const bad: typeof failed = []
      const names: string[] = []
      const taken = new Set<string>()
      let missing = 0
      for (const [at, chat] of chats.entries()) {
        setDone(at)
        try {
          const saved = await exportChat(chat.id, kind, place, taken)
          if (!saved) continue
          names.push(saved.name)
          missing += saved.missingPictures
        } catch (error) {
          bad.push({ chat, why: error instanceof Error ? error.message : 'It could not be exported.' })
        }
      }
      if (names.length) {
        const what = names.length === 1 ? `Exported ${names[0]}` : `Exported ${names.length} chats`
        toast(missing ? `${what}. ${missing === 1 ? 'One picture is' : `${missing} pictures are`} not in it, because ${missing === 1 ? 'it' : 'they'} could not be read or the file would be over 200 MB.` : what)
      }
      // What did not work stays, to be tried again.
      setFailed(bad)
      if (bad.length) setChats(bad.map((entry) => entry.chat))
      else setOpen(false)
    } finally {
      running.current = false
      setDone(null)
    }
  }

  const busy = done !== null
  return (
    <Dialog
      open={open}
      onClose={() => !busy && setOpen(false)}
      title={chats.length > 1 ? `Export ${chats.length} chats` : 'Export chat'}
      description={chats.length > 1 ? 'Each chat becomes a file of its own.' : chats[0]?.title}
      width={460}
      footer={
        <>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void start()} disabled={busy}>
            {busy ? (chats.length > 1 ? `Exporting ${done + 1} of ${chats.length}…` : 'Exporting…') : 'Export'}
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="space-y-2">
        <legend className="sr-only">What to export</legend>
        {KINDS.map((entry) => (
          <label key={entry.kind} className={cx('flex cursor-pointer items-start gap-3 rounded-tile border px-3 py-2.5 transition-colors', kind === entry.kind ? 'border-fg/40 bg-surface-2' : 'border-line hover:border-line-strong')}>
            <input type="radio" name="export-kind" checked={kind === entry.kind} onChange={() => setKind(entry.kind)} className="mt-[3px] size-4 shrink-0 accent-[var(--color-fg)]" />
            <span className="min-w-0">
              <span className="block text-[13.5px] font-medium leading-5">{entry.title}</span>
              <span className="mt-0.5 block text-[12.5px] leading-snug text-muted">{entry.about}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="mt-3 text-[12.5px] leading-relaxed text-muted">Tool results can hold private content, such as text from your files. Look before you share a file.</p>
      {failed.length > 0 && (
        <ul role="alert" className="mt-3 space-y-1 text-[12.5px] leading-relaxed text-danger">
          {failed.map(({ chat, why }) => (
            <li key={chat.id} className="break-words">
              {chats.length > 1 ? `“${chat.title}”: ${why}` : why}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  )
}
