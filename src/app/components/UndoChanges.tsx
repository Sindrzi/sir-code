// Undoing a reply's file changes: the line under the reply, and the dialog that
// shows what will happen to each file before anything does.

import { AlertTriangle, ChevronDown, FileDiff } from 'lucide-react'
import { useState } from 'react'

import type { CheckpointDiff, CheckpointEntry, CheckpointFile, CheckpointResult } from '../../shared/checkpoints'
import { actionLabel, fileId, filesLabel, undoOutcome, UNKEPT, useUndo, useUndoDiff, useUndoPlan, whyNot } from '../lib/checkpoints'
import { cx } from '../lib/cx'
import { Button, Dialog, Spinner, useToast } from './ui'

/** More rows than this only slow the dialog down; the rest is counted. */
const MAX_ROWS = 300

/** Under an imported reply that changed files: they are on the computer it came from. */
export function ChangedElsewhere({ files }: { files: number }) {
  return (
    <p className="mt-2 flex items-center gap-1.5 text-[12.5px] text-muted">
      <FileDiff className="size-3.5 shrink-0 text-faint" />
      {filesLabel(files)} changed, where this chat was written
    </p>
  )
}

/** Under a reply that changed files. */
export function FileChanges({ entry, disabled, onOpen }: { entry: CheckpointEntry; disabled?: boolean; onOpen: (messageId: string) => void }) {
  const back = entry.undone && entry.undoId
  if (entry.undone && !back) return null
  if (!entry.files) return entry.unkept ? <p className="mt-2 text-[12.5px] text-faint">{UNKEPT[entry.unkept]}</p> : null
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-muted">
      <span className="flex items-center gap-1.5">
        <FileDiff className="size-3.5 shrink-0 text-faint" />
        {back ? 'File changes undone' : `${filesLabel(entry.files)} changed`}
      </span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onOpen(back || entry.messageId)}
        className="-mx-1 inline-flex h-7 items-center rounded-[8px] px-1 font-medium text-fg underline decoration-line-strong underline-offset-[3px] transition-colors hover:decoration-fg disabled:opacity-50"
      >
        {back ? 'Put back' : 'Undo changes'}
      </button>
      {entry.unkept && <span className="text-faint">{UNKEPT[entry.unkept]}</span>}
    </p>
  )
}

const HIDDEN: Record<Extract<CheckpointDiff, { hidden: string }>['hidden'], string> = {
  folder: 'This is a folder.',
  link: 'This is a link to another file.',
  secret: 'This file may hold keys, so its content is not shown.',
  large: 'Too large to show here.',
  binary: 'Not a text file, so there is no line-by-line view.',
  different: 'The two versions differ too much to compare line by line.',
}

function Diff({ chatId, messageId, file }: { chatId: string; messageId: string; file: CheckpointFile }) {
  const { data: diff, error, isLoading } = useUndoDiff(chatId, messageId, file)
  if (isLoading) return <Spinner className="my-2 size-4" />
  if (!diff) return <p className="py-1 text-[12px] text-faint">{error?.message ?? 'This file changed meanwhile. Close and open the list again.'}</p>
  if ('hidden' in diff) return <p className="py-1 text-[12px] text-faint">{HIDDEN[diff.hidden]}</p>
  if (!diff.added && !diff.removed) return <p className="py-1 text-[12px] text-faint">No line differs: the file is empty, or only its permissions change.</p>
  return (
    <div className="code-view scrollbar-thin mt-1.5" role="group" aria-label={`Change to ${file.name}`}>
      {diff.rows.map((row, index) =>
        row.type === 'gap' ? (
          <div key={index} className="my-1 h-px bg-white/10" />
        ) : (
          <div key={index} className={cx('flex min-w-max', row.type === 'add' && 'bg-[#14311f]', row.type === 'del' && 'bg-[#3a1e1a]')}>
            <span className={cx('w-6 shrink-0 select-none text-center leading-[1.6]', row.type === 'add' ? 'text-[#a8d08d]' : row.type === 'del' ? 'text-[#e88f80]' : 'text-white/20')}>
              {row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' '}
            </span>
            <code className={cx('whitespace-pre pr-3 leading-[1.6]', row.type === 'add' && 'text-[#d7efc8]', row.type === 'del' && 'text-[#f0c5bd]')}>{row.line || ' '}</code>
          </div>
        ),
      )}
      {diff.cut ? <p className="px-3 py-1 text-[11px] text-white/40">… {diff.cut} more lines</p> : null}
    </div>
  )
}

