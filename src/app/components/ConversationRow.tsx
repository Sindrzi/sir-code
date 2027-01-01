import { Archive, ArchiveRestore, Check, Copy, CopyPlus, Download, Folder, Globe, MoreHorizontal, Pencil, Pin, Plus, Trash2 } from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router'

import type { Conversation, Project } from '../../shared/types'
import { useDeleteConversation, useDuplicateConversation, useProjects, useRenameConversation, useUpdateConversation } from '../lib/api'
import { openExport, type ChatName } from '../lib/chatFiles'
import { dragChat } from '../lib/chatDrag'
import type { ChatState } from '../lib/chatState'
import { useUnseen } from '../lib/chatTabs'
import { cx } from '../lib/cx'
import { placeOf, useDraftAt, type WaitingChat } from '../lib/newChats'
import { byComputer, isPhone } from '../lib/platform'
import { useProjectDialogs } from './ProjectDialogs'
import { Button, ConfirmDialog, Dialog, Input, Menu, useToast } from './ui'

const rowClass = (active: boolean) =>
  cx('flex min-h-9 items-center gap-2 rounded-control py-1.5 pl-3 pr-9 text-[13.5px] max-md:pr-12 transition-colors', active ? 'bg-surface text-fg shadow-card' : 'text-muted hover:bg-surface hover:text-fg')

const Marker = ({ active }: { active: boolean }) => (
  <span
    aria-hidden
    className={cx(
      'pointer-events-none absolute left-0 top-1/2 z-10 h-5 w-[2px] -translate-y-1/2 rounded-full bg-accent transition-opacity',
      active ? 'opacity-100' : 'opacity-0',
    )}
  />
)

/** What a row says: the name, what the chat is doing, and that its agent opened a page there. */
function RowText({ id, title, state, label }: { id: string; title: string; state: ChatState; label?: string }) {
  const opened = useUnseen(id)
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2">
        <span className="min-w-0 truncate">{title}</span>
        {state === 'working' && <span role="img" aria-label="Working" title="Working" className="round size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
        {opened && (
          <span role="img" aria-label="Page opened" title="A page was opened in this chat" className="shrink-0 text-accent">
            <Globe className="size-3" />
          </span>
        )}
      </span>
      {label && (
        <span className="flex min-w-0 items-center text-[11px]">
          <span className="shrink-0 rounded-[5px] bg-warning-soft px-1.5 text-[10.5px] font-medium leading-4 text-warning">{label}</span>
        </span>
      )}
    </span>
  )
}

/** Set while several chats are being marked in a list: every row is then a checkbox. */
export const MarkedChats = createContext<{ has(id: string): boolean; toggle(chat: ChatName): void } | null>(null)

/** A chat in a list. One the server does not have yet can only be opened. */
export function ConversationRow(props: { conversation: Conversation | WaitingChat; state: ChatState; archived?: boolean; note?: string }) {
  const marked = useContext(MarkedChats)
  if ('waiting' in props.conversation) return marked ? null : <WaitingRow chat={props.conversation} />
  return marked ? <MarkRow chat={props.conversation} checked={marked.has(props.conversation.id)} onToggle={marked.toggle} /> : <SavedRow {...props} conversation={props.conversation} />
}

function MarkRow({ chat, checked, onToggle }: { chat: Conversation; checked: boolean; onToggle: (chat: ChatName) => void }) {
  return (
    <li>
      <label className={cx(rowClass(false), 'cursor-pointer pr-3', checked && 'text-fg')}>
        <input type="checkbox" checked={checked} onChange={() => onToggle(chat)} className="size-4 shrink-0 accent-[var(--color-fg)]" />
        <span className="min-w-0 truncate">{chat.title}</span>
      </label>
    </li>
  )
}

function WaitingRow({ chat }: { chat: WaitingChat }) {
  const { pathname, state } = useLocation()
  const open = useDraftAt(state)
  const active = pathname === '/' && open === chat.id
  const { to, draft } = placeOf(chat)
  return (
    <li className="group relative">
      <Marker active={active} />
      <Link to={to} state={{ draft }} aria-current={active ? 'page' : undefined} className={rowClass(active)}>
        <RowText id={chat.id} title={chat.title} state={chat.waiting === 'sending' ? 'working' : null} label={chat.waiting === 'failed' ? 'Not sent' : undefined} />
      </Link>
    </li>
  )
}

