import { KeyRound } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'

import type { SecretRequest } from '../../shared/secrets'
import { useProjects } from '../lib/api'
import { addSecret, declineSecret, draftFor, fieldsOf, keepPin, useSecrets } from '../lib/secrets'
import { checkDraft, checkPin, checkValue, FormProblem, NewPin, problemOf, SecretFieldsForm, ValueField, type Place, type Problem } from './SecretForm'
import { Button, Dialog, useToast } from './ui'

/** Takes the caret to the first field that is wrong. */
export const showProblem = (form: HTMLElement | null) => requestAnimationFrame(() => form?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus())
/** So long nobody may have pressed a key before the popup takes the caret. */
const PAUSE = 1200
/** When a key was last pressed, on any screen: the time alone, never which one. */
let lastKey = -PAUSE
if (typeof document !== 'undefined') for (const type of ['keydown', 'input']) document.addEventListener(type, () => (lastKey = performance.now()), true)
export const STILL_ASKS = 'Saved. It still asks each time: this phone may not change that.'

/**
 * The popup for request_secret, while the reply waits. Closing it answers
 * nothing: a line above the composer opens it again as it was. The assistant suggested what is in it; the person can change all of it, and only
 * they ever see the value.
 */
export function SecretCard({ request, onDone }: { request: SecretRequest; onDone: () => void }) {
  const client = useQueryClient()
  const toast = useToast()
  const { data: projects } = useProjects()
  const { data: list, error: missing, refetch } = useSecrets()
  const [draft, setDraft] = useState(() => draftFor(request))
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState<Problem | null>(null)
  const [busy, setBusy] = useState<'save' | 'decline' | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const id = useId()
  const [open, setOpen] = useState(false)

  // It comes up on its own, so not under the hands of somebody who types (the
  // letters would land in the form), nor over another dialog.
  useEffect(() => {
    const tryOpen = () => {
      if (performance.now() - lastKey < PAUSE || document.querySelector('[aria-modal=true]')) return
      window.clearInterval(timer)
      setOpen(true)
    }
    const timer = window.setInterval(tryOpen, 200)
    tryOpen()
    return () => window.clearInterval(timer)
  }, [])

  const project = projects?.items.find((item) => item.id === request.projectId)
  const places: Place[] = [
    ...(request.projectId ? [{ key: `project:${request.projectId}`, label: project ? `Project: ${project.name}` : 'This project' }] : []),
    { key: `chat:${request.conversationId}`, label: 'Only this chat' },
    { key: 'all', label: 'All projects and chats' },
  ]
  const first = list?.pin === false

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !list) return
    const wrong = checkDraft(draft) ?? checkValue(value, draft.kind) ?? (first ? checkPin(pin, again) : null)
    setProblem(wrong)
    if (wrong) return void showProblem(form.current)
    setBusy('save')
    try {
      const { item } = await addSecret({ ...fieldsOf(draft), value, requestId: request.id, ...(first ? { pin } : {}) })
      if (first) await keepPin(pin)
      setValue('')
      toast(draft.withoutAsking && !item.withoutAsking ? STILL_ASKS : `Secret added: ${item.name}`)
      void client.invalidateQueries({ queryKey: ['secrets'] })
      onDone()
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(null)
      showProblem(form.current)
      // Another window may have chosen the PIN in the meantime.
      void refetch()
    }
  }
  const decline = async () => {
    setBusy('decline')
    try {
      await declineSecret(request.id)
      onDone()
    } catch (error) {
      setProblem({ field: '', text: problemOf(error).text })
      setBusy(null)
    }
  }

  const title = `Add ${request.label || request.name}`
  return (
    <>
      {!open && (
        <div role="group" aria-label="Secret request" className="phone-questions mb-2 flex flex-wrap items-center gap-2.5 rounded-card border border-line bg-surface p-3 shadow-card">
          <span className="round grid size-7 shrink-0 place-items-center rounded-full bg-surface-2">
            <KeyRound className="size-4 text-muted" />
          </span>
          <p className="min-w-0 flex-1 basis-40 text-[13px] leading-snug">
            The assistant needs a secret: <span className="font-mono text-[12px] [overflow-wrap:anywhere]">{request.name}</span>
          </p>
          <div className="ml-auto flex gap-2">
            <Button size="sm" disabled={Boolean(busy)} onClick={() => void decline()}>
              Decline
            </Button>
            <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
              Open form
            </Button>
          </div>
        </div>
      )}
      {createPortal(
        <Dialog
          open={open}
          onClose={() => setOpen(false)}
          title={title}
          description={request.note || 'The assistant needs this secret to go on.'}
          width={560}
          focus="[data-secret-value]"
          footer={
            <>
              <Button disabled={Boolean(busy)} onClick={() => void decline()}>
                Decline
              </Button>
              <Button variant="primary" type="submit" form={id} loading={busy === 'save'} disabled={Boolean(busy) || !list}>
                Add secret
              </Button>
            </>
          }
        >
          <form ref={form} id={id} aria-label="Add a secret" autoComplete="off" noValidate onSubmit={save} className="space-y-3">
            <SecretFieldsForm draft={draft} onChange={setDraft} places={places} problem={problem} disabled={Boolean(busy)}>
              <ValueField kind={draft.kind} value={value} onChange={setValue} shown={shown} onShown={setShown} problem={problem?.field === 'value' ? problem.text : undefined} disabled={Boolean(busy)} />
              {first && <NewPin pin={pin} again={again} onPin={setPin} onAgain={setAgain} problem={problem} disabled={Boolean(busy)} />}
            </SecretFieldsForm>
            <FormProblem problem={problem ?? (missing && !list ? problemOf(missing) : null)} />
          </form>
        </Dialog>,
        document.body,
      )}
    </>
  )
}
