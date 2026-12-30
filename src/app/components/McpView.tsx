// Plugins → MCP servers: programs and services that give the agent more tools.
// A project's own servers wait here until the person allows them.

import { FolderGit2, Plug, Plus, TriangleAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import type { McpServer, McpSettings } from '../../shared/mcp'
import { useProjects } from '../lib/api'
import { cx } from '../lib/cx'
import { joinArgs, readPairs, splitArgs, useAllowMcp, useMcp, usePasteMcp, useRemoveMcp, useSaveMcp, useSwitchMcp, useTestMcp, useTrustMcp, writePairs } from '../lib/mcp'
import { Badge, Button, ConfirmDialog, Dialog, Input, inputClass, Spinner, useToast } from './ui'

const count = (n: number) => `${n} ${n === 1 ? 'tool' : 'tools'}`

function State({ server }: { server: McpServer }) {
  if (server.state === 'ready') return <Badge tone="success">Ready · {count(server.tools.length)}</Badge>
  if (server.state === 'starting') return <Badge>Starting…</Badge>
  if (server.state === 'error') return <Badge tone="danger">Error</Badge>
  if (server.state === 'ask') return <Badge tone="warning">{server.changed ? 'Changed, needs your OK' : 'Needs your OK'}</Badge>
  if (server.state === 'off') return <Badge>Off</Badge>
  return <Badge>{server.tools.length ? `${count(server.tools.length)} · starts when used` : 'Starts when used'}</Badge>
}

export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cx(
        'relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-50',
        on ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong',
      )}
    >
      <span className={cx('absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]', on ? 'left-[18px]' : 'left-0.5')} />
    </button>
  )
}

/** The command or address in one line. */
const summary = (settings?: McpSettings) => (settings?.url ? settings.url : settings?.command ? joinArgs([settings.command, ...(settings.args ?? [])]) : '')

function Row({ server, onOpen, onSwitch }: { server: McpServer; onOpen: () => void; onSwitch: (on: boolean) => void }) {
  return (
    <li className="flex items-center gap-4 px-4 py-3">
      <button type="button" onClick={onOpen} className="group min-w-0 flex-1 rounded-tile text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cx('min-w-0 break-words text-[13.5px] font-medium decoration-line-strong underline-offset-2 group-hover:underline', server.state === 'off' && 'text-muted')}>{server.name}</span>
          <State server={server} />
        </span>
        <span className="mt-1 block truncate font-mono text-[11.5px] text-faint">{summary(server.settings)}</span>
        {server.state === 'error' && <span className="mt-1 line-clamp-2 whitespace-pre-line break-words text-[12px] leading-relaxed text-danger">{server.error}</span>}
      </button>
      {server.state === 'ask' ? (
        <Button size="sm" onClick={onOpen}>
          Review
        </Button>
      ) : (
        <Switch on={server.state !== 'off'} label={`Use ${server.name}`} onChange={onSwitch} />
      )}
    </li>
  )
}

const Heading = ({ children }: { children: ReactNode }) => <h3 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">{children}</h3>
const code = 'scrollbar-thin max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-control border border-line bg-surface-2/50 p-3 font-mono text-[12px] leading-relaxed'

/** A project's settings are shown whole: the person decides by them whether it may run. */
function Settings({ settings, whole }: { settings: McpSettings; whole: boolean }) {
  const box = whole ? cx(code, 'max-h-none') : code
  const pairs = Object.entries(settings.url ? (settings.headers ?? {}) : (settings.env ?? {}))
  return (
    <section className="space-y-2">
      <Heading>{settings.url ? 'Address' : 'Command'}</Heading>
      <pre className={box}>{summary(settings)}</pre>
      {settings.cwd && <p className="break-all text-[12px] text-muted">Runs in {settings.cwd}</p>}
      {pairs.length > 0 && (
        <>
          <p className="text-[12px] text-muted">{settings.url ? 'Headers' : 'Environment variables'}{whole ? '' : ', with hidden values'}:</p>
          <pre className={box}>{writePairs(Object.fromEntries(pairs), settings.url ? ':' : '=')}</pre>
        </>
      )}
    </section>
  )
}

