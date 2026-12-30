// The fields of a secret, for the form in a chat and the dialogs of the Secrets
// page. What is typed lives in the state of the component that shows it, so it
// is gone when that closes.

import { Eye, EyeOff } from 'lucide-react'
import { useId, type ComponentPropsWithoutRef, type ReactNode } from 'react'

import { cleanSecret, cleanValue, MIN_PIN, SECRET_KINDS, type SecretKind } from '../../shared/secrets'
import { ApiError } from '../lib/api'
import { cx } from '../lib/cx'
import { fieldsOf, type SecretDraft } from '../lib/secrets'
import { inputClass } from './ui'

/** What is wrong, and with which field; '' for the form as a whole. */
export type Problem = { field: string; text: string }

export const problemOf = (error: unknown): Problem => ({
  field: error instanceof ApiError ? (error.code ?? '') : '',
  text: error instanceof Error ? error.message : 'That did not work. Try again.',
})

export function checkDraft(draft: SecretDraft): Problem | null {
  const checked = cleanSecret(fieldsOf(draft))
  return 'problem' in checked ? { field: checked.field, text: checked.problem } : null
}
export function checkValue(value: string, kind: SecretKind): Problem | null {
  const checked = cleanValue(value, kind)
  return 'problem' in checked ? { field: 'value', text: checked.problem } : null
}
export const checkPin = (pin: string, again: string): Problem | null =>
  pin.trim().length < MIN_PIN ? { field: 'pin', text: `Choose a PIN of at least ${MIN_PIN} characters.` } : pin !== again ? { field: 'again', text: 'The two PINs are not the same.' } : null

/** Fields that say themselves what is wrong with them. */
const SHOWN = ['name', 'value', 'host', 'header', 'prefix', 'username', 'label', 'note', 'scope', 'kind', 'env', 'pin', 'again']
export const FormProblem = ({ problem }: { problem: Problem | null }) =>
  problem && !SHOWN.includes(problem.field) ? (
    <p role="alert" className="text-[12.5px] text-danger">
      {problem.text}
    </p>
  ) : null

/** Password managers and the browser's own memory are told to stay out. */
const PRIVATE = { autoComplete: 'off', autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '' } as const

export function Field({ label, hint, problem, id, className, children }: { label: string; hint?: ReactNode; problem?: string; id: string; className?: string; children: ReactNode }) {
  return (
    <div className={cx('min-w-0', className)}>
      <label htmlFor={id} className="mb-1 block text-[12.5px] font-medium">
        {label}
      </label>
      {children}
      {problem ? (
        <p id={`${id}-note`} role="alert" className="mt-1 text-[12px] leading-snug text-danger [overflow-wrap:anywhere]">
          {problem}
        </p>
      ) : (
        hint && (
          <p id={`${id}-note`} className="mt-1 text-[12px] leading-snug text-faint [overflow-wrap:anywhere]">
            {hint}
          </p>
        )
      )}
    </div>
  )
}

/** One line of text with its label. */
export function TextField({ label, hint, problem, className, mono, ...rest }: { label: string; hint?: ReactNode; problem?: string; mono?: boolean } & ComponentPropsWithoutRef<'input'>) {
  const id = useId()
  return (
    <Field label={label} hint={hint} problem={problem} id={id} className={className}>
      <input
        id={id}
        {...PRIVATE}
        aria-invalid={Boolean(problem)}
        aria-describedby={problem || hint ? `${id}-note` : undefined}
        className={cx(inputClass, mono && 'font-mono text-[13px]', problem && 'border-danger')}
        {...rest}
      />
    </Field>
  )
}

/** The value, hidden until the person wants to see what they typed. */
export function ValueField({ kind, value, onChange, shown, onShown, problem, disabled }: { kind: SecretKind; value: string; onChange: (value: string) => void; shown: boolean; onShown: (shown: boolean) => void; problem?: string; disabled?: boolean }) {
  const id = useId()
  const several = kind === 'value'
  const shared = {
    id,
    ...PRIVATE,
    value,
    disabled,
    'data-secret-value': '',
    'aria-invalid': Boolean(problem),
    'aria-describedby': `${id}-note`,
  }
  return (
    <Field label={kind === 'basic' ? 'Password' : 'Value'} hint="Hidden from the assistant. Only your PIN shows it again." problem={problem} id={id} className="sm:col-span-2">
      <div className="relative">
        {several ? (
          <textarea
            {...shared}
            rows={3}
            onChange={(event) => onChange(event.target.value)}
            // Several lines cannot be a password field, so the letters are drawn as dots.
            style={shown ? undefined : ({ WebkitTextSecurity: 'disc' } as object)}
            className={cx(inputClass, 'scrollbar-thin block h-auto resize-y py-2 pr-11 font-mono text-[13px]', problem && 'border-danger')}
          />
        ) : (
          <input {...shared} type={shown ? 'text' : 'password'} onChange={(event) => onChange(event.target.value)} className={cx(inputClass, 'pr-11 font-mono text-[13px]', problem && 'border-danger')} />
        )}
        <button
          type="button"
          aria-label={shown ? 'Hide the value' : 'Show the value'}
          aria-pressed={shown}
          onClick={() => onShown(!shown)}
          className="absolute right-0 top-0 grid size-9 place-items-center rounded-control text-faint transition-colors hover:text-fg max-md:size-11"
        >
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
    </Field>
  )
}

