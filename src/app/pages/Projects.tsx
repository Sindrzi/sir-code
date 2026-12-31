import { Folder, MoreHorizontal, Plus, Search } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import type { Conversation, Project } from '../../shared/types'
import { useProjectDialogs } from '../components/ProjectDialogs'
import { useProjectMenu } from '../components/ProjectGroups'
import { Button, Input, Menu, Spinner } from '../components/ui'
import { useConversations, useProjects } from '../lib/api'
import { shortDay } from '../lib/format'
import { chatCount, countOf, projectChats, projectsByActivity } from '../lib/projects'

function Row({ project, chats }: { project: Project; chats: Conversation[] }) {
  const menu = useProjectMenu(project)
  const count = chatCount(project, chats)
  const used = Math.max(project.lastChatAt ?? 0, chats[0]?.updatedAt ?? 0)
  return (
    <li className="flex items-center gap-2 py-1.5 pl-4 pr-2">
      <Link to={`/projects/${project.id}`} className="group flex min-w-0 flex-1 items-center gap-3 rounded-tile py-1.5">
        <Folder className="size-4 shrink-0 text-faint" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium decoration-line-strong underline-offset-2 group-hover:underline">{project.name}</span>
          <span className="block truncate text-[12px] text-faint">
            {count ? `${countOf(count, 'chat')}${used ? ` · ${shortDay(used)}` : ''}` : 'No chats yet'}
            {project.path && <span className="font-mono text-[11.5px]"> · {project.path}</span>}
          </span>
        </span>
      </Link>
      <Menu
        trigger={
          <Button variant="ghost" size="icon-sm" aria-label={`Options for ${project.name}`}>
            <MoreHorizontal />
          </Button>
        }
        items={menu}
      />
    </li>
  )
}

/** Every project. */
export function Projects() {
  const { data, isLoading, error, refetch } = useProjects({ live: true })
  const conversations = (useConversations().data?.items ?? []).filter((chat) => !chat.archived)
  const { create } = useProjectDialogs()
  const [text, setText] = useState('')
  const query = text.trim().toLowerCase()
  const all = projectsByActivity(data?.items ?? [], conversations)
  const items = all.filter((project) => `${project.name}\n${project.path}`.toLowerCase().includes(query))
  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 md:px-10 md:py-10">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-64">
            <h1 className="text-[28px] font-semibold tracking-tight">Projects</h1>
            <p className="mt-1 text-[13.5px] leading-relaxed text-muted">The chats of a project share its folder, instructions, memory and secrets.</p>
          </div>
          <Button variant="primary" onClick={() => create()}>
            <Plus />
            New project
          </Button>
        </header>
        {isLoading ? (
          <div className="grid place-items-center py-16">
            <Spinner />
          </div>
        ) : error && !data ? (
          <div className="mt-8 rounded-card border border-line px-6 py-10 text-center">
            <p className="text-[13.5px]">{error.message || 'Could not load your projects.'}</p>
            <Button className="mt-4" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : all.length ? (
          <>
            <div className="relative mt-7">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={text} onChange={(event) => setText(event.target.value)} placeholder="Search projects" aria-label="Search projects" className="h-10 pl-9" />
            </div>
            {items.length ? (
              <ul className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
                {items.map((project) => (
                  <Row key={project.id} project={project} chats={projectChats(project.id, conversations)} />
                ))}
              </ul>
            ) : (
              <p className="mt-10 text-center text-[13px] text-faint">No projects match “{text.trim()}”.</p>
            )}
          </>
        ) : (
          <div className="mt-8 rounded-card border border-dashed border-line px-6 py-12 text-center">
            <span className="mx-auto grid size-10 place-items-center rounded-tile bg-surface-2 text-faint">
              <Folder className="size-5" />
            </span>
            <p className="mt-3 text-[13.5px] font-medium">No projects yet</p>
            <p className="mt-1 text-[12.5px] text-faint">Create one for each thing you work on, then start its chats there or move them in.</p>
          </div>
        )}
      </div>
    </div>
  )
}
