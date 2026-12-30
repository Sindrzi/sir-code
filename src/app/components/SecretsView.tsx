// The person's keys and passwords: Settings → Secrets, and in a project's page.

import { useQueryClient } from '@tanstack/react-query'
import { Copy, Eye, EyeOff, KeyRound, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'

import { SECRET_KINDS, type Secret } from '../../shared/secrets'
import { useProjects } from '../lib/api'
import { desktop } from '../lib/desktop'
import { isPhone } from '../lib/platform'
import { addSecret, changeSecret, copyForAMinute, createLock, deleteSecret, draftOf, emptyDraft, fieldsOf, forgetOldValues, forgetPin, keepPin, placeKey, resetSecrets, revealSecret, SHOWN_MS, useSecrets } from '../lib/secrets'
import { showProblem, STILL_ASKS } from './SecretCard'
import { checkDraft, checkPin, checkValue, FormProblem, NewPin, problemOf, SecretFieldsForm, TextField, ValueField, type Place, type Problem } from './SecretForm'
import { SettingsIntro } from './SettingsIntro'
import { Badge, Button, ConfirmDialog, Dialog, Spinner, useToast } from './ui'

const placeName = (secret: Secret): string =>
  secret.scope === 'all' ? 'All projects and chats' : secret.placeName ? `${secret.scope === 'chat' ? 'Chat' : 'Project'}: ${secret.placeName}` : `A deleted ${secret.scope}`

type Lock = ReturnType<typeof createLock>
type Asking = { tryPin: (pin: string) => Promise<void>; done: (opened: boolean) => void }

function PinDialog({ asking, onClose, onReset }: { asking: Asking; onClose: () => void; onReset: () => void }) {
  const [pin, setPin] = useState('')
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (busy || !pin) return
    setBusy(true)
    try {
      await asking.tryPin(pin)
      asking.done(true)
    } catch (error) {
      setPin('')
      setProblem(problemOf(error).text)
      setBusy(false)
      showProblem(form.current)
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Enter your PIN"
      width={380}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!pin} onClick={() => void submit()}>
            Continue
          </Button>
        </>
      }
    >
      <form ref={form} onSubmit={submit} autoComplete="off" noValidate>
        <TextField label="PIN" type="password" value={pin} onChange={(event) => setPin(event.target.value)} problem={problem} hint={isPhone() ? 'The PIN of your secrets on the computer. Next time this phone’s lock is enough.' : 'The PIN you chose with your first secret.'} />
        {isPhone() ? (
          <p className="mt-3 text-[12.5px] text-faint">Forgot it? You can start over on your computer.</p>
        ) : (
          <Button type="button" variant="ghost" size="sm" className="-ml-3 mt-2" onClick={onReset}>
            Forgot the PIN?
          </Button>
        )}
      </form>
    </Dialog>
  )
}

