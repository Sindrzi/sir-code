import { ArrowLeft, ChevronDown, Folder, MoreHorizontal, Pencil, Search, SquarePen, Trash2 } from 'lucide-react'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import type { Conversation, Project as ProjectInfo } from '../../shared/types'
import { ConversationRow } from '../components/ConversationRow'
import { LeaveGuard } from '../components/LeaveGuard'
import { InstructionsField, useProjectDialogs } from '../components/ProjectDialogs'
import { ProjectMemoryCard } from '../components/ProjectMemory'
import { SecretsView } from '../components/SecretsView'
import { Button, Input, Menu, Spinner, useToast } from '../components/ui'
import { useProject, useProjectConversations, useUpdateProject } from '../lib/api'
import { chatState } from '../lib/chatState'
import { cx } from '../lib/cx'
import { shortDay } from '../lib/format'
import { useChats } from '../lib/newChats'
import { byComputer, isPhone, ON_COMPUTER } from '../lib/platform'
import { noComputer } from '../lib/transport'
import { keepInstructions, projectChats, typedDraft, unsavedInstructions, type Draft } from '../lib/projects'
import { turnOf, useTurns } from '../lib/turn'

const ALL_TABS = [
  { id: 'chats', label: 'Chats' },
  { id: 'instructions', label: 'Instructions' },
  { id: 'memory', label: 'Memory' },
  { id: 'secrets', label: 'Secrets' },
] as const
type TabId = (typeof ALL_TABS)[number]['id']
/** Secrets are for commands and own tools, which need a computer. */
const tabs = () => ALL_TABS.filter(({ id }) => id !== 'secrets' || !noComputer())

const showTab = (tab: HTMLElement | null) => tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })

const card = 'rounded-card bg-surface p-1.5 shadow-card'

function Chats({ project }: { project: ProjectInfo }) {
  const all = useChats()
  const own = useProjectConversations(project.id)
  const turns = useTurns()
  const [text, setText] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const chats = projectChats(project.id, all.items, own.data?.items)
  if (!chats.length && (own.isLoading || all.isLoading)) {
    return (
      <div className="grid place-items-center py-16">
        <Spinner />
      </div>
    )
  }
  if (!chats.length) {
    return (
      <div className="rounded-card border border-dashed border-line px-6 py-12 text-center">
        <p className="text-[13.5px] font-medium">No chats yet</p>
        <p className="mt-1 text-[12.5px] text-faint">{byComputer() ? 'Start one here. On your computer you can also move chats in.' : 'Start one here, or move one in from its menu in the sidebar.'}</p>
      </div>
    )
  }
  const query = text.trim().toLowerCase()
  const found = chats.filter((chat) => chat.title.toLowerCase().includes(query))
  const archived = found.filter((chat) => chat.archived)
  const active = found.filter((chat) => !chat.archived)
  const groups = [
    { name: 'Pinned', items: active.filter((chat) => chat.pinned) },
    { name: 'Recent', items: active.filter((chat) => !chat.pinned) },
  ].filter((group) => group.items.length)
  const rows = (items: Conversation[]) => (
    <ul className={cx(card, 'space-y-0.5')}>
      {items.map((chat) => (
        <ConversationRow
          key={chat.id}
          conversation={chat}
          state={chatState(chat, turnOf(turns, chat.id))}
          archived={chat.archived}
          note={shortDay(chat.updatedAt)}
        />
      ))}
    </ul>
  )
  // What is searched for may be archived.
  const open = showArchived || Boolean(query)
  return (
    <div className="space-y-5">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
        <Input value={text} onChange={(event) => setText(event.target.value)} placeholder="Search chats" aria-label="Search chats" className="h-10 pl-9" />
      </div>
      {groups.map(({ name, items }) => (
        <section key={name}>
          {groups.length > 1 && <h2 className="mb-2 text-[12.5px] font-medium text-muted">{name}</h2>}
          {rows(items)}
        </section>
      ))}
      {!found.length && <p className="py-6 text-center text-[13px] text-faint">No chats match “{text.trim()}”.</p>}
      {archived.length > 0 && (
        <section>
          <button type="button" aria-expanded={open} disabled={Boolean(query)} onClick={() => setShowArchived((shown) => !shown)} className="mb-2 flex items-center gap-1.5 rounded-tile text-[12.5px] font-medium text-muted transition-colors enabled:hover:text-fg">
            Archived <span className="tabular-nums text-faint">{archived.length}</span>
            <ChevronDown className={cx('size-3.5 text-faint transition-transform', open && 'rotate-180')} />
          </button>
          {open && rows(archived)}
        </section>
      )}
    </div>
  )
}

