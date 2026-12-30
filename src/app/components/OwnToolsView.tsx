// Plugins → Own tools: what the person made or had made. A version nobody
// allowed yet waits here until it was looked at.

import { Copy, FlaskConical, FolderGit2, FolderOpen, MoreHorizontal, Pencil, Plus, Sparkles, Trash2, TriangleAlert, Wrench } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'

import { actionsOf, secretsOf, visibleText, type OwnToolInfo } from '../../shared/ownTools'
import { useProjects } from '../lib/api'
import { cx } from '../lib/cx'
import { ASK_AGENT, newerThan, useChangeTool, useOwnTools } from '../lib/ownTools'
import { isPhone, ON_COMPUTER } from '../lib/platform'
import { unsentChat } from '../lib/newChats'
import { returnWords } from '../lib/returnedWords'
import { Switch } from './McpView'
import { AddSecret, OwnToolEditor } from './OwnToolEditor'
import { codeBox, hostOf, meaning, ToolFacts } from './OwnToolFacts'
import { OwnToolTest } from './OwnToolTest'
import { Badge, Button, ConfirmDialog, Dialog, inputClass, Menu, Spinner, useToast } from './ui'

function State({ item }: { item: OwnToolInfo }) {
  if (item.state === 'broken') return <Badge tone="danger">Broken</Badge>
  if (item.state === 'ask') return <Badge tone="warning">{item.changed ? 'Changed, needs your OK' : 'Needs your OK'}</Badge>
  if (item.state === 'off') return <Badge>Off</Badge>
  if (item.missing.length) return <Badge tone="warning">Missing secret</Badge>
  return <Badge tone="success">On</Badge>
}

const summary = ({ tool }: OwnToolInfo) => {
  if (!tool) return ''
  const count = actionsOf(tool).length
  return tool.kind === 'api' ? `${hostOf(tool.address)} · ${count} ${count === 1 ? 'action' : 'actions'}` : tool.language === 'python' ? 'Python program' : 'JavaScript program'
}

/** `item` is the tool as it was when its dialog opened: what the person decides about, whatever the list says since. */
type Open = { what: 'details' | 'edit' | 'copy' | 'delete' | 'secret'; id: string; item: OwnToolInfo } | { what: 'test'; id: string } | { what: 'new' }
type Go = (what: Exclude<Open, { what: 'new' }>['what'], item: OwnToolInfo) => void

