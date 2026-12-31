import { Pencil, UserRound } from 'lucide-react'
import { useRef, useState } from 'react'

import { MAX_NAME, callName, shortName, type ProfileChanges, type ProfilePage } from '../../shared/profile'
import { cx } from '../lib/cx'
import { squarePicture } from '../lib/profile'
import { Spinner, inputClass, useToast } from './ui'

/** A name that turns into a field when clicked. Enter or leaving saves, Escape does not. */
function EditableName({ value, shown, empty, label, big, onSave }: { value: string; shown: string; empty: string; label: string; big?: boolean; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  if (draft !== null) {
    const save = () => {
      setDraft(null)
      if (draft.trim() !== value) onSave(draft.trim())
    }
    return (
      <input
        autoFocus
        value={draft}
        maxLength={MAX_NAME}
        aria-label={label}
        placeholder={label}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') setDraft(null)
          if (event.key === 'Enter' || event.key === 'Escape') event.stopPropagation()
        }}
        className={cx(inputClass, 'max-w-[280px] text-center', big && 'h-11 text-[20px] font-semibold')}
      />
    )
  }
  return (
    <button
      type="button"
      title={`Edit ${label.toLowerCase()}`}
      aria-label={`${label}: ${value || 'not set'}. Edit`}
      onClick={() => setDraft(value)}
      className={cx('group/name relative flex min-w-0 max-w-full items-center gap-2 rounded-control px-2.5 transition-colors hover:bg-surface-2', big ? 'h-11' : 'h-8')}
    >
      {big && <Pencil className="size-4 shrink-0 text-faint transition-colors group-hover/name:text-fg" aria-hidden />}
      <span className={cx('truncate', big ? 'text-[24px] font-bold tracking-[-0.02em]' : 'text-[13.5px] text-muted', !shown && 'text-faint')}>{shown || empty}</span>
      {!big && <Pencil className="absolute -right-2.5 size-3 text-faint opacity-0 transition-opacity group-hover/name:opacity-100 group-focus-visible/name:opacity-100" aria-hidden />}
    </button>
  )
}

/** The person's picture, nickname and short name, each changed by a click. */
export function ProfileCard({ profile, onSave }: { profile: ProfilePage; onSave: (changes: ProfileChanges) => void }) {
  const toast = useToast()
  const file = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)
  const choose = async (picture: File | undefined) => {
    if (!picture) return
    setReading(true)
    try {
      onSave({ picture: await squarePicture(picture) })
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not use this picture.', 'danger')
    } finally {
      setReading(false)
    }
  }
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        title="Change picture"
        aria-label="Change picture"
        disabled={reading}
        onClick={() => file.current?.click()}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault()
          void choose(event.dataTransfer.files[0])
        }}
        className="round group/picture relative grid size-32 place-items-center rounded-full border border-line-strong bg-surface-2 transition-colors hover:border-fg/30"
      >
        {profile.picture ? <img src={profile.picture} alt="" className="round size-full rounded-full object-cover" /> : <UserRound className="size-14 text-faint" strokeWidth={1.4} aria-hidden />}
        {reading && (
          <span className="round absolute inset-0 grid place-items-center rounded-full bg-surface/70">
            <Spinner />
          </span>
        )}
        <span className="round absolute bottom-0.5 right-0.5 grid size-9 place-items-center rounded-full border border-line-strong bg-surface text-muted shadow-control transition-colors group-hover/picture:text-fg">
          <Pencil className="size-4" aria-hidden />
        </span>
      </button>
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        aria-label="Profile picture"
        onChange={(event) => {
          void choose(event.target.files?.[0])
          event.target.value = ''
        }}
      />
      {profile.picture && (
        <button type="button" onClick={() => onSave({ picture: '' })} className="mt-2 rounded-tile px-2 py-0.5 text-[12px] text-faint transition-colors hover:text-fg">
          Remove picture
        </button>
      )}
      <div className="mt-3 flex w-full flex-col items-center gap-0.5">
        <EditableName big label="Nickname" value={profile.nickname} shown={callName(profile)} empty="Add a nickname" onSave={(nickname) => onSave({ nickname })} />
        <EditableName label="First and last name" value={profile.fullName} shown={shortName(profile.fullName)} empty="Add your name" onSave={(fullName) => onSave({ fullName })} />
      </div>
    </div>
  )
}