function Instructions({ project }: { project: ProjectInfo }) {
  const toast = useToast()
  const save = useUpdateProject()
  // Null while nothing was typed, so a change from elsewhere shows by itself.
  const [draft, setDraft] = useState(() => (byComputer() ? null : unsavedInstructions(project.id)))
  const dirty = draft !== null && draft.text !== project.instructions
  const change = (text: string | null) => {
    const next = typedDraft(draft, text, project.instructions, save.isPending)
    setDraft(next)
    keepInstructions(project.id, next)
  }
  if (byComputer()) {
    return (
      <div className={cx(card, 'p-4')}>
        <InstructionsField value={project.instructions} onChange={() => {}} rows={10} readOnly />
        <p className="mt-2 text-[12px] text-faint">{ON_COMPUTER}</p>
      </div>
    )
  }
  const submit = () =>
    save.mutate(
      { id: project.id, instructions: draft!.text },
      {
        onSuccess: ({ project: saved }) => {
          // What was typed while it was being saved stays.
          const left = (typed: Draft | null) => (typed === null || typed.text === saved.instructions ? null : { text: typed.text, from: saved.instructions })
          setDraft(left)
          keepInstructions(project.id, left(unsavedInstructions(project.id)))
          toast('Instructions saved')
        },
        onError: (error) => {
          // Typed back to what is still saved: nothing is left to keep.
          setDraft((typed) => (typed?.text === project.instructions ? null : typed))
          if (unsavedInstructions(project.id)?.text === project.instructions) keepInstructions(project.id, null)
          toast(error instanceof Error ? error.message : 'Could not save the instructions', 'danger')
        },
      },
    )
  return (
    <div className={cx(card, 'p-4')}>
      <p className="mb-3 text-[12.5px] leading-relaxed text-faint">Given to the agent with every reply in this project.</p>
      <InstructionsField value={draft?.text ?? project.instructions} onChange={change} rows={14} />
      <div className="mt-2 flex items-center justify-end gap-2">
        {dirty && (
          <>
            <span className="mr-auto text-[12.5px] text-warning">{draft.from === project.instructions ? 'Not saved yet' : 'Not saved yet, and the saved text has changed since you started'}</span>
            <Button variant="ghost" onClick={() => change(project.instructions)}>
              Undo changes
            </Button>
          </>
        )}
        <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={submit}>
          Save
        </Button>
      </div>
      {dirty && <LeaveGuard onDiscard={() => change(null)} />}
    </div>
  )
}

function Memory({ project }: { project: ProjectInfo }) {
  return (
    <ProjectMemoryCard target={{ projectId: project.id }}>
      {!project.path && !noComputer() && (
        <p className="mb-3 text-[12.5px] leading-relaxed text-muted">
          This project has no folder, so only your own files count. {isPhone() ? 'You can choose one on your computer.' : 'Give it one under Edit to keep a SIR.md there.'}
        </p>
      )}
    </ProjectMemoryCard>
  )
}

const VIEWS: Record<TabId, (props: { project: ProjectInfo }) => ReactNode> = {
  chats: Chats,
  instructions: Instructions,
  memory: Memory,
  secrets: ({ project }) => <SecretsView projectId={project.id} />,
}