function FileRow({ chatId, messageId, file, chosen, onToggle }: { chatId: string; messageId: string; file: CheckpointFile; chosen: boolean; onToggle: () => void }) {
  const [open, setOpen] = useState(false)
  const off = file.status === 'unavailable'
  return (
    <li className="py-1.5">
      <div className="flex items-start gap-2.5">
        <input
          type="checkbox"
          checked={chosen}
          disabled={off}
          onChange={onToggle}
          aria-label={`${actionLabel(file)} ${file.name}`}
          className="mt-1.5 size-4 shrink-0 accent-[var(--color-fg)] disabled:opacity-40"
        />
        <div className="min-w-0 flex-1">
          <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex min-h-7 w-full items-center gap-2 text-left">
            <span className={cx('min-w-0 flex-1 break-all font-mono text-[12px] leading-snug', off && 'text-faint')}>
              {file.name}
              {file.folder ? '/' : ''}
            </span>
            {file.later && <span className="shrink-0 text-[11.5px] text-faint">later reply</span>}
            <span className={cx('shrink-0 text-[12px]', off ? 'text-faint' : file.action === 'delete' ? 'text-danger' : 'text-muted')}>{off ? 'Stays' : actionLabel(file)}</span>
            <ChevronDown className={cx('size-3.5 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
          </button>
          {file.reason && (
            <p className={cx('mb-1 flex gap-1.5 text-[12px] leading-relaxed', file.status === 'conflict' ? 'text-warning' : 'text-faint')}>
              {file.status === 'conflict' && <AlertTriangle className="mt-[3px] size-3.5 shrink-0" />}
              {whyNot(file)}
            </p>
          )}
          {open && <Diff chatId={chatId} messageId={messageId} file={file} />}
        </div>
      </div>
    </li>
  )
}

function UndoList({ chatId, messageId, onClose }: { chatId: string; messageId: string; onClose: () => void }) {
  const back = messageId.startsWith('undo-')
  const { data, error, isLoading } = useUndoPlan(chatId, messageId)
  const undo = useUndo()
  const toast = useToast()
  // What the person switched, against the safe choice made for them.
  const [switched, setSwitched] = useState<Record<string, boolean>>({})
  const items = data?.items ?? []
  const isChosen = (file: CheckpointFile) => file.status !== 'unavailable' && (switched[fileId(file)] ?? file.status === 'ok')
  const chosen = items.filter(isChosen)
  const sorted = [...items].sort((a, b) => Number(a.status !== 'conflict') - Number(b.status !== 'conflict') || Number(a.status === 'unavailable') - Number(b.status === 'unavailable'))

  const report = (result: CheckpointResult, wasBack: boolean) => {
    const { text, tone } = undoOutcome(result, wasBack)
    const undoId = result.undoId
    toast(text, tone, {
      ms: undoId ? 12_000 : 6_000,
      ...(undoId && !wasBack ? { action: { label: 'Put back', onClick: () => void undo.mutateAsync({ chatId, messageId: undoId, files: result.done }).then((next) => report(next, true), fail) } } : {}),
    })
  }
  const fail = (reason: Error) => toast(reason.message || 'The changes could not be undone.', 'danger', { ms: 6_000 })

  return (
    <>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {data?.unkept && <p className="mb-2 text-[12.5px] leading-relaxed text-warning">{UNKEPT[data.unkept]}</p>}
        {isLoading ? (
          <div className="grid h-24 place-items-center">
            <Spinner />
          </div>
        ) : error ? (
          <p className="text-[13px] text-danger">{error.message}</p>
        ) : !items.length ? (
          <p className="text-[13px] text-muted">{data?.unkept ? 'No other changes of this reply are left to undo.' : back ? 'The files are already as they were before the undo.' : 'The files are already as they were before this reply.'}</p>
        ) : (
          <>
          {data?.former && (
            <p className="mb-2 break-words text-[12.5px] leading-relaxed text-warning">
              {data.former.gone ? `This reply worked in ${data.former.path}, which is gone or was moved. Files there cannot go back.` : `This reply worked in ${data.former.path}, which is not this chat’s folder now. Tick what should go back there.`}
            </p>
          )}
          {!back && items.some((file) => file.later) && <p className="mb-2 text-[12.5px] leading-relaxed text-muted">Later replies changed files too. Their changes build on this reply, so they go as well.</p>}
          <ul className="divide-y divide-line">
            {sorted.slice(0, MAX_ROWS).map((file) => (
              <FileRow key={fileId(file)} chatId={chatId} messageId={messageId} file={file} chosen={isChosen(file)} onToggle={() => setSwitched((all) => ({ ...all, [fileId(file)]: !isChosen(file) }))} />
            ))}
            {sorted.length > MAX_ROWS && <li className="py-2 text-[12px] text-faint">And {filesLabel(sorted.length - MAX_ROWS)} more, treated the same way.</li>}
          </ul>
          </>
        )}
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-6 py-4">
        <p className="min-w-[200px] flex-1 text-[12px] leading-relaxed text-faint">Not covered: files outside this chat’s folder, git’s own data, installed, built and cached folders, live terminals and other programs. Files you change while a command runs count as its changes.</p>
        <Button onClick={onClose}>{items.length ? 'Cancel' : 'Close'}</Button>
        {items.length > 0 && (
          <Button
            variant="primary"
            disabled={!chosen.length}
            loading={undo.isPending}
            onClick={() => void undo.mutateAsync({ chatId, messageId, files: chosen }).then((result) => (onClose(), report(result, back)), fail)}
          >
            {back ? `Put back ${filesLabel(chosen.length)}` : `Undo ${filesLabel(chosen.length)}`}
          </Button>
        )}
      </footer>
    </>
  )
}

export function UndoDialog({ chatId, messageId, onClose }: { chatId: string | undefined; messageId: string | null; onClose: () => void }) {
  const back = messageId?.startsWith('undo-')
  return (
    <Dialog
      open={Boolean(chatId && messageId)}
      onClose={onClose}
      title={back ? 'Put the changes back' : 'Undo changes'}
      description={back ? 'Files go back to how they were before the undo.' : 'Files go back to how they were before this reply.'}
      width={640}
      bare
    >
      {chatId && messageId && <UndoList key={messageId} chatId={chatId} messageId={messageId} onClose={onClose} />}
    </Dialog>
  )
}
