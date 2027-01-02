// The sidebar's projects: each a group that folds, with its newest chats.

import { ChevronRight, Folder, FolderOpen, MoreHorizontal, Pencil, Plus, SquarePen, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link, useMatch, useNavigate } from 'react-router'

import type { Conversation, Project } from '../../shared/types'
import { useUpdateConversation } from '../lib/api'
import { useChatDrop } from '../lib/chatDrag'
import type { ChatState } from '../lib/chatState'
import { cx } from '../lib/cx'
import { useNewChatReplaces } from '../lib/newChats'
import { byComputer } from '../lib/platform'
import { chatCount, closedProjects, projectChats, projectsByActivity, setProjectClosed, sidebarChats } from '../lib/projects'
import { noComputer } from '../lib/transport'
import { ConversationRow } from './ConversationRow'
import { useProjectDialogs } from './ProjectDialogs'
import { Button, Menu, useToast } from './ui'

/** More projects than this are on their page. */
const LISTED = 8

/** Moves a dragged chat to a project, or with null out of its project. */
export function useMoveChat(project: Project | null) {
  const update = useUpdateConversation()
  const toast = useToast()
  return useChatDrop(project?.id ?? null, (id) =>
    update.mutate(
      { id, projectId: project?.id ?? null },
      {
        onSuccess: () => toast(project ? `Moved to ${project.name}` : 'Moved out of the project'),
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not move this chat', 'danger'),
      },
    ),
  )
}

/** What can be done to a project, wherever it is listed. Deleting stays on the computer. */
export function useProjectMenu(project: Project) {
  const navigate = useNavigate()
  const { edit, remove } = useProjectDialogs()
  const newChat = { label: 'New chat', icon: <SquarePen />, onSelect: () => navigate(`/?project=${project.id}`) }
  return [
    { label: 'Open', icon: <FolderOpen />, onSelect: () => navigate(`/projects/${project.id}`) },
    newChat,
    { label: byComputer() ? 'Rename' : 'Edit', icon: <Pencil />, onSelect: () => edit(project) },
    ...(byComputer() ? [] : [{ label: 'Delete', icon: <Trash2 />, danger: true, onSelect: () => remove(project) }]),
  ]
}

const more = 'flex h-8 items-center rounded-control px-3 text-[12.5px] text-faint transition-colors hover:bg-surface hover:text-fg'

function ProjectGroup({ project, chats, openId, stateOf, closed, onClosed }: { project: Project; chats: Conversation[]; openId: string | undefined; stateOf: (chat: Conversation) => ChatState; closed: boolean; onClosed: (closed: boolean) => void }) {
  const menu = useProjectMenu(project)
  const drop = useMoveChat(project)
  // Pinned chats are listed at the top of the sidebar.
  const rest = chats.filter((chat) => !chat.pinned)
  const shown = sidebarChats(rest, openId)
  // Some may be too old for the chat list; the project's page has them all.
  const total = chatCount(project, chats)
  // A folded group must not hide that a chat in it waits for the person.
  const states = closed ? rest.map(stateOf) : []
  const state = states.includes('approval') ? 'approval' : states.includes('working') ? 'working' : null
  return (
    <li {...drop.handlers} className={cx('rounded-control', drop.over && 'bg-surface ring-1 ring-accent')}>
      <div className="group/project relative flex items-center rounded-control text-muted transition-colors focus-within:z-20 hover:z-20 hover:bg-surface hover:text-fg">
        <h3 className="min-w-0 flex-1">
          <button type="button" aria-expanded={!closed} onClick={() => onClosed(!closed)} title={project.path || undefined} className="flex h-9 w-full items-center gap-2 rounded-control pl-2 text-left text-[13.5px] font-medium">
            <span className="grid size-4 shrink-0 place-items-center text-faint">
              <Folder className="size-4 group-hover/project:hidden" />
              <ChevronRight className={cx('hidden size-4 transition-transform group-hover/project:block', !closed && 'rotate-90')} />
            </span>
            <span className="min-w-0 truncate">{project.name}</span>
            {state === 'working' && <span role="img" aria-label="Working" title="Working" className="round size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
            {state === 'approval' && <span role="img" aria-label="Needs approval" title="Needs approval" className="round size-1.5 shrink-0 rounded-full bg-warning" />}
          </button>
        </h3>
        <span className="flex shrink-0 items-center pr-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/project:opacity-100 pointer-coarse:opacity-100 max-md:pr-0 max-md:opacity-100">
          <Link to={`/?project=${project.id}`} replace={useNewChatReplaces()} onClick={() => onClosed(false)} aria-label={`New chat in ${project.name}`} title={`New chat in ${project.name}`} className="grid size-7 place-items-center rounded-tile text-muted transition-colors hover:bg-surface-2 hover:text-fg">
            <Plus className="size-4" />
          </Link>
          <Menu
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label={`Options for ${project.name}`} className="size-7">
                <MoreHorizontal />
              </Button>
            }
            items={menu}
          />
        </span>
      </div>
      {!closed && (
        <div className="mb-1.5 ml-4 border-l border-line/70 pl-1">
          <ul className="space-y-0.5">
            {shown.map((chat) => (
              <ConversationRow key={chat.id} conversation={chat} state={stateOf(chat)} />
            ))}
          </ul>
          {shown.length < rest.length || chats.length < total ? (
            <Link to={`/projects/${project.id}`} className={more} aria-label={`Show all ${total} chats in ${project.name}`}>
              Show all {total}
            </Link>
          ) : (
            !rest.length && <p className="px-3 py-1.5 text-[12.5px] text-faint">{chats.length ? 'Its chats are pinned.' : 'No chats yet'}</p>
          )}
        </div>
      )}
    </li>
  )
}

export function ProjectGroups({ projects, conversations, stateOf }: { projects: Project[] | undefined; conversations: Conversation[]; stateOf: (chat: Conversation) => ChatState }) {
  const { create } = useProjectDialogs()
  const openId = useMatch('/c/:id')?.params.id
  const [closed, setClosed] = useState(closedProjects)
  const sorted = projectsByActivity(projects ?? [], conversations)
  return (
    // A chat let go between the projects stays where it was.
    <section className="mb-4" aria-label="Projects" onDragOver={(event) => event.stopPropagation()} onDrop={(event) => event.stopPropagation()}>
      <header className="flex items-center pl-3 pr-1 max-md:pr-0">
        <h2 className="min-w-0 flex-1">
          <Link to="/projects" className="inline-flex items-center rounded-tile text-[10.5px] font-semibold uppercase tracking-[0.08em] text-faint transition-colors hover:text-fg max-md:text-[12px]!">
            Projects
          </Link>
        </h2>
        <Button variant="ghost" size="icon-sm" className="size-7" aria-label="New project" title="New project" onClick={() => create()}>
          <Plus />
        </Button>
      </header>
      <ul className="space-y-0.5">
        {sorted.slice(0, LISTED).map((project) => (
          <ProjectGroup
            key={project.id}
            project={project}
            chats={projectChats(project.id, conversations)}
            openId={openId}
            stateOf={stateOf}
            closed={closed.includes(project.id)}
            onClosed={(value) => setClosed(setProjectClosed(project.id, value))}
          />
        ))}
      </ul>
      {sorted.length > LISTED && (
        <Link to="/projects" className={more}>
          All {sorted.length} projects
        </Link>
      )}
      {projects?.length === 0 && <p className="px-3 pb-1 text-[12.5px] leading-snug text-faint">{noComputer() ? 'Chats that share instructions, files and memory.' : 'Chats that share a folder, instructions and secrets.'}</p>}
    </section>
  )
}
