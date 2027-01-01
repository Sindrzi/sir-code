// SIR.md and AGENTS.md: which ones a chat follows, and a plain editor for them.
// Shown by /memory for a chat, and in Settings for the person or a project.

import { ArrowLeft, FileText, Pencil, Plus, ShieldAlert } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import { memoryProblems, shownPath, type BlockedImport, type ProjectMemoryFile } from '../../shared/projectMemory'
import { isPhone } from '../lib/platform'
import { useProjects } from '../lib/api'
import {
  missingFiles,
  onOpenProjectMemory,
  useProjectMemory,
  useProjectMemoryFile,
  useSaveProjectMemoryFile,
  type MemoryTarget,
} from '../lib/projectMemory'
import { inCloud } from '../lib/transport'
import { Badge, Button, Dialog, Spinner, useToast } from './ui'

const SCOPES: Record<ProjectMemoryFile['scope'], string> = { user: 'Yours', project: 'Project', local: 'Local', import: 'Import' }
const REASONS: Record<BlockedImport['reason'], string> = {
  outside: 'Outside the project',
  secret: 'Looks like a secret',
  binary: 'Not a text file',
}
type Editing = { path: string; create: boolean }

function MemoryFiles({ target, onEdit }: { target: MemoryTarget; onEdit: (file: Editing) => void }) {
  const { data, error, isLoading } = useProjectMemory(target)
  if (isLoading) {
    return (
      <div className="grid h-24 place-items-center">
        <Spinner />
      </div>
    )
  }
  if (!data) return <p className="text-[12.5px] text-danger">{error?.message ?? 'Could not load the files.'}</p>
  const problems = memoryProblems(data)
  if (data.offline) return <p className="text-[12.5px] text-faint">{inCloud() ? 'SIR.md and AGENTS.md are files on a computer. In the cloud, write what every chat follows in Settings → Personalization, and what a project follows in its instructions.' : problems[0]}</p>
  const missing = missingFiles(data)
  return (
    <div className="space-y-4">
      {problems.map((problem) => (
        <p key={problem} className="rounded-control bg-warning-soft px-3 py-2 text-[12.5px] text-warning [overflow-wrap:anywhere]">
          {problem}
        </p>
      ))}
      {data.files.length ? (
        <ul className="divide-y divide-line" aria-label="Loaded files">
          {data.files.map((file) => {
            const name = shownPath(file.path, data)
            return (
              <li key={file.path} className="flex items-center gap-2.5 py-2 first:pt-0">
                <FileText className="size-4 shrink-0 text-faint" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[12.5px] font-medium" title={file.path}>
                    {name}
                  </span>
                  <span className="block truncate text-[11.5px] text-faint">
                    {file.chars.toLocaleString('en')} characters
                    {file.importedBy && ` · imported by ${shownPath(file.importedBy, data)}`}
                    {file.truncated && <span className="text-warning"> · too long, cut</span>}
                  </span>
                </span>
                <Badge>{SCOPES[file.scope]}</Badge>
                {file.scope !== 'import' && !isPhone() && (
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit ${name}`} onClick={() => onEdit({ path: file.path, create: false })}>
                    <Pencil />
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-[12.5px] text-faint">No SIR.md or AGENTS.md yet. {isPhone() ? 'You can create one on your computer.' : 'Create one below and new replies will follow it.'}</p>
      )}
      {data.blocked.length > 0 && (
        <div>
          <h4 className="flex items-center gap-1.5 text-[12.5px] font-medium">
            <ShieldAlert className="size-3.5 text-warning" />
            Imports that were not loaded
          </h4>
          <ul className="mt-1.5 space-y-1.5" aria-label="Blocked imports">
            {data.blocked.map((item) => (
              <li key={`${item.path}-${item.reason}`} className="text-[12px]">
                <span className="block break-all font-mono text-[12px]">{shownPath(item.path, data)}</span>
                <span className="text-[11.5px] text-faint">
                  {REASONS[item.reason]} · named in {shownPath(item.importedBy, data)}
                </span>
              </li>
            ))}
          </ul>
          {data.blocked.some((item) => item.reason === 'outside') && (
            <p className="mt-1.5 text-[11.5px] text-faint">A project's file can only import from its own folder. If you trust a file in your home folder, import it from your own SIR.md.</p>
          )}
        </div>
      )}
      {missing.length > 0 && !isPhone() && (
        <ul className="space-y-2 border-t border-line pt-3" aria-label="Files you can create">
          {missing.map((file) => (
            <li key={file.path} className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-medium">{file.title}</span>
                <span className="block text-[11.5px] text-faint">{file.description}</span>
              </span>
              <Button size="sm" aria-label={`Create ${file.title}`} onClick={() => onEdit({ path: file.path, create: true })}>
                <Plus />
                Create
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** The list and the editor in one dialog, so Escape and focus stay simple. */
function MemoryDialog({ target, editing, onEdit, onClose }: { target: MemoryTarget | null; editing: Editing | null; onEdit: (file: Editing | null) => void; onClose: () => void }) {
  // Kept while the dialog fades out.
  const [shown, setShown] = useState<MemoryTarget>({})
  useEffect(() => {
    if (target) setShown(target)
  }, [target])
  const toast = useToast()
  const file = useProjectMemoryFile(shown, target && editing && !editing.create ? editing.path : null)
  const save = useSaveProjectMemoryFile(shown)
  // What the editor was opened with; null until the text has arrived.
  const [opened, setOpened] = useState<string | null>(null)
  const [text, setText] = useState('')
  useEffect(() => {
    setOpened(null)
    setText('')
  }, [editing])
  useEffect(() => {
    if (!editing || editing.create || !file.data || opened !== null) return
    setOpened(file.data.content)
    setText(file.data.content)
  }, [editing, file.data, opened])
  const ready = Boolean(editing && (editing.create || opened !== null))

  const submit = () => {
    if (!editing) return
    save.mutate(
      { path: editing.path, content: text, previous: editing.create ? null : opened },
      {
        onSuccess: () => {
          toast('File saved')
          onEdit(null)
        },
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not save the file', 'danger'),
      },
    )
  }

  return (
    <Dialog
      open={Boolean(target)}
      onClose={onClose}
      title={editing ? (editing.create ? 'New instructions file' : 'Edit instructions') : 'Instruction files'}
      description={editing ? editing.path : 'The SIR.md and AGENTS.md files this chat follows. The lower one wins where they disagree.'}
      width={680}
      footer={
        editing ? (
          <>
            <Button variant="ghost" className="mr-auto" onClick={() => onEdit(null)}>
              <ArrowLeft />
              Back
            </Button>
            <Button variant="primary" loading={save.isPending} disabled={!ready || text === (opened ?? '')} onClick={submit}>
              Save
            </Button>
          </>
        ) : undefined
      }
    >
      {!editing ? (
        <MemoryFiles target={shown} onEdit={onEdit} />
      ) : ready ? (
        <>
          <textarea
            autoFocus
            value={text}
            maxLength={400_000}
            rows={16}
            spellCheck={false}
            onChange={(event) => setText(event.target.value)}
            placeholder={'# SIR.md\n\nAnswer in Polish.\nUse bun, not npm.\n@docs/architecture.md'}
            aria-label="File text"
            className="scrollbar-thin block w-full resize-y rounded-control border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] leading-relaxed text-fg placeholder:text-faint transition-[border-color,box-shadow] focus:border-accent/60 focus:outline-none focus:ring-[3px] focus:ring-accent/15"
          />
          <p className="mt-2 text-[11.5px] text-faint">Markdown. A line with @path pulls in another file. Never put keys or passwords here.</p>
        </>
      ) : file.error ? (
        <p className="text-[12.5px] text-danger">{file.error.message}</p>
      ) : (
        <div className="grid h-40 place-items-center">
          <Spinner />
        </div>
      )}
    </Dialog>
  )
}

/** /memory. Mounted once, opened from anywhere with openProjectMemory. */
export function ProjectMemoryDialog() {
  const [target, setTarget] = useState<MemoryTarget | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  useEffect(
    () =>
      onOpenProjectMemory(({ target: next, path }) => {
        setEditing(path ? { path, create: false } : null)
        setTarget(next)
      }),
    [],
  )
  return <MemoryDialog target={target} editing={editing} onEdit={setEditing} onClose={() => setTarget(null)} />
}

/** The files of one project, on its page. */
export function ProjectMemoryCard({ target, children }: { target: MemoryTarget; children?: ReactNode }) {
  const [editing, setEditing] = useState<Editing | null>(null)
  return (
    <div className="rounded-card bg-surface p-4 shadow-card">
      <p className="mb-3 text-[12.5px] leading-relaxed text-faint">SIR.md and AGENTS.md, read from disk at the start of every reply.</p>
      {children}
      <MemoryFiles target={target} onEdit={setEditing} />
      <MemoryDialog target={editing ? target : null} editing={editing} onEdit={setEditing} onClose={() => setEditing(null)} />
    </div>
  )
}

/** The same list in Settings, for every chat or one project. */
export function ProjectMemorySettings() {
  const { data: projects } = useProjects()
  const [projectId, setProjectId] = useState('')
  const [editing, setEditing] = useState<Editing | null>(null)
  const target: MemoryTarget = projectId ? { projectId } : {}
  const items = projects?.items ?? []
  return (
    <div className="mt-3 rounded-card bg-surface p-4 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[13px] font-medium">Instruction files</h3>
          <p className="text-[12px] text-faint">SIR.md and AGENTS.md, read from disk at the start of every reply. In a chat, /memory shows the ones it follows.</p>
        </div>
        {items.length > 0 && (
          <select
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            aria-label="Whose files"
            className="h-8 max-w-48 shrink-0 rounded-tile border border-line-strong bg-surface px-2 text-[12.5px] text-fg focus:border-accent/60 focus:outline-none focus:ring-[3px] focus:ring-accent/15"
          >
            <option value="">Every chat</option>
            {items.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="mt-3 border-t border-line pt-3">
        <MemoryFiles target={target} onEdit={setEditing} />
      </div>
      <MemoryDialog target={editing ? target : null} editing={editing} onEdit={setEditing} onClose={() => setEditing(null)} />
    </div>
  )
}
