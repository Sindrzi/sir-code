import { ArrowLeft } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { MAX_ANSWERS, PROFILE_QUESTIONS, callName, cleanAnswers, type ProfileChanges, type ProfilePage } from '../../shared/profile'
import { Choices } from '../components/ProfileAnswer'
import { ProfileCard } from '../components/ProfileCard'
import { Mark } from '../components/Shell'
import { SignIn, useSignInOptions } from '../components/SignIn'
import { Button, Spinner, inputClass, useToast } from '../components/ui'
import { cx } from '../lib/cx'
import { hasWindowBar } from '../lib/windowBar'
import { desktop } from '../lib/desktop'
import { useProfile, useSaveProfile } from '../lib/profile'
import { useSync } from '../lib/sync'
import { inPhone, noComputer } from '../lib/transport'

/** The first start: as a guest or with an account, then a few questions. Only the name is needed. */
export function Welcome({ onDone }: { onDone: () => void }) {
  const { data: profile, isError } = useProfile()
  const sync = useSync()
  const [chosen, setChosen] = useState(false)
  // Never in the way: without the profile the app opens as usual.
  useEffect(() => {
    if (isError) onDone()
  }, [isError, onDone])
  if (!profile || sync === undefined) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Spinner />
      </div>
    )
  }
  if (sync && !sync.start && !chosen) return <Start onChosen={() => setChosen(true)} />
  return <Questions profile={profile} accountName={sync?.account?.name ?? ''} onDone={onDone} />
}

const Top = ({ children }: { children?: ReactNode }) => (
  <header className="flex h-16 shrink-0 items-center gap-3 px-6">
    {!hasWindowBar() && (
      <>
        <Mark size={24} />
        <span className="text-[14px] font-semibold tracking-[-0.01em]">Sir Code</span>
      </>
    )}
    {children}
  </header>
)

function Start({ onChosen }: { onChosen: () => void }) {
  const options = useSignInOptions()
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <Top />
      <main className="mx-auto flex w-full max-w-[400px] flex-1 flex-col items-center justify-center px-6 pb-16 pt-4 text-center">
        <Mark size={44} />
        <h1 className="mt-5 text-[26px] font-semibold tracking-[-0.025em]">Welcome to Sir Code</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">With an account your chats are in the cloud and the same on all your devices.</p>
        <div className="mt-8 flex min-h-11 w-full justify-center">{options ? <SignIn options={options} onDone={onChosen} /> : <Spinner />}</div>
        {options?.open && (
          <p className="my-6 flex w-full max-w-[340px] items-center gap-3 text-[12px] text-faint before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">or</p>
        )}
        <Button
          variant={options && !options.open ? 'primary' : 'secondary'}
          className={cx('h-11 w-full max-w-[340px] text-[14px]', !options?.open && 'mt-6')}
          onClick={() => {
            void desktop()?.sync?.act('guest').catch(() => {})
            onChosen()
          }}
        >
          Continue as a guest
        </Button>
        <p className="mt-3 max-w-[340px] text-[12px] leading-relaxed text-faint">Your chats stay on this computer. You can sync them over Wi-Fi or in a cloud of your own, and make an account at any time, in Settings.</p>
      </main>
    </div>
  )
}

