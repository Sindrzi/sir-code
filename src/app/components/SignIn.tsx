import { Mail } from 'lucide-react'
import { useEffect, useState } from 'react'

import { cx } from '../lib/cx'
import { accountDoor } from '../lib/accountDoor'
import type { SignInOptions, SyncStatus } from '../lib/desktop'
import { isPhone } from '../lib/platform'
import { reason } from '../lib/sync'
import { Button, Input } from './ui'

const Google = () => (
  <svg viewBox="0 0 18 18" className="size-[18px]" aria-hidden>
    <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z" />
    <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332C2.438 15.983 5.482 18 9 18z" />
    <path fill="#FBBC05" d="M3.964 10.71c-.18-.54-.282-1.117-.282-1.71s.102-1.17.282-1.71V4.958H.957C.347 6.173 0 7.548 0 9s.348 2.827.957 4.042l3.007-2.332z" />
    <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0 5.482 0 2.438 2.017.957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
  </svg>
)
const Apple = () => (
  <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor" aria-hidden>
    <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
  </svg>
)

const WAYS = [
  { id: 'google', label: 'Continue with Google', Icon: Google },
  { id: 'apple', label: 'Continue with Apple', Icon: Apple },
  { id: 'email', label: 'Continue with e-mail', Icon: () => <Mail className="size-[18px]" aria-hidden /> },
] as const

export const CLOSED = 'Accounts are not open yet. Everything else works without one.'

/** Which ways in there are; undefined while that is not known. */
export function useSignInOptions(): SignInOptions | undefined {
  const [options, setOptions] = useState<SignInOptions>()
  useEffect(() => {
    // Without an answer there is still the way without an account.
    const none = { ready: true, open: false, google: false, apple: false, email: false, problem: '' }
    accountDoor()
      ?.act<SignInOptions>('options')
      .then(setOptions, (error) => setOptions({ ...none, problem: reason(error) }))
  }, [])
  return options
}

/** Making an account or signing in: it is the same thing. */
export function SignIn({ options, onDone }: { options: SignInOptions; onDone?: (status: SyncStatus) => void }) {
  const sync = accountDoor()
  const [email, setEmail] = useState('')
  const [step, setStep] = useState<'ways' | 'email' | 'code'>('ways')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  if (!sync) return null
  if (!options.open) return <p className="text-[13px] leading-relaxed text-muted">{options.problem || CLOSED}</p>

  const act = async (what: string, value: unknown, then: (status: SyncStatus) => void) => {
    setBusy(what)
    setProblem('')
    try {
      then(await sync.act<SyncStatus>(what, value))
    } catch (error) {
      setProblem(reason(error))
    } finally {
      setBusy(null)
    }
  }
  const done = (status: SyncStatus) => onDone?.(status)

  return (
    <div className="w-full max-w-[340px] text-left">
      {step === 'ways' && (
        <div className="space-y-2">
          {WAYS.filter(({ id }) => options[id]).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              disabled={busy !== null}
              onClick={() => (id === 'email' ? (setProblem(''), setStep('email')) : void act('signIn', id, done))}
              className={cx('flex h-11 w-full items-center justify-center gap-3 rounded-control border border-line-strong bg-surface text-[14px] font-medium transition-colors hover:bg-surface-2 disabled:opacity-60')}
            >
              <Icon />
              {label}
            </button>
          ))}
          {busy === 'signIn' && (
            <p role="status" className="flex items-center justify-between gap-3 pt-1 text-[12.5px] text-muted">
              Go on in your browser.
              <Button size="sm" variant="ghost" onClick={() => void sync.act('cancelSignIn').catch(() => {})}>
                Cancel
              </Button>
            </p>
          )}
        </div>
      )}
      {step === 'email' && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            void act('mailCode', email, () => setStep('code'))
          }}
        >
          <Input autoFocus type="email" autoComplete="email" aria-label="E-mail address" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} className="h-11" />
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => (setProblem(''), setStep('ways'))}>
              Back
            </Button>
            <Button type="submit" variant="primary" className="ml-auto" loading={busy === 'mailCode'} disabled={!email.trim()}>
              Send me a code
            </Button>
          </div>
        </form>
      )}
      {step === 'code' && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            void act('withCode', code, done)
          }}
        >
          <p className="text-[13px] leading-relaxed text-muted">We sent six digits to {email.trim()}. They work for 10 minutes.</p>
          <Input
            autoFocus
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="Code from the mail"
            placeholder="123456"
            maxLength={9}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            className="h-11 text-center text-[18px] tabular-nums tracking-[0.2em]"
          />
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => (setProblem(''), setCode(''), setStep('email'))}>
              Back
            </Button>
            <Button type="submit" variant="primary" className="ml-auto" loading={busy === 'withCode'} disabled={code.replace(/\D/g, '').length !== 6}>
              Sign in
            </Button>
          </div>
        </form>
      )}
      {problem && (
        <p role="alert" className="mt-3 text-[12.5px] leading-relaxed text-danger">
          {problem}
        </p>
      )}
      <p className="mt-4 text-[12px] leading-relaxed text-faint">
        Chats in the cloud are encrypted, but our service has the key and could read them. {isPhone() ? 'The agent works there too, so a chat and the key it uses are open to it while it answers.' : 'API keys, files and secrets stay on this computer.'}
      </p>
    </div>
  )
}
