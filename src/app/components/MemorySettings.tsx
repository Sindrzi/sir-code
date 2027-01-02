// What the assistant remembers about the person, shown and edited in Settings:
// small facts that travel in every prompt, and longer notes read on demand.

import { Brain, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { MemoryFact, MemoryNote, MemoryNoteFull } from '../../shared/types'
import { useDeleteMemoryFact, useDeleteMemoryNote, useMemory, useMemoryNote, useSaveMemoryFact, useSaveMemoryNote } from '../lib/api'
import { noteChanges } from '../lib/memoryNote'
import { noComputer } from '../lib/transport'
import { ProjectMemorySettings } from './ProjectMemory'
import { SettingsIntro } from './SettingsIntro'
import { Button, ConfirmDialog, Dialog, Input, Spinner, useToast } from './ui'

const fieldClass =
  'scrollbar-thin block w-full resize-y rounded-control border border-line bg-surface-2 px-3 py-2 text-[12.5px] leading-relaxed text-fg placeholder:text-faint transition-[border-color,box-shadow] focus:border-accent/60 focus:outline-none focus:ring-[3px] focus:ring-accent/15'

export function MemorySettings() {
  const { data } = useMemory()
  const toast = useToast()
  const saveFact = useSaveMemoryFact()
  const removeFact = useDeleteMemoryFact()
  const saveNote = useSaveMemoryNote()
  const removeNote = useDeleteMemoryNote()
  const facts = data?.facts ?? []
  const notes = data?.notes ?? []

  const [factOpen, setFactOpen] = useState(false)
  const [fact, setFact] = useState<{ id?: string; topic: string; value: string }>({ topic: '', value: '' })
  const [factDelete, setFactDelete] = useState<MemoryFact | null>(null)

  const [noteOpen, setNoteOpen] = useState(false)
  const [noteId, setNoteId] = useState<string | null>(null)
  const [note, setNote] = useState({ title: '', description: '', content: '' })
  const [noteDelete, setNoteDelete] = useState<MemoryNote | null>(null)
  const detail = useMemoryNote(noteOpen ? noteId : null)
  // The note as it was read for this opening. Without it there is nothing to save over.
  const [read, setRead] = useState<MemoryNoteFull | null>(null)
  const unread = Boolean(noteId) && !read

  // The full text of a note arrives after the dialog opens: titles and
  // descriptions are all the list carries.
  // Taken once: a later refetch must not replace what is being typed.
  useEffect(() => {
    if (!noteOpen || read || !detail.data || !detail.isFetchedAfterMount || detail.data.id !== noteId) return
    setRead(detail.data)
    setNote({ title: detail.data.title, description: detail.data.description, content: detail.data.content })
  }, [noteOpen, noteId, read, detail.data, detail.isFetchedAfterMount])

  const openFact = (entry?: MemoryFact) => {
    setFact(entry ? { id: entry.id, topic: entry.topic, value: entry.value } : { topic: '', value: '' })
    setFactOpen(true)
  }

  const openNote = (entry?: MemoryNote) => {
    setNoteId(entry?.id ?? null)
    setRead(null)
    setNote(entry ? { title: entry.title, description: entry.description, content: '' } : { title: '', description: '', content: '' })
    setNoteOpen(true)
  }

  const submitFact = () =>
    saveFact.mutate(fact, {
      onSuccess: () => {
        setFactOpen(false)
        toast(fact.id ? 'Fact saved' : 'Fact added')
      },
      onError: (error) => toast(error instanceof Error ? error.message : 'Could not save the fact', 'danger'),
    })

  const submitNote = () =>
    saveNote.mutate(
      read ? noteChanges(read, note) : note,
      {
        onSuccess: () => {
          setNoteOpen(false)
          toast(noteId ? 'Note saved' : 'Note added')
        },
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not save the note', 'danger'),
      },
    )

  return (
    <section>
      <SettingsIntro
        Icon={Brain}
        title="Memory"
        description="What the assistant remembers about you between chats. Facts are small details it puts in every prompt; notes are longer and read only when they matter."
      />

      <div className="mt-3 rounded-card bg-surface p-4 shadow-card">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[13px] font-medium">Facts</h3>
            <p className="text-[12px] text-faint">Always added to the system prompt of every chat.</p>
          </div>
          <Button size="sm" onClick={() => openFact()}>
            <Plus />
            Add fact
          </Button>
        </div>
        {facts.length ? (
          <ul className="mt-2 divide-y divide-line border-t border-line">
            {facts.map((entry) => (
              <li key={entry.id} className="flex items-start gap-2 py-2 max-md:flex-wrap max-md:gap-y-0">
                <span className="w-28 shrink-0 max-md:w-full truncate pt-0.5 font-mono text-[11.5px] text-faint" title={entry.topic}>
                  {entry.topic}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[12.5px] leading-snug">{entry.value}</span>
                <span className="flex shrink-0 items-center">
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit fact ${entry.topic}`} onClick={() => openFact(entry)}>
                    <Pencil />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Delete fact ${entry.topic}`} onClick={() => setFactDelete(entry)}>
                    <Trash2 />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[12.5px] text-faint">Nothing saved yet. The assistant adds facts as it learns them, or add one here.</p>
        )}
      </div>

      <div className="mt-3 rounded-card bg-surface p-4 shadow-card">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[13px] font-medium">Notes</h3>
            <p className="text-[12px] text-faint">One topic each. Their titles and descriptions are in every prompt; the text is read on demand.</p>
          </div>
          <Button size="sm" onClick={() => openNote()}>
            <Plus />
            New note
          </Button>
        </div>
        {notes.length ? (
          <ul className="mt-2 divide-y divide-line border-t border-line">
            {notes.map((entry) => (
              <li key={entry.id} className="flex items-start gap-2 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{entry.title}</span>
                  {entry.description && <span className="block truncate text-[12px] text-faint">{entry.description}</span>}
                </span>
                <span className="flex shrink-0 items-center">
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit note ${entry.title}`} onClick={() => openNote(entry)}>
                    <Pencil />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Delete note ${entry.title}`} onClick={() => setNoteDelete(entry)}>
                    <Trash2 />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[12.5px] text-faint">No notes yet. They are a good place for hobbies, projects and progress.</p>
        )}
      </div>

      {!noComputer() && <ProjectMemorySettings />}

      <Dialog
        open={factOpen}
        onClose={() => setFactOpen(false)}
        title={fact.id ? 'Edit fact' : 'Add fact'}
        description="One small, stable detail, e.g. name, age, city or how you like answers."
        width={480}
        footer={
          <>
            <Button onClick={() => setFactOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={saveFact.isPending} disabled={!fact.topic.trim() || !fact.value.trim()} onClick={submitFact}>
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-[12.5px] font-medium">Topic</span>
            <Input value={fact.topic} maxLength={60} onChange={(event) => setFact({ ...fact, topic: event.target.value })} placeholder="name" aria-label="Fact topic" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12.5px] font-medium">Value</span>
            <textarea
              value={fact.value}
              maxLength={800}
              rows={3}
              onChange={(event) => setFact({ ...fact, value: event.target.value })}
              placeholder="Marek, 34, Kraków. Prefers short answers."
              aria-label="Fact value"
              className={fieldClass}
            />
          </label>
        </div>
      </Dialog>

      <Dialog
        open={noteOpen}
        onClose={() => setNoteOpen(false)}
        title={noteId ? 'Edit note' : 'New note'}
        description="One topic per note: the current project, hobbies, learning progress."
        width={640}
        footer={
          <>
            <Button onClick={() => setNoteOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={saveNote.isPending}
              disabled={!note.title.trim() || unread}
              onClick={submitNote}
            >
              Save
            </Button>
          </>
        }
      >
        {unread && detail.isError && !detail.isFetching ? (
          <div className="grid h-40 place-content-center justify-items-center gap-3">
            <p className="text-[12.5px] text-faint">Could not load the note.</p>
            <Button size="sm" onClick={() => void detail.refetch()}>
              Try again
            </Button>
          </div>
        ) : unread ? (
          <div className="grid h-40 place-items-center">
            <Spinner />
          </div>
        ) : (
          <div className="space-y-3">
            <label className="block">
              <span className="mb-1 block text-[12.5px] font-medium">Title</span>
              <Input value={note.title} maxLength={80} onChange={(event) => setNote({ ...note, title: event.target.value })} placeholder="Current project" aria-label="Note title" />
            </label>
            <label className="block">
              <span className="mb-1 block text-[12.5px] font-medium">Description</span>
              <Input
                value={note.description}
                maxLength={300}
                onChange={(event) => setNote({ ...note, description: event.target.value })}
                placeholder="Sir Code — a chat app with local file tools"
                aria-label="Note description"
              />
            </label>
            <label className="block">
              <span className="mb-1 flex items-baseline justify-between gap-3 text-[12.5px] font-medium">
                Text
                <span className="text-[11px] font-normal text-faint">Markdown, one point per line</span>
              </span>
              <textarea
                value={note.content}
                maxLength={50_000}
                rows={12}
                onChange={(event) => setNote({ ...note, content: event.target.value })}
                placeholder="What is going on, what was decided, what comes next."
                aria-label="Note text"
                className={`${fieldClass} font-mono`}
              />
            </label>
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={Boolean(factDelete)}
        onClose={() => setFactDelete(null)}
        title={`Delete the fact “${factDelete?.topic ?? ''}”?`}
        description="It is removed from every chat's prompt."
        loading={removeFact.isPending}
        onConfirm={() => {
          if (!factDelete) return
          removeFact.mutate(factDelete.id, {
            onSuccess: () => {
              setFactDelete(null)
              toast('Fact deleted')
            },
            onError: () => toast('Could not delete the fact', 'danger'),
          })
        }}
      />

      <ConfirmDialog
        open={Boolean(noteDelete)}
        onClose={() => setNoteDelete(null)}
        title={`Delete the note “${noteDelete?.title ?? ''}”?`}
        description="Its text is removed for good."
        loading={removeNote.isPending}
        onConfirm={() => {
          if (!noteDelete) return
          removeNote.mutate(noteDelete.id, {
            onSuccess: () => {
              setNoteDelete(null)
              toast('Note deleted')
            },
            onError: () => toast('Could not delete the note', 'danger'),
          })
        }}
      />
    </section>
  )
}
