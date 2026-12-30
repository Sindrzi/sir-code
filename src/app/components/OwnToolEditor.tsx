// The form for an own tool: an API with its actions, or a program.

import { Plus, Trash2, X } from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'

import { MAX_TIMEOUT, OWN_METHODS, OWN_PLACES, OWN_TYPES, placeholders, visibleText, type OwnLanguage, type OwnMethod, type OwnPlace, type OwnToolInfo, type OwnType } from '../../shared/ownTools'
import { useProjects } from '../lib/api'
import { cx } from '../lib/cx'
import { draftOfTool, emptyTool, followPath, newAction, newerThan, newParameter, readDraft, SCRIPTS, template, useChangeTool, type ActionDraft, type ParameterDraft, type ToolDraft, type ToolProblem } from '../lib/ownTools'
import { placeKey, useSecrets } from '../lib/secrets'
import { hostOf } from './OwnToolFacts'
import { showProblem } from './SecretCard'
import { Field, problemOf, TextField } from './SecretForm'
import { SecretDialog } from './SecretsView'
import { Button, ConfirmDialog, Dialog, inputClass, useToast } from './ui'

const select = cx(inputClass, 'pr-8')
const area = cx(inputClass, 'scrollbar-thin block h-auto resize-y py-2 font-mono text-[12.5px] leading-relaxed')
const LANGUAGES: [OwnLanguage, string][] = [['javascript', 'JavaScript'], ['python', 'Python']]
const PLACES: Record<OwnPlace, string> = { path: 'the path', query: 'the query', header: 'a header', body: 'the body' }

/** Adds a secret without leaving what is open. */
export function AddSecret({ name = '', host = '', projectId, onClose, onSaved }: { name?: string; host?: string; projectId: string; onClose: () => void; onSaved: (name: string) => void }) {
  const toast = useToast()
  const { data, error, refetch } = useSecrets()
  const { data: projects } = useProjects()
  if (!data)
    return (
      <Dialog open onClose={onClose} title="Add a secret" footer={<Button onClick={onClose}>Close</Button>}>
        <p className="text-[13px] text-muted">{error ? error.message : 'Loading…'}</p>
      </Dialog>
    )
  return (
    <SecretDialog
      secret={null}
      start={{ name, host }}
      place={projectId ? placeKey('project', projectId) : 'all'}
      places={[...(projects?.items ?? []).map((project) => ({ key: placeKey('project', project.id), label: `Project: ${project.name}` })), { key: 'all', label: 'All projects and chats' }]}
      first={!data.pin}
      onClose={onClose}
      onSaved={(text, saved) => {
        toast(text)
        void refetch()
        onSaved(saved)
      }}
    />
  )
}

function ParameterRow({ value, at, field, path, problem, onChange, onRemove }: { value: ParameterDraft; at: number; field: string; /** For an API, the action's path. */ path?: string; problem: ToolProblem | null; onChange: (value: ParameterDraft) => void; onRemove: () => void }) {
  const id = useId()
  const fixed = path !== undefined && placeholders(path).includes(value.name)
  const wrong = problem?.field.startsWith(field) ? problem.text : undefined
  const label = `Parameter ${at + 1}`
  return (
    <li className="space-y-2 rounded-control border border-line p-2.5" role="group" aria-label={label}>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label={`${label}: name`} aria-invalid={Boolean(wrong)} aria-describedby={wrong ? `${id}-wrong` : undefined} value={value.name} onChange={(event) => onChange({ ...value, name: event.target.value })} placeholder="name" maxLength={64} spellCheck={false} autoCapitalize="off" className={cx(inputClass, '!w-auto min-w-32 flex-1 font-mono text-[13px]', wrong && 'border-danger')} />
        <select aria-label={`${label}: type`} value={value.type} onChange={(event) => onChange({ ...value, type: event.target.value as OwnType })} className={cx(select, '!w-auto')}>
          {OWN_TYPES.map((type) => (
            <option key={type}>{type}</option>
          ))}
        </select>
        {path !== undefined && (
          <select aria-label={`${label}: where it goes`} value={fixed ? 'path' : value.in} disabled={fixed} onChange={(event) => onChange({ ...value, in: event.target.value as OwnPlace | '' })} className={cx(select, '!w-auto')}>
            {!fixed && <option value="">In the usual place</option>}
            {OWN_PLACES.filter((place) => (place === 'path') === fixed || value.in === place).map((place) => (
              <option key={place} value={place}>
                In {PLACES[place]}
              </option>
            ))}
          </select>
        )}
        <Button size="icon" variant="ghost" type="button" aria-label={`Remove parameter ${value.name || at + 1}`} onClick={onRemove}>
          <X />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <input aria-label={`${label}: description`} value={value.description} onChange={(event) => onChange({ ...value, description: event.target.value })} placeholder="What to give, with an example" maxLength={1000} className={cx(inputClass, '!w-auto min-w-40 flex-1')} />
        <label className="flex min-h-9 items-center gap-2 text-[12.5px] max-md:min-h-11">
          <input type="checkbox" checked={fixed || value.required} disabled={fixed} onChange={(event) => onChange({ ...value, required: event.target.checked })} className="size-4 accent-current" />
          Needed
        </label>
      </div>
      {wrong && (
        <p id={`${id}-wrong`} role="alert" className="text-[12px] text-danger">
          {wrong}
        </p>
      )}
    </li>
  )
}

