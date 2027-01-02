// Creating, editing and deleting a project: one set of dialogs for the
// sidebar, the project pages, a new chat and Settings.

import { createContext, useContext, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router'

import { MAX_INSTRUCTIONS_CHARS } from '../../shared/config'
import type { Project } from '../../shared/types'
import { useConversations, useCreateProject, useDeleteProject, useProjectConversations, useSecretCount, useUpdateProject } from '../lib/api'
import { cx } from '../lib/cx'
import { desktop } from '../lib/desktop'
import { byComputer } from '../lib/platform'
import { noComputer } from '../lib/transport'
import { changedFields, deletedText, deletionText, keepInstructions, projectChats } from '../lib/projects'
import { leaveFreely } from './LeaveGuard'
import { Button, ConfirmDialog, Dialog, Input, useToast } from './ui'

type CreateOptions = {
  /** What happens with the new project; without it, its page opens. */
  then?: (project: Project) => void
  /** What the button says when something does happen with it. */
  action?: string
}
type Dialogs = { create: (options?: CreateOptions) => void; edit: (project: Project) => void; remove: (project: Project) => void }

const ProjectDialogs = createContext<Dialogs>({ create: () => {}, edit: () => {}, remove: () => {} })
export const useProjectDialogs = () => useContext(ProjectDialogs)

const PROMPT = 'How this project is built and tested.\nWhich files matter. Conventions to follow.'

export function InstructionsField({ value, onChange, rows, readOnly, className }: { value: string; onChange: (value: string) => void; rows: number; readOnly?: boolean; className?: string }) {
  return (
    <>
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value.slice(0, MAX_INSTRUCTIONS_CHARS))}
        rows={rows}
        readOnly={readOnly}
        spellCheck={false}
        placeholder={readOnly ? 'No instructions.' : PROMPT}
        aria-label="Project instructions"
        className={cx(
          'scrollbar-thin block w-full resize-y rounded-control border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] leading-relaxed text-fg placeholder:text-faint transition-[border-color,box-shadow] focus:border-accent/60 focus:outline-none focus:ring-[3px] focus:ring-accent/15',
          className,
        )}
      />
      {!readOnly && (
        <span className="mt-1 block text-right text-[11.5px] tabular-nums text-faint">
          {value.length.toLocaleString('en')} / {MAX_INSTRUCTIONS_CHARS.toLocaleString('en')}
        </span>
      )}
    </>
  )
}

const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? ''

function ProjectForm({ open, project, options, onClose }: { open: boolean; project: Project | null; options: CreateOptions; onClose: () => void }) {
  const toast = useToast()
  const navigate = useNavigate()
  const create = useCreateProject()
  const update = useUpdateProject()
  const form = useId()
  const [name, setName] = useState(project?.name ?? '')
  const [folder, setFolder] = useState(project?.path ?? '')
  const [instructions, setInstructions] = useState(project?.instructions ?? '')
  const phone = byComputer()
  const bridge = desktop()
  const saving = create.isPending || update.isPending

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim() || saving) return
    const saved = (next: Project) => {
      if (next.path) void bridge?.allowWorkspace(next.path)
      onClose()
      if (project) toast('Project saved')
      else if (options.then) options.then(next)
      else navigate(`/projects/${next.id}`)
    }
    const done = { onSuccess: ({ project: next }: { project: Project }) => saved(next), onError: (error: unknown) => toast(error instanceof Error ? error.message : 'Could not save the project', 'danger') }
    if (project) {
      // Only what was changed here: the rest may have been changed elsewhere since,
      // and the computer refuses the folder and the instructions from a phone.
      const changed = changedFields(project, { name, path: folder, instructions })
      if (Object.keys(changed).length) update.mutate({ id: project.id, ...changed }, done)
      else onClose()
    } else create.mutate({ name: name.trim(), path: folder.trim(), instructions }, done)
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={project ? (phone ? 'Rename project' : 'Edit project') : 'New project'}
      description={project ? undefined : noComputer() ? 'Its chats share instructions, files and memory.' : 'Its chats share a folder, instructions, memory and secrets.'}
      width={520}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={form} variant="primary" loading={saving} disabled={!name.trim()}>
            {project ? 'Save' : (options.action ?? 'Create project')}
          </Button>
        </>
      }
    >
      <form id={form} onSubmit={save} className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-[12.5px] font-medium">Name</span>
          <Input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} placeholder="Online shop" aria-label="Project name" />
        </label>
        {phone ? (
          <p className="text-[12px] text-faint">Its folder and instructions can only be set on your computer.</p>
        ) : (
          <>
            {!noComputer() && <div>
              <span className="mb-1 block text-[12.5px] font-medium">Folder</span>
              <span className="flex gap-2">
                <Input
                  value={folder}
                  maxLength={500}
                  onChange={(event) => setFolder(event.target.value)}
                  placeholder="/home/you/code/shop"
                  aria-label="Project folder"
                  spellCheck={false}
                  className="font-mono text-[12.5px]"
                />
                {bridge && (
                  <Button
                    onClick={async () => {
                      const picked = await bridge.pickFolder()
                      if (!picked) return
                      setFolder(picked)
                      setName((current) => current || lastPart(picked))
                    }}
                  >
                    Choose…
                  </Button>
                )}
              </span>
              <span className="mt-1 block text-[11.5px] text-faint">Its chats work inside this folder. Without one, they may use the whole computer.</span>
            </div>}
            <div>
              <span className="mb-1 block text-[12.5px] font-medium">Instructions</span>
              <InstructionsField value={instructions} onChange={setInstructions} rows={6} />
            </div>
          </>
        )}
      </form>
    </Dialog>
  )
}

