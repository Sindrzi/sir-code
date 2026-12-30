// Plugins → Commands: messages the person sends often, kept as files.

import { FolderGit2, Plus, TriangleAlert, UserRound } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'

import { hiddenBy, type CustomCommand, type SkippedCommand } from '../../shared/customCommands'
import { useProjects } from '../lib/api'
import { useCommands, useRemoveCommand, useSaveCommand } from '../lib/commands'
import { cx } from '../lib/cx'
import { isPhone } from '../lib/platform'
import type { SkillTarget } from '../lib/skills'
import { Button, Dialog, Input, inputClass, Spinner, useToast } from './ui'

const REASONS: Record<SkippedCommand['reason'], string> = {
  outside: 'it leads outside its folder',
  secret: 'it holds a private key',
  unreadable: 'it is not a text file',
  name: 'its name cannot be typed',
  long: 'it is too long',
}
const HIDDEN = { 'built-in': 'Not in the menu: Sir Code has a command with this name.', project: 'The project’s command with this name is used instead.', user: 'Another command with this name is used instead.' }

const TEMPLATE = `---
description:
argument-hint:
---

`
type Editing = { command: CustomCommand | null; scope: CustomCommand['scope'] }

function Editor({ editing, target, onClose }: { editing: Editing; target: SkillTarget; onClose: () => void }) {
  const { command, scope } = editing
  const toast = useToast()
  const save = useSaveCommand(target)
  const remove = useRemoveCommand(target)
  const [name, setName] = useState(command?.name ?? '')
  const [content, setContent] = useState(command?.content ?? TEMPLATE)
  const [sure, setSure] = useState(false)
  const done = (text: string) => ({
    onSuccess: () => {
      toast(text)
      onClose()
    },
  })
  const error = save.error ?? remove.error
  return (
    <Dialog
      open
      onClose={onClose}
      title={command ? `/${command.name}` : scope === 'project' ? 'New project command' : 'New command'}
      description={command?.path}
      width={680}
      footer={
        <>
          {command && (
            <Button className="mr-auto" variant={sure ? 'danger' : 'secondary'} loading={remove.isPending} onClick={() => (sure ? remove.mutate({ path: command.path, previous: command.content }, done('Command deleted')) : setSure(true))}>
              {sure ? 'Delete the file' : 'Delete'}
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate({ scope, name, content, ...(command ? { path: command.path, previous: command.content } : {}) }, done('Command saved'))}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!command && (
          <label className="block text-[12.5px] font-medium">
            Name
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="review" className="mt-1.5 font-mono text-[13px]" autoCapitalize="off" spellCheck={false} />
          </label>
        )}
        <label className="block text-[12.5px] font-medium">
          Message
          <textarea value={content} onChange={(event) => setContent(event.target.value)} rows={12} spellCheck={false} className={cx(inputClass, 'scrollbar-thin mt-1.5 h-auto resize-y py-2 font-mono text-[13px] leading-relaxed')} />
        </label>
        <p className="text-[12px] leading-relaxed text-faint">
          <code>$ARGUMENTS</code> becomes everything typed after the name, <code>$1</code> to <code>$9</code> a single word of it. The header may hold a description, an argument-hint and a model.
        </p>
        {error && <p className="text-[12.5px] text-danger">{error.message}</p>}
      </div>
    </Dialog>
  )
}

export function CommandsView({ query }: { query: string }) {
  const { data: projects } = useProjects()
  const [projectId, setProjectId] = useState('')
  const target = useMemo<SkillTarget>(() => ({ projectId }), [projectId])
  const list = useCommands(target)
  const [editing, setEditing] = useState<Editing | null>(null)
  // The phone's connection refuses changes to commands (electron/remote/routes.mjs).
  const fixed = isPhone()
  if (list.isPending) return <Spinner className="mt-10" />
  if (!list.data) return <p className="mt-10 text-[13px] text-danger">{list.error?.message ?? 'The commands could not be loaded.'}</p>
  const { commands, skipped, offline, notOpen, root } = list.data
  const items = projects?.items ?? []

  const group = (scope: CustomCommand['scope'], icon: ReactNode, title: string, detail: string, action: ReactNode, empty: string) => {
    const own = commands.filter((command) => command.scope === scope && (!query || `${command.name} ${command.description}`.toLowerCase().includes(query)))
    return (
      <section className="mt-7">
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[14px] font-semibold [&_svg]:size-4 [&_svg]:text-faint">
              {icon}
              {title}
            </h2>
            <p className="mt-0.5 text-[12px] leading-relaxed text-faint [overflow-wrap:anywhere]">{detail}</p>
          </div>
          <div className="flex max-w-full shrink-0 flex-wrap gap-2">{action}</div>
        </div>
        {own.length ? (
          <ul className="mt-2 divide-y divide-line rounded-card bg-surface shadow-card">
            {own.map((command) => {
              const hidden = hiddenBy(command, commands)
              const about = (
                <>
                  <span className={cx('block font-mono text-[13px] font-medium [overflow-wrap:anywhere]', hidden && 'text-muted')}>
                      /{command.name} {command.argumentHint && <span className="font-normal text-faint">{command.argumentHint}</span>}
                  </span>
                  <span className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-faint">{command.description}</span>
                    {hidden && <span className="mt-1 block text-[12px] text-warning">{HIDDEN[hidden]}</span>}
                </>
              )
              return (
                <li key={command.path}>
                  {fixed ? <div className="px-4 py-3">{about}</div> : <button type="button" onClick={() => setEditing({ command, scope })} className="block w-full rounded-card px-4 py-3 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong">
                    {about}
                  </button>}
                </li>
              )
            })}
          </ul>
        ) : (
          empty && <p className="mt-2 rounded-card border border-dashed border-line px-4 py-3 text-[12.5px] leading-relaxed text-faint">{query ? 'No match here.' : empty}</p>
        )}
      </section>
    )
  }

  return (
    <div>
      <p className="mt-6 max-w-2xl text-[13px] leading-relaxed text-muted">
        A command is a message you send often. Type <code className="rounded bg-surface-2 px-1 py-0.5 text-[12px] text-fg">/</code> and its name: the text is filled in, and you send it when it is right. A command runs nothing and changes no permissions.{fixed && ' Commands are written on the computer.'}
      </p>
      {offline ? (
        <p className="mt-4 rounded-control bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed text-fg">Commands need the Sir Code desktop app, which is not running.</p>
      ) : (
        <>
          {group(
            'user',
            <UserRound />,
            'Yours',
            'In ~/.sircode/commands and ~/.claude/commands, for every chat',
            !fixed && (
              <Button size="sm" onClick={() => setEditing({ command: null, scope: 'user' })}>
                <Plus /> New command
              </Button>
            ),
            'None yet.',
          )}
          {items.length > 0 &&
            group(
              'project',
              <FolderGit2 />,
              'Project',
              projectId && root ? `${root}/.sircode/commands and .claude/commands. Anyone who works on the project may have written them.` : 'Commands kept with a project.',
              <>
                <select value={projectId} onChange={(event) => setProjectId(event.target.value)} aria-label="Project" className={cx(inputClass, 'h-8 w-auto max-w-56 text-[12.5px]')}>
                  <option value="">Choose a project</option>
                  {items.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
                {!fixed && projectId && root && !notOpen && (
                  <Button size="sm" onClick={() => setEditing({ command: null, scope: 'project' })}>
                    <Plus /> New command
                  </Button>
                )}
              </>,
              !projectId ? '' : notOpen ? 'Open a chat in this project once, so the app may read its folder.' : root ? 'This project has no commands.' : 'This project has no folder.',
            )}
        </>
      )}
      {skipped.length > 0 && (
        <div className="mt-6 flex items-start gap-2.5 rounded-control bg-warning-soft px-3 py-2.5 text-[12.5px] leading-relaxed">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          <ul className="min-w-0 space-y-1">
            {skipped.map((item) => (
              <li key={item.path} className="[overflow-wrap:anywhere]">
                <span className="font-mono text-[12px]">{item.path}</span> is left out: {REASONS[item.reason]}.
              </li>
            ))}
          </ul>
        </div>
      )}
      {editing && <Editor key={editing.command?.path ?? editing.scope} editing={editing} target={target} onClose={() => setEditing(null)} />}
    </div>
  )
}
