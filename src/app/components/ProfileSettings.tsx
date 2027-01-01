import { useEffect, useRef, useState } from 'react'

import { PROFILE_QUESTIONS, type ProfileChanges, type ProfileQuestion } from '../../shared/profile'
import { useMe } from '../lib/api'
import { cx } from '../lib/cx'
import { byComputer } from '../lib/platform'
import { useProfile, useSaveProfile } from '../lib/profile'
import { inPhone, noComputer } from '../lib/transport'
import { Switch } from './McpView'
import { Choices } from './ProfileAnswer'
import { ProfileCard } from './ProfileCard'
import { SettingsIntro } from './SettingsIntro'
import { Avatar, Badge, Spinner, inputClass, useToast } from './ui'

/** Saves shortly after the last key, when the field is left and when the page closes. */
function TextAnswer({ question, value, onSave }: { question: Extract<ProfileQuestion, { max: number }>; value: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const flush = () => {
    if (draft !== null && draft.trim() !== value) onSave(draft.trim())
  }
  const latest = useRef(flush)
  latest.current = flush
  useEffect(() => {
    if (draft === null) return
    const timer = window.setTimeout(() => latest.current(), 700)
    return () => window.clearTimeout(timer)
  }, [draft])
  useEffect(() => () => latest.current(), [])
  const field = {
    value: draft ?? value,
    maxLength: question.max,
    placeholder: question.placeholder,
    'aria-label': question.label,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onBlur: () => {
      flush()
      setDraft(null)
    },
  }
  return question.kind === 'line' ? <input {...field} className={cx(inputClass, 'max-w-[380px]')} /> : <textarea {...field} rows={4} className={cx(inputClass, 'h-auto resize-y py-2 leading-relaxed')} />
}

export function ProfileSettings() {
  return byComputer() ? <PhoneProfile /> : <OwnProfile />
}

/** A phone shows its computer's profile; it is changed there. */
function PhoneProfile() {
  const { data: me } = useMe()
  return (
    <section>
      <SettingsIntro title="Profile" description="Change it in Sir Code on your computer." />
      <div className="mt-3 flex items-center gap-4 rounded-card border border-line/70 bg-surface p-4 shadow-card">
        <Avatar name={me?.user.name ?? 'You'} src={me?.user.picture} size={44} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium">{me?.user.name || 'You'}</p>
          {me?.user.shortName && <p className="truncate text-[13px] text-muted">{me.user.shortName}</p>}
        </div>
      </div>
    </section>
  )
}

function OwnProfile() {
  const toast = useToast()
  const { data: profile, isError } = useProfile()
  const saving = useSaveProfile()
  const save = (changes: ProfileChanges) => saving.mutate(changes, { onError: (error) => toast(error instanceof Error ? error.message : 'Could not save this.', 'danger') })
  if (!profile) return isError ? <p className="text-[13px] text-danger">The profile could not be read. Open Settings again to retry.</p> : <Spinner />
  return (
    <>
      <section>
        <SettingsIntro title="Profile" description="Your picture and names. Click one to change it." action={<Badge>{inPhone() ? 'On this phone' : noComputer() ? 'In the cloud' : 'On this computer'}</Badge>} />
        <div className="mt-3 rounded-card border border-line/70 bg-surface px-4 py-7 shadow-card">
          <ProfileCard profile={profile} onSave={save} />
        </div>
      </section>
      <section>
        <SettingsIntro title="About you" description="Helps the model fit its answers to you. Leave out what you like; changes save on their own." />
        <div className="mt-3 flex flex-col gap-6 rounded-card border border-line/70 bg-surface p-5 shadow-card">
          {PROFILE_QUESTIONS.map((question) => (
            <div key={question.id}>
              <p className="mb-2 text-[13px] font-medium">{question.label}</p>
              {'options' in question ? (
                <Choices question={question} value={profile[question.id]} onChange={(value) => save({ [question.id]: value })} />
              ) : (
                <TextAnswer question={question} value={profile[question.id]} onSave={(value) => save({ [question.id]: value })} />
              )}
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-4 rounded-card border border-line/70 bg-surface p-4 shadow-card">
          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] font-medium">Let the model read this</p>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-faint">Your names and answers go with every chat to the model's provider. The picture never does. Off: the model gets none of it.</p>
          </div>
          <Switch label="Let the model read this" on={profile.shared} onChange={(shared) => save({ shared })} />
        </div>
      </section>
    </>
  )
}