function ParameterList({ list, field, path, problem, onChange }: { list: ParameterDraft[]; field: string; path?: string; problem: ToolProblem | null; onChange: (list: ParameterDraft[]) => void }) {
  return (
    <div>
      <p className="mb-1.5 text-[12.5px] font-medium">Parameters</p>
      {list.length > 0 && (
        <ul className="mb-2 space-y-2">
          {list.map((entry, at) => (
            <ParameterRow key={entry.key} value={entry} at={at} field={`${field}.${at}`} path={path} problem={problem} onChange={(value) => onChange(list.map((other) => (other === entry ? value : other)))} onRemove={() => onChange(list.filter((other) => other !== entry))} />
          ))}
        </ul>
      )}
      <Button size="sm" type="button" onClick={() => onChange([...list, newParameter()])}>
        <Plus /> Add parameter
      </Button>
    </div>
  )
}

function ActionForm({ value, at, only, problem, onChange, onRemove }: { value: ActionDraft; at: number; only: boolean; problem: ToolProblem | null; onChange: (value: ActionDraft) => void; onRemove: () => void }) {
  const field = `actions.${at}`
  const wrong = (name: string) => (problem?.field === `${field}.${name}` ? problem.text : undefined)
  const id = useId()
  const mayRead = value.method === 'GET' || value.method === 'POST'
  return (
    <li className="space-y-3 rounded-card border border-line p-3" role="group" aria-label={`Action ${at + 1}`}>
      <div className="flex items-end gap-2">
        <TextField className="flex-1" label="Action" mono value={value.name} maxLength={32} placeholder="get_forecast" onChange={(event) => onChange({ ...value, name: event.target.value.replace(/\s/g, '_') })} problem={wrong('name')} />
        {!only && (
          <Button size="icon" variant="ghost" type="button" aria-label={`Remove action ${value.name || at + 1}`} onClick={onRemove}>
            <Trash2 />
          </Button>
        )}
      </div>
      <TextField label="What it does" value={value.description} maxLength={1000} placeholder="And what comes back" onChange={(event) => onChange({ ...value, description: event.target.value })} problem={wrong('description')} />
      <div className="flex gap-2">
        <Field label="Method" id={`${id}-method`} problem={wrong('method')} className="shrink-0">
          <select id={`${id}-method`} value={value.method} onChange={(event) => onChange({ ...value, method: event.target.value as OwnMethod, reads: event.target.value === 'GET' })} className={select}>
            {OWN_METHODS.map((method) => (
              <option key={method}>{method}</option>
            ))}
          </select>
        </Field>
        <TextField className="flex-1" label="Path" mono value={value.path} maxLength={1000} placeholder="/items/{id}" onChange={(event) => onChange(followPath(value, event.target.value))} problem={wrong('path')} hint="After the address. {id} becomes a parameter." />
      </div>
      {mayRead && (
        <label className="flex min-h-9 items-center gap-2.5 text-[13px] max-md:min-h-11">
          <input type="checkbox" checked={value.reads} onChange={(event) => onChange({ ...value, reads: event.target.checked })} className="size-4 accent-current" />
          It only reads and changes nothing
        </label>
      )}
      <ParameterList list={value.parameters} field={`${field}.parameters`} path={value.path} problem={problem} onChange={(parameters) => onChange({ ...value, parameters })} />
      {[field, `${field}.parameters`, `${field}.reads`].includes(problem?.field ?? '') && (
        <p role="alert" tabIndex={-1} aria-invalid className="text-[12.5px] text-danger">
          {problem!.text}
        </p>
      )}
    </li>
  )
}