function Row({ item, readOnly, go, onSwitch, onShow }: { item: OwnToolInfo; readOnly: boolean; go: Go; onSwitch: (on: boolean) => void; onShow: () => void }) {
  const works = item.state === 'on' || item.state === 'off'
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <button type="button" onClick={() => go('details', item)} className="group min-h-11 min-w-0 flex-1 rounded-tile text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cx('min-w-0 break-words text-[13.5px] font-medium decoration-line-strong underline-offset-2 group-hover:underline', item.state === 'off' && 'text-muted')}>{visibleText(item.name)}</span>
          <State item={item} />
        </span>
        {item.tool && <span className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-muted [overflow-wrap:anywhere]">{visibleText(item.tool.description)}</span>}
        <span className="mt-0.5 block truncate text-[12px] text-faint">{summary(item)}</span>
        {item.error && <span className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-danger [overflow-wrap:anywhere]">{item.error}</span>}
        {item.hidden && <span className="mt-1 block text-[12px] leading-relaxed text-warning">The project’s tool of this name is used in its place.</span>}
        {item.missing.length > 0 && works && <span className="mt-1 block text-[12px] leading-relaxed text-faint [overflow-wrap:anywhere]">Not saved here: {item.missing.join(', ')}</span>}
      </button>
      {!readOnly && (
        <>
          {item.state === 'ask' ? (
            <Button size="sm" onClick={() => go('details', item)}>
              Review
            </Button>
          ) : item.state === 'on' && item.missing.length ? (
            <Button size="sm" onClick={() => go('secret', item)}>
              Add secret
            </Button>
          ) : null}
          {works && <Switch on={item.state === 'on'} label={`Use ${item.name}`} onChange={onSwitch} />}
          <Menu
            trigger={
              <Button size="icon-sm" variant="ghost" aria-label={`More for ${item.name}`} className="max-md:size-11">
                <MoreHorizontal />
              </Button>
            }
            items={[
              ...(item.tool ? [{ label: 'Edit', icon: <Pencil />, onSelect: () => go('edit', item) }] : []),
              ...(item.state === 'on' ? [{ label: 'Test', icon: <FlaskConical />, onSelect: () => go('test', item) }] : []),
              ...(works ? [{ label: item.source === 'user' ? 'Copy to a project' : 'Copy to all chats', icon: <Copy />, onSelect: () => go('copy', item) }] : []),
              { label: 'Show folder', icon: <FolderOpen />, onSelect: onShow },
              { label: 'Delete', icon: <Trash2 />, danger: true, onSelect: () => go('delete', item) },
            ]}
          />
        </>
      )}
    </li>
  )
}

/** All of one tool; for a version nobody allowed yet, with the question. */
function Details({ opened, live, takesPlace, projectId, readOnly, onClose, go }: { opened: OwnToolInfo; live: OwnToolInfo; takesPlace: boolean; projectId: string; readOnly: boolean; onClose: () => void; go: Go }) {
  const toast = useToast()
  const allow = useChangeTool('allow')
  const trust = useChangeTool('trust')
  const failed = (error: Error) => toast(error.message, 'danger')
  // A newer version never slips in under the eyes of somebody who reads this one.
  const newer = newerThan(opened, live)
  const item = newer ? opened : live
  const { tool } = item
  const asks = item.state === 'ask'
  // Plan mode uses no secrets, so there is nothing to choose for a tool with one.
  const secrets = tool ? secretsOf(tool).length : 0
  const reading = tool?.kind === 'api' ? tool.actions.filter((action) => action.reads).length : 0
  return (
    <Dialog
      open
      onClose={onClose}
      title={visibleText(item.name)}
      description={item.source === 'project' ? 'From this project’s .sircode/tools' : undefined}
      width={680}
      footer={
        readOnly ? (
          <Button onClick={onClose}>Close</Button>
        ) : newer ? (
          <>
            <Button onClick={onClose}>Close</Button>
            <Button variant="primary" onClick={() => go('details', live)}>
              Show the new version
            </Button>
          </>
        ) : asks ? (
          <>
            <Button onClick={onClose}>Not now</Button>
            <Button variant="primary" loading={allow.isPending} onClick={() => allow.mutate({ projectId, id: item.id, digest: item.digest! }, { onSuccess: () => toast(`${item.name} is allowed`), onError: failed })}>
              Allow this tool
            </Button>
          </>
        ) : (
          <>
            {tool && <Button onClick={() => go('edit', item)}>Edit</Button>}
            {item.state === 'on' ? (
              <Button variant="primary" onClick={() => go('test', item)}>
                Test
              </Button>
            ) : (
              <Button onClick={onClose}>Close</Button>
            )}
          </>
        )
      }
    >
      <div className="space-y-4">
        {readOnly && <p className="text-[12.5px] text-muted">{ON_COMPUTER}</p>}
        {newer && (
          <p role="alert" className="rounded-control bg-danger-soft px-3 py-2.5 text-[12.5px] leading-relaxed">
            This tool changed since you opened it. Below is the version from before; it cannot be allowed any more.
          </p>
        )}
        {asks && !newer && tool && (
          <p className="rounded-control bg-warning-soft px-3 py-2.5 text-[12.5px] leading-relaxed [overflow-wrap:anywhere]">
            {item.changed ? 'Its files changed since you allowed it. ' : item.source === 'project' ? 'It came with the project’s folder. ' : 'Its files were put here outside the app. '}
            {meaning(tool)} {takesPlace && 'In this project it will be used in place of yours of the same name. '}Allow it only if you know what it does. After any change you are asked again.
          </p>
        )}
        {!asks && (
          <div>
            <State item={item} />
          </div>
        )}
        {item.error && <pre className={cx(codeBox, 'text-danger')}>{item.error}</pre>}
        {!asks && tool?.kind === 'program' && <p className="text-[12.5px] leading-relaxed text-muted">{meaning(tool)}</p>}
        {!asks && item.state !== 'broken' && reading > 0 && secrets === 0 && (
          <div className="flex items-start justify-between gap-4 rounded-control border border-line px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-[13px] font-medium">Reading actions in plan mode</p>
              <p className="mt-0.5 text-[12px] leading-relaxed text-faint">
                Plan mode changes nothing, so it leaves this tool out. Turn this on if you are sure that {reading === 1 ? 'the action' : `the ${reading} actions`} marked “Only reads” {reading === 1 ? 'does' : 'do'} just that.
              </p>
            </div>
            <Switch on={item.trusted} disabled={readOnly || trust.isPending} label="Reading actions in plan mode" onChange={(on) => trust.mutate({ projectId, id: item.id, on }, { onError: failed })} />
          </div>
        )}
        {tool && <ToolFacts tool={tool} script={item.script ?? ''} />}
      </div>
    </Dialog>
  )
}

function CopyDialog({ item, projectId, onClose }: { item: OwnToolInfo; projectId: string; onClose: () => void }) {
  const toast = useToast()
  const copy = useChangeTool('copy')
  const { data } = useProjects()
  const [chosen, setChosen] = useState(projectId)
  const all = item.source === 'project'
  const at = all ? projectId : chosen
  return (
    <Dialog
      open
      onClose={onClose}
      title={all ? `Copy ${item.name} to all chats?` : `Copy ${item.name} to a project`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!at}
            loading={copy.isPending}
            onClick={() =>
              copy.mutate({ projectId: at, id: item.id }, {
                onSuccess: () => {
                  toast(`${item.name} copied`)
                  onClose()
                },
              })
            }
          >
            Copy
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[13px] leading-relaxed text-muted">{all ? 'You then have it in every chat. The project keeps its own.' : 'Its files go into the project’s folder, so everybody who gets that folder sees them. Secrets stay here.'}</p>
        {!all && (
          <select value={chosen} onChange={(event) => setChosen(event.target.value)} aria-label="Project" className={cx(inputClass, 'pr-8')}>
            <option value="">Choose a project</option>
            {(data?.items ?? []).map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        )}
        {copy.error && (
          <p role="alert" className="text-[12.5px] text-danger">
            {copy.error.message}
          </p>
        )}
      </div>
    </Dialog>
  )
}

const card = 'divide-y divide-line rounded-card bg-surface shadow-card'
const Empty = ({ children }: { children: ReactNode }) => <p className="rounded-card border border-dashed border-line px-4 py-3 text-[12.5px] leading-relaxed text-faint">{children}</p>

export function OwnToolsView({ query }: { query: string }) {
  const toast = useToast()
  const navigate = useNavigate()
  const readOnly = isPhone()
  const { data: projects } = useProjects()
  const [projectId, setProjectId] = useState('')
  const list = useOwnTools(projectId)
  const enable = useChangeTool('enable')
  const remove = useChangeTool('remove')
  const show = useChangeTool('show')
  const [open, setOpen] = useState<Open | null>(null)
  const failed = (error: Error) => toast(error.message, 'danger')
  const close = () => setOpen(null)
  const go: Go = (what, item) => setOpen(what === 'test' ? { what, id: item.id } : { what, id: item.id, item })

  const all = list.data?.tools ?? []
  const item = open && 'id' in open ? all.find((entry) => entry.id === open.id) : undefined
  const opened = open && 'item' in open ? open.item : undefined
  const at = (entry: OwnToolInfo) => (entry.source === 'project' ? projectId : '')
  const rows = (source: OwnToolInfo['source']) => {
    const shown = all.filter((entry) => entry.source === source && (!query || `${entry.name} ${entry.tool?.description ?? ''} ${summary(entry)} ${entry.tool ? actionsOf(entry.tool).map((action) => action.name).join(' ') : ''}`.toLowerCase().includes(query)))
    return shown.length ? (
      <ul className={card}>
        {shown.map((entry) => (
          <Row key={entry.id} item={entry} readOnly={readOnly} go={go} onSwitch={(on) => enable.mutate({ projectId: at(entry), id: entry.id, on }, { onError: failed })} onShow={() => show.mutate({ projectId: at(entry), id: entry.id }, { onError: failed })} />
        ))}
      </ul>
    ) : null
  }
  const letAgent = () => {
    returnWords(unsentChat(), ASK_AGENT)
    navigate('/')
  }
  const items = projects?.items ?? []

  return (
    <div>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <p className="max-w-xl text-[13px] leading-relaxed text-muted">Tools you make: connect an app through its API, or keep a small program. The agent finds them when a task needs them, and asks you before each use in Ask mode.</p>
        {!readOnly && (
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button size="sm" onClick={letAgent}>
              <Sparkles /> Let the agent make it
            </Button>
            <Button variant="primary" size="sm" disabled={!list.data} onClick={() => setOpen({ what: 'new' })}>
              <Plus /> New tool
            </Button>
          </div>
        )}
      </div>
      {readOnly && <p className="mt-2 text-[12.5px] text-faint">{ON_COMPUTER}</p>}

      {list.isPending ? (
        <Spinner className="mt-10" />
      ) : !list.data ? (
        <p className="mt-6 rounded-control bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed">{list.error?.message ?? 'The tools could not be loaded.'}</p>
      ) : (
        <>
          {list.data.problems.map((problem) => (
            <p key={problem} className="mt-4 flex items-start gap-2 rounded-control bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
              <span className="min-w-0 break-words">{problem}</span>
            </p>
          ))}
          <section className="mt-7">
            <h2 className="flex items-center gap-2 text-[14px] font-semibold">
              <Wrench className="size-4 text-faint" /> Yours
            </h2>
            <p className="mb-2 mt-0.5 break-all text-[12px] leading-relaxed text-faint">In {list.data.folders.user}, for every chat</p>
            {rows('user') ?? <Empty>{query ? `No tool of yours matches “${query}”.` : 'None yet.'}</Empty>}
          </section>
          {items.length > 0 && (
            <section className="mt-7">
              <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[14px] font-semibold">
                    <FolderGit2 className="size-4 text-faint" /> Project
                  </h2>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-faint">Tools in a project’s folder. None runs before you allow it.</p>
                </div>
                <select value={projectId} onChange={(event) => setProjectId(event.target.value)} aria-label="Project" className={cx(inputClass, 'h-8 w-auto max-w-56 text-[12.5px]')}>
                  <option value="">Choose a project</option>
                  {items.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="mt-2">{projectId && (rows('project') ?? <Empty>{list.data.notOpen ? 'Open a chat in this project once, so the app may read its folder.' : query ? 'No match in this project.' : 'This project has no tools of its own.'}</Empty>)}</div>
            </section>
          )}
        </>
      )}

      {open?.what === 'new' && (
        <OwnToolEditor
          item={null}
          projectId={projectId}
          onClose={close}
          onSaved={(id, source, project) => {
            if (source === 'project') setProjectId(project)
            toast('Tool saved')
            setOpen({ what: 'test', id })
          }}
        />
      )}
      {opened && open?.what === 'edit' && opened.tool && <OwnToolEditor key={opened.id} item={opened} live={item} projectId={projectId} onClose={close} onSaved={(id) => (toast('Tool saved'), setOpen(opened.state === 'off' ? null : { what: 'test', id }))} />}
      {item && opened && open?.what === 'details' && <Details key={opened.digest} opened={opened} live={item} takesPlace={item.source === 'project' && all.some((entry) => entry.source === 'user' && entry.name === item.name)} projectId={at(item)} readOnly={readOnly} onClose={close} go={go} />}
      {item && open?.what === 'test' && item.tool && item.state === 'on' && <OwnToolTest key={item.digest} item={item} projectId={at(item)} onClose={close} onEdit={() => go('edit', item)} />}
      {item && open?.what === 'copy' && <CopyDialog item={item} projectId={projectId} onClose={close} />}
      {item && open?.what === 'secret' && <AddSecret name={item.missing[0]} host={item.tool?.kind === 'api' ? hostOf(item.tool.address) : ''} projectId={at(item)} onClose={close} onSaved={() => (void list.refetch(), close())} />}
      <ConfirmDialog
        open={open?.what === 'delete'}
        onClose={close}
        title={`Delete ${opened?.name ?? 'the tool'}?`}
        description="Its files are deleted. Its secrets stay in Settings → Secrets."
        loading={remove.isPending}
        onConfirm={() => opened && remove.mutate({ projectId: at(opened), id: opened.id, digest: opened.digest }, { onSuccess: close, onError: failed })}
      />
    </div>
  )
}