/** With everything that can be done to it. `note` stands at its end, such as when it was used. */
function SavedRow({ conversation, state, archived = false, note }: { conversation: Conversation; state: ChatState; archived?: boolean; note?: string }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const active = id === conversation.id
  const [renaming, setRenaming] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  const [title, setTitle] = useState(conversation.title)
  const rename = useRenameConversation()
  const remove = useDeleteConversation()
  const duplicate = useDuplicateConversation()
  const update = useUpdateConversation()
  const projects = useProjects().data?.items ?? []
  const { create } = useProjectDialogs()
  const moveTo = (project: Project | null) =>
    update.mutate(
      { id: conversation.id, projectId: project?.id ?? null },
      {
        onSuccess: () => {
          setProjectOpen(false)
          toast(project ? `Moved to ${project.name}` : 'Moved out of the project')
        },
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not move this chat', 'danger'),
      },
    )
  const moveToNew = () => {
    setProjectOpen(false)
    create({ action: 'Create and move', then: moveTo })
  }
  return (
    // Rows are positioned, so a later one paints over an earlier one's menu:
    // lift the row whose menu is open (or hovered) above its neighbours.
    <li
      className={cx('group relative hover:z-20 focus-within:z-20', archived && 'opacity-75 hover:opacity-100')}
      // Onto a project, or out of one. Moving is not for a phone, as in the menu.
      onDragStart={isPhone() ? undefined : (event) => dragChat(event.dataTransfer, conversation)}
    >
      <Marker active={active} />
      <NavLink to={`/c/${conversation.id}`} className={rowClass(active)}>
        <RowText id={conversation.id} title={conversation.title} state={state} label={state === 'approval' ? 'Needs approval' : undefined} />
        {note && <span className="shrink-0 text-[12px] tabular-nums text-faint">{note}</span>}
      </NavLink>
      <span className={cx('absolute right-1 top-1/2 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-md:right-0 max-md:opacity-100', active && 'opacity-100')}>
        <Menu
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label={`Options for ${conversation.title}`} className="size-7">
              <MoreHorizontal />
            </Button>
          }
          items={[
            {
              label: conversation.pinned ? 'Unpin' : 'Pin',
              icon: <Pin />,
              onSelect: () => update.mutate({ id: conversation.id, pinned: !conversation.pinned }, { onError: () => toast('Could not pin this chat', 'danger') }),
            },
            {
              label: conversation.archived ? 'Unarchive' : 'Archive',
              icon: conversation.archived ? <ArchiveRestore /> : <Archive />,
              onSelect: () =>
                update.mutate(
                  { id: conversation.id, archived: !conversation.archived },
                  {
                    onSuccess: () => toast(conversation.archived ? 'Chat restored' : 'Chat archived'),
                    onError: () => toast('Could not archive this chat', 'danger'),
                  },
                ),
            },
            // Moving changes the folder and the rules of a chat, which a phone may not.
            ...(byComputer() ? [] : [{ label: 'Project…', icon: <Folder />, onSelect: () => setProjectOpen(true) }]),
            {
              label: 'Copy link',
              icon: <Copy />,
              onSelect: () => {
                void navigator.clipboard
                  .writeText(`${window.location.origin}/c/${conversation.id}`)
                  .then(() => toast('Chat link copied'))
                  .catch(() => toast('Could not copy the link', 'danger'))
              },
            },
            {
              label: 'Export…',
              icon: <Download />,
              onSelect: () => openExport([conversation]),
            },
            {
              label: 'Duplicate',
              icon: <CopyPlus />,
              onSelect: () =>
                duplicate.mutate({ id: conversation.id }, {
                  onSuccess: ({ conversation: copy }) => {
                    toast('Chat duplicated')
                    navigate(`/c/${copy.id}`)
                  },
                  onError: (error) => toast(error instanceof Error ? error.message : 'Could not duplicate this chat', 'danger'),
                }),
            },
            {
              label: 'Rename',
              icon: <Pencil />,
              onSelect: () => {
                setTitle(conversation.title)
                setRenaming(true)
              },
            },
            { label: 'Delete', icon: <Trash2 />, danger: true, onSelect: () => setConfirm(true) },
          ]}
        />
      </span>
      <Dialog
        open={projectOpen}
        onClose={() => setProjectOpen(false)}
        title="Move to project"
        description="Chats in a project share its folder, instructions, memory and secrets."
        width={440}
        footer={
          <Button onClick={moveToNew}>
            <Plus />
            New project…
          </Button>
        }
      >
        <ul className="space-y-1">
          <li>
            <button
              type="button"
              onClick={() => moveTo(null)}
              className="flex w-full items-center gap-2 rounded-tile px-2.5 py-2 text-left text-[13.5px] transition-colors hover:bg-surface-2"
            >
              <span className="min-w-0 flex-1">No project</span>
              {!conversation.projectId && <Check className="size-4 shrink-0 text-fg" />}
            </button>
          </li>
          {projects.map((project) => (
            <li key={project.id}>
              <button
                type="button"
                onClick={() => moveTo(project)}
                className="flex w-full items-center gap-2 rounded-tile px-2.5 py-2 text-left text-[13.5px] transition-colors hover:bg-surface-2"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{project.name}</span>
                  {project.path && <span className="block truncate font-mono text-[11.5px] text-faint">{project.path}</span>}
                </span>
                {conversation.projectId === project.id && <Check className="size-4 shrink-0 text-fg" />}
              </button>
            </li>
          ))}
        </ul>
      </Dialog>
      <Dialog
        open={renaming}
        onClose={() => setRenaming(false)}
        title="Rename chat"
        footer={
          <>
            <Button onClick={() => setRenaming(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={rename.isPending}
              disabled={!title.trim()}
              onClick={() => rename.mutate({ id: conversation.id, title: title.trim() }, { onSuccess: () => setRenaming(false), onError: () => toast('Could not rename this chat', 'danger') })}
            >
              Save
            </Button>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (title.trim()) rename.mutate({ id: conversation.id, title: title.trim() }, { onSuccess: () => setRenaming(false) })
          }}
        >
          <Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
        </form>
      </Dialog>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Delete this chat?"
        description="Its messages, attachments and the pictures made in it are removed for good. Files in your project stay."
        loading={remove.isPending}
        onConfirm={() =>
          // The row is gone from the list, and from the page, before the callbacks of `mutate` would run.
          remove.mutateAsync(conversation.id).then(
            () => {
              setConfirm(false)
              if (window.location.pathname === `/c/${conversation.id}`) navigate('/', { replace: true })
            },
            () => toast('Could not delete this chat', 'danger'),
          )
        }
      />
    </li>
  )
}