/** The first secret also chooses the PIN. */
export function NewPin({ pin, again, onPin, onAgain, problem, disabled }: { pin: string; again: string; onPin: (pin: string) => void; onAgain: (pin: string) => void; problem: Problem | null; disabled?: boolean }) {
  return (
    <>
      <TextField label="Choose a PIN" type="password" value={pin} disabled={disabled} onChange={(event) => onPin(event.target.value)} problem={problem?.field === 'pin' ? problem.text : undefined} hint={`At least ${MIN_PIN} characters. It is needed to see or change a secret.`} />
      <TextField label="Repeat the PIN" type="password" value={again} disabled={disabled} onChange={(event) => onAgain(event.target.value)} problem={problem?.field === 'again' ? problem.text : undefined} hint="It cannot be recovered. Without it you start over." />
    </>
  )
}

function Tick({ label, detail, checked, disabled, onChange }: { label: string; detail: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-start gap-2.5 py-1 max-md:min-h-11">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="mt-[3px] size-4 shrink-0 accent-current" />
      <span className="min-w-0">
        <span className="block text-[13px] leading-5">{label}</span>
        <span className="block text-[12px] leading-snug text-faint">{detail}</span>
      </span>
    </label>
  )
}

export type Place = { key: string; label: string }

/** Everything about a secret but its value, which the caller puts in between. */
export function SecretFieldsForm({ draft, onChange, places, problem, disabled, children }: { draft: SecretDraft; onChange: (draft: SecretDraft) => void; places: Place[]; problem: Problem | null; disabled?: boolean; children?: ReactNode }) {
  const id = useId()
  const set = <K extends keyof SecretDraft>(key: K, value: SecretDraft[K]) => onChange({ ...draft, [key]: value })
  const wrong = (field: string) => (problem?.field === field ? problem.text : undefined)
  const select = cx(inputClass, 'pr-8')
  const { kind } = draft
  return (
    <div className="grid gap-x-3 gap-y-3.5 sm:grid-cols-2">
      <TextField label="Name" mono value={draft.name} disabled={disabled} maxLength={64} placeholder="OPENAI_API_KEY" onChange={(event) => set('name', event.target.value.toUpperCase().replace(/[\s-]/g, '_'))} problem={wrong('name')} hint={kind === 'basic' && draft.name ? `Programs get ${draft.name}_USERNAME and ${draft.name}_PASSWORD.` : 'Programs find it under this name.'} />
      <Field label="Type" id={`${id}-kind`} hint={SECRET_KINDS.find((entry) => entry.id === kind)?.detail} problem={wrong('kind')}>
        <select id={`${id}-kind`} value={kind} disabled={disabled} onChange={(event) => set('kind', event.target.value as SecretKind)} className={select}>
          {SECRET_KINDS.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </select>
      </Field>
      {kind === 'basic' && <TextField className="sm:col-span-2" label="User name" value={draft.username} disabled={disabled} maxLength={200} onChange={(event) => set('username', event.target.value)} problem={wrong('username')} />}
      {children}
      {kind !== 'value' && <TextField label="Host (optional)" mono value={draft.host} disabled={disabled} maxLength={253} inputMode="url" placeholder="api.example.com" onChange={(event) => set('host', event.target.value)} problem={wrong('host')} hint="Requests the assistant sends there carry the secret. No other host gets it." />}
      <Field label="Belongs to" id={`${id}-place`} problem={wrong('scope')} className={kind === 'value' ? 'sm:col-span-2' : undefined}>
        <select id={`${id}-place`} value={draft.place} disabled={disabled} onChange={(event) => set('place', event.target.value)} className={select}>
          {places.map((place) => (
            <option key={place.key} value={place.key}>
              {place.label}
            </option>
          ))}
        </select>
      </Field>
      {kind === 'bearer' && (
        <>
          <TextField label="Header" mono value={draft.header} disabled={disabled} maxLength={64} onChange={(event) => set('header', event.target.value)} problem={wrong('header')} />
          <TextField label="Word before the key" mono value={draft.prefix} disabled={disabled} maxLength={40} placeholder="None" onChange={(event) => set('prefix', event.target.value)} problem={wrong('prefix')} />
        </>
      )}
      <TextField className="sm:col-span-2" label="Description (optional)" value={draft.label} disabled={disabled} maxLength={80} placeholder="Test account" onChange={(event) => set('label', event.target.value)} problem={wrong('label')} />
      <div className="sm:col-span-2">
        {kind !== 'value' && <Tick label="Programs may get it as a variable" detail="Turned off, only requests to its host use it." checked={draft.env} disabled={disabled} onChange={(checked) => set('env', checked)} />}
        <Tick label="Use it in Guarded without asking" detail="Otherwise you are asked each time. Auto mode never asks." checked={draft.withoutAsking} disabled={disabled} onChange={(checked) => set('withoutAsking', checked)} />
        {wrong('env') && (
          <p role="alert" className="text-[12px] text-danger">
            {wrong('env')}
          </p>
        )}
      </div>
      <p className="text-[12px] leading-snug text-faint sm:col-span-2">A program that gets the value can read it and send it elsewhere. Hiding it in what programs print is a safety net, not a wall.</p>
    </div>
  )
}