/** One server: its state, tools and settings, and for a project's the question whether it may run. */
function Details({ server, projectId, onClose, onEdit }: { server: McpServer | null; projectId: string; onClose: () => void; onEdit: (server: McpServer) => void }) {
  const toast = useToast()
  const allow = useAllowMcp(projectId)
  const test = useTestMcp(projectId)
  const trust = useTrustMcp(projectId)
  const remove = useRemoveMcp(projectId)
  const [removing, setRemoving] = useState(false)
  const failed = (error: Error) => toast(error.message, 'danger')
  if (!server) return <Dialog open={false} onClose={onClose} title="" />
  const project = server.source === 'project'
  const asks = server.state === 'ask'
  const reading = server.tools.filter((tool) => tool.readOnly).length
  const run = () => test.mutate(server.id, { onSuccess: (result) => result.state === 'ready' && toast(`${server.name} works: ${count(result.tools ?? 0)}`), onError: failed })

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        title={server.name}
        description={project ? 'From this project’s .mcp.json' : undefined}
        width={680}
        footer={
          asks ? (
            <>
              <Button onClick={onClose}>Not now</Button>
              <Button variant="primary" loading={allow.isPending} onClick={() => allow.mutate({ id: server.id, digest: server.digest! }, { onSuccess: run, onError: failed })}>
                Allow this server
              </Button>
            </>
          ) : (
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              <Button className="mr-auto" onClick={() => setRemoving(true)}>
                {project ? 'Stop allowing' : 'Remove'}
              </Button>
              {!project && <Button onClick={() => onEdit(server)}>Edit</Button>}
              <Button variant="primary" loading={test.isPending} disabled={server.state === 'off' || !server.settings} onClick={run}>
                Test
              </Button>
            </div>
          )
        }
      >
        <div className="space-y-5">
          {asks && (
            <p className="rounded-control bg-warning-soft px-3 py-2.5 text-[12.5px] leading-relaxed">
              {server.changed ? 'Its settings changed since you allowed it. ' : ''}
              {server.settings?.url
                ? 'The project wants to connect the agent to this address. What the agent sends to its tools goes there.'
                : 'The project wants to run this program on your computer. It can do anything you can.'}{' '}
              Allow it only if you know what it is. If these settings ever change, you are asked again.
            </p>
          )}
          {!asks && (
            <div className="flex flex-wrap items-center gap-2">
              <State server={server} />
            </div>
          )}
          {server.error && <pre className={cx(code, 'text-danger')}>{server.error}</pre>}
          {server.settings && <Settings settings={server.settings} whole={server.source === 'project'} />}
          {!asks && server.settings && (
            <div className="flex items-start justify-between gap-4 rounded-control border border-line px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-[13px] font-medium">Read-only tools in plan mode</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-faint">
                  Plan mode changes nothing, so it leaves out this server’s tools. Turn this on if you trust the server to say which of its tools only read
                  {server.tools.length ? ` (it says so of ${reading} of ${server.tools.length})` : ''}.
                </p>
              </div>
              <Switch on={server.trusted} disabled={trust.isPending} label="Read-only tools in plan mode" onChange={(on) => trust.mutate({ id: server.id, on }, { onError: failed })} />
            </div>
          )}
          {server.tools.length > 0 && (
            <section>
              <Heading>Tools ({server.tools.length})</Heading>
              <ul className="mt-2 divide-y divide-line rounded-control border border-line">
                {server.tools.map((tool) => (
                  <li key={tool.name} className="px-3 py-2.5">
                    <div className="flex items-start gap-2">
                      <code className="min-w-0 flex-1 break-all text-[12px] font-medium">{tool.name}</code>
                      {tool.readOnly && <span className="shrink-0 text-[11px] text-faint">Read-only</span>}
                    </div>
                    {tool.description && <p className="mt-0.5 line-clamp-3 break-words text-[11.5px] leading-relaxed text-muted">{tool.description}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </Dialog>
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        title={project ? `Stop allowing ${server.name}?` : `Remove ${server.name}?`}
        description={project ? 'It stops now and asks again before it runs. The project’s file stays as it is.' : 'It stops now, and its settings are deleted with the keys in them.'}
        confirmLabel={project ? 'Stop allowing' : 'Remove'}
        loading={remove.isPending}
        onConfirm={() =>
          remove.mutate(server.id, {
            onSuccess: () => {
              setRemoving(false)
              onClose()
            },
            onError: failed,
          })
        }
      />
    </>
  )
}

const EXAMPLE = `{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/folder"]
    }
  }
}`

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-[12.5px] font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11.5px] leading-relaxed text-faint">{hint}</span>}
    </label>
  )
}

function Choice<T extends string>({ value, options, label, onChange }: { value: T; options: [T, string][]; label: string; onChange: (value: T) => void }) {
  return (
    <div role="tablist" aria-label={label} className="flex rounded-control bg-surface-2 p-0.5">
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={cx('h-8 min-w-0 flex-1 truncate rounded-[7px] px-3 text-[12.5px] font-medium transition-colors', value === id ? 'bg-surface text-fg shadow-card' : 'text-faint hover:text-muted')}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

type Way = 'program' | 'address' | 'json'
const area = cx(inputClass, 'mt-1.5 h-auto resize-y py-2 font-mono text-[12px] leading-relaxed')

/** Adds a server by form or pasted JSON, or changes `server`. */
function Editor({ server, onClose, onSaved }: { server: McpServer | null; onClose: () => void; onSaved: (ids: string[]) => void }) {
  const save = useSaveMcp()
  const paste = usePasteMcp()
  const { settings } = server ?? {}
  const [way, setWay] = useState<Way>(settings?.url ? 'address' : 'program')
  const [name, setName] = useState(server?.name ?? '')
  const [command, setCommand] = useState(settings?.command ? summary(settings) : '')
  const [env, setEnv] = useState(writePairs(settings?.env, '='))
  const [url, setUrl] = useState(settings?.url ?? '')
  const [headers, setHeaders] = useState(writePairs(settings?.headers, ':'))
  const [json, setJson] = useState('')
  const [problem, setProblem] = useState('')
  const error = problem || save.error?.message || paste.error?.message

  const submit = () => {
    setProblem('')
    if (way === 'json') return paste.mutate(json, { onSuccess: ({ ids }) => onSaved(ids) })
    const { pairs, problem: line } = way === 'address' ? readPairs(headers, ':') : readPairs(env, '=')
    if (line) return setProblem(way === 'address' ? `Write headers as Name: value. This line is not: ${line}` : `Write variables as NAME=value. This line is not: ${line}`)
    const [program = '', ...args] = splitArgs(command)
    const next: McpSettings = way === 'address' ? { url, headers: pairs } : { command: program, args, env: pairs, ...(settings?.cwd ? { cwd: settings.cwd } : {}) }
    save.mutate({ name, settings: next, ...(server ? { previous: server.id } : {}) }, { onSuccess: ({ id }) => onSaved([id]) })
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={server ? `Edit ${server.name}` : 'Add an MCP server'}
      width={600}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending || paste.isPending} disabled={way === 'json' ? !json.trim() : !name.trim() || !(way === 'address' ? url : command).trim()} onClick={submit}>
            {server ? 'Save and test' : 'Add and test'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Choice
          label="How to connect"
          value={way}
          onChange={setWay}
          options={[['program', 'Program'], ['address', 'Web address'], ...(server ? [] : ([['json', 'Paste JSON']] as [Way, string][]))]}
        />
        {way === 'json' ? (
          <Field label="Settings" hint="The “mcpServers” text from a server’s instructions or from another app.">
            <textarea value={json} onChange={(event) => setJson(event.target.value)} placeholder={EXAMPLE} rows={10} spellCheck={false} className={area} />
          </Field>
        ) : (
          <>
            <Field label="Name">
              <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="github" className="mt-1.5" maxLength={64} />
            </Field>
            {way === 'program' ? (
              <>
                <Field label="Command">
                  <Input value={command} onChange={(event) => setCommand(event.target.value)} placeholder="npx -y @modelcontextprotocol/server-github" spellCheck={false} className="mt-1.5 font-mono text-[12.5px]" />
                </Field>
                <Field label="Environment variables" hint="One NAME=value on each line. The server gets these and nothing of Sir Code’s own keys.">
                  <textarea value={env} onChange={(event) => setEnv(event.target.value)} placeholder="GITHUB_TOKEN=…" rows={3} spellCheck={false} className={area} />
                </Field>
              </>
            ) : (
              <>
                <Field label="Address">
                  <Input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/mcp" spellCheck={false} className="mt-1.5 font-mono text-[12.5px]" />
                </Field>
                <Field label="Headers" hint="One Name: value on each line, for a server that needs a key.">
                  <textarea value={headers} onChange={(event) => setHeaders(event.target.value)} placeholder="Authorization: Bearer …" rows={3} spellCheck={false} className={area} />
                </Field>
              </>
            )}
            {server && <p className="text-[12px] leading-relaxed text-faint">Values with •••• are kept as they are unless you type over them.</p>}
          </>
        )}
        {way !== 'address' && <p className="text-[12px] leading-relaxed text-muted">A server is a program that runs with your rights. Add only ones you trust.</p>}
        {error && (
          <p role="alert" className="break-words text-[12.5px] text-danger">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

const card = 'divide-y divide-line rounded-card bg-surface shadow-card'
const Empty = ({ children }: { children: ReactNode }) => <p className="rounded-card border border-dashed border-line px-4 py-3 text-[12.5px] leading-relaxed text-faint">{children}</p>

export function McpView({ query }: { query: string }) {
  const toast = useToast()
  const { data: projects } = useProjects()
  const [projectId, setProjectId] = useState('')
  const list = useMcp(projectId)
  const change = useSwitchMcp(projectId)
  const test = useTestMcp(projectId)
  const [openId, setOpenId] = useState<string | null>(null)
  const [editing, setEditing] = useState<McpServer | 'new' | null>(null)

  const servers = (list.data?.servers ?? []).filter((server) => !query || `${server.name} ${summary(server.settings)} ${server.tools.map((tool) => tool.name).join(' ')}`.toLowerCase().includes(query))
  const rows = (source: McpServer['source']) => {
    const shown = servers.filter((server) => server.source === source)
    return shown.length ? (
      <ul className={card}>
        {shown.map((server) => (
          <Row key={server.id} server={server} onOpen={() => setOpenId(server.id)} onSwitch={(on) => change.mutate({ id: server.id, on }, { onError: (error) => toast(error.message, 'danger') })} />
        ))}
      </ul>
    ) : null
  }
  const saved = (ids: string[]) => {
    setEditing(null)
    setOpenId(ids.length === 1 ? ids[0] : null)
    for (const id of ids) test.mutate(id)
  }
  const items = projects?.items ?? []

  return (
    <div>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <p className="max-w-2xl text-[13px] leading-relaxed text-muted">
          MCP servers give the agent more tools: your issues, a database, another app. It finds them when a task needs them, and asks you before each use in Ask mode.
        </p>
        <Button variant="primary" size="sm" className="shrink-0 self-start" disabled={!list.data} onClick={() => setEditing('new')}>
          <Plus /> Add server
        </Button>
      </div>

      {list.isPending ? (
        <Spinner className="mt-10" />
      ) : !list.data ? (
        <p className="mt-6 rounded-control bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed">{list.error?.message ?? 'The servers could not be loaded.'}</p>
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
              <Plug className="size-4 text-faint" /> Yours
            </h2>
            <p className="mb-2 mt-0.5 break-all text-[12px] leading-relaxed text-faint">In {list.data.file}, for every chat</p>
            {rows('user') ?? <Empty>{query ? `No server of yours matches “${query}”.` : 'None yet. Add one with its command or address, or paste the settings another app uses.'}</Empty>}
          </section>
          {items.length > 0 && (
            <section className="mt-7">
              <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[14px] font-semibold">
                    <FolderGit2 className="size-4 text-faint" /> Project
                  </h2>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-faint">Servers a project names in its .mcp.json. None runs before you allow it.</p>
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
              <div className="mt-2">
                {projectId && (rows('project') ?? <Empty>{list.data.notOpen ? 'Open a chat in this project once, so the app may read its folder.' : query ? 'No match in this project.' : 'This project has no .mcp.json with servers.'}</Empty>)}
              </div>
            </section>
          )}
        </>
      )}

      <Details server={list.data?.servers.find((server) => server.id === openId) ?? null} projectId={projectId} onClose={() => setOpenId(null)} onEdit={(server) => (setOpenId(null), setEditing(server))} />
      {editing && <Editor key={editing === 'new' ? 'new' : editing.id} server={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={saved} />}
    </div>
  )
}