/** Chooses from the saved secrets, or adds one in place. `names` are the chosen ones. */
function SecretPicker({ several, names, problem, hint, onChange, onAdd }: { several: boolean; names: string[]; problem?: string; hint: ReactNode; onChange: (names: string[]) => void; onAdd: () => void }) {
  const id = useId()
  const { data } = useSecrets()
  const saved = [...new Set((data?.items ?? []).map((secret) => secret.name))].sort()
  const free = saved.filter((name) => !names.includes(name))
  return (
    <Field label={several ? 'Secrets (optional)' : 'Secret (optional)'} id={id} hint={hint} problem={problem}>
      {several && names.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2">
          {names.map((name) => (
            <li key={name} className="inline-flex max-w-full items-center gap-1 rounded-tile bg-surface-2 pl-2.5 font-mono text-[12px]">
              <span className="min-w-0 break-all">{name}</span>
              {data && !saved.includes(name) && <span className="shrink-0 font-sans text-warning">not saved</span>}
              <button type="button" aria-label={`Remove ${name}`} onClick={() => onChange(names.filter((other) => other !== name))} className="grid size-8 shrink-0 place-items-center text-faint hover:text-fg max-md:size-11">
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <select id={id} value={several ? '' : (names[0] ?? '')} aria-invalid={Boolean(problem)} onChange={(event) => onChange(several ? [...names, event.target.value] : event.target.value ? [event.target.value] : [])} className={cx(select, 'flex-1')}>
          <option value="">{several ? 'Choose a secret' : 'None'}</option>
          {!several && names[0] && !saved.includes(names[0]) && <option value={names[0]}>{names[0]} (not saved)</option>}
          {(several ? free : saved).map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <Button type="button" onClick={onAdd}>
          <Plus /> Add
        </Button>
      </div>
    </Field>
  )
}

/** Makes a tool, or changes `item`, the version it was opened with. `live` is the tool as it is now. */
export function OwnToolEditor({ item, live, projectId, onClose, onSaved }: { item: OwnToolInfo | null; live?: OwnToolInfo; projectId: string; onClose: () => void; onSaved: (id: string, source: OwnToolInfo['source'], projectId: string) => void }) {
  const { data: projects } = useProjects()
  const save = useChangeTool('save')
  const [first, setFirst] = useState<ToolDraft>(() => (item ? draftOfTool(item) : emptyTool('api')))
  const [draft, writeDraft] = useState(first)
  // The version that saving replaces; null makes a new tool.
  const [base, setBase] = useState(item)
  /** What is not in the form now: the person's draft, or the version that came in the meantime. */
  const [aside, setAside] = useState<{ draft: ToolDraft; mine: boolean } | null>(null)
  const [place, setPlace] = useState(item?.source === 'project' ? projectId : '')
  const [problem, setProblem] = useState<ToolProblem | null>(null)
  const [adding, setAdding] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const languageId = useId()
  const placeId = useId()
  const scriptId = useId()
  const setDraft: typeof writeDraft = (next) => {
    // What is being corrected is no longer known to be wrong.
    setProblem(null)
    writeDraft(next)
  }
  const set = <K extends keyof ToolDraft>(key: K, value: ToolDraft[K]) => setDraft((now) => ({ ...now, [key]: value }))
  const wrong = (field: string) => (problem?.field === field ? problem.text : undefined)
  const { kind } = draft
  const dirty = draft !== first || Boolean(aside)
  const newer = base && !save.isPending && !save.isSuccess ? newerThan(base, live) : null
  const loadNew = () => {
    if (!live) return
    const theirs = draftOfTool(live)
    if (draft !== first) setAside({ draft, mine: true })
    setBase(live)
    setFirst(theirs)
    setDraft(theirs)
  }
  /** Goes on with the person's draft; saving it then replaces what is there now. */
  const keepMine = () => {
    setBase(live ?? null)
    setProblem(null)
    if (live?.tool) setAside({ draft: draftOfTool(live), mine: false })
  }
  const swap = () => {
    if (!aside) return
    setAside({ draft, mine: !aside.mine })
    setDraft(aside.draft)
  }
  const close = () => (adding || leaving ? undefined : dirty && !save.isPending ? setLeaving(true) : onClose())

  const submit = async () => {
    if (save.isPending) return
    const read = readDraft(draft)
    setProblem('field' in read ? read : null)
    if ('field' in read) return showProblem(form.current)
    const source = place ? 'project' : 'user'
    try {
      const { id } = await save.mutateAsync({ projectId: place, name: draft.name, source, tool: read.tool, script: read.script, ...(base ? { previous: { id: base.id, digest: base.digest } } : {}) })
      onSaved(id!, source, place)
    } catch (error) {
      setProblem(problemOf(error))
      showProblem(form.current)
    }
  }
  const known = problem && (/^(name|description|address|secrets?|timeout|script|language)$/.test(problem.field) || /^(actions\.\d+|parameters\.\d+)/.test(problem.field))

  return (
    <>
      <Dialog
        open
        onClose={close}
        title={item ? `Edit ${item.name}` : 'New tool'}
        width={680}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" loading={save.isPending} onClick={() => void submit()}>
              Save and test
            </Button>
          </>
        }
      >
        <form
          ref={form}
          noValidate
          autoComplete="off"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          {newer ? (
            // In sight wherever the form is scrolled to.
            <div role="alert" className="sticky top-0 z-10 space-y-2 rounded-control border border-warning/40 bg-surface bg-linear-to-r from-warning-soft to-warning-soft px-3 py-2.5 text-[12.5px] leading-relaxed">
              <p>
                {newer === 'gone' ? 'This tool was deleted since you opened it.' : newer === 'broken' ? 'The files of this tool changed since you opened it, and they cannot be read now.' : 'This tool was changed since you opened it.'} What you wrote is still here, and nothing was saved over it.
              </p>
              <div className="flex flex-wrap gap-2">
                {newer === 'changed' && (
                  <Button type="button" size="sm" onClick={loadNew}>
                    Load the new version
                  </Button>
                )}
                <Button type="button" size="sm" onClick={keepMine}>
                  {newer === 'gone' ? 'Make it again from this' : 'Replace it with mine'}
                </Button>
              </div>
            </div>
          ) : (
            aside && (
              <div role="status" className="flex flex-wrap items-center gap-2 rounded-control bg-surface-2 px-3 py-2 text-[12.5px] leading-relaxed">
                <p className="min-w-0 flex-1 basis-56">{aside.mine ? 'This is the new version. Your draft is kept.' : 'This is your draft. Saving it replaces the new version.'}</p>
                <Button type="button" size="sm" onClick={swap}>
                  {aside.mine ? 'Back to my draft' : 'Show the new version'}
                </Button>
              </div>
            )
          )}
          {!item && (
            <>
              <div role="radiogroup" aria-label="Kind of tool" className="grid gap-2 sm:grid-cols-2">
                {([['api', 'API', 'Requests to a web service. No code.'], ['program', 'Program', 'A script that runs on this computer.']] as const).map(([id, label, detail]) => (
                  <label key={id} className={cx('flex cursor-pointer items-start gap-2.5 rounded-control border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-line-strong', kind === id ? 'border-fg' : 'border-line hover:border-line-strong')}>
                    <input type="radio" name="kind" checked={kind === id} onChange={() => (setProblem(null), set('kind', id))} className="mt-0.5 size-4 shrink-0 accent-current" />
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium">{label}</span>
                      <span className="block text-[12px] leading-snug text-faint">{detail}</span>
                    </span>
                  </label>
                ))}
              </div>
              <Button type="button" size="sm" onClick={() => (setProblem(null), setDraft(template(kind)))}>
                Fill in an example
              </Button>
            </>
          )}
          <div className="grid gap-x-3 gap-y-3.5 sm:grid-cols-2">
            <TextField label="Name" mono value={draft.name} maxLength={24} placeholder={kind === 'api' ? 'weather' : 'count-words'} onChange={(event) => set('name', event.target.value.toLowerCase().replace(/[\s_]/g, '-'))} problem={wrong('name')} />
            <Field label="For" id={placeId}>
              <select id={placeId} value={place} disabled={Boolean(item)} onChange={(event) => setPlace(event.target.value)} className={select}>
                <option value="">Every chat</option>
                {(projects?.items ?? []).map((project) => (
                  <option key={project.id} value={project.id}>
                    Project: {project.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <TextField label="What it is for" value={draft.description} maxLength={1000} onChange={(event) => set('description', event.target.value)} problem={wrong('description')} hint="The agent finds the tool by these words." />

          {kind === 'api' ? (
            <>
              <TextField label="Address" mono value={draft.address} maxLength={500} inputMode="url" placeholder="https://api.example.com/v1" onChange={(event) => set('address', event.target.value)} problem={wrong('address')} hint="What all requests start with." />
              <SecretPicker several={false} names={draft.secret ? [draft.secret] : []} problem={wrong('secret')} hint="Its key. It is sent to this address only, over https." onChange={([name = '']) => set('secret', name)} onAdd={() => setAdding(true)} />
              <section aria-label="Actions" className="space-y-2">
                <ul className="space-y-3">
                  {draft.actions.map((action, at) => (
                    <ActionForm key={action.key} value={action} at={at} only={draft.actions.length === 1} problem={problem} onChange={(value) => set('actions', draft.actions.map((other) => (other === action ? value : other)))} onRemove={() => set('actions', draft.actions.filter((other) => other !== action))} />
                  ))}
                </ul>
                <Button size="sm" type="button" onClick={() => set('actions', [...draft.actions, newAction()])}>
                  <Plus /> Add action
                </Button>
              </section>
            </>
          ) : (
            <>
              <p className="rounded-control bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed">A program runs with your rights: it can do anything you can on this computer.</p>
              <div className="grid gap-x-3 gap-y-3.5 sm:grid-cols-2">
                <Field label="Language" id={languageId} problem={wrong('language')}>
                  <select
                    id={languageId}
                    value={draft.language}
                    // An untouched example follows the language.
                    onChange={(event) => setDraft((now) => ({ ...now, language: event.target.value as OwnLanguage, script: now.script === SCRIPTS[now.language] ? SCRIPTS[event.target.value as OwnLanguage] : now.script }))}
                    className={select}
                  >
                    {LANGUAGES.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </Field>
                <TextField label="Stop after (seconds)" inputMode="numeric" value={draft.timeout} maxLength={3} onChange={(event) => set('timeout', event.target.value.replace(/\D/g, ''))} problem={wrong('timeout')} hint={`At most ${MAX_TIMEOUT}.`} />
              </div>
              <SecretPicker several names={draft.secrets} problem={wrong('secrets')} hint="The program gets each as an environment variable of that name." onChange={(names) => set('secrets', names)} onAdd={() => setAdding(true)} />
              <ParameterList list={draft.parameters} field="parameters" problem={problem} onChange={(parameters) => set('parameters', parameters)} />
              <Field label="Program" id={scriptId} problem={wrong('script')} hint="It reads the parameters as JSON from stdin and prints its answer. Only the standard library is there.">
                <textarea id={scriptId} value={draft.script} aria-invalid={Boolean(wrong('script'))} aria-describedby={`${scriptId}-note`} onChange={(event) => set('script', event.target.value)} rows={12} spellCheck={false} autoCapitalize="off" autoCorrect="off" className={cx(area, wrong('script') && 'border-danger')} />
              </Field>
              {visibleText(draft.script) !== draft.script.replace(/\r\n/g, '\n') && <p className="text-[12.5px] leading-relaxed text-warning">This program has characters that cannot be seen here. The page of the tool shows where.</p>}
            </>
          )}
          {problem && !known && !newer && (
            <p role="alert" tabIndex={-1} aria-invalid className="text-[12.5px] text-danger">
              {problem.text}
            </p>
          )}
          <button type="submit" hidden />
        </form>
      </Dialog>
      {adding && (
        <AddSecret
          projectId={place}
          host={kind === 'api' ? hostOf(draft.address) : ''}
          onClose={() => setAdding(false)}
          onSaved={(name) => {
            setAdding(false)
            setDraft((now) => (now.kind === 'api' ? { ...now, secret: name } : { ...now, secrets: [...new Set([...now.secrets, name])] }))
          }}
        />
      )}
      <ConfirmDialog open={leaving} onClose={() => setLeaving(false)} title="Throw away what you changed?" description="The tool stays as it was." confirmLabel="Throw away" onConfirm={onClose} />
    </>
  )
}