function Questions({ profile, accountName, onDone }: { profile: ProfilePage; accountName: string; onDone: () => void }) {
  const toast = useToast()
  const save = useSaveProfile()
  const [step, setStep] = useState(0)
  /** What is typed or chosen now and not saved yet. */
  const [draft, setDraft] = useState<ProfileChanges>(() => (accountName && !profile.fullName ? { fullName: accountName } : {}))
  /** An answer of their own that is still in its box. */
  const [own, setOwn] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const last = PROFILE_QUESTIONS.length
  const question = PROFILE_QUESTIONS[step]
  /** The profile always has a name; everything else can wait. */
  const nameless = step === 0 && !(draft.fullName ?? profile.fullName).trim()
  const failed = (error: unknown) => toast(error instanceof Error ? error.message : 'Could not save this.', 'danger')

  // A question with a field takes the caret itself.
  useEffect(() => {
    if (!question || 'options' in question) heading.current?.focus({ preventScroll: true })
  }, [question])

  const go = (to: number) => {
    setDraft({})
    setOwn('')
    setStep(to)
  }
  /** Keeps what this question got, then shows another. */
  const keep = (to: number) => {
    if (save.isPending || nameless) return
    const answers: ProfileChanges = question && 'options' in question && own.trim() ? { [question.id]: cleanAnswers([...chosen, own]).slice(0, MAX_ANSWERS) } : draft
    if (!Object.keys(answers).length) return go(to)
    save.mutate(answers, { onSuccess: () => go(to), onError: failed })
  }
  const finish = () => {
    if (save.isPending) return
    // Not saved means only that the questions come again at the next start.
    save.mutate({ done: true }, { onSettled: onDone })
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.shiftKey || event.repeat || event.nativeEvent.isComposing) return
    if ((event.target as HTMLElement).closest('button')) return
    event.preventDefault()
    if (question) keep(step + 1)
    else finish()
  }

  const text = question && !('options' in question) ? ((draft[question.id] ?? profile[question.id]) as string) : ''
  const chosen = question && 'options' in question ? (draft[question.id] ?? profile[question.id]) : []
  const name = callName(profile)

  return (
    <div className="flex min-h-dvh flex-col bg-bg" onKeyDown={onKey}>
      <Top>
        {question && step > 0 && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={finish}>
            Skip all
          </Button>
        )}
      </Top>
      <div role="progressbar" aria-label="Questions" aria-valuemin={0} aria-valuemax={last} aria-valuenow={step} className="mx-auto flex w-full max-w-[560px] shrink-0 gap-1.5 px-6">
        {PROFILE_QUESTIONS.map(({ id }, index) => (
          <span key={id} className={cx('h-1 flex-1 rounded-full transition-colors duration-300', index < step ? 'bg-fg' : index === step ? 'bg-fg/40' : 'bg-line')} />
        ))}
      </div>
      <main className="mx-auto flex w-full max-w-[560px] flex-1 flex-col justify-center px-6 py-10">
        {question ? (
          <div key={question.id}>
            <h1 ref={heading} tabIndex={-1} className="text-center text-[26px] font-semibold tracking-[-0.025em] outline-none">
              {question.title}
            </h1>
            <p id="welcome-hint" className="mt-2 text-center text-[14px] leading-relaxed text-muted">
              {question.hint}
            </p>
            <div className="mt-8">
              {'options' in question ? (
                <Choices center question={question} value={chosen} onTyping={setOwn} onChange={(value) => setDraft({ [question.id]: value })} />
              ) : question.kind === 'line' ? (
                <input
                  autoFocus
                  value={text}
                  maxLength={question.max}
                  placeholder={question.placeholder}
                  aria-label={question.label}
                  aria-describedby="welcome-hint"
                  onChange={(event) => setDraft({ [question.id]: event.target.value })}
                  className={cx(inputClass, 'mx-auto block h-12 max-w-[380px] text-center text-[16px]')}
                />
              ) : (
                <textarea
                  autoFocus
                  value={text}
                  rows={4}
                  maxLength={question.max}
                  placeholder={question.placeholder}
                  aria-label={question.label}
                  aria-describedby="welcome-hint"
                  onChange={(event) => setDraft({ [question.id]: event.target.value })}
                  className={cx(inputClass, 'h-auto resize-none py-2.5 text-[14.5px] leading-relaxed')}
                />
              )}
            </div>
            <div className="mt-10 flex items-center gap-2">
              {step > 0 && (
                <Button variant="ghost" onClick={() => keep(step - 1)}>
                  <ArrowLeft />
                  Back
                </Button>
              )}
              {step > 0 && (
                <Button variant="ghost" className="ml-auto" onClick={() => go(step + 1)}>
                  Skip
                </Button>
              )}
              <Button variant="primary" className={cx(step === 0 && 'ml-auto')} loading={save.isPending} disabled={nameless} onClick={() => keep(step + 1)}>
                Next
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <h1 ref={heading} tabIndex={-1} className="text-center text-[26px] font-semibold tracking-[-0.025em] outline-none">
              {name ? `Nice to meet you, ${name}` : 'Your profile'}
            </h1>
            <p className="mt-2 text-center text-[14px] leading-relaxed text-muted">Click the picture or a name to change it.</p>
            <div className="mt-8">
              <ProfileCard profile={profile} onSave={(changes) => save.mutate(changes, { onError: failed })} />
            </div>
            <p className="mx-auto mt-8 max-w-[440px] text-center text-[12.5px] leading-relaxed text-faint">
              {inPhone() ? 'The profile stays on this phone.' : noComputer() ? 'The profile is kept with your account’s agent in the cloud.' : 'The profile stays on this computer.'} The model you chat with reads your answers, not the picture. You can change or turn that off in Settings → Profile.
            </p>
            <div className="mt-6 flex items-center justify-center gap-2">
              <Button variant="ghost" onClick={() => go(last - 1)}>
                <ArrowLeft />
                Back
              </Button>
              <Button variant="primary" onClick={finish}>
                Start using Sir Code
              </Button>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