/** Adds a secret, or changes what is known about one. */
export function SecretDialog({ secret, place, start, places, first, lock, onClose, onSaved }: { secret: Secret | null; place: string; start?: { name: string; host: string }; places: Place[]; first: boolean; lock?: Lock; onClose: () => void; onSaved: (text: string, name: string) => void }) {
  const [draft, setDraft] = useState(() => (secret ? draftOf(secret) : { ...emptyDraft(place), ...start }))
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState<Problem | null>(null)
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const save = async (event?: FormEvent) => {
    event?.preventDefault()
    if (busy) return
    const wrong = checkDraft(draft) ?? (secret ? null : (checkValue(value, draft.kind) ?? (first ? checkPin(pin, again) : null)))
    setProblem(wrong)
    if (wrong) return void showProblem(form.current)
    setBusy(true)
    try {
      let saved: Secret | null = null
      if (secret) await lock?.with(async (token) => void (saved = (await changeSecret(secret.id, token, fieldsOf(draft))).item))
      else {
        saved = (await addSecret({ ...fieldsOf(draft), value, ...(first ? { pin } : {}) })).item
        if (first) await keepPin(pin)
      }
      setBusy(false)
      if (saved) onSaved(draft.withoutAsking && !(saved as Secret).withoutAsking ? STILL_ASKS : `${draft.name} saved`, draft.name)
    } catch (error) {
      setBusy(false)
      setProblem(problemOf(error))
      showProblem(form.current)
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={secret ? `Edit ${secret.name}` : 'Add a secret'}
      width={560}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <form ref={form} onSubmit={save} autoComplete="off" noValidate className="space-y-3">
        <SecretFieldsForm draft={draft} onChange={setDraft} places={places} problem={problem} disabled={busy}>
          {!secret && <ValueField kind={draft.kind} value={value} onChange={setValue} shown={shown} onShown={setShown} problem={problem?.field === 'value' ? problem.text : undefined} disabled={busy} />}
          {!secret && first && <NewPin pin={pin} again={again} onPin={setPin} onAgain={setAgain} problem={problem} disabled={busy} />}
        </SecretFieldsForm>
        <FormProblem problem={problem} />
        {/* Enter in a field saves. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

function ReplaceDialog({ secret, lock, onClose, onSaved }: { secret: Secret; lock: Lock; onClose: () => void; onSaved: (text: string) => void }) {
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const save = async (event?: FormEvent) => {
    event?.preventDefault()
    if (busy) return
    const wrong = checkValue(value, secret.kind)
    setProblem(wrong)
    if (wrong) return void showProblem(form.current)
    setBusy(true)
    try {
      if (await lock.with(async (token) => void (await changeSecret(secret.id, token, { value })))) onSaved(`${secret.name} has a new value`)
      setBusy(false)
    } catch (error) {
      setBusy(false)
      setProblem(problemOf(error))
      showProblem(form.current)
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Replace ${secret.name}`}
      description="Programs get the new value from now on. The old one can no longer be shown."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Replace
          </Button>
        </>
      }
    >
      <form ref={form} onSubmit={save} autoComplete="off" noValidate className="space-y-3">
        <ValueField kind={secret.kind} value={value} onChange={setValue} shown={shown} onShown={setShown} problem={problem?.field === 'value' ? problem.text : undefined} disabled={busy} />
        <FormProblem problem={problem} />
      </form>
    </Dialog>
  )
}

/** One secret; a `fixed` one is changed elsewhere. A shown value hides itself, and with the window. */
function Row({ secret, lock, fixed, onEdit, onReplace, onDelete }: { secret: Secret; lock: Lock; fixed?: boolean; onEdit?: () => void; onReplace?: () => void; onDelete?: () => void }) {
  const toast = useToast()
  const [value, setValue] = useState<string | null>(null)
  useEffect(() => {
    if (value === null) return
    const hide = () => setValue(null)
    const timer = setTimeout(hide, SHOWN_MS)
    const away = () => document.hidden && hide()
    document.addEventListener('visibilitychange', away)
    // A minimised window counts as visible while an agent uses the browser.
    const off = desktop()?.onWindowAway?.(hide)
    return () => {
      off?.()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', away)
    }
  }, [value])
  const read = (then: (value: string) => unknown) =>
    lock.with(async (token) => void (await then((await revealSecret(secret.id, token)).value))).catch((error: unknown) => toast(problemOf(error).text, 'danger'))
  const copy = () =>
    read(async (text) => {
      try {
        await copyForAMinute(text)
        toast('Copied. It leaves the clipboard in a minute.')
      } catch {
        toast('It could not be copied. Show it instead.', 'danger')
      }
    })
  const kind = SECRET_KINDS.find((entry) => entry.id === secret.kind)?.label
  const facts = [placeName(secret), kind, secret.host, secret.usedAt ? `last used ${new Date(secret.usedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'not used yet'].filter(Boolean)
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1 basis-56">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px] leading-6">
            <span className="min-w-0 font-mono text-[13px] font-medium [overflow-wrap:anywhere]">{secret.name}</span>
            {secret.withoutAsking && <Badge>No question in Guarded</Badge>}
            {!secret.env && <Badge>Only for its host</Badge>}
          </p>
          {secret.label && <p className="text-[12.5px] text-muted [overflow-wrap:anywhere]">{secret.label}</p>}
          <p className="text-[12px] text-faint [overflow-wrap:anywhere]">{facts.join(' · ')}</p>
          {secret.locked && <p className="mt-0.5 text-[12px] text-warning">{secret.locked}</p>}
        </div>
        <div className="-ml-2 flex shrink-0 flex-wrap gap-0.5 md:ml-0">
          <Button variant="ghost" size="icon-sm" title={value === null ? 'Show' : 'Hide'} aria-label={`${value === null ? 'Show' : 'Hide'} ${secret.name}`} onClick={() => (value === null ? void read(setValue) : setValue(null))}>
            {value === null ? <Eye /> : <EyeOff />}
          </Button>
          <Button variant="ghost" size="icon-sm" title="Copy" aria-label={`Copy ${secret.name}`} onClick={() => void copy()}>
            <Copy />
          </Button>
          {!fixed && (
            <>
              <Button variant="ghost" size="icon-sm" title="Edit" aria-label={`Edit ${secret.name}`} onClick={onEdit}>
                <Pencil />
              </Button>
              <Button variant="ghost" size="icon-sm" title="Replace the value" aria-label={`Replace the value of ${secret.name}`} onClick={onReplace}>
                <RefreshCw />
              </Button>
              <Button variant="ghost" size="icon-sm" title="Delete" aria-label={`Delete ${secret.name}`} onClick={onDelete}>
                <Trash2 />
              </Button>
            </>
          )}
        </div>
      </div>
      {value !== null && (
        <div className="mt-2">
          <pre className="scrollbar-thin max-h-48 overflow-auto whitespace-pre-wrap rounded-control bg-surface-2 px-3 py-2 font-mono text-[12.5px] [overflow-wrap:anywhere]">{value}</pre>
          <p className="mt-1 text-[12px] text-faint">Hidden again in {SHOWN_MS / 1000} seconds.</p>
        </div>
      )}
    </li>
  )
}

const List = ({ children }: { children: ReactNode }) => <ul className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">{children}</ul>
const Nothing = ({ children }: { children: ReactNode }) => <p className="mt-3 rounded-card border border-dashed border-line px-4 py-3 text-[12.5px] leading-relaxed text-faint">{children}</p>

/** With a project: its own secrets, and below those that every project may use. */
export function SecretsView({ projectId }: { projectId?: string }) {
  const client = useQueryClient()
  const toast = useToast()
  const { data: projects } = useProjects()
  const own = useSecrets(projectId)
  const every = useSecrets()
  const [asking, setAsking] = useState<Asking | null>(null)
  const lock = useMemo(
    () => createLock((tryPin) => new Promise((resolve) => setAsking({ tryPin, done: (opened) => (setAsking(null), resolve(opened)) }))),
    [],
  )
  const [open, setOpen] = useState<{ what: 'add' } | { what: 'edit' | 'replace' | 'delete'; secret: Secret } | null>(null)
  const [reset, setReset] = useState(false)
  const [forget, setForget] = useState(false)
  const [busy, setBusy] = useState(false)

  const data = own.data
  const error = own.error
  // Escape reaches every open dialog; only the one in front closes.
  const close = () => !asking && setOpen(null)
  const refresh = () => client.invalidateQueries({ queryKey: ['secrets'] })
  const saved = (text: string) => {
    setOpen(null)
    toast(text)
    void refresh()
  }
  const editing = open?.what === 'edit' ? open.secret : null
  const places: Place[] = [
    ...(projects?.items ?? []).map((project) => ({ key: placeKey('project', project.id), label: `Project: ${project.name}` })),
    { key: 'all', label: 'All projects and chats' },
  ]
  const here = editing && placeKey(editing.scope, editing.scopeId)
  if (editing && here && !places.some((place) => place.key === here)) places.unshift({ key: here, label: placeName(editing) })

  const remove = async (secret: Secret) => {
    setBusy(true)
    try {
      if (await lock.with(async (token) => void (await deleteSecret(secret.id, token)))) saved(`${secret.name} deleted`)
    } catch (cause) {
      toast(problemOf(cause).text, 'danger')
    }
    setBusy(false)
  }
  const forgetOld = async () => {
    setBusy(true)
    try {
      if (await lock.with(async (token) => void (await forgetOldValues(token)))) saved('Old values forgotten')
      setForget(false)
    } catch (cause) {
      toast(problemOf(cause).text, 'danger')
    }
    setBusy(false)
  }
  const startOver = async () => {
    setBusy(true)
    try {
      await resetSecrets()
      await forgetPin()
      lock.close()
      asking?.done(false)
      setReset(false)
      saved('All secrets deleted. The next one chooses a new PIN.')
    } catch (cause) {
      toast(problemOf(cause).text, 'danger')
    }
    setBusy(false)
  }
  const shared = projectId ? (every.data?.items ?? []).filter((item) => item.scope === 'all') : []

  return (
    <section>
      <SettingsIntro
        Icon={KeyRound}
        title="Secrets"
        description="Keys and passwords for the assistant’s work. It can use them, but it only ever sees their names. Your PIN shows a value again."
        action={
          <Button size="sm" disabled={!data} onClick={() => setOpen({ what: 'add' })}>
            <Plus /> Add secret
          </Button>
        }
      />
      {data?.protection === 'file' && <p className="mt-2 max-w-[620px] text-[12.5px] leading-relaxed text-warning">This computer has no key store the app can use here. The values are sealed with a key file in the same folder, so somebody who can read your files can open them.</p>}
      {own.isPending ? (
        <Spinner className="mt-4" />
      ) : !data ? (
        <div className="mt-3 space-y-2">
          <p className="text-[13px] text-danger">{error?.message}</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void own.refetch()}>
              Try again
            </Button>
            {problemOf(error).field === 'unreadable' && !isPhone() && (
              <Button size="sm" onClick={() => setReset(true)}>
                Start over
              </Button>
            )}
          </div>
        </div>
      ) : data.items.length ? (
        <List>
          {data.items.map((secret) => (
            <Row key={secret.id} secret={secret} lock={lock} onEdit={() => setOpen({ what: 'edit', secret })} onReplace={() => setOpen({ what: 'replace', secret })} onDelete={() => setOpen({ what: 'delete', secret })} />
          ))}
        </List>
      ) : (
        <Nothing>{projectId ? 'This project has no secrets of its own.' : 'No secrets yet.'} The assistant asks for one when it needs it, or add it here.</Nothing>
      )}
      {shared.length > 0 && (
        <>
          <h3 className="mt-6 text-[13.5px] font-semibold">For all projects</h3>
          <p className="mt-0.5 text-[12.5px] text-faint">Changed in Settings, Secrets.</p>
          <List>
            {shared.map((secret) => (
              <Row key={secret.id} secret={secret} lock={lock} fixed />
            ))}
          </List>
        </>
      )}

      {!projectId && data?.retired && (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 flex-1 basis-64 text-[12.5px] leading-relaxed text-faint">
            {data.retired === 1 ? 'One value you replaced or deleted is' : `${data.retired} values you replaced or deleted are`} kept sealed, only to hide {data.retired === 1 ? 'it' : 'them'} from the assistant where files and logs still have {data.retired === 1 ? 'it' : 'them'}.
          </p>
          <Button size="sm" onClick={() => setForget(true)}>
            Forget old values
          </Button>
        </div>
      )}

      {data && (open?.what === 'add' || editing) && (
        <SecretDialog key={editing?.id ?? 'new'} secret={editing} place={projectId ? placeKey('project', projectId) : 'all'} places={places} first={!data.pin} lock={lock} onClose={close} onSaved={saved} />
      )}
      {open?.what === 'replace' && <ReplaceDialog key={open.secret.id} secret={open.secret} lock={lock} onClose={close} onSaved={saved} />}
      <ConfirmDialog
        open={open?.what === 'delete'}
        onClose={close}
        title={`Delete ${open?.what === 'delete' ? open.secret.name : 'it'}?`}
        description="What uses it stops working. The value cannot be brought back."
        loading={busy}
        onConfirm={() => open?.what === 'delete' && void remove(open.secret)}
      />
      <ConfirmDialog
        open={forget}
        onClose={() => !asking && setForget(false)}
        title="Forget old values?"
        description="The assistant can then read them where a file or a log still has them. Do this once they no longer work anywhere."
        confirmLabel="Forget them"
        loading={busy}
        onConfirm={() => void forgetOld()}
      />
      {asking && <PinDialog asking={asking} onClose={() => !reset && asking.done(false)} onReset={() => setReset(true)} />}
      <ConfirmDialog open={reset} onClose={() => setReset(false)} title="Start over?" description="Nobody can look up the PIN. This deletes every secret, in all projects and chats, and the next one chooses a new PIN." confirmLabel="Delete all secrets" loading={busy} onConfirm={() => void startOver()} />
    </section>
  )
}