function Tabs({ tab }: { tab: TabId }) {
  const [, setParams] = useSearchParams()
  const choose = (id: TabId) =>
    setParams(
      (params) => {
        if (id === 'chats') params.delete('tab')
        else params.set('tab', id)
        return params
      },
      { replace: true },
    )
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    const all = tabs()
    const at = all.findIndex((entry) => entry.id === tab)
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[event.key]
    if (to === undefined) return
    event.preventDefault()
    const next = (to + all.length) % all.length
    choose(all[next]!.id)
    ;(event.currentTarget.children[next] as HTMLElement).focus()
  }
  return (
    <div role="tablist" aria-label="Project" onKeyDown={onKey} className="flex max-w-full overflow-x-auto rounded-control bg-surface-2 p-0.5 sm:w-fit">
      {tabs().map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`project-${id}`}
          aria-selected={tab === id}
          aria-controls="project-view"
          tabIndex={tab === id ? 0 : -1}
          ref={tab === id ? showTab : undefined}
          onClick={() => choose(id)}
          className={cx(
            'flex h-8 shrink-0 items-center justify-center rounded-[7px] px-3 text-[12.5px] font-medium transition-colors max-sm:flex-1',
            tab === id ? 'bg-surface text-fg shadow-card' : 'text-faint hover:text-muted',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function Missing({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid h-full place-items-center p-6 text-center">
      <div>
        <span className="mx-auto grid size-10 place-items-center rounded-tile bg-surface-2 text-faint">
          <Folder className="size-5" />
        </span>
        <h1 className="mt-3 text-[15px] font-medium">{title}</h1>
        {children}
      </div>
    </div>
  )
}

export function Project() {
  const { projectId } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { project, gone, error, refetch } = useProject(projectId)
  const { edit, remove } = useProjectDialogs()
  if (!project) {
    if (gone) {
      return (
        <Missing title="This project is not here any more.">
          <p className="mt-1 text-[13px] text-muted">It was deleted, or the link is wrong. Chats of a deleted project stay in the sidebar.</p>
          <Button className="mt-4" onClick={() => navigate('/projects')}>
            All projects
          </Button>
        </Missing>
      )
    }
    if (error) {
      return (
        <Missing title="This project could not be loaded.">
          <p className="mt-1 text-[13px] text-muted">{error.message}</p>
          <Button className="mt-4" onClick={refetch}>
            Try again
          </Button>
        </Missing>
      )
    }
    return (
      <div className="grid h-full place-items-center">
        <Spinner />
      </div>
    )
  }
  const tab = tabs().find((entry) => entry.id === params.get('tab'))?.id ?? 'chats'
  const View = VIEWS[tab]
  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-8 max-md:pt-3 sm:px-6 md:px-10 md:py-10">
        <Link to="/projects" className="inline-flex items-center gap-1.5 rounded-tile text-[12.5px] font-medium text-muted transition-colors hover:text-fg">
          <ArrowLeft className="size-3.5" />
          Projects
        </Link>
        <header className="mt-2 flex flex-wrap items-start justify-between gap-4 max-md:mt-0">
          <div className="min-w-0 flex-1 basis-64">
            <h1 className="break-words text-[28px] font-semibold leading-tight tracking-tight">{project.name}</h1>
            <p className="mt-1.5 flex items-start gap-1.5 text-[12.5px] text-muted">
              <Folder className="mt-0.5 size-3.5 shrink-0 text-faint" />
              {project.path ? <span className="min-w-0 break-all font-mono text-[12px]">{project.path}</span> : noComputer() ? 'Its chats share instructions and memory' : 'No folder: its chats may use the whole computer'}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="primary" onClick={() => navigate(`/?project=${project.id}`)}>
              <SquarePen />
              New chat
            </Button>
            <Menu
              trigger={
                <Button variant="ghost" size="icon" aria-label="Project options">
                  <MoreHorizontal />
                </Button>
              }
              items={[
                { label: byComputer() ? 'Rename' : 'Edit', icon: <Pencil />, onSelect: () => edit(project) },
                ...(byComputer() ? [] : [{ label: 'Delete', icon: <Trash2 />, danger: true, onSelect: () => remove(project) }]),
              ]}
            />
          </div>
        </header>
        <div className="mt-6">
          <Tabs tab={tab} />
        </div>
        {/* The key: another project's page starts with its own text. */}
        <div key={project.id} id="project-view" role="tabpanel" aria-labelledby={`project-${tab}`} className="mt-5">
          <View project={project} />
        </div>
      </div>
    </div>
  )
}