function DeleteProject({ project, open, onClose }: { project: Project; open: boolean; onClose: () => void }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { pathname, search, state } = useLocation()
  const remove = useDeleteProject()
  const asked = open ? project.id : undefined
  const secrets = useSecretCount(asked)
  const own = useProjectConversations(asked)
  const all = useConversations().data?.items ?? []
  const counting = secrets.isLoading || own.isLoading
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title={`Delete “${project.name}”?`}
      description={counting ? 'Looking at what is in it…' : deletionText(project, projectChats(project.id, all, own.data?.items).length, secrets.data ?? (project.noSecrets ? 0 : null))}
      confirmLabel="Delete project"
      loading={counting || remove.isPending}
      onConfirm={() => {
        remove.mutate(project.id, {
          onSuccess: ({ secrets: gone }) => {
            keepInstructions(project.id, null)
            const here = pathname === `/projects/${project.id}`
            if (here) leaveFreely()
            onClose()
            toast(deletedText(gone))
            if (here) navigate('/projects', { replace: true })
            else if (new URLSearchParams(search).get('project') === project.id) navigate('/', { replace: true, state })
          },
          onError: (error) => toast(error instanceof Error ? error.message : 'Could not delete the project', 'danger'),
        })
      }}
    />
  )
}

/** Mounted once around the app's screens. */
export function ProjectDialogsProvider({ children }: { children: ReactNode }) {
  // The last one stays while its dialog slides away; the number starts a fresh form.
  const [form, setForm] = useState<{ project: Project | null; options: CreateOptions; at: number }>({ project: null, options: {}, at: 0 })
  const [formOpen, setFormOpen] = useState(false)
  const [deleting, setDeleting] = useState<Project | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const dialogs = useMemo<Dialogs>(() => {
    const show = (project: Project | null, options: CreateOptions = {}) => {
      setForm(({ at }) => ({ project, options, at: at + 1 }))
      setFormOpen(true)
    }
    return {
      create: (options) => show(null, options),
      edit: (project) => show(project),
      remove: (project) => {
        setDeleting(project)
        setDeleteOpen(true)
      },
    }
  }, [])
  return (
    <ProjectDialogs.Provider value={dialogs}>
      {children}
      {createPortal(
        <>
          <ProjectForm key={form.at} open={formOpen} project={form.project} options={form.options} onClose={() => setFormOpen(false)} />
          {deleting && <DeleteProject project={deleting} open={deleteOpen} onClose={() => setDeleteOpen(false)} />}
        </>,
        document.body,
      )}
    </ProjectDialogs.Provider>
  )
}
